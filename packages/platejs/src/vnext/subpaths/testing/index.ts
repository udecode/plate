import type {
  Descendant,
  Editor,
  ElementNode,
  Range,
  Selection,
  TextNode,
} from '../../core';
import { createHyperscript, jsx } from '../hyperscript';

export { createHyperscript, jsx };

export const BROWSER_HANDLE_KEY = '__editorBrowserHandle__';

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

export interface TestEditorFixture {
  readonly children: readonly Descendant[];
  readonly destroy?: () => void;
  readonly editor?: Editor;
  readonly selection?: Range | null;
}

export { type TestEditorFixture as TestEditor };

export { jsx as hjsx, jsx as jsxt };

export function elements(
  ...nodes: readonly Descendant[]
): readonly Descendant[] {
  return nodes;
}

export function voidChildren(): readonly TextNode[] {
  return [{ text: '' }];
}

export function createDataTransfer(
  data: Readonly<Record<string, string>> = {}
): {
  readonly getData: (type: string) => string;
  readonly setData: (type: string, value: string) => void;
  readonly types: readonly string[];
} {
  const store = new Map<string, string>(Object.entries(data));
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
