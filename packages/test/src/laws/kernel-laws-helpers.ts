import {
  breakInsert,
  childrenGet,
  createEditor,
  Delete,
  DeleteSlice,
  type Descendant,
  type Editor,
  hasHistory,
  hasPlugin,
  historyNewBatch,
  InsertBreak,
  InsertText,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  selectionSet,
  ToggleMark,
  undo,
} from 'platejs';

import type {
  KernelLawActionKind,
  KernelLawId,
  KernelLawRunOptions,
  KernelLawViolation,
} from './types';

export type NodeRec = Record<string, unknown>;

export interface TextLeafLoc {
  readonly path: Path;
  readonly text: string;
}

export interface BlockPrototype {
  readonly label: string;
  readonly node: NodeRec;
}

export interface LawRunContext {
  readonly enabledLaws: ReadonlySet<KernelLawId>;
  readonly maxOpDurationMs: number;
  readonly options: KernelLawRunOptions;
  readonly plugins: readonly unknown[];
  readonly recordCheck: (law: KernelLawId) => void;
  readonly reportViolation: (violation: KernelLawViolation) => void;
  readonly rng: () => number;
  readonly seed: number;
}

export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function stripTransientKeys(
  value: unknown,
  stripHeldAuthored = false
): unknown {
  if (Array.isArray(value)) {
    const mapped = value.map((item) =>
      stripTransientKeys(item, stripHeldAuthored)
    );
    if (!stripHeldAuthored) return mapped;
    const merged: unknown[] = [];
    for (const item of mapped) {
      const prev = merged.at(-1);
      if (
        prev &&
        typeof prev === 'object' &&
        typeof (prev as Record<string, unknown>).text === 'string' &&
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).text === 'string'
      ) {
        const prevRec = prev as Record<string, unknown>;
        const itemRec = item as Record<string, unknown>;
        const prevKeys = Object.keys(prevRec).filter((k) => k !== 'text');
        const curKeys = Object.keys(itemRec).filter((k) => k !== 'text');
        if (
          prevKeys.length === curKeys.length &&
          prevKeys.every(
            (k) => JSON.stringify(prevRec[k]) === JSON.stringify(itemRec[k])
          )
        ) {
          prevRec.text = `${prevRec.text as string}${itemRec.text as string}`;
          continue;
        }
      }
      merged.push(item);
    }
    return merged;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (key === 'id') continue;
      const entry = (value as Record<string, unknown>)[key];
      if (entry === undefined) continue;
      if (stripHeldAuthored && key === 'authored' && Array.isArray(entry)) {
        const pending = entry.filter(
          (m) =>
            m &&
            typeof m === 'object' &&
            (m as { kind?: string }).kind !== 'held' &&
            (m as { kind?: string }).kind !== 'reserve'
        );
        if (pending.length > 0) {
          out[key] = stripTransientKeys(pending, stripHeldAuthored);
        }
        continue;
      }
      out[key] = stripTransientKeys(entry, stripHeldAuthored);
    }
    return out;
  }
  return value;
}

export function canonicalDoc(
  value: unknown,
  stripHeldAuthored = false
): string {
  return JSON.stringify(stripTransientKeys(value, stripHeldAuthored));
}

export function collectLeaves(
  nodes: readonly Descendant[],
  parent: Path = []
): TextLeafLoc[] {
  const out: TextLeafLoc[] = [];
  nodes.forEach((node, index) => {
    const path = [...parent, index];
    if (isTextNode(node)) {
      out.push({ path, text: node.text });
    } else if (isElementNode(node)) {
      out.push(...collectLeaves(node.children, path));
    }
  });
  return out;
}

export function extractFlatText(nodes: readonly Descendant[]): string {
  return collectLeaves(nodes)
    .map((l) => l.text)
    .join('');
}

export function collectBlockPrototypes(
  elementTypes: ReadonlySet<string>
): readonly BlockPrototype[] {
  const blocks: BlockPrototype[] = [];
  if (elementTypes.has('paragraph')) {
    blocks.push(
      {
        label: 'p-text',
        node: { children: [{ text: 'alpha beta' }], type: 'paragraph' },
      },
      {
        label: 'p-empty',
        node: { children: [{ text: '' }], type: 'paragraph' },
      }
    );
  }
  if (elementTypes.has('heading')) {
    blocks.push(
      {
        label: 'h1-text',
        node: { children: [{ text: 'heading' }], level: 1, type: 'heading' },
      },
      {
        label: 'h1-empty',
        node: { children: [{ text: '' }], level: 1, type: 'heading' },
      }
    );
  }
  if (elementTypes.has('blockquote')) {
    blocks.push({
      label: 'blockquote',
      node: {
        children: [{ children: [{ text: 'quoted' }], type: 'paragraph' }],
        type: 'blockquote',
      },
    });
  }
  if (elementTypes.has('codeBlock')) {
    blocks.push({
      label: 'codeBlock',
      node: {
        children: [{ children: [{ text: 'const x = 1;' }], type: 'codeLine' }],
        type: 'codeBlock',
      },
    });
  }
  if (elementTypes.has('horizontalRule')) {
    blocks.push({
      label: 'hr',
      node: { children: [{ text: '' }], type: 'horizontalRule' },
    });
  }
  if (elementTypes.has('callout')) {
    blocks.push({
      label: 'callout',
      node: {
        children: [{ children: [{ text: 'note' }], type: 'paragraph' }],
        type: 'callout',
      },
    });
  }
  if (elementTypes.has('details') && elementTypes.has('summary')) {
    blocks.push({
      label: 'detailsClosed',
      node: {
        children: [
          { children: [{ text: 'summary' }], type: 'summary' },
          { children: [{ text: 'hidden' }], type: 'paragraph' },
        ],
        open: false,
        type: 'details',
      },
    });
  }
  if (
    elementTypes.has('table') &&
    elementTypes.has('tableRow') &&
    elementTypes.has('tableCell')
  ) {
    blocks.push({
      label: 'table',
      node: {
        children: [
          {
            children: [
              {
                children: [{ children: [{ text: 'c1' }], type: 'paragraph' }],
                type: 'tableCell',
              },
              {
                children: [{ children: [{ text: 'c2' }], type: 'paragraph' }],
                type: 'tableCell',
              },
            ],
            type: 'tableRow',
          },
          {
            children: [
              {
                children: [{ children: [{ text: 'c3' }], type: 'paragraph' }],
                type: 'tableCell',
              },
              {
                children: [{ children: [{ text: 'c4' }], type: 'paragraph' }],
                type: 'tableCell',
              },
            ],
            type: 'tableRow',
          },
        ],
        type: 'table',
      },
    });
  }
  if (elementTypes.has('columnGroup') && elementTypes.has('column')) {
    blocks.push({
      label: 'columns',
      node: {
        children: [
          {
            children: [{ children: [{ text: 'col1' }], type: 'paragraph' }],
            type: 'column',
          },
          {
            children: [{ children: [{ text: 'col2' }], type: 'paragraph' }],
            type: 'column',
          },
        ],
        type: 'columnGroup',
      },
    });
  }
  return blocks;
}

export function validateBlockAgainstKit(
  block: NodeRec,
  plugins: readonly unknown[],
  schema?: Record<string, unknown>
): boolean {
  try {
    const ed = createEditor({
      initialValue: [structuredClone(block)] as any,
      plugins: plugins as any,
      ...(schema ? { schema } : {}),
    });
    return childrenGet(ed).length > 0;
  } catch {
    return false;
  }
}

export function applyAction(
  editor: Editor,
  action: KernelLawActionKind,
  selection: Selection
): {
  readonly error?: string;
  readonly ok: boolean;
} {
  try {
    if (hasHistory(editor)) historyNewBatch(editor);
    editor.tx((tx) => {
      selectionSet(tx, selection);
    });
    switch (action) {
      case 'insertText': {
        editor.tx((tx) => tx.run(InsertText, { text: 'Z' }));
        break;
      }
      case 'insertBreak': {
        editor.tx((tx) => tx.run(InsertBreak, {}));
        break;
      }
      case 'txBreakInsert': {
        editor.tx((tx) => {
          breakInsert(tx);
        });
        break;
      }
      case 'deleteBackward': {
        editor.tx((tx) => tx.run(Delete, { direction: 'backward' }));
        break;
      }
      case 'deleteForward': {
        editor.tx((tx) => tx.run(Delete, { direction: 'forward' }));
        break;
      }
      case 'deleteSlice': {
        editor.tx((tx) => tx.run(DeleteSlice, { direction: 'backward' }));
        break;
      }
      case 'toggleBold': {
        editor.tx((tx) => tx.run(ToggleMark, { key: 'bold' }));
        break;
      }
    }
    return { ok: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ok: false,
    };
  }
}

export function invokeUndo(editor: Editor): boolean {
  if (hasHistory(editor)) {
    undo(editor);
    return true;
  }
  return false;
}

export function collectAuthoredChangeIds(nodes: readonly unknown[]): string[] {
  const ids = new Set<string>();
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const rec = n as Record<string, unknown>;
    if (Array.isArray(rec.authored)) {
      for (const mark of rec.authored) {
        const change = (mark as Record<string, unknown> | null)?.change;
        if (typeof change === 'string' && !change.startsWith('~edit:')) {
          ids.add(change);
        }
      }
    }
    if (Array.isArray(rec.children)) {
      for (const c of rec.children) walk(c);
    }
  };
  for (const node of nodes) walk(node);
  return [...ids];
}

export function decideAllSuggestions(
  value: readonly Descendant[],
  action: 'accept' | 'reject',
  plugins: readonly unknown[],
  decide: ((editor: unknown, action: 'accept' | 'reject') => void) | undefined,
  schema?: Record<string, unknown>
): readonly Descendant[] {
  const ed = createEditor({
    initialValue: structuredClone(value) as any,
    plugins: plugins as any,
    ...(schema ? { schema } : {}),
  });
  if (!hasPlugin(ed, 'authored')) return childrenGet(ed);
  if (collectAuthoredChangeIds(childrenGet(ed)).length === 0) {
    return childrenGet(ed);
  }
  if (!decide) {
    throw new Error(
      'runKernelLaws: pass `decideSuggestions` when `createSuggestingPlugins` is configured.'
    );
  }
  decide(ed, action);
  return childrenGet(ed);
}

export function checkReopen(
  value: readonly Descendant[],
  plugins: readonly unknown[],
  schema?: Record<string, unknown>
): { readonly error?: string; readonly ok: boolean } {
  try {
    const serialized = structuredClone(value);
    const reopened = createEditor({
      initialValue: serialized as any,
      plugins: plugins as any,
      ...(schema ? { schema } : {}),
    });
    const before = canonicalDoc(serialized);
    const after = canonicalDoc(childrenGet(reopened));
    if (before !== after) {
      return {
        error: `Reopened document diverged from saved value (before=${before.slice(0, 120)}, after=${after.slice(0, 120)})`,
        ok: false,
      };
    }
    return { ok: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ok: false,
    };
  }
}

export function selectionEquals(
  a: Selection | null,
  b: Selection | null
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function makePoint(path: Path, offset: number): Point {
  return { offset, path };
}

export function makeRange(anchor: Point, focus: Point = anchor): Selection {
  return { anchor, focus };
}
