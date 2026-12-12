import { getDefined } from '../../../internal/get-defined';
import {
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../../../internal/root-location';
import { setNodeChange, splitNodeChange } from '../atomic-ops';
import {
  classifyRootChange,
  type DocumentChangeRootClassification,
} from '../classification';
import { DocumentIndex, rootIndexOf } from '../document-index';
import { unwrapNodeChange, wrapChildrenChange } from '../enclosure';
import { cloneJson, jsonEqual, type JsonRecord } from '../json';
import { lazyRootOf, visitRootNames } from '../lazy-root';
import {
  insertNodeChange,
  insertTextChange,
  mergeNodeChange,
  moveNodeChange,
  removeNodeChange,
  removeTextChange,
  replaceChildrenChange,
  RootChange,
} from '../root-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  nodeProps,
  type PreparedTokenSlice,
  tokensEqual,
} from '../tokens';
import {
  applyDeleteTextToChildren,
  applyFormatTextToChildren,
  applyInsertTextToChildren,
  applyV4Steps,
  fromV4TextStream,
  isTextBearingElement,
  toV4TextStream,
} from './apply';
import { applyPropDeltaToRecord, v4RootLifecycle, type V4Step } from './types';

export type ValueElementLocation = Readonly<{
  path: readonly number[];
  root: string;
}>;
export type ValueIdLookup = (id: string) => ValueElementLocation | null;
export type RootSourceIdLookup = (id: string) => readonly number[] | null;
export type LoweredV4Result = Readonly<{
  classifications: ReadonlyMap<string, DocumentChangeRootClassification>;
  createRoots: ReadonlySet<string>;
  deleteRoots: ReadonlySet<string>;
  roots: ReadonlyMap<string, RootChange>;
}>;

const VALUE_ID_LOOKUPS = new WeakMap<JsonEditorValue, ValueIdLookup>();
const ROOT_SOURCE_ID_LOOKUPS = new WeakMap<object, RootSourceIdLookup>();
const COLD_ID_MAPS = new WeakMap<
  JsonEditorValue,
  Map<string, ValueElementLocation>
>();
const LOWERED_CACHE = new WeakMap<
  object,
  WeakMap<JsonEditorValue, LoweredV4Result>
>();
const EMPTY_NUM_SET: ReadonlySet<number> = new Set();

export const registerValueIdLookup = (
  value: JsonEditorValue,
  lookup: ValueIdLookup
) => {
  VALUE_ID_LOOKUPS.set(value, lookup);
};

export const registerRootSourceIdLookup = (
  source: object,
  lookup: RootSourceIdLookup
) => {
  ROOT_SOURCE_ID_LOOKUPS.set(source, lookup);
};

export const getValueIdLookup = (
  value: JsonEditorValue
): ValueIdLookup | undefined => {
  const direct = VALUE_ID_LOOKUPS.get(value);
  if (direct) return direct;
  const mainSource = lazyRootOf(value, 'children');
  const mainLookup = mainSource && ROOT_SOURCE_ID_LOOKUPS.get(mainSource);
  if (!mainLookup) return undefined;
  const rootLookups: Array<readonly [string, RootSourceIdLookup]> = [
    ['main', mainLookup],
  ];
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const rootSource = lazyRootOf(value.roots, root);
      const rootLookup = rootSource && ROOT_SOURCE_ID_LOOKUPS.get(rootSource);
      if (!rootLookup) return undefined;
      rootLookups.push([root, rootLookup]);
    }
  }
  return (id) => {
    for (const [root, lookup] of rootLookups) {
      const path = lookup(id);
      if (path) return { path, root };
    }
    return null;
  };
};

const coldLookupFor = (value: JsonEditorValue): ValueIdLookup => {
  let map = COLD_ID_MAPS.get(value);
  if (!map) {
    const built = new Map<string, ValueElementLocation>();
    const walk = (
      root: string,
      nodes: readonly JsonNode[],
      prefix: readonly number[]
    ) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (!isElementNode(node)) continue;
        const path = [...prefix, i];
        if (typeof node.id === 'string' && node.id.length > 0) {
          built.set(node.id, { path, root });
        }
        walk(root, node.children, path);
      }
    };
    walk('main', value.children, []);
    if (value.roots) {
      for (const root of visitRootNames(value.roots)) {
        const nodes = readNamedRootChildren(value.roots, root);
        if (nodes) walk(root, nodes, []);
      }
    }
    COLD_ID_MAPS.set(value, built);
    map = built;
  }
  return (id) => map.get(id) ?? null;
};

const indexForRoot = (value: JsonEditorValue, root: string): DocumentIndex => {
  if (root === 'main') {
    return lazyRootOf(value, 'children') ?? rootIndexOf(value, 'children');
  }
  if (!value.roots || !Object.hasOwn(value.roots, root)) {
    return DocumentIndex.fromValue([]);
  }
  return lazyRootOf(value.roots, root) ?? rootIndexOf(value.roots, root);
};

type TokenUnit =
  | Readonly<{ ch: string; kind: 'char' }>
  | Readonly<{
      kind: 'token';
      token: ReturnType<DocumentIndex['slice']>['tokens'][number];
    }>;

const expandTokenUnits = (index: DocumentIndex): TokenUnit[] => {
  const units: TokenUnit[] = [];
  for (const token of index.slice(0).tokens) {
    if (token.kind === 'text') {
      for (let i = 0; i < token.text.length; i += 1) {
        units.push({ ch: token.text.charAt(i), kind: 'char' });
      }
    } else {
      units.push({ kind: 'token', token });
    }
  }
  return units;
};

const unitEquals = (a: TokenUnit, b: TokenUnit): boolean =>
  a.kind === 'char' || b.kind === 'char'
    ? a.kind === 'char' && b.kind === 'char' && a.ch === b.ch
    : tokensEqual(a.token, b.token);

const isTextBoundaryUnit = (u: TokenUnit): boolean =>
  u.kind === 'token' &&
  (u.token.kind === 'open' || u.token.kind === 'close') &&
  u.token.nodeKind === 'text';

const streamSliceTokenPositions = (
  index: DocumentIndex,
  children: readonly JsonNode[],
  offset: number,
  length: number
): Set<number> => {
  const positions = new Set<number>();
  const end = offset + length;
  let streamOff = 0;
  for (let idx = 0; idx < children.length; idx += 1) {
    const child = getDefined(children[idx]);
    if (isElementNode(child)) {
      if (streamOff >= offset && streamOff < end) {
        const { from, to } = index.nodeRange([idx]);
        for (let pos = from; pos < to; pos += 1) positions.add(pos);
      }
      streamOff += 1;
    } else {
      const len = child.text.length;
      const ovStart = Math.max(0, offset - streamOff);
      const ovEnd = Math.min(len, end - streamOff);
      if (ovStart < ovEnd) {
        const { from } = index.nodeRange([idx]);
        for (let c = ovStart; c < ovEnd; c += 1) positions.add(from + 1 + c);
      }
      streamOff += len;
    }
  }
  return positions;
};

const alignAroundInlineWrapper = (
  beforeInner: DocumentIndex,
  afterInner: DocumentIndex,
  skipBefore: ReadonlySet<number>,
  skipAfter: ReadonlySet<number>
): RootChange | null => {
  const bUnits = expandTokenUnits(beforeInner);
  const aUnits = expandTokenUnits(afterInner);
  if (
    bUnits.length !== beforeInner.length ||
    aUnits.length !== afterInner.length
  ) {
    return null;
  }
  const bPayload: number[] = [];
  const aPayload: number[] = [];
  for (let i = 0; i < bUnits.length; i += 1) {
    if (!skipBefore.has(i) && !isTextBoundaryUnit(getDefined(bUnits[i]))) {
      bPayload.push(i);
    }
  }
  for (let i = 0; i < aUnits.length; i += 1) {
    if (!skipAfter.has(i) && !isTextBoundaryUnit(getDefined(aUnits[i]))) {
      aPayload.push(i);
    }
  }
  if (bPayload.length !== aPayload.length) return null;
  for (let k = 0; k < bPayload.length; k += 1) {
    if (
      !unitEquals(
        getDefined(bUnits[getDefined(bPayload[k])]),
        getDefined(aUnits[getDefined(aPayload[k])])
      )
    ) {
      return null;
    }
  }
  const sections: number[] = [];
  const data: Array<PreparedTokenSlice | null> = [];
  const pushKeep = (len: number) => {
    if (len <= 0) return;
    if (sections.length >= 2 && sections.at(-1) === -1) {
      sections[sections.length - 2] = getDefined(sections.at(-2)) + len;
    } else {
      sections.push(len, -1);
      data.push(null);
    }
  };
  const pushReplace = (delLen: number, insFrom: number, insTo: number) => {
    const insLen = insTo - insFrom;
    if (delLen === 0 && insLen === 0) return;
    sections.push(delLen, insLen);
    data.push(insLen > 0 ? afterInner.slice(insFrom, insTo) : null);
  };
  let prevBi = 0;
  let prevAi = 0;
  for (let k = 0; k <= bPayload.length; k += 1) {
    const bi = k < bPayload.length ? getDefined(bPayload[k]) : bUnits.length;
    const ai = k < aPayload.length ? getDefined(aPayload[k]) : aUnits.length;
    let gBi = prevBi;
    let gAi = prevAi;
    let gBiEnd = bi;
    let gAiEnd = ai;
    while (
      gBi < gBiEnd &&
      gAi < gAiEnd &&
      !skipBefore.has(gBi) &&
      !skipAfter.has(gAi) &&
      unitEquals(getDefined(bUnits[gBi]), getDefined(aUnits[gAi]))
    ) {
      gBi += 1;
      gAi += 1;
    }
    let suffixKeep = 0;
    while (
      gBiEnd > gBi &&
      gAiEnd > gAi &&
      !skipBefore.has(gBiEnd - 1) &&
      !skipAfter.has(gAiEnd - 1) &&
      unitEquals(getDefined(bUnits[gBiEnd - 1]), getDefined(aUnits[gAiEnd - 1]))
    ) {
      gBiEnd -= 1;
      gAiEnd -= 1;
      suffixKeep += 1;
    }
    pushKeep(gBi - prevBi);
    pushReplace(gBiEnd - gBi, gAi, gAiEnd);
    pushKeep(suffixKeep);
    if (k < bPayload.length) {
      pushKeep(1);
      prevBi = bi + 1;
      prevAi = ai + 1;
    }
  }
  return RootChange.fromSections(sections, data);
};

const inlineChildIndicesChanged = (
  prev: readonly JsonNode[],
  next: readonly JsonNode[]
): boolean => {
  let prevCount = 0;
  for (let i = 0; i < prev.length; i += 1) {
    const p = getDefined(prev[i]);
    if (!isElementNode(p)) continue;
    prevCount += 1;
    const n = next[i];
    if (!n || !isElementNode(n) || p.id !== n.id) return true;
  }
  let nextCount = 0;
  for (const n of next) if (isElementNode(n)) nextCount += 1;
  return prevCount !== nextCount;
};

const propPatchBetween = (before: JsonRecord, after: JsonRecord) => {
  const newProps: JsonRecord = {};
  const oldProps: JsonRecord = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (jsonEqual(before[key], after[key])) continue;
    if (Object.hasOwn(before, key)) oldProps[key] = before[key];
    if (Object.hasOwn(after, key)) newProps[key] = after[key];
  }
  return Object.keys(newProps).length > 0 || Object.keys(oldProps).length > 0
    ? { newProps, oldProps }
    : null;
};

const diffNodeChildren = (
  docIndex: DocumentIndex,
  nodePath: readonly number[],
  before: readonly JsonNode[],
  after: readonly JsonNode[]
): RootChange => {
  const range = docIndex.nodeRange(nodePath);
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    jsonEqual(before[prefix], after[prefix])
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    jsonEqual(
      before[before.length - 1 - suffix],
      after[after.length - 1 - suffix]
    )
  ) {
    suffix += 1;
  }
  const embedAt =
    prefix === 0
      ? range.from + 1
      : prefix < before.length
        ? docIndex.nodeRange([...nodePath, prefix]).from
        : range.to - 1;
  return RootChange.betweenWhole(
    DocumentIndex.fromValue(before.slice(prefix, before.length - suffix)),
    DocumentIndex.fromValue(after.slice(prefix, after.length - suffix))
  ).embed(docIndex.length, embedAt);
};

const collectSubtreeIds = (node: JsonNode, out: string[] = []): string[] => {
  if (!isElementNode(node)) return out;
  if (typeof node.id === 'string' && node.id.length > 0) out.push(node.id);
  for (const child of node.children) collectSubtreeIds(child, out);
  return out;
};

type StepLowerResult = Readonly<{
  afterNode?: JsonElementNode;
  change: RootChange;
  extraInsert?: Readonly<{
    change: RootChange;
    destPath: readonly number[];
    node: JsonElementNode;
    root: string;
  }>;
  inPlace?: boolean;
  insertedSubtree?: Readonly<{
    node: JsonElementNode;
    path: readonly number[];
    root: string;
  }>;
  nodePath?: readonly number[];
  removedIds?: readonly string[];
  root: string;
}>;

const lowerChildStreamStep = (
  docIndex: DocumentIndex,
  loc: ValueElementLocation,
  node: JsonElementNode,
  afterChildren: readonly JsonNode[],
  options: Readonly<{
    align?: (
      beforeFull: DocumentIndex,
      afterFull: DocumentIndex
    ) => RootChange | null;
    inPlace?: boolean;
    removedIds?: readonly string[];
  }> = {}
): StepLowerResult => {
  if (jsonEqual(node.children, afterChildren)) {
    return {
      change: RootChange.empty(docIndex.length),
      inPlace: true,
      root: loc.root,
    };
  }
  const aligned = options.align
    ? options.align(
        DocumentIndex.fromValue(node.children),
        DocumentIndex.fromValue(afterChildren)
      )
    : null;
  return {
    afterNode: { ...node, children: afterChildren },
    change:
      aligned !== null
        ? aligned.embed(docIndex.length, docIndex.nodeRange(loc.path).from + 1)
        : diffNodeChildren(docIndex, loc.path, node.children, afterChildren),
    inPlace: options.inPlace,
    nodePath: loc.path,
    removedIds: options.removedIds,
    root: loc.root,
  };
};

const findTextLeaf = (
  children: readonly JsonNode[],
  offset: number,
  length = 0,
  marks?: JsonRecord
): Readonly<{
  child: JsonNode & { text: string };
  index: number;
  local: number;
}> | null => {
  let cursor = 0;
  for (let i = 0; i < children.length; i += 1) {
    const child = getDefined(children[i]);
    if (isTextNode(child)) {
      const local = offset - cursor;
      if (
        local >= 0 &&
        local + length <= child.text.length &&
        (!marks || jsonEqual(nodeProps(child), marks))
      ) {
        return { child, index: i, local };
      }
      cursor += child.text.length;
    } else {
      cursor += 1;
    }
  }
  return null;
};

type TextStreamStep = Extract<
  V4Step,
  { op: 'delete_text' | 'format_text' | 'insert_text' }
>;

const isTextStreamStep = (step: V4Step): step is TextStreamStep =>
  step.op === 'insert_text' ||
  step.op === 'delete_text' ||
  step.op === 'format_text';

const applyTextStreamRun = (
  children: readonly JsonNode[],
  steps: readonly TextStreamStep[]
): readonly JsonNode[] => {
  let current = children;
  for (const step of steps) {
    if (step.op === 'insert_text') {
      if (step.text.length > 0) {
        current = applyInsertTextToChildren(
          current,
          step.offset,
          step.text,
          step.marks,
          step.target
        ).children;
      }
    } else if (step.op === 'delete_text') {
      if (step.length > 0) {
        current = applyDeleteTextToChildren(
          current,
          step.offset,
          step.length,
          step.target
        ).children;
      }
    } else {
      current = applyFormatTextToChildren(
        current,
        step.offset,
        step.length,
        step,
        step.target
      ).children;
    }
  }
  return current;
};

const lowerSingleStep = (
  getIndex: (root: string) => DocumentIndex,
  lookup: ValueIdLookup,
  step: V4Step
): StepLowerResult | null => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text':
    case 'wrap_inline': {
      const loc = lookup(step.target);
      if (!loc) return null;
      const docIndex = getIndex(loc.root);
      const node = docIndex.node(loc.path);
      if (!isElementNode(node) || node.id !== step.target) return null;
      const before = node.children;

      if (step.op === 'insert_text') {
        if (step.text.length === 0) {
          return {
            change: RootChange.empty(docIndex.length),
            inPlace: true,
            root: loc.root,
          };
        }
        const hit = findTextLeaf(before, step.offset, 0, step.marks ?? {});
        if (hit) {
          const next = before.slice();
          next[hit.index] = {
            ...hit.child,
            text:
              hit.child.text.slice(0, hit.local) +
              step.text +
              hit.child.text.slice(hit.local),
          };
          return {
            afterNode: { ...node, children: next },
            change: insertTextChange(
              docIndex,
              [...loc.path, hit.index],
              hit.local,
              step.text
            ),
            inPlace: true,
            nodePath: loc.path,
            root: loc.root,
          };
        }
        const after = applyInsertTextToChildren(
          before,
          step.offset,
          step.text,
          step.marks,
          step.target
        ).children;
        return lowerChildStreamStep(docIndex, loc, node, after, {
          align:
            before.some(isElementNode) || after.some(isElementNode)
              ? (b, a) =>
                  alignAroundInlineWrapper(
                    b,
                    a,
                    EMPTY_NUM_SET,
                    streamSliceTokenPositions(
                      a,
                      after,
                      step.offset,
                      step.text.length
                    )
                  )
              : undefined,
          inPlace: true,
        });
      }

      if (step.op === 'delete_text') {
        if (step.length === 0) {
          return {
            change: RootChange.empty(docIndex.length),
            inPlace: true,
            root: loc.root,
          };
        }
        const hit = findTextLeaf(before, step.offset, step.length);
        if (hit && step.length < hit.child.text.length) {
          const removed = hit.child.text.slice(
            hit.local,
            hit.local + step.length
          );
          const next = before.slice();
          next[hit.index] = {
            ...hit.child,
            text:
              hit.child.text.slice(0, hit.local) +
              hit.child.text.slice(hit.local + step.length),
          };
          return {
            afterNode: { ...node, children: next },
            change: removeTextChange(
              docIndex,
              [...loc.path, hit.index],
              hit.local,
              removed
            ),
            inPlace: true,
            nodePath: loc.path,
            root: loc.root,
          };
        }
        const after = applyDeleteTextToChildren(
          before,
          step.offset,
          step.length,
          step.target
        ).children;
        return lowerChildStreamStep(docIndex, loc, node, after, {
          align:
            before.some(isElementNode) || after.some(isElementNode)
              ? (b, a) =>
                  alignAroundInlineWrapper(
                    b,
                    a,
                    streamSliceTokenPositions(
                      b,
                      before,
                      step.offset,
                      step.length
                    ),
                    EMPTY_NUM_SET
                  )
              : undefined,
          inPlace: true,
        });
      }

      if (step.op === 'format_text') {
        const formatted = applyFormatTextToChildren(
          before,
          step.offset,
          step.length,
          step,
          step.target
        );
        if (formatted.noop) {
          return {
            change: RootChange.empty(docIndex.length),
            inPlace: true,
            root: loc.root,
          };
        }
        let curDoc = docIndex;
        let composed = RootChange.empty(docIndex.length);
        const append = (next: RootChange) => {
          curDoc = next.apply(curDoc);
          composed = composed.empty ? next : composed.compose(next);
        };
        if (step.length === 0) {
          const only = before[0];
          if (
            before.length === 1 &&
            only &&
            isTextNode(only) &&
            only.text.length === 0
          ) {
            const delta = propPatchBetween(
              nodeProps(only),
              applyPropDeltaToRecord(nodeProps(only), step)
            );
            if (delta) {
              append(
                setNodeChange(
                  curDoc,
                  [...loc.path, 0],
                  delta.newProps,
                  delta.oldProps
                )
              );
            }
          }
        } else {
          const end = step.offset + step.length;
          const splitAt = (targetOff: number) => {
            const curNode = curDoc.node(loc.path);
            if (!isElementNode(curNode)) return;
            let cursor = 0;
            for (let ci = 0; ci < curNode.children.length; ci += 1) {
              const child = getDefined(curNode.children[ci]);
              if (isTextNode(child)) {
                const local = targetOff - cursor;
                if (local > 0 && local < child.text.length) {
                  append(
                    splitNodeChange(
                      curDoc,
                      [...loc.path, ci],
                      local,
                      nodeProps(child)
                    )
                  );
                  return;
                }
                cursor += child.text.length;
              } else {
                cursor += 1;
              }
            }
          };
          splitAt(end);
          splitAt(step.offset);
          const splitNode = curDoc.node(loc.path);
          if (isElementNode(splitNode)) {
            let cursor = 0;
            for (let ci = 0; ci < splitNode.children.length; ci += 1) {
              const child = getDefined(splitNode.children[ci]);
              if (isTextNode(child)) {
                const len = child.text.length;
                if (len > 0 && cursor >= step.offset && cursor + len <= end) {
                  const prevProps = nodeProps(child);
                  const delta = propPatchBetween(
                    prevProps,
                    applyPropDeltaToRecord(prevProps, step)
                  );
                  if (delta) {
                    append(
                      setNodeChange(
                        curDoc,
                        [...loc.path, ci],
                        delta.newProps,
                        delta.oldProps
                      )
                    );
                  }
                }
                cursor += len;
              } else {
                cursor += 1;
              }
            }
            const styledNode = curDoc.node(loc.path);
            if (isElementNode(styledNode)) {
              for (let ci = styledNode.children.length - 1; ci >= 1; ci -= 1) {
                const prev = getDefined(styledNode.children[ci - 1]);
                const cur = getDefined(styledNode.children[ci]);
                if (
                  isTextNode(prev) &&
                  isTextNode(cur) &&
                  jsonEqual(nodeProps(prev), nodeProps(cur))
                ) {
                  append(mergeNodeChange(curDoc, [...loc.path, ci]));
                }
              }
            }
          }
        }
        const finalNode = curDoc.node(loc.path);
        if (
          isElementNode(finalNode) &&
          jsonEqual(finalNode.children, formatted.children)
        ) {
          return {
            afterNode: finalNode,
            change: composed,
            inPlace: true,
            nodePath: loc.path,
            root: loc.root,
          };
        }
        return lowerChildStreamStep(docIndex, loc, node, formatted.children, {
          align: (b, a) =>
            alignAroundInlineWrapper(b, a, EMPTY_NUM_SET, EMPTY_NUM_SET),
          inPlace: true,
        });
      }

      const stream = toV4TextStream(before);
      const wrapped = stream.units.splice(step.offset, step.length);
      stream.units.splice(step.offset, 0, {
        kind: 'inline',
        node: { ...cloneJson(step.node), children: fromV4TextStream(wrapped) },
      });
      const after = fromV4TextStream(stream.units, stream.emptyLeafMarks);
      const wrapperId =
        typeof step.node.id === 'string' && step.node.id.length > 0
          ? step.node.id
          : null;
      const wrapperIdx = after.findIndex(
        (c) =>
          isElementNode(c) &&
          (wrapperId !== null ? c.id === wrapperId : c.type === step.node.type)
      );
      return lowerChildStreamStep(docIndex, loc, node, after, {
        align:
          wrapperIdx === -1
            ? undefined
            : (b, a) => {
                const { from, to } = a.nodeRange([wrapperIdx]);
                return alignAroundInlineWrapper(
                  b,
                  a,
                  EMPTY_NUM_SET,
                  new Set([from, to - 1])
                );
              },
      });
    }

    case 'unwrap_inline': {
      const parentLoc = lookup(step.parent);
      if (!parentLoc) return null;
      const docIndex = getIndex(parentLoc.root);
      const parentNode = docIndex.node(parentLoc.path);
      if (!isElementNode(parentNode)) return null;
      const parentStream = toV4TextStream(parentNode.children);
      const inlineIndex = parentStream.units.findIndex(
        (u) => u.kind === 'inline' && u.node.id === step.id
      );
      if (inlineIndex === -1) return null;
      const inlineUnit = getDefined(parentStream.units[inlineIndex]);
      if (inlineUnit.kind !== 'inline') return null;
      const innerStream = toV4TextStream(inlineUnit.node.children);
      parentStream.units.splice(inlineIndex, 1, ...innerStream.units);
      const after = fromV4TextStream(
        parentStream.units,
        parentStream.units.length === 0
          ? (innerStream.emptyLeafMarks ?? parentStream.emptyLeafMarks)
          : null
      );
      const inlineChildIdx = parentNode.children.findIndex(
        (c) => isElementNode(c) && c.id === step.id
      );
      return lowerChildStreamStep(docIndex, parentLoc, parentNode, after, {
        align:
          inlineChildIdx === -1
            ? undefined
            : (b, a) => {
                const { from, to } = b.nodeRange([inlineChildIdx]);
                return alignAroundInlineWrapper(
                  b,
                  a,
                  new Set([from, to - 1]),
                  EMPTY_NUM_SET
                );
              },
        removedIds: [step.id],
      });
    }

    case 'set_props': {
      const loc = lookup(step.id);
      if (!loc) return null;
      const docIndex = getIndex(loc.root);
      const node = docIndex.node(loc.path);
      if (!isElementNode(node) || node.id !== step.id) return null;
      const beforeProps = nodeProps(node);
      const afterProps = applyPropDeltaToRecord(beforeProps, step, {
        forbidIdMutation: true,
      });
      const delta = propPatchBetween(beforeProps, afterProps);
      return delta
        ? {
            afterNode: { ...afterProps, children: node.children },
            change: setNodeChange(
              docIndex,
              loc.path,
              delta.newProps,
              delta.oldProps
            ),
            inPlace: true,
            nodePath: loc.path,
            root: loc.root,
          }
        : {
            change: RootChange.empty(docIndex.length),
            inPlace: true,
            root: loc.root,
          };
    }

    case 'insert_node': {
      if ('root' in step.to) {
        return {
          change: insertNodeChange(
            getIndex(step.to.root),
            [step.to.index],
            step.node
          ),
          insertedSubtree: {
            node: step.node,
            path: [step.to.index],
            root: step.to.root,
          },
          root: step.to.root,
        };
      }
      const parentLoc = lookup(step.to.id);
      if (!parentLoc) return null;
      const docIndex = getIndex(parentLoc.root);
      if ('index' in step.to) {
        const destPath = [...parentLoc.path, step.to.index];
        return {
          change: insertNodeChange(docIndex, destPath, step.node),
          insertedSubtree: {
            node: step.node,
            path: destPath,
            root: parentLoc.root,
          },
          root: parentLoc.root,
        };
      }
      const parentNode = docIndex.node(parentLoc.path);
      if (!isElementNode(parentNode)) return null;
      const stream = toV4TextStream(parentNode.children);
      stream.units.splice(step.to.offset, 0, {
        kind: 'inline',
        node: cloneJson(step.node),
      });
      return lowerChildStreamStep(
        docIndex,
        parentLoc,
        parentNode,
        fromV4TextStream(stream.units, stream.emptyLeafMarks)
      );
    }

    case 'remove_node': {
      const loc = lookup(step.id);
      if (!loc) return null;
      const docIndex = getIndex(loc.root);
      const removedIds = collectSubtreeIds(docIndex.node(loc.path));
      if (loc.path.length > 1) {
        const parentPath = loc.path.slice(0, -1);
        const parentNode = docIndex.node(parentPath);
        if (isElementNode(parentNode) && isTextBearingElement(parentNode)) {
          const stream = toV4TextStream(parentNode.children);
          const inlineIdx = stream.units.findIndex(
            (u) => u.kind === 'inline' && u.node.id === step.id
          );
          if (inlineIdx !== -1) {
            stream.units.splice(inlineIdx, 1);
            return lowerChildStreamStep(
              docIndex,
              { path: parentPath, root: loc.root },
              parentNode,
              fromV4TextStream(stream.units, stream.emptyLeafMarks),
              { removedIds }
            );
          }
        }
      }
      return {
        change: removeNodeChange(docIndex, loc.path),
        removedIds,
        root: loc.root,
      };
    }

    case 'move_node': {
      const loc = lookup(step.id);
      if (!loc || 'offset' in step.to) return null;
      const srcIdx = getIndex(loc.root);
      const movedNode = srcIdx.node(loc.path);
      if (!isElementNode(movedNode)) return null;
      const destLoc = 'id' in step.to ? lookup(step.to.id) : null;
      if ('id' in step.to && !destLoc) return null;
      const destRoot =
        'root' in step.to ? step.to.root : getDefined(destLoc).root;
      const destPath =
        'root' in step.to
          ? [step.to.index]
          : [...getDefined(destLoc).path, step.to.index];
      if (destRoot === loc.root) {
        const fromParent = loc.path.slice(0, -1);
        const fromIdx = getDefined(loc.path.at(-1));
        const toParent = destPath.slice(0, -1);
        let effectivePath = destPath;
        if (
          toParent.length > fromParent.length &&
          fromParent.every((seg, i) => seg === toParent[i]) &&
          getDefined(toParent[fromParent.length]) > fromIdx
        ) {
          effectivePath = [...destPath];
          effectivePath[fromParent.length] =
            getDefined(effectivePath[fromParent.length]) - 1;
        }
        return {
          change: moveNodeChange(srcIdx, loc.path, destPath),
          insertedSubtree: {
            node: movedNode,
            path: effectivePath,
            root: destRoot,
          },
          root: loc.root,
        };
      }
      return {
        change: removeNodeChange(srcIdx, loc.path),
        extraInsert: {
          change: insertNodeChange(getIndex(destRoot), destPath, movedNode),
          destPath,
          node: movedNode,
          root: destRoot,
        },
        removedIds: collectSubtreeIds(movedNode),
        root: loc.root,
      };
    }

    case 'split_node': {
      const loc = lookup(step.id);
      if (!loc) return null;
      const docIndex = getIndex(loc.root);
      const node = docIndex.node(loc.path);
      if (!isElementNode(node) || node.id !== step.id) return null;
      const rightProps: JsonRecord = { ...cloneJson(nodeProps(node)) };
      if (step.props) {
        for (const [k, v] of Object.entries(step.props)) {
          if (k !== 'id') {
            if (v === undefined) delete rightProps[k];
            else rightProps[k] = cloneJson(v);
          }
        }
      }
      rightProps.id = step.newId;

      if (!isTextBearingElement(node)) {
        return {
          change: splitNodeChange(docIndex, loc.path, step.at, rightProps),
          insertedSubtree: {
            node: { ...rightProps, children: node.children.slice(step.at) },
            path: [...loc.path.slice(0, -1), getDefined(loc.path.at(-1)) + 1],
            root: loc.root,
          },
          root: loc.root,
        };
      }

      const totalLen = node.children.reduce(
        (s, c) => s + (isElementNode(c) ? 1 : c.text.length),
        0
      );
      if (step.at === 0 || step.at === totalLen) {
        const only = node.children[0];
        const emptyLeaf: JsonNode =
          node.children.length === 1 &&
          only &&
          !isElementNode(only) &&
          only.text.length === 0
            ? { ...cloneJson(nodeProps(only)), text: '' }
            : { text: '' };
        const insIdx = step.at === 0 ? 0 : node.children.length;
        const splitIdx = step.at === 0 ? 1 : node.children.length;
        const ins = insertNodeChange(
          docIndex,
          [...loc.path, insIdx],
          emptyLeaf
        );
        return {
          change: ins.compose(
            splitNodeChange(ins.apply(docIndex), loc.path, splitIdx, rightProps)
          ),
          root: loc.root,
        };
      }

      let cursor = 0;
      let splitChildIndex = -1;
      let innerOffset = 0;
      for (let ci = 0; ci < node.children.length; ci += 1) {
        const child = getDefined(node.children[ci]);
        const len = isElementNode(child) ? 1 : child.text.length;
        if (step.at < cursor + len) {
          splitChildIndex = ci;
          innerOffset = step.at - cursor;
          break;
        }
        cursor += len;
        if (step.at === cursor) {
          splitChildIndex = ci + 1;
          break;
        }
      }
      if (splitChildIndex === -1) return null;

      let curDoc = docIndex;
      let composed = RootChange.empty(docIndex.length);
      let elemSplitIndex = splitChildIndex;
      const append = (next: RootChange) => {
        curDoc = next.apply(curDoc);
        composed = composed.empty ? next : composed.compose(next);
      };
      if (innerOffset > 0) {
        const leaf = getDefined(node.children[splitChildIndex]);
        if (!isElementNode(leaf)) {
          append(
            splitNodeChange(
              curDoc,
              [...loc.path, splitChildIndex],
              innerOffset,
              nodeProps(leaf)
            )
          );
          elemSplitIndex = splitChildIndex + 1;
        }
      }
      const refreshed = curDoc.node(loc.path);
      if (isElementNode(refreshed)) {
        const leftLast = refreshed.children[elemSplitIndex - 1];
        const rightFirst = refreshed.children[elemSplitIndex];
        if (leftLast && isElementNode(leftLast)) {
          append(
            insertNodeChange(curDoc, [...loc.path, elemSplitIndex], {
              text: '',
            })
          );
          elemSplitIndex += 1;
        }
        if (rightFirst && isElementNode(rightFirst)) {
          append(
            insertNodeChange(curDoc, [...loc.path, elemSplitIndex], {
              text: '',
            })
          );
        }
      }
      append(splitNodeChange(curDoc, loc.path, elemSplitIndex, rightProps));
      if (loc.path.length > 1) {
        const parentPath = loc.path.slice(0, -1);
        const parentNode = curDoc.node(parentPath);
        if (isElementNode(parentNode) && isTextBearingElement(parentNode)) {
          append(
            insertNodeChange(
              curDoc,
              [...parentPath, getDefined(loc.path.at(-1)) + 1],
              { text: '' }
            )
          );
        }
      }
      return { change: getDefined(composed), root: loc.root };
    }

    case 'join_nodes': {
      const targetLoc = lookup(step.target);
      const sourceLoc = lookup(step.source);
      if (
        !targetLoc ||
        !sourceLoc ||
        targetLoc.root !== sourceLoc.root ||
        sourceLoc.path.length !== targetLoc.path.length ||
        sourceLoc.path.at(-1) !== (targetLoc.path.at(-1) ?? -1) + 1
      ) {
        return null;
      }
      const docIndex = getIndex(targetLoc.root);
      const targetNode = docIndex.node(targetLoc.path);
      const sourceNode = docIndex.node(sourceLoc.path);
      if (!isElementNode(targetNode) || !isElementNode(sourceNode)) return null;
      const merged = mergeNodeChange(docIndex, sourceLoc.path);
      if (
        !isTextBearingElement(targetNode) &&
        !isTextBearingElement(sourceNode)
      ) {
        return {
          change: merged,
          removedIds: [step.source],
          root: targetLoc.root,
        };
      }
      const curDoc = merged.apply(docIndex);
      let composed = merged;
      const boundaryIdx = targetNode.children.length;
      const leftLast = targetNode.children.at(-1);
      const rightFirst = sourceNode.children[0];
      if (
        leftLast &&
        rightFirst &&
        !isElementNode(leftLast) &&
        !isElementNode(rightFirst)
      ) {
        if (
          leftLast.text.length === 0 &&
          targetNode.children.length === 1 &&
          (sourceNode.children.length > 1 || rightFirst.text.length > 0)
        ) {
          composed = composed.compose(
            removeNodeChange(curDoc, [...targetLoc.path, 0])
          );
        } else if (rightFirst.text.length === 0) {
          composed = composed.compose(
            removeNodeChange(curDoc, [...targetLoc.path, boundaryIdx])
          );
        } else if (
          leftLast.text.length === 0 &&
          targetNode.children.length > 1 &&
          rightFirst.text.length > 0
        ) {
          composed = composed.compose(
            removeNodeChange(curDoc, [...targetLoc.path, boundaryIdx - 1])
          );
        } else if (jsonEqual(nodeProps(leftLast), nodeProps(rightFirst))) {
          composed = composed.compose(
            mergeNodeChange(curDoc, [...targetLoc.path, boundaryIdx])
          );
        }
      }
      return {
        change: composed,
        removedIds: [step.source],
        root: targetLoc.root,
      };
    }

    case 'create_root':
    case 'delete_root':
    case 'patch_record': {
      return { change: RootChange.empty(0), root: '' };
    }
    default: {
      return null;
    }
  }
};

type OverlayEntry =
  | { deleted: true }
  | { deleted: false; path?: readonly number[]; pos: number; root: string };

export const lowerV4Steps = (
  steps: readonly V4Step[],
  base: JsonEditorValue,
  cacheKey?: object,
  options?: Readonly<{ lookup?: ValueIdLookup }>
): LoweredV4Result => {
  if (cacheKey) {
    const cached = LOWERED_CACHE.get(cacheKey)?.get(base);
    if (cached) return cached;
  }

  const { createRoots, deleteRoots } = v4RootLifecycle(steps);
  const nonRegisterSteps = steps.filter((step) => step.op !== 'patch_record');
  const roots = new Map<string, RootChange>();
  const classifications = new Map<string, DocumentChangeRootClassification>();
  const cacheResult = (result: LoweredV4Result) => {
    if (cacheKey) {
      let byBase = LOWERED_CACHE.get(cacheKey);
      if (!byBase) {
        byBase = new WeakMap();
        LOWERED_CACHE.set(cacheKey, byBase);
      }
      byBase.set(base, result);
    }
    return result;
  };
  if (nonRegisterSteps.length === 0) {
    return cacheResult(
      Object.freeze({ classifications, createRoots, deleteRoots, roots })
    );
  }

  const registered = getValueIdLookup(base);
  const explicit = options?.lookup;
  let fallbackLookup: ValueIdLookup | null = null;
  const baseLookup: ValueIdLookup = explicit
    ? (id) =>
        explicit(id) ??
        (fallbackLookup ??= registered ?? coldLookupFor(base))(id)
    : (registered ?? coldLookupFor(base));
  const workingIndexes = new Map<string, DocumentIndex>();
  const idOverlay = new Map<string, OverlayEntry>();
  const shiftedRoots = new Set<string>();
  const deletedLiveRoots = new Set<string>();

  const getWorkingIndex = (root: string): DocumentIndex => {
    let idx = workingIndexes.get(root);
    if (!idx) {
      idx = indexForRoot(base, root);
      workingIndexes.set(root, idx);
    }
    return idx;
  };

  const indexSubtreeIntoOverlay = (
    root: string,
    idx: DocumentIndex,
    node: JsonNode,
    path: readonly number[]
  ) => {
    if (!isElementNode(node)) return;
    if (typeof node.id === 'string' && node.id.length > 0) {
      idOverlay.set(node.id, {
        deleted: false,
        path,
        pos: idx.nodeRange(path).from,
        root,
      });
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const child = getDefined(node.children[i]);
      if (isElementNode(child)) {
        indexSubtreeIntoOverlay(root, idx, child, [...path, i]);
      }
    }
  };

  const commitRootStep = (
    root: string,
    stepChange: RootChange,
    nextIdx: DocumentIndex,
    structural: boolean
  ) => {
    const prev = roots.get(root);
    roots.set(root, prev ? prev.compose(stepChange) : stepChange);
    workingIndexes.set(root, nextIdx);
    if (structural) shiftedRoots.add(root);
    if (idOverlay.size === 0) return;
    for (const entry of idOverlay.values()) {
      if (entry.deleted || entry.root !== root) continue;
      const mapped = stepChange.mapPos(entry.pos, 1);
      if (mapped !== null) entry.pos = mapped;
      if (structural) entry.path = undefined;
    }
  };

  const lookup: ValueIdLookup = (id) => {
    const overlay = idOverlay.get(id);
    if (overlay) {
      if (overlay.deleted) return null;
      if (overlay.path) return { path: overlay.path, root: overlay.root };
      const curIdx = getWorkingIndex(overlay.root);
      const hit = curIdx.nodeStartingAt(overlay.pos);
      if (hit?.kind === 'element') {
        const node = curIdx.node(hit.path);
        if (isElementNode(node) && node.id === id) {
          overlay.path = hit.path;
          return { path: hit.path, root: overlay.root };
        }
      }
      return null;
    }
    const baseLoc = baseLookup(id);
    if (!baseLoc || deletedLiveRoots.has(baseLoc.root)) return null;
    if (!shiftedRoots.has(baseLoc.root)) return baseLoc;
    const composed = roots.get(baseLoc.root);
    if (!composed) return baseLoc;
    const curIdx = getWorkingIndex(baseLoc.root);
    const basePos = indexForRoot(base, baseLoc.root).nodeRange(
      baseLoc.path
    ).from;
    for (const assoc of [1, -1] as const) {
      const mappedPos = composed.mapPos(basePos, assoc);
      if (mappedPos === null) continue;
      const hit = curIdx.nodeStartingAt(mappedPos);
      if (hit?.kind === 'element') {
        const node = curIdx.node(hit.path);
        if (isElementNode(node) && node.id === id) {
          return { path: hit.path, root: baseLoc.root };
        }
      }
    }
    return null;
  };

  let allLowered = true;
  const consumedSteps = new Set<number>();
  for (let i = 0; i < nonRegisterSteps.length; i += 1) {
    if (consumedSteps.has(i)) continue;
    const step = getDefined(nonRegisterSteps[i]);
    if (step.op === 'create_root') {
      deletedLiveRoots.delete(step.root);
      workingIndexes.set(step.root, DocumentIndex.fromValue([]));
      shiftedRoots.add(step.root);
      continue;
    }
    if (step.op === 'delete_root') {
      for (const [id, entry] of idOverlay) {
        if (!entry.deleted && entry.root === step.root) {
          idOverlay.set(id, { deleted: true });
        }
      }
      deletedLiveRoots.add(step.root);
      const curIdx = getWorkingIndex(step.root);
      if (!deleteRoots.has(step.root) && curIdx.size > 0) {
        const clear = replaceChildrenChange(curIdx, [], 0, curIdx.size, []);
        const prev = roots.get(step.root);
        roots.set(step.root, prev ? prev.compose(clear) : clear);
      }
      workingIndexes.set(step.root, DocumentIndex.fromValue([]));
      shiftedRoots.add(step.root);
      continue;
    }

    if (
      step.op === 'insert_node' &&
      step.node.children.length === 0 &&
      typeof step.node.id === 'string' &&
      step.node.id.length > 0 &&
      !('offset' in step.to)
    ) {
      const parentLoc = 'id' in step.to ? lookup(step.to.id) : null;
      if ('root' in step.to || parentLoc) {
        const wrapRoot =
          'root' in step.to ? step.to.root : getDefined(parentLoc).root;
        const wrapParentPath =
          'root' in step.to ? [] : getDefined(parentLoc).path;
        const wrapIndex = step.to.index;
        let movedCount = 0;
        while (i + 1 + movedCount < nonRegisterSteps.length) {
          const next = getDefined(nonRegisterSteps[i + 1 + movedCount]);
          if (
            next.op !== 'move_node' ||
            'offset' in next.to ||
            !('id' in next.to) ||
            next.to.id !== step.node.id ||
            next.to.index !== movedCount
          ) {
            break;
          }
          const childLoc = lookup(next.id);
          if (
            !childLoc ||
            childLoc.root !== wrapRoot ||
            childLoc.path.length !== wrapParentPath.length + 1 ||
            !wrapParentPath.every((seg, idx) => childLoc.path[idx] === seg) ||
            childLoc.path.at(-1) !== wrapIndex + movedCount
          ) {
            movedCount = 0;
            break;
          }
          movedCount += 1;
        }
        if (movedCount > 0) {
          const curIdx = getWorkingIndex(wrapRoot);
          const wrapChange = wrapChildrenChange(
            curIdx,
            wrapParentPath,
            wrapIndex,
            movedCount,
            nodeProps(step.node)
          );
          const nextIdx = wrapChange.apply(curIdx);
          commitRootStep(wrapRoot, wrapChange, nextIdx, true);
          const wrapperPath = [...wrapParentPath, wrapIndex];
          indexSubtreeIntoOverlay(
            wrapRoot,
            nextIdx,
            nextIdx.node(wrapperPath),
            wrapperPath
          );
          i += movedCount;
          continue;
        }
      }
    }

    if (step.op === 'move_node' && !('offset' in step.to)) {
      const firstLoc = lookup(step.id);
      if (firstLoc && firstLoc.path.length >= 2 && firstLoc.path.at(-1) === 0) {
        const unwrapRoot = firstLoc.root;
        const wrapperPath = firstLoc.path.slice(0, -1);
        const curIdx = getWorkingIndex(unwrapRoot);
        const wrapperNode = curIdx.node(wrapperPath);
        if (
          isElementNode(wrapperNode) &&
          typeof wrapperNode.id === 'string' &&
          wrapperNode.id.length > 0 &&
          wrapperNode.children.length > 0 &&
          !isTextBearingElement(wrapperNode)
        ) {
          const parentPath = wrapperPath.slice(0, -1);
          const wrapperIdx = getDefined(wrapperPath.at(-1));
          const parentNode =
            parentPath.length > 0 ? curIdx.node(parentPath) : null;
          const parentId =
            parentNode &&
            isElementNode(parentNode) &&
            typeof parentNode.id === 'string'
              ? parentNode.id
              : null;
          const childCount = wrapperNode.children.length;
          const baseDestIndex =
            step.to.index === wrapperIdx || step.to.index === wrapperIdx + 1
              ? step.to.index
              : -1;
          let allMoved =
            baseDestIndex !== -1 &&
            (parentPath.length === 0 || parentId !== null) &&
            i + childCount < nonRegisterSteps.length;
          for (let j = 0; allMoved && j < childCount; j += 1) {
            const moveStep = getDefined(nonRegisterSteps[i + j]);
            const child = getDefined(wrapperNode.children[j]);
            const destOk =
              moveStep.op === 'move_node' &&
              !('offset' in moveStep.to) &&
              isElementNode(child) &&
              child.id === moveStep.id &&
              (parentPath.length === 0
                ? 'root' in moveStep.to &&
                  moveStep.to.root === unwrapRoot &&
                  moveStep.to.index === baseDestIndex + j
                : 'id' in moveStep.to &&
                  moveStep.to.id === parentId &&
                  moveStep.to.index === baseDestIndex + j);
            if (!destOk) allMoved = false;
          }
          let remIdx = -1;
          if (allMoved) {
            for (
              let scan = i + childCount;
              scan < nonRegisterSteps.length;
              scan += 1
            ) {
              if (consumedSteps.has(scan)) continue;
              const candidate = getDefined(nonRegisterSteps[scan]);
              if (
                candidate.op === 'remove_node' &&
                candidate.id === wrapperNode.id
              ) {
                remIdx = scan;
                break;
              }
              if (
                candidate.op !== 'set_props' ||
                candidate.id === wrapperNode.id
              ) {
                break;
              }
            }
          }
          if (remIdx !== -1) {
            const unwrapChange = unwrapNodeChange(curIdx, wrapperPath);
            const nextIdx = unwrapChange.apply(curIdx);
            idOverlay.set(wrapperNode.id, { deleted: true });
            commitRootStep(unwrapRoot, unwrapChange, nextIdx, true);
            consumedSteps.add(remIdx);
            i += childCount - 1;
            continue;
          }
        }
      }
    }

    let lowered: StepLowerResult | null = null;
    if (isTextStreamStep(step)) {
      let runEnd = i + 1;
      while (runEnd < nonRegisterSteps.length) {
        const next = getDefined(nonRegisterSteps[runEnd]);
        if (!isTextStreamStep(next) || next.target !== step.target) break;
        runEnd += 1;
      }
      if (runEnd > i + 1) {
        const loc = lookup(step.target);
        const docIndex = loc ? getWorkingIndex(loc.root) : null;
        const node = loc && docIndex ? docIndex.node(loc.path) : null;
        if (
          loc &&
          docIndex &&
          node &&
          isElementNode(node) &&
          node.id === step.target
        ) {
          const run = nonRegisterSteps.slice(i, runEnd) as TextStreamStep[];
          const after = applyTextStreamRun(node.children, run);
          if (jsonEqual(node.children, after)) {
            i = runEnd - 1;
            continue;
          }
          if (
            !node.children.some(isElementNode) &&
            run.every((s) => s.op !== 'format_text')
          ) {
            lowered = lowerChildStreamStep(docIndex, loc, node, after, {
              inPlace: true,
            });
            i = runEnd - 1;
          }
        }
      }
    }
    lowered ??= lowerSingleStep(getWorkingIndex, lookup, step);

    if (!lowered) {
      allLowered = false;
      break;
    }
    if (lowered.removedIds) {
      for (const id of lowered.removedIds) idOverlay.set(id, { deleted: true });
    }
    if (lowered.root.length > 0 && !lowered.change.empty) {
      const curIdx = getWorkingIndex(lowered.root);
      const prevNode =
        lowered.afterNode && lowered.nodePath?.length
          ? curIdx.node(lowered.nodePath)
          : null;
      const nextIdx =
        lowered.afterNode && lowered.nodePath?.length
          ? curIdx.withSplicedNodes(
              lowered.nodePath.slice(0, -1),
              getDefined(lowered.nodePath.at(-1)),
              1,
              [lowered.afterNode]
            )
          : lowered.change.apply(curIdx);
      const structural =
        !lowered.inPlace ||
        (lowered.afterNode !== undefined &&
          prevNode !== null &&
          isElementNode(prevNode) &&
          inlineChildIndicesChanged(
            prevNode.children,
            lowered.afterNode.children
          ));
      commitRootStep(lowered.root, lowered.change, nextIdx, structural);

      if (lowered.afterNode && lowered.nodePath && structural) {
        for (let ci = 0; ci < lowered.afterNode.children.length; ci += 1) {
          const child = getDefined(lowered.afterNode.children[ci]);
          if (isElementNode(child)) {
            indexSubtreeIntoOverlay(lowered.root, nextIdx, child, [
              ...lowered.nodePath,
              ci,
            ]);
          }
        }
      } else if (lowered.insertedSubtree) {
        indexSubtreeIntoOverlay(
          lowered.insertedSubtree.root,
          nextIdx,
          lowered.insertedSubtree.node,
          lowered.insertedSubtree.path
        );
      } else if (step.op === 'split_node') {
        const leftLoc = lookup(step.id);
        if (leftLoc) {
          const parentPath = leftLoc.path.slice(0, -1);
          const leftIdx = getDefined(leftLoc.path.at(-1));
          for (const offset of [1, 2] as const) {
            const sibPath = [...parentPath, leftIdx + offset];
            const sibNode = nextIdx.find(sibPath);
            if (
              sibNode &&
              isElementNode(sibNode) &&
              sibNode.id === step.newId
            ) {
              indexSubtreeIntoOverlay(lowered.root, nextIdx, sibNode, sibPath);
              break;
            }
          }
        }
      }
    }
    if (lowered.extraInsert) {
      const { change, destPath, node, root } = lowered.extraInsert;
      const destNext = change.apply(getWorkingIndex(root));
      commitRootStep(root, change, destNext, true);
      indexSubtreeIntoOverlay(root, destNext, node, destPath);
    }
  }

  if (allLowered) {
    for (const [root, change] of roots) {
      if (change.empty || deleteRoots.has(root)) roots.delete(root);
      else {
        classifications.set(
          root,
          classifyRootChange(
            change,
            indexForRoot(base, root),
            getWorkingIndex(root)
          )
        );
      }
    }
    return cacheResult(
      Object.freeze({ classifications, createRoots, deleteRoots, roots })
    );
  }

  roots.clear();
  classifications.clear();
  const after = applyV4Steps(base, nonRegisterSteps);
  const touchedRoots =
    base.roots === after.roots
      ? new Set<string>(['main'])
      : new Set<string>([
          'main',
          ...visitRootNames(base.roots),
          ...visitRootNames(after.roots),
        ]);
  for (const root of touchedRoots) {
    if (deleteRoots.has(root)) continue;
    const beforeLazy =
      root === 'main'
        ? lazyRootOf(base, 'children')
        : lazyRootOf(base.roots, root);
    const afterLazy =
      root === 'main'
        ? lazyRootOf(after, 'children')
        : lazyRootOf(after.roots, root);
    if (beforeLazy !== undefined && beforeLazy === afterLazy) continue;
    if (
      beforeLazy === undefined &&
      afterLazy === undefined &&
      readDocumentRootChildren(base, root) ===
        readDocumentRootChildren(after, root)
    ) {
      continue;
    }
    const beforeIndex = indexForRoot(base, root);
    const afterIndex = DocumentIndex.fromValue(
      readDocumentRootChildren(after, root) ?? []
    );
    const rootChange = RootChange.betweenChangedBlocks(
      beforeIndex,
      afterIndex,
      {
        root: root === 'main' ? null : root,
      }
    );
    if (!rootChange.empty) {
      roots.set(root, rootChange);
      classifications.set(
        root,
        classifyRootChange(rootChange, beforeIndex, afterIndex)
      );
    }
  }
  return cacheResult(
    Object.freeze({ classifications, createRoots, deleteRoots, roots })
  );
};
