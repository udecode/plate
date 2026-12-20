import type { Editor } from './editor-types';
import { countWork } from './ports';
import type { CompiledSchema } from './schema';
import { getNodeAtDoc } from './steps';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type Step,
} from './types';

function visitIds(nodes: readonly Descendant[], visit: (id: string) => void) {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (node.id !== undefined) visit(node.id);
    visitIds(node.children, visit);
  }
}

function collectIds(doc: DocumentValue) {
  const ids = new Set<string>();
  const add = (id: string) => ids.add(id);
  visitIds(doc.children, add);
  for (const children of Object.values(doc.roots ?? {})) {
    visitIds(children, add);
  }
  return ids;
}

function assignIds(
  nodes: readonly Descendant[],
  claim: (id?: string) => string
): readonly Descendant[] {
  let result: Descendant[] | undefined;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const id = claim(node.id);
    const children: readonly Descendant[] = assignIds(node.children, claim);
    if (id !== node.id || children !== node.children) {
      result ??= nodes.slice();
      result[i] = { ...node, children, id };
    }
  }
  return result ?? nodes;
}

function fillElementIds(doc: DocumentValue): DocumentValue {
  const reserved = collectIds(doc);
  const seen = new Set<string>();
  let seq = 0;
  const claim = (original?: string) => {
    let id = original;
    if (!id || seen.has(id)) {
      do {
        id = `fill.${seq}`;
        seq += 1;
      } while (reserved.has(id));
    }
    seen.add(id);
    return id;
  };
  const children = assignIds(doc.children, claim);
  const roots = doc.roots
    ? Object.fromEntries(
        Object.entries(doc.roots).map(([name, nodes]) => [
          name,
          assignIds(nodes, claim),
        ])
      )
    : undefined;
  return children === doc.children && !roots
    ? doc
    : { ...doc, children, ...(roots ? { roots } : {}) };
}

const parsedIdTypes = new WeakMap<Editor, Set<string>>();

export function requireParsedIds(editor: Editor, type: string) {
  const types = parsedIdTypes.get(editor) ?? new Set<string>();
  parsedIdTypes.set(editor, types);
  types.add(type);
  return () => {
    types.delete(type);
  };
}

export function withParsedIds<T extends { readonly document: DocumentValue }>(
  editor: Editor,
  parsed: T
): T {
  const types = parsedIdTypes.get(editor);
  if (!types?.size) return parsed;
  const needsIds = (nodes: readonly Descendant[]): boolean =>
    nodes.some(
      (node) =>
        isElementNode(node) && (types.has(node.type) || needsIds(node.children))
    );
  const { children, roots } = parsed.document;
  if (!needsIds(children) && !Object.values(roots ?? {}).some(needsIds)) {
    return parsed;
  }
  return Object.freeze({
    ...parsed,
    document: fillElementIds(parsed.document),
  });
}

// Only structural steps touch the index. A failed draft discards its changes.
function createElementIdIndex(initial: DocumentValue) {
  const ids = collectIds(initial);
  countWork('id.indexNode', ids.size);
  let prefix: string | undefined;
  let seq = 0;
  return (deterministic: boolean) => {
    let changes: Map<string, boolean> | undefined;
    let fill = 0;
    const has = (id: string) => changes?.get(id) ?? ids.has(id);
    const change = (id: string, value: boolean) =>
      (changes ??= new Map()).set(id, value);
    const release = (id: string) => change(id, false);
    const claim = (original?: string) => {
      let id = original;
      if (id !== undefined && (typeof id !== 'string' || !id)) {
        throw new Error('Element property "id" must be a non-empty string.');
      }
      if (id === undefined || has(id)) {
        if (deterministic) {
          do {
            id = `fill.${fill}`;
            fill += 1;
          } while (has(id));
        } else {
          if (!prefix) {
            countWork('id.generatorDraw');
            prefix =
              globalThis.crypto?.randomUUID?.() ??
              `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
          }
          do {
            id = `${prefix}.${seq}`;
            seq += 1;
          } while (has(id));
        }
      }
      change(id, true);
      return id;
    };
    return {
      fill: fillElementIds,
      commit() {
        if (changes) {
          for (const [id, live] of changes) {
            if (live) ids.add(id);
            else ids.delete(id);
          }
        }
      },
      prepare(doc: DocumentValue, step: Step): Step {
        switch (step.kind) {
          case 'spliceChildren': {
            visitIds(step.removed, release);
            const insert = assignIds(step.insert, claim);
            return insert === step.insert ? step : { ...step, insert };
          }
          case 'rootOp': {
            if (step.prev) visitIds(step.prev, release);
            if (!step.next) return step;
            const next = assignIds(step.next, claim);
            return next === step.next ? step : { ...step, next };
          }
          case 'splitNode': {
            const node = getNodeAtDoc(doc, step.path, step.root);
            if (!node || !isElementNode(node)) return step;
            const id = claim(step.props?.id as string | undefined);
            return { ...step, props: { ...step.props, id } };
          }
          case 'joinNodes': {
            const node = getNodeAtDoc(doc, step.path, step.root);
            if (node && isElementNode(node) && node.id) release(node.id);
            return step;
          }
          case 'setProps': {
            if (
              Object.hasOwn(step.next, 'id') &&
              step.next.id !== step.prev.id
            ) {
              throw new Error('Element property "id" cannot be changed.');
            }
            return step;
          }
          default: {
            return step;
          }
        }
      },
      replace(doc: DocumentValue) {
        changes = new Map();
        for (const id of ids) release(id);
        for (const id of collectIds(doc)) change(id, true);
      },
    };
  };
}

export type ElementIdDraft = ReturnType<
  ReturnType<typeof createElementIdIndex>
>;

// Concurrent decisions can each leave enough children locally but violate the
// minimum when merged. Materialize the same missing children on peers and room.
export function decisionRepairs(
  doc: DocumentValue,
  steps: readonly Step[],
  schema: CompiledSchema,
  draft?: ElementIdDraft
) {
  let ids = draft;
  const repairs: Step[] = [];
  if (
    !steps.some(
      (s) => s.kind === 'recordOp' && s.collection === 'authored-verdicts'
    )
  ) {
    return repairs;
  }
  const seen = new Set<ElementNode>();
  for (const step of steps) {
    if (
      step.kind !== 'spliceChildren' ||
      !step.path.length ||
      !step.removed.length
    ) {
      continue;
    }
    const parent = getNodeAtDoc(doc, step.path, step.root);
    if (!parent || !isElementNode(parent) || seen.has(parent)) continue;
    seen.add(parent);
    const min = schema.element(parent.type)?.contentMin ?? 0;
    if (parent.children.length >= min) continue;
    const insert = Array.from({ length: min - parent.children.length }, () =>
      schema.createDefaultChild(parent.type)
    );
    ids ??= createElementIdIndex(doc)(true);
    repairs.push(
      ids.prepare(doc, {
        kind: 'spliceChildren',
        path: step.path,
        index: parent.children.length,
        ...(step.root ? { root: step.root } : {}),
        removed: [],
        insert,
      })
    );
  }
  return repairs;
}

export const elementIdServices = {
  createElementIdIndex,
  decisionRepairs,
  fillElementIds,
};
