import {
  type AnyPlugin,
  type CompiledSchema,
  createEditor as _createCoreEditor,
  createKit as _createCoreKit,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  type Selection as CoreSelection,
  setEditorReadOnly,
  type TextNode,
} from '../../core';

export {
  getEditorReadOnlyState,
  getEditorViewingState,
  setEditorReadOnly,
  subscribeEditorViewState,
} from '../../core';
export {
  BlockquotePlugin,
  BlockquotePlugin as BaseBlockquotePlugin,
  BoldPlugin,
  BoldPlugin as BaseBoldPlugin,
  CodeBlockPlugin,
  CodeBlockPlugin as BaseCodeBlockPlugin,
  CodePlugin,
  CodePlugin as BaseCodePlugin,
  HeadingPlugin,
  HeadingPlugin as BaseHeadingPlugin,
  HighlightPlugin,
  HighlightPlugin as BaseHighlightPlugin,
  HorizontalRulePlugin,
  HorizontalRulePlugin as BaseHorizontalRulePlugin,
  ItalicPlugin,
  ItalicPlugin as BaseItalicPlugin,
  type LinkElement,
  LinkPlugin,
  LinkPlugin as BaseLinkPlugin,
  ParagraphPlugin,
  ParagraphPlugin as BaseParagraphPlugin,
  StrikethroughPlugin,
  StrikethroughPlugin as BaseStrikethroughPlugin,
  UnderlinePlugin,
  UnderlinePlugin as BaseUnderlinePlugin,
} from '../../features/basic';
export { HistoryPlugin } from '../../history';

export type ListType = 'decimal' | 'disc' | 'todo' | (string & {});
export type ParagraphBorderStyle =
  | 'dashed'
  | 'dotted'
  | 'double'
  | 'none'
  | 'solid';
export interface ParagraphBorderSide {
  readonly color?: string;
  readonly style?: ParagraphBorderStyle;
  readonly width?: number;
}
export type ParagraphBorderSideValue = ParagraphBorderSide | boolean;
export interface ParagraphBorder extends ParagraphBorderSide {
  readonly between?: ParagraphBorderSideValue;
  readonly bottom?: ParagraphBorderSideValue;
  readonly left?: ParagraphBorderSideValue;
  readonly padding?: number;
  readonly right?: ParagraphBorderSideValue;
  readonly top?: ParagraphBorderSideValue;
  readonly [key: string]: unknown;
}
export interface BookmarkEntry {
  readonly href: string;
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
  readonly slug: string;
  readonly text: string;
}
export interface CodeHighlightLowlight {
  readonly highlight: (
    lang: string,
    code: string
  ) => { readonly children: readonly any[] };
  readonly registered: (lang: string) => boolean;
}
export interface CodeHighlightPluginState {
  readonly defaultLanguage?: string | null;
  readonly lowlight: CodeHighlightLowlight | null;
}

const DEFAULT_PARAGRAPH = () => [
  { children: [{ text: '' }], type: 'paragraph' },
];

const normalizeInitialDocValue = (
  raw: unknown
): DocumentValue | readonly Descendant[] | undefined =>
  raw &&
  typeof raw === 'object' &&
  !Array.isArray(raw) &&
  'document' in raw &&
  (raw as { document?: unknown }).document
    ? (raw as { document: DocumentValue }).document
    : (raw as DocumentValue | readonly Descendant[] | undefined);

export function createEditor(
  kitOrOptions: any = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor {
  const isKit =
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions;
  const o = (isKit ? opts : kitOrOptions) as
    | {
        readonly id?: string;
        readonly initialSelection?: CoreSelection | null;
        readonly initialValue?:
          | DocumentValue
          | readonly Descendant[]
          | { readonly document: DocumentValue }
          | ((ctx: {
              readonly editor: Editor;
              readonly schema: CompiledSchema;
            }) => unknown);
        readonly plugins?: readonly AnyPlugin[];
        readonly readOnly?: boolean;
        readonly selection?: CoreSelection | null;
        readonly userId?: string;
        readonly value?: DocumentValue | readonly Descendant[];
      }
    | undefined;
  const hasFnInit =
    !isKit && o?.value === undefined && typeof o?.initialValue === 'function';
  const rawInit = isKit
    ? initialValue
    : (o?.value ?? (hasFnInit ? undefined : o?.initialValue));
  const editor = _createCoreEditor(
    isKit ? kitOrOptions : _createCoreKit(o?.plugins ?? []),
    normalizeInitialDocValue(rawInit) ?? DEFAULT_PARAGRAPH(),
    o?.id || o?.userId
      ? {
          ...(o.id ? { id: o.id } : {}),
          ...(o.userId ? { userId: o.userId } : {}),
        }
      : undefined
  );
  const initTxOpts = { origin: 'editor:init', save: false } as const;
  if (hasFnInit && typeof o?.initialValue === 'function') {
    const normalized = normalizeInitialDocValue(
      o.initialValue({ editor, schema: editor.kit.schema })
    );
    if (normalized !== undefined) {
      editor.tx((t) => t.value.replace(normalized), initTxOpts);
    }
  }
  const initSel = !isKit ? (o?.initialSelection ?? o?.selection) : undefined;
  if (initSel !== undefined) {
    editor.tx((t) => t.setSelection(initSel), initTxOpts);
  }
  if (o?.readOnly !== undefined) setEditorReadOnly(editor, o.readOnly);
  return editor;
}

export function normalizePluginSpecInput(
  specOrKey: any,
  maybeSpec?: any
): Record<string, unknown> {
  if (typeof specOrKey === 'string') return { ...maybeSpec, key: specOrKey };
  if (
    specOrKey &&
    typeof specOrKey === 'object' &&
    !('key' in specOrKey) &&
    typeof specOrKey.name === 'string'
  ) {
    const { name, ...rest } = specOrKey as Record<string, unknown>;
    return { ...rest, key: name };
  }
  return specOrKey;
}

export const getEditorRuntimeOwner = (editor: Editor): Editor => editor;

export const normalizeBookmarkSlug = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

export const isParagraphBorder = (value: unknown): value is ParagraphBorder =>
  typeof value === 'object' && value !== null;

export const normalizeParagraphBorder = (
  value: unknown
): ParagraphBorder | undefined =>
  isParagraphBorder(value)
    ? {
        ...(typeof value.color === 'string' ? { color: value.color } : {}),
        ...(typeof value.style === 'string' ? { style: value.style } : {}),
        ...(typeof value.width === 'number' && Number.isFinite(value.width)
          ? { width: Math.max(0, value.width) }
          : {}),
      }
    : undefined;

export const isParagraphShading = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function applySelectionMarkValue(
  editor: Editor,
  key: string,
  value: unknown
): boolean {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const { anchor, focus } = sel;
  const cmp = pathCompare(anchor.path, focus.path);
  if (cmp === 0 && anchor.offset === focus.offset) {
    const nextMarks: Record<string, unknown> = { ...editor.read.marks() };
    if (value === undefined) delete nextMarks[key];
    else nextMarks[key] = value;
    return (
      editor.tx((tx) => {
        tx.setStoredMarks(Object.keys(nextMarks).length > 0 ? nextMarks : null);
      }) !== null
    );
  }
  const start =
    cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset) ? anchor : focus;
  const end = start === anchor ? focus : anchor;
  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const [node, path] of editor.read.nodes({ root: sel.root })) {
    if (!isTextNode(node)) continue;
    if (pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    leafEntries.push([node, path]);
  }
  if (leafEntries.length === 0) return false;
  const patch = { [key]: value };
  return (
    editor.tx((tx) => {
      for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
        const [leaf, path] = leafEntries[i];
        const len = leaf.text.length;
        const from =
          pathCompare(path, start.path) === 0
            ? Math.max(0, Math.min(start.offset, len))
            : 0;
        const to =
          pathCompare(path, end.path) === 0
            ? Math.max(from, Math.min(end.offset, len))
            : len;
        if (from === to && len > 0) continue;
        if (to < len) tx.splitLeaf(path, to, sel.root);
        if (from > 0) tx.splitLeaf(path, from, sel.root);
        const target: Path =
          from > 0 ? [...path.slice(0, -1), (path.at(-1) ?? 0) + 1] : path;
        tx.setLeafMarks(target, patch, sel.root);
      }
    }) !== null
  );
}

function setBlockProps(
  editor: Editor,
  props:
    | Readonly<Record<string, unknown>>
    | ((block: ElementNode) => Readonly<Record<string, unknown>>)
): boolean {
  const sel = editor.read.selection();
  const root = sel && 'root' in sel ? sel.root : undefined;
  const a = sel?.kind === 'text' ? (sel.anchor.path[0] ?? 0) : 0;
  const f = sel?.kind === 'text' ? (sel.focus.path[0] ?? 0) : 0;
  const targets: Array<readonly [number, ElementNode]> = [];
  for (let idx = Math.min(a, f); idx <= Math.max(a, f); idx += 1) {
    const block = editor.read.blockAt(idx, root);
    if (block && isElementNode(block)) targets.push([idx, block]);
  }
  return (
    targets.length > 0 &&
    editor.tx((tx) => {
      for (const [idx, block] of targets) {
        tx.setNodeProps(
          [idx],
          typeof props === 'function' ? props(block) : props,
          root
        );
      }
    }) !== null
  );
}

const toggleMarkOnSelection = (editor: Editor, key: string): boolean => {
  const sel = editor.read.selection();
  const leaf =
    sel?.kind === 'text' ? editor.read.node(sel.anchor.path, sel.root) : null;
  return applySelectionMarkValue(
    editor,
    key,
    leaf && isTextNode(leaf) && leaf[key] ? undefined : true
  );
};

function collectBookmarkEntries(
  nodes: readonly Descendant[],
  root?: string,
  basePath: Path = [],
  out: BookmarkEntry[] = []
): BookmarkEntry[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    const rawSlug =
      typeof node.bookmark === 'string'
        ? node.bookmark
        : node.type === 'bookmark' && typeof (node.slug ?? node.id) === 'string'
          ? ((node.slug ?? node.id) as string)
          : null;
    const slug = rawSlug ? normalizeBookmarkSlug(rawSlug) : '';
    if (slug) {
      out.push({
        href: `#${slug}`,
        node,
        path,
        ...(root ? { root } : {}),
        slug,
        text: getPlainText([node]),
      });
    }
    collectBookmarkEntries(node.children, root, path, out);
  }
  return out;
}

const num = (v: unknown, fb = 0): number => (typeof v === 'number' ? v : fb);

const blockEl = (
  tag: string,
  extra?: Omit<DOMElementSpecHint, 'tag'> | false | null
): DOMElementSpecHint => (extra ? { ...extra, tag } : { tag });

const defineStyleMarkPlugin = <const TKey extends string>(
  key: TKey,
  format?: (v: unknown) => string | undefined
) => {
  const cap = key[0].toUpperCase() + key.slice(1);
  return _defineCorePlugin({
    commands: ({ editor }) =>
      ({
        [`clear${cap}`]: () => applySelectionMarkValue(editor, key, undefined),
        [`set${cap}`]: (val: any) => applySelectionMarkValue(editor, key, val),
      }) as Record<`set${Capitalize<TKey>}`, (v: any) => boolean> &
        Record<`clear${Capitalize<TKey>}`, () => boolean>,
    dom: {
      leaf: (marks) => {
        const raw = marks[key];
        const cssVal = format
          ? format(raw)
          : typeof raw === 'string' && raw
            ? raw
            : undefined;
        return cssVal ? { style: { [key]: cssVal }, tags: ['span'] } : {};
      },
    },
    key,
  });
};

type BlockPropSetter = (
  props:
    | Readonly<Record<string, unknown>>
    | ((block: ElementNode) => Readonly<Record<string, unknown>>)
) => boolean;

const defineBlockPropPlugin = <
  const TKey extends string,
  TCmds extends Record<string, (...args: any[]) => any>,
  TOpts = Record<string, never>,
>(
  key: TKey,
  tag: string,
  commands: (set: BlockPropSetter, options: TOpts) => TCmds,
  elementExtra: (
    el: ElementNode
  ) => Omit<DOMElementSpecHint, 'tag'> | false | null | undefined,
  extra?: {
    readonly node?: { readonly type: string };
    readonly options?: TOpts;
  }
) =>
  _defineCorePlugin<TKey, TOpts, ElementNode | TextNode, TCmds>({
    commands: ({ editor, options }) =>
      commands((p) => setBlockProps(editor, p), options),
    dom: { element: (el) => blockEl(tag, elementExtra(el)) },
    key,
    ...(extra?.node ? { node: extra.node } : {}),
    ...(extra?.options !== undefined ? { options: extra.options } : {}),
  });

export const BaseCodeHighlightPlugin = _defineCorePlugin({
  dom: {
    leaf: (marks) =>
      typeof marks['code-highlight'] === 'string' && marks['code-highlight']
        ? {
            attrs: { 'data-code-highlight': marks['code-highlight'] },
            className: `hljs-${marks['code-highlight']}`,
            tags: ['span'],
          }
        : {},
  },
  key: 'code-highlight',
  stateFields: (): CodeHighlightPluginState => ({
    defaultLanguage: null,
    lowlight: null,
  }),
});

export const BaseBookmarkPlugin = _defineCorePlugin({
  api: ({ editor }) => {
    const list = (opts?: {
      readonly root?: string;
    }): readonly BookmarkEntry[] =>
      collectBookmarkEntries(
        opts?.root
          ? editor.read.children(opts.root)
          : editor.read.value().children,
        opts?.root
      );
    const find = (pred: (e: BookmarkEntry) => boolean) =>
      list().find(pred) ?? null;
    return {
      atSelection: (): BookmarkEntry | null => {
        const sel = editor.read.selection();
        return sel ? find((e) => e.path[0] === sel.anchor.path[0]) : null;
      },
      canSet: (opts?: { readonly at?: unknown }): boolean =>
        !editor.read.view.isReadOnly() &&
        !editor.read.view.isViewing() &&
        (opts?.at !== undefined || editor.read.selection() !== null),
      list,
      resolve: (slug: string): BookmarkEntry | null => {
        const norm = normalizeBookmarkSlug(slug);
        return norm ? find((e) => e.slug === norm) : null;
      },
    };
  },
  dom: {
    element: (el) => {
      const slug =
        typeof el.slug === 'string' ? normalizeBookmarkSlug(el.slug) : '';
      return {
        attrs: { 'data-bookmark': slug, ...(slug ? { id: slug } : {}) },
        tag: 'span',
        void: true,
      };
    },
  },
  key: 'bookmark',
  node: { inline: true, type: 'bookmark', void: true },
});

export const BaseFontBackgroundColorPlugin =
  defineStyleMarkPlugin('backgroundColor');
export const BaseFontColorPlugin = defineStyleMarkPlugin('color');
export const BaseFontFamilyPlugin = defineStyleMarkPlugin('fontFamily');
export const BaseFontSizePlugin = defineStyleMarkPlugin('fontSize', (v) =>
  typeof v === 'number' ? `${v}px` : typeof v === 'string' ? v : undefined
);

export const BaseFormattingPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearFormatting: () => {
      const sel = editor.read.selection();
      const leaf =
        sel?.kind === 'text'
          ? editor.read.node(sel.anchor.path, sel.root)
          : null;
      if (!sel || sel.kind !== 'text' || !leaf || !isTextNode(leaf)) {
        return false;
      }
      const clearPatch: Record<string, undefined> = {};
      for (const k of Object.keys(leaf)) {
        if (k !== 'text') clearPatch[k] = undefined;
      }
      return (
        editor.tx((tx) => {
          tx.setStoredMarks(null);
          if (Object.keys(clearPatch).length > 0) {
            tx.setLeafMarks(sel.anchor.path, clearPatch, sel.root);
          }
        }) !== null
      );
    },
  }),
  key: 'formatting',
});

export const BaseIndentPlugin = defineBlockPropPlugin(
  'indent',
  'div',
  (set, options) => ({
    indent: () =>
      set((block) => ({
        indent: Math.min(num(options.indentMax, 8), num(block.indent) + 1),
      })),
    outdent: () =>
      set((block) => {
        const cur = num(block.indent);
        return { indent: cur > 1 ? cur - 1 : undefined };
      }),
  }),
  (el) =>
    typeof el.indent === 'number' &&
    el.indent > 0 && {
      attrs: { 'data-indent': String(el.indent) },
      style: { marginInlineStart: `${el.indent * 24}px` },
    },
  { options: { indentMax: 8, offset: 24, unit: 'px' } }
);

export const BaseKbdPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    toggle: () => toggleMarkOnSelection(editor, 'kbd'),
  }),
  dom: { leaf: (marks) => (marks.kbd ? { tags: ['kbd'] } : {}) },
  key: 'kbd',
});

export const BaseLineHeightPlugin = defineBlockPropPlugin(
  'lineHeight',
  'p',
  (set) => ({
    setLineHeight: (lineHeight: number | string | undefined) =>
      set({ lineHeight }),
  }),
  (el) =>
    (typeof el.lineHeight === 'number' ||
      typeof el.lineHeight === 'string') && {
      style: { lineHeight: String(el.lineHeight) },
    },
  { options: { defaultLineHeight: 1.5 } }
);

export const BaseListPlugin = defineBlockPropPlugin(
  'list',
  'li',
  (set) => ({
    toggleList: (listType: ListType = 'disc') =>
      set((block) =>
        block.type === 'list' && block.listType === listType
          ? { checked: undefined, listType: undefined, type: 'paragraph' }
          : { indent: num(block.indent, 1), listType, type: 'list' }
      ),
    toggleTodo: () =>
      set((block) => ({
        checked: !block.checked,
        listType: 'todo',
        type: 'list',
      })),
  }),
  (el) => ({
    attrs: {
      ...(el.checked !== undefined
        ? { 'data-checked': String(Boolean(el.checked)) }
        : {}),
      'data-list-type': typeof el.listType === 'string' ? el.listType : 'disc',
    },
  }),
  { node: { type: 'list' } }
);

export const BasePageFlowPlugin = defineBlockPropPlugin(
  'pageFlow',
  'div',
  (set) => ({
    setPageBreakAfter: (pageBreakAfter: boolean) => set({ pageBreakAfter }),
    setPageBreakBefore: (pageBreakBefore: boolean) => set({ pageBreakBefore }),
  }),
  (el) => ({
    attrs: {
      ...(el.pageBreakAfter ? { 'data-page-break-after': 'true' } : {}),
      ...(el.pageBreakBefore ? { 'data-page-break-before': 'true' } : {}),
    },
  }),
  { options: { pageBreakAfter: false, pageBreakBefore: false } }
);

export const BaseParagraphBorderPlugin = defineBlockPropPlugin(
  'paragraphBorder',
  'p',
  (set) => ({
    clearBorder: () => set({ border: undefined }),
    setBorder: (border: ParagraphBorder) =>
      set({ border: normalizeParagraphBorder(border) }),
  }),
  (el) => {
    const b = normalizeParagraphBorder(el.border);
    return (
      b && {
        style: {
          ...(b.color ? { borderColor: b.color } : {}),
          borderStyle: b.style ?? 'solid',
          ...(b.width !== undefined ? { borderWidth: `${b.width}px` } : {}),
        },
      }
    );
  }
);

export const BaseParagraphShadingPlugin = defineBlockPropPlugin(
  'paragraphShading',
  'p',
  (set) => ({
    clearShading: () => set({ shading: undefined }),
    setShading: (shading: string) =>
      set({ shading: isParagraphShading(shading) ? shading : undefined }),
  }),
  (el) =>
    isParagraphShading(el.shading) && {
      style: { backgroundColor: el.shading },
    }
);

export const BaseScriptPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    toggleSubscript: () => toggleMarkOnSelection(editor, 'subscript'),
    toggleSuperscript: () => toggleMarkOnSelection(editor, 'superscript'),
  }),
  dom: {
    leaf: (marks) => {
      const tags: string[] = [];
      if (marks.subscript || marks.script === 'sub') tags.push('sub');
      if (marks.superscript || marks.script === 'sup') tags.push('sup');
      return tags.length > 0 ? { tags } : {};
    },
  },
  key: 'script',
});

export const BaseTextAlignPlugin = defineBlockPropPlugin(
  'textAlign',
  'p',
  (set) => ({
    setAlign: (align: string | undefined) => set({ align, textAlign: align }),
  }),
  (el) => {
    const align =
      typeof el.textAlign === 'string'
        ? el.textAlign
        : typeof el.align === 'string'
          ? el.align
          : undefined;
    return align ? { style: { textAlign: align } } : null;
  },
  { options: { defaultAlign: 'left' } }
);
