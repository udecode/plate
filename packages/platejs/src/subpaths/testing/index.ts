import type {
  Descendant,
  Editor,
  ElementNode,
  Range,
  Selection,
  TextNode,
} from '../../core';
import {
  createEditorFixture,
  createHyperscript,
  createText,
  type HyperscriptCreators,
  type HyperscriptShorthands,
  jsx as baseJsx,
} from '../hyperscript';

export { createHyperscript };

/** Window property key storing the active browser test handle. */
export const BROWSER_HANDLE_KEY = '__EDITOR_BROWSER_HANDLE__';

/** Read-only inspection methods exposed on a browser test handle. */
export interface BrowserHandleRead {
  readonly getDOMSelection?: () => Range | null;
  readonly getHtml?: () => string;
  readonly getInputState?: () => unknown;
  readonly getKernelTrace?: () => readonly unknown[];
  readonly getLastCommit?: () => unknown;
  readonly getModelSelection?: () => Selection | null;
  readonly getSelection?: () => Range | null;
  readonly getText?: () => string;
  readonly getValue?: () => unknown;
}

/** Editor fixture object produced by test hyperscript helpers. */
export interface TestEditorFixture {
  readonly children: readonly Descendant[];
  readonly destroy?: () => void;
  readonly editor?: Editor;
  readonly selection?: Selection | Range | null;
  readonly [key: string]: unknown;
}

export { type TestEditorFixture as TestEditor };

/** Default empty text child array for void elements in tests. */
export const voidChildren: TextNode[] = [{ text: '' }];

/** Shorthand element tag definitions used by the test JSX factory. */
export const elements = {
  ha: { type: 'link' },
  haudio: { type: 'audio' },
  hblockquote: { type: 'blockquote' },
  hcallout: { type: 'callout' },
  hcodeblock: { type: 'codeBlock' },
  hcolumn: { type: 'column' },
  hcolumngroup: { type: 'columnGroup' },
  hdate: { type: 'date' },
  hdefault: { type: 'paragraph' },
  hdetails: { type: 'details' },
  hequation: { type: 'equation' },
  hfile: { type: 'file' },
  hfootnoteDefinition: { type: 'footnoteDefinition' },
  hfootnoteReference: { type: 'footnoteReference' },
  hheading: { type: 'heading' },
  hhr: { type: 'hr' },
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
  hhr: createElementWithDefaultText('hr'),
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
): Descendant[];
export function jsx(
  tagName: 'htext' | 'text',
  attributes?: object | null,
  ...children: unknown[]
): TextNode;
export function jsx(
  tagName: string,
  attributes?: object | null,
  ...children: unknown[]
): any;
export function jsx(
  tagName: string,
  attributes?: object | null,
  ...children: unknown[]
): any {
  return plateHyperscript(
    tagName,
    (attributes ?? undefined) as Record<string, unknown> | undefined,
    ...children
  );
}

export { jsx as hjsx, jsx as jsxt };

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

/** Extracts a normalized anchor-focus range from a test selection value. */
export function projectTestSelectionRange(
  range: Range | Selection | null | undefined,
  _nodes?: readonly ElementNode[]
): Range | null {
  if (!range) return null;
  if ('anchor' in range && 'focus' in range) {
    return { anchor: range.anchor, focus: range.focus };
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
      hcolumn: HyperscriptIntrinsicAttributes;
      hcolumngroup: HyperscriptIntrinsicAttributes;
      hdate: HyperscriptIntrinsicAttributes;
      hdefault: HyperscriptIntrinsicAttributes;
      hdetails: HyperscriptIntrinsicAttributes;
      hequation: HyperscriptIntrinsicAttributes;
      hfile: HyperscriptIntrinsicAttributes;
      hfootnoteDefinition: HyperscriptIntrinsicAttributes;
      hfootnoteReference: HyperscriptIntrinsicAttributes;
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
