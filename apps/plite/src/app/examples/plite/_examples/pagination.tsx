import {
  parseAsBoolean,
  parseAsStringLiteral,
  useQueryStates,
  type Values,
} from 'nuqs';
import {
  definePlugin,
  defineStateField,
  type EditorStateField,
  type Descendant,
  NodeApi,
  type Value,
} from 'platejs';
import { isHotkey } from 'platejs/dom';
import { history } from 'platejs/history';
import {
  type PageLayoutSnapshot,
  pageSettingsCodec,
  type PageSettings,
} from 'platejs/pagination';
import {
  PaginationSurface,
  usePageLayout,
  useTableRowPageBreak,
} from 'platejs/pagination/react';
import {
  registryWidgetAdapter,
  EditorContent,
  EditorRoot,
  type RenderElementProps,
  type RenderLeafProps,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useSetStateField,
} from 'platejs/react';
import {
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { Label } from '@/components/ui/label';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/utils/cn';

import { BoundedNumberInput } from './bounded-number-input';
import type {
  CustomElementType,
  CustomText,
  CustomTextKey,
  ImageElement,
} from './custom-types.d';
import { toggleMark } from './mark-utils';
import { parseAsBoundedInteger, replaceQueryOptions } from './query-controls';

const createPageSettingsField = (initial: PageSettings) => {
  const field = defineStateField<PageSettings>({
    collab: 'shared',
    history: 'push',
    initial: () => initial,
    key: 'layout.page',
    persist: { ...pageSettingsCodec, version: 1 },
  });

  return {
    pageSettings: field,
    pageSettingsPlugin: definePlugin('pageSettings', {
      stateFields: [field],
    }),
  };
};

type PaginationBlockFormat = Extract<
  CustomElementType,
  'heading-one' | 'heading-three' | 'heading-two' | 'paragraph'
>;

const pagePresetOptions = ['a4', 'letter'] as const;

const PAGE_GAP = 24;
const PAGE_STACK_SAFE_INLINE = 72;
const PAGE_CODE_FONT = 'SFMono-Regular, Menlo, monospace';
const DEFAULT_MEDIA_HEIGHT = 240;
const DEFAULT_TABLE_ROW_HEIGHT = 36;
const DEFAULT_TABLE_ROWS = 40;
const DEFAULT_STRESS_PAGES = 0;
const MAX_MEDIA_HEIGHT = 1200;
const MAX_TABLE_ROW_HEIGHT = 960;
const MAX_TABLE_ROWS = 1000;
const MAX_STRESS_PAGES = 2000;

const paginationControlParsers = {
  debugFrames: parseAsBoolean.withDefault(false),
  longBlockPages: parseAsBoundedInteger(0, 40).withDefault(0),
  margins: parseAsBoundedInteger(48, 240).withDefault(96),
  mediaHeight: parseAsBoundedInteger(120, MAX_MEDIA_HEIGHT).withDefault(
    DEFAULT_MEDIA_HEIGHT
  ),
  paged: parseAsBoolean.withDefault(true),
  preset: parseAsStringLiteral(pagePresetOptions).withDefault('a4'),
  stressPages: parseAsBoundedInteger(0, MAX_STRESS_PAGES).withDefault(
    DEFAULT_STRESS_PAGES
  ),
  tableRowHeight: parseAsBoundedInteger(28, MAX_TABLE_ROW_HEIGHT).withDefault(
    DEFAULT_TABLE_ROW_HEIGHT
  ),
  tableRows: parseAsBoundedInteger(8, MAX_TABLE_ROWS).withDefault(
    DEFAULT_TABLE_ROWS
  ),
};

const paginationControlUrlKeys = {
  debugFrames: 'debug',
  longBlockPages: 'long_block_pages',
  mediaHeight: 'media_height',
  stressPages: 'stress_pages',
  tableRowHeight: 'row_height',
  tableRows: 'rows',
};

type PaginationControls = Values<typeof paginationControlParsers>;
type PaginationControlsUpdate =
  | Partial<PaginationControls>
  | ((state: PaginationControls) => Partial<PaginationControls>);
type SetPaginationControls = (update: PaginationControlsUpdate) => void;

const paginationMarkHotkeys: Array<[string, CustomTextKey]> = [
  ['mod+b', 'bold'],
  ['mod+i', 'italic'],
  ['mod+u', 'underline'],
];
const paginationBlockHotkeys: Array<[string, PaginationBlockFormat]> = [
  ['mod+alt+1', 'heading-one'],
  ['mod+alt+2', 'heading-two'],
  ['mod+alt+3', 'heading-three'],
];
const paginationTextBlockTypes = new Set<PaginationBlockFormat>([
  'heading-one',
  'heading-two',
  'heading-three',
  'paragraph',
]);
const paginationTextBlockTags = {
  'heading-one': 'h1',
  'heading-three': 'h3',
  'heading-two': 'h2',
  paragraph: 'p',
} satisfies Record<PaginationBlockFormat, 'h1' | 'h2' | 'h3' | 'p'>;
const paginationTextBlockStyles = {
  'heading-one': {
    fontSize: 28,
    fontWeight: 700,
    lineHeight: 34,
    marginBottom: 12,
  },
  'heading-three': {
    fontSize: 18,
    fontWeight: 700,
    lineHeight: 26,
    marginBottom: 8,
  },
  'heading-two': {
    fontSize: 22,
    fontWeight: 700,
    lineHeight: 30,
    marginBottom: 10,
  },
  paragraph: {
    fontSize: 16,
    fontWeight: 400,
    lineHeight: 24,
    marginBottom: 12,
  },
} satisfies Record<
  PaginationBlockFormat,
  {
    fontSize: number;
    fontWeight: 400 | 700;
    lineHeight: number;
    marginBottom: number;
  }
>;

const isPaginationBlockFormat = (
  type: CustomElementType
): type is PaginationBlockFormat =>
  paginationTextBlockTypes.has(type as PaginationBlockFormat);

const isPaginationTextBlock = (
  node: Descendant
): node is Descendant & { type: PaginationBlockFormat } =>
  NodeApi.isElement(node) &&
  isPaginationBlockFormat(node.type as CustomElementType);

const getPaginationLeafStyle = (marks: Partial<CustomText>): CSSProperties => ({
  backgroundColor: marks.code ? 'rgba(15, 23, 42, 0.08)' : undefined,
  fontFamily: marks.code ? PAGE_CODE_FONT : undefined,
  fontStyle: marks.italic ? 'italic' : undefined,
  fontWeight: marks.bold ? 700 : undefined,
  textDecorationLine: [
    marks.underline ? 'underline' : null,
    marks.strikethrough ? 'line-through' : null,
  ]
    .filter(Boolean)
    .join(' '),
});

const handlePaginationKeyDown = (
  editor: ReturnType<typeof useEditor>,
  event: KeyboardEvent<HTMLDivElement>
) => {
  for (const [hotkey, format] of paginationBlockHotkeys) {
    if (!isHotkey(hotkey, event)) continue;
    event.preventDefault();
    const active = editor.read((state) =>
      state.nodes.some({
        match: (node) => isPaginationTextBlock(node) && node.type === format,
      })
    );
    editor.update.nodes.set(
      { type: active ? 'paragraph' : format },
      { match: isPaginationTextBlock }
    );
    return true;
  }
  for (const [hotkey, mark] of paginationMarkHotkeys) {
    if (!isHotkey(hotkey, event)) continue;
    event.preventDefault();
    toggleMark(editor, mark);
    return true;
  }

  return undefined;
};

const PaginationControlsToolbar = ({
  controls,
  setControls,
}: {
  controls: PaginationControls;
  setControls: SetPaginationControls;
}) => (
  <div className="editor-pagination-toolbar">
    <div className="editor-pagination-toolbar-group">
      <span className="editor-pagination-switch-group">
        Paged
        <Switch
          aria-label="Paged"
          checked={controls.paged}
          onCheckedChange={(checked) =>
            setControls({ paged: Boolean(checked) })
          }
          onMouseDown={(event) => event.preventDefault()}
        />
      </span>
      <Separator className="h-6" orientation="vertical" />
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-preset">Preset</Label>
        <NativeSelect
          className="w-24"
          id="pagination-preset"
          onChange={(event) =>
            setControls({
              preset: event.currentTarget.value as PaginationControls['preset'],
            })
          }
          value={controls.preset}
        >
          <NativeSelectOption value="a4">A4</NativeSelectOption>
          <NativeSelectOption value="letter">Letter</NativeSelectOption>
        </NativeSelect>
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-margins">Margins</Label>
        <BoundedNumberInput
          className="w-20"
          id="pagination-margins"
          max={240}
          min={48}
          onValueChange={(margins) => {
            setControls({ margins });
          }}
          step={12}
          value={controls.margins}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-rows">Rows</Label>
        <BoundedNumberInput
          className="w-24"
          id="pagination-rows"
          max={MAX_TABLE_ROWS}
          min={8}
          onValueChange={(tableRows) => {
            setControls({ tableRows });
          }}
          value={controls.tableRows}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-row-height">Row px</Label>
        <BoundedNumberInput
          className="w-20"
          id="pagination-row-height"
          max={MAX_TABLE_ROW_HEIGHT}
          min={28}
          onValueChange={(tableRowHeight) => {
            setControls({ tableRowHeight });
          }}
          step={4}
          value={controls.tableRowHeight}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-media-height">Media px</Label>
        <BoundedNumberInput
          className="w-24"
          id="pagination-media-height"
          max={MAX_MEDIA_HEIGHT}
          min={120}
          onValueChange={(mediaHeight) => {
            setControls({ mediaHeight });
          }}
          step={40}
          value={controls.mediaHeight}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-rich-stress">Stress pages</Label>
        <BoundedNumberInput
          className="w-24"
          id="pagination-rich-stress"
          max={MAX_STRESS_PAGES}
          min={0}
          onValueChange={(stressPages) => {
            setControls({ stressPages });
          }}
          step={10}
          value={controls.stressPages}
        />
      </span>
    </div>
    <div className="editor-pagination-toolbar-group">
      <Separator className="h-6" orientation="vertical" />
      <span className="editor-pagination-switch-group">
        Debug
        <Switch
          aria-label="Debug"
          checked={controls.debugFrames}
          onCheckedChange={(checked) =>
            setControls({ debugFrames: Boolean(checked) })
          }
        />
      </span>
    </div>
  </div>
);

const richImageSvg =
  'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 640 240%22%3E%3Crect width=%22640%22 height=%22240%22 fill=%22%23f8fafc%22/%3E%3Cpath d=%22M0 190 150 94l90 62 116-86 284 120v50H0z%22 fill=%22%23bfdbfe%22/%3E%3Ccircle cx=%22518%22 cy=%2262%22 r=%2238%22 fill=%22%23f59e0b%22/%3E%3Ctext x=%2232%22 y=%2250%22 font-family=%22Arial%22 font-size=%2228%22 fill=%22%23111827%22%3EMarkdown asset%3C/text%3E%3C/svg%3E';

const fixtureParagraphs = [
  'Native DOM pagination document. This paragraph is intentionally long so browser word wrapping and selection ownership remain visible inside page frames.',
  'Second paragraph for wrapping and flow. Blocks flow across pages while the editor keeps one canonical document and one editable DOM owner.',
  'Third paragraph adds content pressure. Every visible line remains selectable, editable, and tied to its native browser range.',
];

const createPaginationTableRows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    children: [
      {
        children: [{ text: index === 0 ? 'Markdown' : `Row ${index + 1}` }],
        type: 'table-cell',
      },
      {
        children: [{ text: index === 0 ? 'Plite node' : `Cell ${index + 1}` }],
        type: 'table-cell',
      },
      {
        children: [{ text: index === 0 ? 'Paged' : `Block ${index + 1}` }],
        type: 'table-cell',
      },
    ],
    type: 'table-row',
  }));

const stressFixture = 'pagination-stress';
const createStressSection = (index: number): Value =>
  Array.from({ length: 6 }, (_, paragraphIndex) => ({
    children: [
      {
        text: `Stress section ${index + 1}.${paragraphIndex + 1}. ${
          fixtureParagraphs[(index + paragraphIndex) % fixtureParagraphs.length]
        } ${fixtureParagraphs[(index + paragraphIndex + 1) % fixtureParagraphs.length]}`,
      },
    ],
    paginationFixture: stressFixture,
    type: 'paragraph',
  }));

const createInitialValue = ({
  longBlockPages,
  stressPages,
  tableRows,
}: {
  longBlockPages: number;
  stressPages: number;
  tableRows: number;
}): Value => [
  ...Array.from({ length: 7 }, (_, section) =>
    fixtureParagraphs.map((text, index) => ({
      children: [
        {
          text: `${text} Section ${section + 1}.${
            section === 0 && index === 1
              ? ` ${text}`.repeat(longBlockPages * 20)
              : ''
          }`,
        },
      ],
      type: 'paragraph',
    }))
  ).flat(),
  {
    children: [{ text: 'Rich Markdown pagination proof' }],
    type: 'heading-one',
  },
  {
    children: [
      { text: 'This mixed block carries ' },
      { bold: true, text: 'strong' },
      { text: ', ' },
      { italic: true, text: 'emphasis' },
      { text: ', inline ' },
      { code: true, text: 'code' },
      { text: ', and strikethrough text.' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'A blockquote remains native editable content.' }],
    type: 'block-quote',
  },
  {
    checked: true,
    children: [{ text: 'Task list item rendered as rich text.' }],
    type: 'check-list-item',
  },
  {
    children: [
      {
        text: 'const page = layout.pages[0]\nexpect(page.content.width).toBeGreaterThan(0)',
      },
    ],
    language: 'ts',
    type: 'code-block',
  },
  { children: createPaginationTableRows(tableRows), type: 'table' },
  { children: [{ text: '' }], type: 'image', url: richImageSvg },
  { children: [{ text: '' }], type: 'thematic-break' },
  {
    children: [{ text: 'Final paragraph after structured content.' }],
    type: 'paragraph',
  },
  ...Array.from({ length: stressPages }, (_, index) =>
    createStressSection(index)
  ).flat(),
];

const isImageElement = (element: Descendant): element is ImageElement =>
  NodeApi.isElement(element) &&
  element.type === 'image' &&
  typeof element.url === 'string';

const PaginationTableRow = ({
  attributes,
  children,
  element,
  outline,
  rowHeight,
}: {
  attributes: RenderElementProps['attributes'];
  children: RenderElementProps['children'];
  element: RenderElementProps['element'];
  outline: string | undefined;
  rowHeight: number;
}) => {
  const editor = useEditor();
  const path = editor.read((state) => state.nodes.path(element));
  const pageBreakHeight = useTableRowPageBreak(element);

  return (
    <>
      {pageBreakHeight > 0 && (
        <tr
          aria-hidden="true"
          contentEditable={false}
          data-editor-page-gap-row="true"
          data-editor-root-chrome-ignore="true"
        >
          <td
            aria-hidden="true"
            colSpan={3}
            style={{ border: 0, height: pageBreakHeight, padding: 0 }}
          />
        </tr>
      )}
      <tr
        {...attributes}
        data-editor-page-break-start={pageBreakHeight > 0 ? 'true' : undefined}
        data-pagination-row-index={path ? String(path.at(-1)) : undefined}
        data-testid="pagination-rich-table-row"
        style={{ height: rowHeight, outline }}
      >
        {children}
      </tr>
    </>
  );
};

const getPaginationElementDomSpec = (
  element: Descendant,
  debugFrames: boolean
) => {
  if (!NodeApi.isElement(element)) return null;
  const elementType = element.type as CustomElementType;
  if (
    elementType === 'table' ||
    elementType === 'table-row' ||
    elementType === 'table-cell' ||
    elementType === 'thematic-break' ||
    elementType === 'block-quote' ||
    isImageElement(element)
  ) {
    return null;
  }
  const outline = debugFrames
    ? '1px dotted rgba(239, 68, 68, 0.55)'
    : undefined;
  if (isPaginationBlockFormat(elementType)) {
    const textStyle = paginationTextBlockStyles[elementType];

    return {
      style: {
        fontSize: `${textStyle.fontSize}px`,
        fontWeight: textStyle.fontWeight,
        lineHeight: `${textStyle.lineHeight}px`,
        margin: `0 0 ${textStyle.marginBottom}px`,
        ...(outline ? { outline } : {}),
      },
      tag: paginationTextBlockTags[elementType],
    };
  }
  if (elementType === 'code-block') {
    return {
      attrs: { 'data-testid': 'pagination-rich-code-block' },
      style: {
        background: 'rgba(15, 23, 42, 0.04)',
        margin: '0 0 12px',
        padding: '8px 12px',
        ...(outline ? { outline } : {}),
      },
      tag: 'div',
    };
  }

  return {
    style: {
      margin: '0 0 12px',
      ...(outline ? { outline } : {}),
    },
    tag: 'div',
  };
};

const createPaginationRenderElement = (
  debugFrames: boolean,
  mediaHeight: number,
  tableRowHeight: number
) => {
  const render = (props: RenderElementProps) => (
    <PaginationElement
      {...props}
      debugFrames={debugFrames}
      mediaHeight={mediaHeight}
      tableRowHeight={tableRowHeight}
    />
  );
  render.domSpec = ({ element }: { element: Descendant }) =>
    getPaginationElementDomSpec(element, debugFrames);
  return render;
};

const PaginationElement = ({
  debugFrames,
  mediaHeight,
  tableRowHeight,
  ...props
}: RenderElementProps & {
  debugFrames: boolean;
  mediaHeight: number;
  tableRowHeight: number;
}) => {
  const { attributes, children, element } = props;
  const elementType = element.type as CustomElementType;
  const outline = debugFrames
    ? '1px dotted rgba(239, 68, 68, 0.55)'
    : undefined;

  if (elementType === 'table-row') {
    return (
      <PaginationTableRow
        attributes={attributes}
        element={element}
        outline={outline}
        rowHeight={tableRowHeight}
      >
        {children}
      </PaginationTableRow>
    );
  }
  if (elementType === 'table-cell') {
    return (
      <td
        {...attributes}
        data-testid="pagination-rich-table-cell"
        style={{
          border: '1px solid #cbd5e1',
          fontSize: 13,
          lineHeight: '18px',
          padding: '5px 8px',
          verticalAlign: 'middle',
        }}
      >
        {children}
      </td>
    );
  }
  if (elementType === 'table') {
    return (
      <table
        {...attributes}
        data-testid="pagination-rich-table"
        style={{
          borderCollapse: 'collapse',
          marginBottom: 16,
          outline,
          tableLayout: 'fixed',
          width: '100%',
        }}
      >
        <tbody>{children}</tbody>
      </table>
    );
  }
  if (isImageElement(element)) {
    return (
      <div
        {...attributes}
        data-testid="pagination-rich-image"
        style={{
          height: mediaHeight,
          marginBottom: 16,
          outline,
          overflow: 'hidden',
        }}
      >
        {/* oxlint-disable-next-line nextjs/no-img-element -- The document node owns exact pagination dimensions. */}
        <img
          alt=""
          src={element.url}
          style={{
            display: 'block',
            height: '100%',
            objectFit: 'cover',
            width: '100%',
          }}
        />
        {children}
      </div>
    );
  }
  if (elementType === 'thematic-break') {
    return (
      <div
        {...attributes}
        data-testid="pagination-rich-thematic-break"
        style={{ marginBottom: 16, outline }}
      >
        <hr
          style={{
            border: 0,
            borderTop: '2px solid #cbd5e1',
            margin: '11px 0 0',
          }}
        />
        {children}
      </div>
    );
  }
  if (isPaginationBlockFormat(elementType)) {
    const TextBlock = paginationTextBlockTags[elementType];
    const textStyle = paginationTextBlockStyles[elementType];

    return (
      <TextBlock
        {...attributes}
        style={{
          fontSize: textStyle.fontSize,
          fontWeight: textStyle.fontWeight,
          lineHeight: `${textStyle.lineHeight}px`,
          margin: `0 0 ${textStyle.marginBottom}px`,
          outline,
        }}
      >
        {children}
      </TextBlock>
    );
  }

  return (
    <div
      {...attributes}
      data-testid={
        elementType === 'code-block' ? 'pagination-rich-code-block' : undefined
      }
      style={{
        background:
          elementType === 'code-block'
            ? 'rgba(15, 23, 42, 0.04)'
            : elementType === 'block-quote'
              ? 'rgba(37, 99, 235, 0.04)'
              : undefined,
        borderLeft:
          elementType === 'block-quote'
            ? '3px solid rgba(37, 99, 235, 0.35)'
            : undefined,
        margin: '0 0 12px',
        outline,
        padding: elementType === 'code-block' ? '8px 12px' : undefined,
        paddingLeft: elementType === 'block-quote' ? 12 : undefined,
      }}
    >
      {elementType === 'block-quote' ? (
        <div style={{ position: 'relative' }}>{children}</div>
      ) : (
        children
      )}
    </div>
  );
};

const renderPaginationLeaf = ({
  attributes,
  children,
  leaf,
}: RenderLeafProps) => (
  <span {...attributes} style={getPaginationLeafStyle(leaf)}>
    {children}
  </span>
);

type ElementSize = { height: number; width: number };

const useLayoutSize = <T extends HTMLElement>(): [
  RefObject<T | null>,
  ElementSize,
] => {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState<ElementSize>({ height: 0, width: 0 });

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const update = () =>
      setSize({ height: element.offsetHeight, width: element.offsetWidth });
    const observer = new ResizeObserver(update);

    update();
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, size];
};

const usePaginationLayoutProbe = (layout: PageLayoutSnapshot | null) => {
  useEffect(() => {
    (globalThis as Record<string, unknown>).__PLITE_PAGINATION_LAYOUT__ =
      layout;
  }, [layout]);
};

const PaginationSurfaceView = ({
  controls,
  pageSettings,
  setControls,
}: {
  controls: PaginationControls;
  pageSettings: EditorStateField<PageSettings>;
  setControls: SetPaginationControls;
}) => {
  const editor = useEditor();
  const setSettings = useSetStateField(pageSettings);
  const [viewportRef, viewportSize] = useLayoutSize<HTMLDivElement>();
  const [editableRef, editableSize] = useLayoutSize<HTMLDivElement>();
  const layout = usePageLayout(editableRef);
  const blockCount = useEditorSelector(
    (current) => current.read.children().length
  );
  const tableRowsEffectMounted = useRef(false);
  const stressPagesEffectMounted = useRef(false);

  useEffect(() => {
    setSettings((previous) =>
      previous.margins === controls.margins &&
      previous.preset === controls.preset
        ? previous
        : { margins: controls.margins, preset: controls.preset }
    );
  }, [controls.margins, controls.preset, setSettings]);

  useEffect(() => {
    if (!tableRowsEffectMounted.current) {
      tableRowsEffectMounted.current = true;
      return;
    }
    editor.update((tx) => {
      const tableIndex = tx
        .children()
        .findIndex((node) => NodeApi.isElement(node) && node.type === 'table');
      const table = tx.children()[tableIndex];

      if (tableIndex === -1 || !NodeApi.isElement(table)) return;
      tx.selection.set(null);
      for (
        let index = table.children.length - 1;
        index >= controls.tableRows;
        index--
      ) {
        tx.nodes.remove({ at: [tableIndex, index] });
      }
      if (table.children.length < controls.tableRows) {
        tx.nodes.insert(
          createPaginationTableRows(controls.tableRows).slice(
            table.children.length
          ),
          { at: [tableIndex, table.children.length] }
        );
      }
    });
  }, [controls.tableRows, editor]);

  useEffect(() => {
    if (!stressPagesEffectMounted.current) {
      stressPagesEffectMounted.current = true;
      return;
    }
    editor.update((tx) => {
      const children = tx.children();
      const stressIndexes = children.flatMap((node, index) =>
        NodeApi.isElement(node) && node.paginationFixture === stressFixture
          ? [index]
          : []
      );
      const insertAt = children.length - stressIndexes.length;

      for (let index = stressIndexes.length - 1; index >= 0; index--) {
        tx.nodes.remove({ at: [stressIndexes[index]] });
      }
      const blocks = Array.from({ length: controls.stressPages }, (_, index) =>
        createStressSection(index)
      ).flat();
      if (blocks.length > 0) tx.nodes.insert(blocks, { at: [insertAt] });
    });
  }, [controls.stressPages, editor]);

  const renderElement = useMemo(
    () =>
      createPaginationRenderElement(
        controls.debugFrames,
        controls.mediaHeight,
        controls.tableRowHeight
      ),
    [controls.debugFrames, controls.mediaHeight, controls.tableRowHeight]
  );

  usePaginationLayoutProbe(layout);
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) =>
      handlePaginationKeyDown(editor, event),
    [editor]
  );
  const canvasWidth = editableSize.width || layout?.pages[0]?.width || 0;
  const canvasHeight =
    editableSize.height ||
    (layout?.pages.reduce((height, page) => height + page.height, 0) ?? 0);
  const availableWidth = Math.max(
    0,
    viewportSize.width - PAGE_STACK_SAFE_INLINE * 2
  );
  const pageScale =
    controls.paged && canvasWidth > 0 && availableWidth > 0
      ? Math.min(1, availableWidth / canvasWidth)
      : 1;

  return (
    <div className="editor-pagination-shell">
      <PaginationControlsToolbar
        controls={controls}
        setControls={setControls}
      />
      <div className="editor-pagination-title-row">
        <div className="editor-pagination-title">Untitled document</div>
        <div className="editor-pagination-meta">
          mode {controls.paged ? 'paged' : 'pageless'} | pages{' '}
          {layout?.pages.length ?? 0} | rows {controls.tableRows} x{' '}
          {controls.tableRowHeight}px | stress pages {controls.stressPages} |
          blocks {blockCount}
        </div>
      </div>
      <div
        className="editor-pagination-viewport"
        data-pagination-layout-version={layout?.pageCount ?? 0}
        data-testid="pagination-viewport"
        ref={viewportRef}
      >
        <div className="editor-pagination-viewport-inner">
          <div
            style={
              controls.paged
                ? {
                    height: canvasHeight * pageScale,
                    width: canvasWidth * pageScale,
                  }
                : { maxWidth: 794, width: '100%' }
            }
          >
            <div
              className="editor-pagination-scaled-surface"
              style={
                controls.paged
                  ? { transform: `scale(${pageScale})`, width: canvasWidth }
                  : undefined
              }
            >
              <PaginationSurface
                editableRef={editableRef}
                enabled={controls.paged}
                page={pageSettings}
                pageGap={PAGE_GAP}
                renderPage={({ page: currentPage }) => (
                  <div
                    className={cn(
                      'editor-pagination-page h-full w-full',
                      controls.debugFrames && 'editor-pagination-page-debug'
                    )}
                  >
                    {controls.debugFrames && (
                      <>
                        <div
                          className="editor-pagination-content-frame"
                          data-testid="pagination-content-frame"
                          style={{
                            height: currentPage.contentRect.height,
                            left: currentPage.contentRect.left,
                            top: currentPage.contentRect.top,
                            width: currentPage.contentRect.width,
                          }}
                        />
                        <div className="editor-pagination-page-label">
                          page {currentPage.index + 1} | {currentPage.width}x
                          {currentPage.height}px
                        </div>
                      </>
                    )}
                  </div>
                )}
              >
                <EditorContent
                  className="editor-pagination-editor"
                  onKeyDown={onKeyDown}
                  ref={editableRef}
                  stages={[
                    registryWidgetAdapter({
                      renderElement,
                      renderLeaf: renderPaginationLeaf,
                    }),
                  ]}
                  spellCheck
                />
              </PaginationSurface>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const PaginationEditor = ({
  controls,
  setControls,
}: {
  controls: PaginationControls;
  setControls: SetPaginationControls;
}) => {
  const [{ pageSettings, pageSettingsPlugin }] = useState(() =>
    createPageSettingsField({
      margins: controls.margins,
      preset: controls.preset,
    })
  );
  const editor = useCreateEditor({
    initialValue: {
      children: createInitialValue({
        longBlockPages: controls.longBlockPages,
        stressPages: controls.stressPages,
        tableRows: controls.tableRows,
      }),
    },
    plugins: [history(), pageSettingsPlugin],
  });

  return (
    <EditorRoot editor={editor}>
      <PaginationSurfaceView
        controls={controls}
        pageSettings={pageSettings}
        setControls={setControls}
      />
    </EditorRoot>
  );
};

const PaginationExample = () => {
  const [queryControls, setQueryControls] = useQueryStates(
    paginationControlParsers,
    {
      ...replaceQueryOptions,
      urlKeys: paginationControlUrlKeys,
    }
  );
  const [controls, setLocalControls] = useState(queryControls);
  const controlsRef = useRef(controls);
  const setControls = useCallback<SetPaginationControls>(
    (update) => {
      const patch =
        typeof update === 'function' ? update(controlsRef.current) : update;
      const next = { ...controlsRef.current, ...patch };

      controlsRef.current = next;
      setLocalControls(next);
      void setQueryControls(next);
    },
    [setQueryControls]
  );

  return <PaginationEditor controls={controls} setControls={setControls} />;
};

export default PaginationExample;
