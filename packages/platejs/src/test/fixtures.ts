import {
  createEditor,
  type Editor,
  type EditorOptions,
  type ElementNode,
  type NodeJSON,
  rangeOf,
  select,
  type Selection,
  type TextNode,
} from '../core';
import { selectionRoot } from '../core/tree-selection';
import {
  createAnchor,
  createCursor,
  createEditorFixture,
  createElement,
  createFocus,
  createFragment,
  createHyperscript,
  createSelection,
  createText,
  type HyperscriptAttributes,
  type HyperscriptCreators,
  type HyperscriptEditorFixture,
  type HyperscriptShorthands,
  type TestPath,
  type TestPoint,
  type TestRange,
  type TestTextSelection,
} from './hyperscript-core';

export {
  createAnchor,
  createCursor,
  createEditorFixture,
  createElement,
  createFocus,
  createFragment,
  createHyperscript,
  createSelection,
  createText,
  type HyperscriptAttributes,
  type HyperscriptCreators,
  type HyperscriptEditorFixture,
  type HyperscriptShorthands,
  type TestPath,
  type TestPoint,
  type TestRange,
  type TestTextSelection,
};

/** Read-only inspection methods exposed on a browser test handle. */
export interface BrowserHandleRead {
  readonly getDOMSelection?: () => TestRange | null;
  readonly getHtml?: () => string;
  readonly getInputState?: () => unknown;
  readonly getKernelTrace?: () => readonly unknown[];
  readonly getLastCommit?: () => unknown;
  readonly getModelSelection?: () => Selection | null;
  readonly getSelection?: () => TestRange | null;
  readonly getText?: () => string;
  readonly getValue?: () => unknown;
}

/** Editor fixture object produced by test hyperscript helpers. */
export interface TestEditorFixture {
  readonly children: readonly NodeJSON[];
  readonly destroy?: () => void;
  readonly editor?: Editor;
  readonly selection?: Selection | TestRange | TestTextSelection | null;
  readonly [key: string]: unknown;
}

/** Default empty text child array for void elements in tests. */
export const voidChildren: TextNode[] = [{ text: '' }];

/** Shorthand element tag definitions used by the test JSX factory. */
export const elements = {
  ha: { type: 'link' },
  haudio: { type: 'audio' },
  hblockquote: { type: 'blockquote' },
  hcallout: { type: 'callout' },
  hcodeblock: { type: 'codeBlock' },
  hcodeline: { type: 'codeLine' },
  hcolumn: { type: 'column' },
  hcolumngroup: { type: 'columnGroup' },
  hdate: { type: 'date' },
  hdefault: { type: 'paragraph' },
  hdetails: { type: 'details' },
  hequation: { type: 'equation' },
  hfile: { type: 'file' },
  hfootnoteDefinition: { type: 'footnoteDefinition' },
  hfootnoteReference: { type: 'footnoteReference' },
  hh1: { level: 1, type: 'heading' },
  hh2: { level: 2, type: 'heading' },
  hh3: { level: 3, type: 'heading' },
  hh4: { level: 4, type: 'heading' },
  hh5: { level: 5, type: 'heading' },
  hh6: { level: 6, type: 'heading' },
  hheading: { type: 'heading' },
  hhr: { type: 'horizontalRule' },
  himg: { type: 'image' },
  hinlineequation: { type: 'inlineEquation' },
  hli: { type: 'li' },
  hlic: { type: 'lic' },
  hmediaembed: { type: 'mediaEmbed' },
  hmention: { type: 'mention' },
  hnli: { type: 'nli' },
  hol: { type: 'ol' },
  hp: { type: 'paragraph' },
  hplaceholder: { type: 'placeholder' },
  hsummary: { type: 'summary' },
  htable: { type: 'table' },
  htd: { type: 'tableCell' },
  hth: { header: true, type: 'tableCell' },
  htoc: { type: 'toc' },
  htodoli: { type: 'todoList' },
  htr: { type: 'tableRow' },
  hul: { type: 'ul' },
  hvideo: { type: 'video' },
} as const satisfies HyperscriptShorthands;

const baseJsx = createHyperscript();

const createElementWithDefaultText =
  (type: string) =>
  (
    _tagName: string,
    attributes: Record<string, unknown>,
    children: unknown[]
  ): ElementNode => ({
    ...attributes,
    children:
      children.length > 0
        ? baseJsx('fragment', {}, ...children)
        : voidChildren.map((child) => ({ ...child })),
    type,
  });

const defaultTextElementCreators: HyperscriptCreators<ElementNode> = {
  haudio: createElementWithDefaultText('audio'),
  hdate: createElementWithDefaultText('date'),
  hfile: createElementWithDefaultText('file'),
  hhr: createElementWithDefaultText('horizontalRule'),
  himg: createElementWithDefaultText('image'),
  hmediaembed: createElementWithDefaultText('mediaEmbed'),
  hmention: createElementWithDefaultText('mention'),
  hplaceholder: createElementWithDefaultText('placeholder'),
  hvideo: createElementWithDefaultText('video'),
};

const plateHyperscript = createHyperscript({
  creators: {
    ...defaultTextElementCreators,
    editor: createEditorFixture,
    htext: createText,
  },
  elements,
});

/** Hyperscript JSX factory preconfigured with Plate test element tags. */
export function jsx(
  tagName: 'editor',
  attributes?: object | null,
  ...children: unknown[]
): TestEditorFixture;
export function jsx(
  tagName: 'fragment',
  attributes?: object | null,
  ...children: unknown[]
): NodeJSON[];
export function jsx(
  tagName: 'htext' | 'text',
  attributes?: object | null,
  ...children: unknown[]
): TextNode;
export function jsx(
  tagName: string,
  attributes?: object | null,
  ...children: unknown[]
): unknown;
export function jsx(
  tagName: string,
  attributes?: object | null,
  ...children: unknown[]
): unknown {
  return plateHyperscript(
    tagName,
    (attributes ?? undefined) as Record<string, unknown> | undefined,
    ...children
  );
}

/** Converts a hyperscript path/offset selection into a Wave 2A editor selection. */
export function resolveTestSelection(
  editor: Editor,
  raw: Selection | TestRange | TestTextSelection | null | undefined
): Selection | null {
  if (!raw) return null;
  if ('kind' in raw && raw.kind !== 'text') return raw;
  if ('range' in raw) return raw;
  if ('anchor' in raw && 'focus' in raw) {
    const { anchor: rawAnchor, focus: rawFocus } = raw;
    const anchor = editor.state.doc.point(
      rawAnchor.path,
      rawAnchor.offset,
      rawAnchor.root
    );
    const focus = editor.state.doc.point(
      rawFocus.path,
      rawFocus.offset,
      rawFocus.root
    );
    if (!anchor || !focus) return null;
    return { kind: 'text', range: { anchor, focus } };
  }
  return null;
}

/** Creates a headless Plate editor initialized from a hyperscript test fixture. */
export function createEditorFromFixture(
  fixture: TestEditorFixture,
  options?: Omit<EditorOptions, 'initialValue'>
): Editor {
  const editor = createEditor({
    ...options,
    ...(fixture.children.length > 0 ? { initialValue: fixture.children } : {}),
  });
  const sel = resolveTestSelection(editor, fixture.selection);
  if (sel) {
    editor.update((tx) => select(tx, sel), { save: false });
  }
  return editor;
}

/** Creates an in-memory DataTransfer stub for clipboard and drag tests. */
export function createDataTransfer(
  data: Readonly<Record<string, string>> | ReadonlyMap<string, string> = {}
): {
  readonly getData: (type: string) => string;
  readonly setData: (type: string, value: string) => void;
  readonly types: readonly string[];
} {
  const store = new Map<string, string>(
    data instanceof Map ? data : Object.entries(data)
  );
  return {
    getData: (type: string) => store.get(type) ?? '',
    setData: (type: string, value: string) => {
      store.set(type, value);
    },
    get types() {
      return [...store.keys()];
    },
  };
}

/** Extracts a normalized path-based range from a Wave 2A or test selection. */
export function projectTestSelectionRange(
  range: Selection | TestRange | TestTextSelection | null | undefined,
  editorOrNodes?: Editor | readonly NodeJSON[]
): TestRange | null {
  if (!range) return null;
  if (
    'anchor' in range &&
    'focus' in range &&
    typeof range.anchor === 'object' &&
    typeof range.focus === 'object'
  ) {
    return { anchor: range.anchor, focus: range.focus };
  }
  const span =
    'kind' in range && !('anchor' in range && typeof range.anchor === 'object')
      ? rangeOf(range as Selection)
      : null;
  if (span && editorOrNodes && !Array.isArray(editorOrNodes)) {
    const { doc } = (editorOrNodes as Editor).state;
    const a = doc.path(span.anchor);
    const f = doc.path(span.focus);
    const rangeRoot = selectionRoot(span);
    if (a && f) {
      return {
        anchor: {
          offset: a.offset,
          path: a.path,
          ...(rangeRoot !== undefined ? { root: rangeRoot } : {}),
        },
        focus: {
          offset: f.offset,
          path: f.path,
          ...(rangeRoot !== undefined ? { root: rangeRoot } : {}),
        },
      };
    }
  }
  return null;
}

type HyperscriptIntrinsicAttributes = {
  [key: string]: unknown;
  children?: unknown;
};

declare global {
  namespace JSX {
    interface IntrinsicElements {
      anchor: HyperscriptIntrinsicAttributes;
      cursor: HyperscriptIntrinsicAttributes;
      editor: HyperscriptIntrinsicAttributes;
      element: HyperscriptIntrinsicAttributes;
      focus: HyperscriptIntrinsicAttributes;
      fragment: HyperscriptIntrinsicAttributes;
      ha: HyperscriptIntrinsicAttributes;
      haudio: HyperscriptIntrinsicAttributes;
      hblockquote: HyperscriptIntrinsicAttributes;
      hcallout: HyperscriptIntrinsicAttributes;
      hcodeblock: HyperscriptIntrinsicAttributes;
      hcodeline: HyperscriptIntrinsicAttributes;
      hcolumn: HyperscriptIntrinsicAttributes;
      hcolumngroup: HyperscriptIntrinsicAttributes;
      hdate: HyperscriptIntrinsicAttributes;
      hdefault: HyperscriptIntrinsicAttributes;
      hdetails: HyperscriptIntrinsicAttributes;
      hequation: HyperscriptIntrinsicAttributes;
      hfile: HyperscriptIntrinsicAttributes;
      hfootnoteDefinition: HyperscriptIntrinsicAttributes;
      hfootnoteReference: HyperscriptIntrinsicAttributes;
      hh1: HyperscriptIntrinsicAttributes;
      hh2: HyperscriptIntrinsicAttributes;
      hh3: HyperscriptIntrinsicAttributes;
      hh4: HyperscriptIntrinsicAttributes;
      hh5: HyperscriptIntrinsicAttributes;
      hh6: HyperscriptIntrinsicAttributes;
      hheading: HyperscriptIntrinsicAttributes;
      hhr: HyperscriptIntrinsicAttributes;
      himg: HyperscriptIntrinsicAttributes;
      hinlineequation: HyperscriptIntrinsicAttributes;
      hli: HyperscriptIntrinsicAttributes;
      hlic: HyperscriptIntrinsicAttributes;
      hmediaembed: HyperscriptIntrinsicAttributes;
      hmention: HyperscriptIntrinsicAttributes;
      hnli: HyperscriptIntrinsicAttributes;
      hol: HyperscriptIntrinsicAttributes;
      hp: HyperscriptIntrinsicAttributes;
      hplaceholder: HyperscriptIntrinsicAttributes;
      hsummary: HyperscriptIntrinsicAttributes;
      htable: HyperscriptIntrinsicAttributes;
      htd: HyperscriptIntrinsicAttributes;
      htext: {
        [key: string]: unknown;
        bold?: boolean;
        children?: unknown;
        code?: boolean;
        italic?: boolean;
        underline?: boolean;
      };
      hth: HyperscriptIntrinsicAttributes;
      htoc: HyperscriptIntrinsicAttributes;
      htodoli: HyperscriptIntrinsicAttributes;
      htr: HyperscriptIntrinsicAttributes;
      hul: HyperscriptIntrinsicAttributes;
      hvideo: HyperscriptIntrinsicAttributes;
      selection: HyperscriptIntrinsicAttributes;
      text: HyperscriptIntrinsicAttributes;
    }
  }
}
