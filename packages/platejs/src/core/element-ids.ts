import type { Editor } from './editor-types';
import { failErr, getOrInit } from './plugin-utils';
import { countWork } from './ports';
import { type CompiledSchema, findElement } from './schema';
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
  for (const list of Object.values(doc.roots ?? {})) visitIds(list, add);
  return ids;
}

function assignIds(
  nodes: readonly Descendant[],
  claim: (id?: string) => string
): readonly Descendant[] {
  let out: Descendant[] | undefined;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!isElementNode(n)) continue;
    const id = claim(n.id);
    const children = assignIds(n.children, claim);
    if (id !== n.id || children !== n.children) {
      (out ??= nodes.slice())[i] = { ...n, children, id };
    }
  }
  return out ?? nodes;
}

function fillElementIds(doc: DocumentValue): DocumentValue {
  const reserved = collectIds(doc);
  const seen = new Set<string>();
  let seq = 0;
  const claim = (orig?: string) => {
    let id = orig;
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
        Object.entries(doc.roots).map(([k, v]) => [k, assignIds(v, claim)])
      )
    : undefined;
  return children === doc.children && !roots
    ? doc
    : { ...doc, children, ...(roots && { roots }) };
}

const parsedIdTypes =
  /*#__PURE__*/
  new WeakMap<Editor, Set<string>>();

export function requireParsedIds(editor: Editor, type: string) {
  const types = getOrInit(parsedIdTypes, editor, () => new Set());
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
  const needs = (nodes: readonly Descendant[]) =>
    findElement(nodes, (n) => (types.has(n.type) ? true : null)) !== null;
  const { children, roots } = parsed.document;
  return needs(children) || Object.values(roots ?? {}).some(needs)
    ? Object.freeze({ ...parsed, document: fillElementIds(parsed.document) })
    : parsed;
}

function createElementIdIndex(initial: DocumentValue) {
  const ids = collectIds(initial);
  countWork('id.indexNode', ids.size);
  let prefix: string | undefined;
  let seq = 0;
  return (deterministic: boolean) => {
    let changes: Map<string, boolean> | undefined;
    let fill = 0;
    const has = (id: string) => changes?.get(id) ?? ids.has(id);
    const change = (id: string, live: boolean) =>
      (changes ??= new Map()).set(id, live);
    const release = (id: string) => change(id, false);
    const claim = (orig?: string) => {
      if (orig !== undefined && (typeof orig !== 'string' || !orig)) {
        failErr('Element property "id" must be a non-empty string.');
      }
      let id = orig;
      if (id === undefined || has(id)) {
        if (!deterministic && !prefix) {
          countWork('id.generatorDraw');
          prefix =
            globalThis.crypto?.randomUUID?.() ??
            `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
        }
        do {
          if (deterministic) {
            id = `fill.${fill}`;
            fill += 1;
          } else {
            id = `${prefix}.${seq}`;
            seq += 1;
          }
        } while (has(id));
      }
      change(id, true);
      return id;
    };
    return {
      commit() {
        if (!changes) return;
        for (const [id, live] of changes) {
          if (live) ids.add(id);
          else ids.delete(id);
        }
      },
      fill: fillElementIds,
      prepare(doc: DocumentValue, step: Step): Step {
        const k = step.kind;
        if (k === 'spliceChildren') {
          visitIds(step.removed, release);
          const insert = assignIds(step.insert, claim);
          return insert === step.insert ? step : { ...step, insert };
        }
        if (k === 'rootOp') {
          if (step.prev) visitIds(step.prev, release);
          if (!step.next) return step;
          const next = assignIds(step.next, claim);
          return next === step.next ? step : { ...step, next };
        }
        if (k === 'splitNode' || k === 'joinNodes') {
          const n = getNodeAtDoc(doc, step.path, step.root);
          if (!isElementNode(n)) return step;
          if (k === 'joinNodes') {
            if (n.id) release(n.id);
            return step;
          }
          return {
            ...step,
            props: {
              ...step.props,
              id: claim(step.props?.id as string | undefined),
            },
          };
        }
        if (
          k === 'setProps' &&
          Object.hasOwn(step.next, 'id') &&
          step.next.id !== step.prev.id
        ) {
          failErr('Element property "id" cannot be changed.');
        }
        return step;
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

export function decisionRepairs(
  doc: DocumentValue,
  steps: readonly Step[],
  schema: CompiledSchema,
  draft?: ElementIdDraft
) {
  const repairs: Step[] = [];
  if (
    !steps.some(
      (s) => s.kind === 'recordOp' && s.collection === 'authored-verdicts'
    )
  ) {
    return repairs;
  }
  let ids = draft;
  const seen = new Set<ElementNode>();
  for (const s of steps) {
    if (s.kind !== 'spliceChildren' || !s.path.length || !s.removed.length) {
      continue;
    }
    const p = getNodeAtDoc(doc, s.path, s.root);
    if (!isElementNode(p) || seen.has(p)) continue;
    seen.add(p);
    const min = schema.element(p.type)?.contentMin ?? 0;
    if (p.children.length >= min) continue;
    ids ??= createElementIdIndex(doc)(true);
    repairs.push(
      ids.prepare(doc, {
        index: p.children.length,
        insert: Array.from({ length: min - p.children.length }, () =>
          schema.createDefaultChild(p.type)
        ),
        kind: 'spliceChildren',
        path: s.path,
        removed: [],
        ...(s.root && { root: s.root }),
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
