import { parseAsBoolean, useQueryStates } from 'nuqs';
import {
  HtmlPlugin,
  InsertBreak,
  definePlugin,
  definePluginCompartment,
  override,
  schema,
  type ElementNode,
  isElementNode,
  nodeText,
  pathNext,
  rangeIsCollapsed,
  childrenGet,
  nodesGet,
  nodesInsert,
  pointsStart,
  selectionSet,
  textInsert,
  writeClipboardSelection,
  nodesAbove,
  nodesParent,
  selectionGet,
  schemaContribution,
  reconfigurePlugins,
} from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  type RenderElementProps,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';

import { replaceQueryOptions } from './query-controls';

const hiddenBodyPath = [2, 1, 0];

type HiddenBoundaryState = {
  deepHidden: boolean;
  footerHidden: boolean;
  headerHidden: boolean;
  innerHidden: boolean;
  outerHidden: boolean;
};

const hiddenBoundaryQueryParsers = {
  deepHidden: parseAsBoolean.withDefault(true),
  footerHidden: parseAsBoolean.withDefault(true),
  headerHidden: parseAsBoolean.withDefault(true),
  innerHidden: parseAsBoolean.withDefault(true),
  outerHidden: parseAsBoolean.withDefault(true),
};

const hiddenBoundaryUrlKeys = {
  deepHidden: 'deep_hidden',
  footerHidden: 'footer_hidden',
  headerHidden: 'header_hidden',
  innerHidden: 'inner_hidden',
  outerHidden: 'outer_hidden',
};

const sectionBodyHidden: Partial<Record<string, keyof HiddenBoundaryState>> = {
  'deep-section': 'deepHidden',
  'nested-section': 'innerHidden',
  section: 'outerHidden',
};

const isolateHiddenContent = definePlugin({
  key: 'domCoverageIsolating',
  build() {
    return [
      schemaContribution(
        {
          elements: {
            'deep-section': {
              content: schema.content.openBlocks(),
              isolating: true,
            },
            footer: schema.element.textBlock({ isolating: true }),
            header: schema.element.textBlock({ isolating: true }),
            'nested-section': {
              content: schema.content.openBlocks(),
              isolating: true,
            },
            section: { content: schema.content.openBlocks(), isolating: true },
          },
        },
        'domCoverageIsolating'
      ),
    ];
  },
});

const hiddenSectionEnterSlot = definePluginCompartment(
  'domCoverageHiddenEnter'
);

const exitHiddenSectionOnEnter = (hidden: HiddenBoundaryState) =>
  definePlugin({
    key: 'domCoverageHiddenEnter',
    build: () => [
      override(InsertBreak, ({ next, tx }) => {
        const selection = selectionGet(tx);

        if (!selection || !rangeIsCollapsed(selection)) return next();

        const summary = nodesAbove(tx, {
          match: (node) => isElementNode(node) && node.type === 'summary',
        });
        const section = summary && nodesParent(tx, summary[1]);
        const hiddenKey =
          section && isElementNode(section[0])
            ? sectionBodyHidden[section[0].type]
            : undefined;

        if (!section || !hiddenKey || !hidden[hiddenKey]) return next();

        const nextPath = pathNext(section[1]);
        const point = nodesGet(tx, nextPath)
          ? pointsStart(tx, nextPath)
          : undefined;

        if (point) {
          selectionSet(tx, point);
          return true;
        }

        nodesInsert(
          tx,
          { children: [{ text: '' }], type: 'paragraph' },
          { at: nextPath, select: true }
        );
        return true;
      }),
    ],
  });

const DomCoverageBoundariesExample = () => {
  const [
    { deepHidden, footerHidden, headerHidden, innerHidden, outerHidden },
    setHiddenBoundaryControls,
  ] = useQueryStates(hiddenBoundaryQueryParsers, {
    ...replaceQueryOptions,
    urlKeys: hiddenBoundaryUrlKeys,
  });
  const [copyPreview, setCopyPreview] = useState('');
  const [traceTick, setTraceTick] = useState(0);
  const hiddenBoundaries = useMemo(
    () => ({
      deepHidden,
      footerHidden,
      headerHidden,
      innerHidden,
      outerHidden,
    }),
    [deepHidden, footerHidden, headerHidden, innerHidden, outerHidden]
  );
  const editor = useCreateEditor({
    plugins: [
      HtmlPlugin,
      history(),
      isolateHiddenContent,
      hiddenSectionEnterSlot.of(exitHiddenSectionOnEnter(hiddenBoundaries)),
    ],
    initialValue: [
      {
        type: 'header',
        children: [{ text: 'Hidden header text' }],
      },
      {
        type: 'paragraph',
        children: [
          { text: 'Visible introduction before the collapsed section.' },
        ],
      },
      {
        type: 'section',
        children: [
          {
            type: 'summary',
            children: [{ text: 'Section summary stays mounted.' }],
          },
          {
            type: 'paragraph',
            children: [{ text: 'Hidden alpha' }],
          },
          {
            type: 'nested-section',
            children: [
              {
                type: 'summary',
                children: [{ text: 'Nested summary stays mounted.' }],
              },
              {
                type: 'paragraph',
                children: [{ text: 'Nested hidden body' }],
              },
              {
                type: 'deep-section',
                children: [
                  {
                    type: 'summary',
                    children: [{ text: 'Deep summary stays mounted.' }],
                  },
                  {
                    type: 'paragraph',
                    children: [{ text: 'Deep hidden body' }],
                  },
                ],
              },
            ],
          },
          {
            type: 'bulleted-list',
            children: [
              {
                type: 'list-item',
                children: [{ text: 'Hidden list item' }],
              },
            ],
          },
        ],
      },
      {
        type: 'paragraph',
        children: [{ text: 'Visible paragraph after the collapsed section.' }],
      },
      {
        type: 'footer',
        children: [{ text: 'Hidden footer text' }],
      },
    ] as ElementNode[],
  });

  useEffect(() => {
    reconfigurePlugins(
      editor,
      hiddenSectionEnterSlot,
      exitHiddenSectionOnEnter(hiddenBoundaries)
    );
  }, [editor, hiddenBoundaries]);

  const toggleHiddenBoundary = useCallback(
    (key: keyof HiddenBoundaryState) => {
      void setHiddenBoundaryControls({ [key]: !hiddenBoundaries[key] });
    },
    [hiddenBoundaries, setHiddenBoundaryControls]
  );

  const refreshTrace = useCallback(() => {
    setTimeout(() => {
      setTraceTick((tick) => tick + 1);
    }, 0);
  }, []);

  const updateHiddenBody = useCallback(() => {
    editor.update((tx) => {
      const node = nodesGet(tx, hiddenBodyPath)?.[0];

      if (!node) return;

      const text =
        typeof (node as { text?: unknown }).text === 'string'
          ? (node as { text: string }).text
          : '';

      textInsert(tx, ` update-${Date.now().toString().slice(-4)}`, {
        at: { offset: text.length, path: [...hiddenBodyPath] },
      });
    });
    refreshTrace();
  }, [editor, refreshTrace]);

  const selectHiddenBody = useCallback(() => {
    editor.update((tx) => {
      const node = nodesGet(tx, hiddenBodyPath)?.[0];

      if (!node) return;

      const text =
        typeof (node as { text?: unknown }).text === 'string'
          ? (node as { text: string }).text
          : '';

      selectionSet(tx, {
        anchor: { offset: 0, path: [...hiddenBodyPath] },
        focus: { offset: text.length, path: [...hiddenBodyPath] },
      });
    });
    refreshTrace();
  }, [editor, refreshTrace]);

  const selectAll = useCallback(() => {
    editor.update((tx) => {
      selectionSet(tx, {
        anchor: { offset: 0, path: [0, 0] },
        focus: {
          offset: nodeText(childrenGet(editor)[4]).length,
          path: [4, 0],
        },
      });
    });
    refreshTrace();
  }, [editor, refreshTrace]);

  const copySelection = useCallback(() => {
    const data = new DataTransfer();

    writeClipboardSelection(editor, data);
    setCopyPreview(
      [
        `text/plain: ${data.getData('text/plain')}`,
        `text/html: ${data.getData('text/html')}`,
        `fragment: ${
          data.getData('application/x-editor-fragment') ? 'present' : 'missing'
        }`,
      ].join('\n\n')
    );
  }, [editor]);

  return (
    <div className="editor-dom-coverage-page">
      <div className="editor-dom-coverage-toolbar">
        <Button
          onClick={() => {
            toggleHiddenBoundary('headerHidden');
          }}
          type="button"
          variant="outline"
        >
          Header
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('outerHidden');
          }}
          type="button"
          variant="outline"
        >
          Outer
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('innerHidden');
          }}
          type="button"
          variant="outline"
        >
          Nested
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('deepHidden');
          }}
          type="button"
          variant="outline"
        >
          Deep
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('footerHidden');
          }}
          type="button"
          variant="outline"
        >
          Footer
        </Button>
        <Button onClick={updateHiddenBody} type="button" variant="outline">
          Update hidden body
        </Button>
        <Button onClick={selectHiddenBody} type="button" variant="outline">
          Select hidden body
        </Button>
        <Button onClick={selectAll} type="button" variant="outline">
          Select all
        </Button>
        <Button onClick={copySelection} type="button" variant="outline">
          Copy
        </Button>
      </div>

      <div className="editor-dom-coverage-editor-wrap">
        <EditorRoot editor={editor}>
          <CoverageContext.Provider value={hiddenBoundaries}>
            <EditorContent
              autoFocus
              className="editor-dom-coverage-editor"
              placeholder="Try toggles, selection, and copy"
              domSpec={{
                element: ({ type }) =>
                  type === 'paragraph' || type === 'summary'
                    ? { tag: 'div', className: 'relative' }
                    : null,
              }}
              stages={[
                registryWidgetAdapter({
                  components: {
                    'deep-section': SectionBoundary,
                    footer: EdgeBoundary,
                    header: EdgeBoundary,
                    'nested-section': SectionBoundary,
                    section: SectionBoundary,
                  },
                }),
              ]}
              spellCheck
            />
          </CoverageContext.Provider>
        </EditorRoot>
      </div>

      <pre className="editor-dom-coverage-debug">
        {JSON.stringify({ hiddenBoundaries }, null, 2)}
        {traceTick ? `\ntraceTick: ${traceTick}` : ''}
      </pre>

      <pre className="editor-dom-coverage-copy">
        {copyPreview || 'copy payload appears here'}
      </pre>
    </div>
  );
};

const CoverageContext = React.createContext<HiddenBoundaryState>({
  deepHidden: true,
  footerHidden: true,
  headerHidden: true,
  innerHidden: true,
  outerHidden: true,
});

const EdgeBoundary = ({ element, slots }: RenderElementProps) => {
  const { headerHidden, footerHidden } = React.useContext(CoverageContext);
  const header = element.type === 'header';
  return (
    <slots.contentBoundary
      boundaryId={header ? 'hidden-header' : 'hidden-footer'}
      mounted={header ? !headerHidden : !footerHidden}
      renderPlaceholder={() => (
        <CoveragePlaceholder
          label={
            header ? 'Hidden header placeholder' : 'Hidden footer placeholder'
          }
        >
          {header ? 'Header hidden' : 'Footer hidden'}
        </CoveragePlaceholder>
      )}
      scope={{ type: 'self' }}
    />
  );
};

const SectionBoundary = ({
  attributes,
  children,
  element,
  slots,
}: RenderElementProps) => {
  const hidden = React.useContext(CoverageContext);
  const childNodes = React.Children.toArray(children);
  const name =
    element.type === 'section'
      ? 'Outer'
      : element.type === 'nested-section'
        ? 'Nested'
        : 'Deep';
  const id = name.toLowerCase();
  const key = sectionBodyHidden[element.type];

  return (
    <div {...attributes} style={{ position: 'relative' }}>
      <div className="editor-dom-coverage-summary" contentEditable={false}>
        {name} section
      </div>
      {childNodes[0]}
      <slots.contentBoundary
        boundaryId={`${id}-section-body`}
        mounted={!key || !hidden[key]}
        renderPlaceholder={() => (
          <CoveragePlaceholder label={`Collapsed ${id} section body`}>
            {name} body collapsed
          </CoveragePlaceholder>
        )}
        scope={{ from: 1, to: childNodes.length - 1, type: 'children' }}
      />
    </div>
  );
};

const CoveragePlaceholder = ({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) => (
  <span
    aria-label={label}
    className="editor-dom-coverage-placeholder"
    role="note"
  >
    {children}
  </span>
);

export default DomCoverageBoundariesExample;
