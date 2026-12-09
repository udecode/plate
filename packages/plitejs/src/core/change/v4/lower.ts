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
  type ChildRun,
  insertNodeChange,
  insertTextChange,
  mergeNodeChange,
  moveNodeChange,
  removeNodeChange,
  removeTextChange,
  replaceChildRunsChange,
  RootChange,
  type RootChangeJson,
} from '../root-change';
import {
  closeToken,
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  nodeProps,
  openToken,
  PreparedTokenSlice,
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

const VALUE_ID_LOOKUPS = new WeakMap<JsonEditorValue, ValueIdLookup>();
const ROOT_SOURCE_ID_LOOKUPS = new WeakMap<object, RootSourceIdLookup>();
const COLD_ID_MAPS = new WeakMap<
  JsonEditorValue,
  Map<string, ValueElementLocation>
>();

/**
 * Attach an O(log N) element ID lookup to an indexed snapshot value so sparse
 * v4 lowering never scans unchanged blocks.
 */
export const registerValueIdLookup = (
  value: JsonEditorValue,
  lookup: ValueIdLookup
) => {
  VALUE_ID_LOOKUPS.set(value, lookup);
};

/**
 * Attach an O(log N) element ID lookup to an indexed root `DocumentIndex` so
 * snapshots sharing that root never retain per-version value/record tables.
 */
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

  return (id: string) => map.get(id) ?? null;
};

export type LoweredV4Result = Readonly<{
  classifications: ReadonlyMap<string, DocumentChangeRootClassification>;
  createRoots: ReadonlySet<string>;
  deleteRoots: ReadonlySet<string>;
  roots: ReadonlyMap<string, RootChange>;
}>;

const LOWERED_CACHE = new WeakMap<
  object,
  WeakMap<JsonEditorValue, LoweredV4Result>
>();

const indexForRoot = (value: JsonEditorValue, root: string): DocumentIndex => {
  if (root === 'main') {
    return lazyRootOf(value, 'children') ?? rootIndexOf(value, 'children');
  }

  const { roots } = value;

  if (!roots || !Object.hasOwn(roots, root)) {
    return DocumentIndex.fromValue([]);
  }

  return lazyRootOf(roots, root) ?? rootIndexOf(roots, root);
};

const expandTokenUnits = (
  index: DocumentIndex
): Array<
  | Readonly<{ ch: string; kind: 'char' }>
  | Readonly<{
      kind: 'token';
      token: ReturnType<DocumentIndex['slice']>['tokens'][number];
    }>
> => {
  const units: Array<
    | Readonly<{ ch: string; kind: 'char' }>
    | Readonly<{
        kind: 'token';
        token: ReturnType<DocumentIndex['slice']>['tokens'][number];
      }>
  > = [];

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

const unitEquals = (
  a: ReturnType<typeof expandTokenUnits>[number],
  b: ReturnType<typeof expandTokenUnits>[number]
): boolean => {
  if (a.kind === 'char' || b.kind === 'char') {
    return a.kind === 'char' && b.kind === 'char' && a.ch === b.ch;
  }

  return tokensEqual(a.token, b.token);
};

const isTextBoundaryUnit = (
  unit: ReturnType<typeof expandTokenUnits>[number]
): boolean =>
  unit.kind === 'token' &&
  (unit.token.kind === 'open' || unit.token.kind === 'close') &&
  unit.token.nodeKind === 'text';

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
    const child = children[idx];

    if (isElementNode(child)) {
      if (streamOff >= offset && streamOff < end) {
        const range = index.nodeRange([idx]);

        for (let pos = range.from; pos < range.to; pos += 1) {
          positions.add(pos);
        }
      }
      streamOff += 1;
    } else {
      const len = child.text.length;

      if (len > 0) {
        const ovStart = Math.max(0, offset - streamOff);
        const ovEnd = Math.min(len, end - streamOff);

        if (ovStart < ovEnd) {
          const range = index.nodeRange([idx]);

          for (let c = ovStart; c < ovEnd; c += 1) {
            positions.add(range.from + 1 + c);
          }
        }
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
  const beforeUnits = expandTokenUnits(beforeInner);
  const afterUnits = expandTokenUnits(afterInner);

  if (
    beforeUnits.length !== beforeInner.length ||
    afterUnits.length !== afterInner.length
  ) {
    return null;
  }

  const beforePayload: number[] = [];
  const afterPayload: number[] = [];

  for (let i = 0; i < beforeUnits.length; i += 1) {
    if (skipBefore.has(i) || isTextBoundaryUnit(beforeUnits[i])) continue;
    beforePayload.push(i);
  }
  for (let i = 0; i < afterUnits.length; i += 1) {
    if (skipAfter.has(i) || isTextBoundaryUnit(afterUnits[i])) continue;
    afterPayload.push(i);
  }

  if (beforePayload.length !== afterPayload.length) return null;
  for (let k = 0; k < beforePayload.length; k += 1) {
    if (
      !unitEquals(beforeUnits[beforePayload[k]], afterUnits[afterPayload[k]])
    ) {
      return null;
    }
  }

  const sections: number[] = [];
  const data: Array<PreparedTokenSlice | null> = [];
  const pushKeep = (len: number) => {
    if (len <= 0) return;
    if (sections.length >= 2 && sections.at(-1) === -1) {
      sections[sections.length - 2] += len;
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

  for (let k = 0; k <= beforePayload.length; k += 1) {
    const bi = k < beforePayload.length ? beforePayload[k] : beforeUnits.length;
    const ai = k < afterPayload.length ? afterPayload[k] : afterUnits.length;
    let gBi = prevBi;
    let gAi = prevAi;
    let gBiEnd = bi;
    let gAiEnd = ai;

    while (
      gBi < gBiEnd &&
      gAi < gAiEnd &&
      !skipBefore.has(gBi) &&
      !skipAfter.has(gAi) &&
      unitEquals(beforeUnits[gBi], afterUnits[gAi])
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
      unitEquals(beforeUnits[gBiEnd - 1], afterUnits[gAiEnd - 1])
    ) {
      gBiEnd -= 1;
      gAiEnd -= 1;
      suffixKeep += 1;
    }

    pushKeep(gBi - prevBi);
    pushReplace(gBiEnd - gBi, gAi, gAiEnd);
    pushKeep(suffixKeep);

    if (k < beforePayload.length) {
      pushKeep(1);
      prevBi = bi + 1;
      prevAi = ai + 1;
    }
  }

  return RootChange.fromSections(sections, data);
};

const inlineChildIndicesChanged = (
  prevChildren: readonly JsonNode[],
  nextChildren: readonly JsonNode[]
): boolean => {
  let prevInlineCount = 0;

  for (let i = 0; i < prevChildren.length; i += 1) {
    const prev = prevChildren[i];

    if (!isElementNode(prev)) continue;
    prevInlineCount += 1;
    const next = nextChildren[i];

    if (!next || !isElementNode(next) || prev.id !== next.id) {
      return true;
    }
  }

  let nextInlineCount = 0;

  for (const next of nextChildren) {
    if (isElementNode(next)) nextInlineCount += 1;
  }

  return prevInlineCount !== nextInlineCount;
};

/**
 * Compute a sparse `RootChange` for a single v4 step directly on a
 * `DocumentIndex`, touching ONLY the target element/parent in O(log N) without
 * scanning unchanged sibling blocks. Returns `null` when a multi-root move or
 * complex structural case should fall back to general lowering.
 */
const lowerSingleStepSparselyOnIndex = (
  getIndex: (root: string) => DocumentIndex,
  lookup: ValueIdLookup,
  step: V4Step
): Readonly<{
  afterNode?: JsonElementNode;
  change: RootChange;
  nodePath?: readonly number[];
  root: string;
}> | null => {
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

      const beforeChildren = node.children;
      let afterChildren: JsonNode[];

      if (step.op === 'insert_text') {
        if (step.text.length === 0) {
          return { change: RootChange.empty(docIndex.length), root: loc.root };
        }
        if (beforeChildren.length === 1 && isTextNode(beforeChildren[0])) {
          const leaf = beforeChildren[0];
          const { text: leafText, ...leafMarks } = leaf;
          const stepMarks = step.marks ?? {};

          if (
            step.offset >= 0 &&
            step.offset <= leafText.length &&
            jsonEqual(leafMarks, stepMarks)
          ) {
            const nextLeaf = {
              ...leaf,
              text:
                leafText.slice(0, step.offset) +
                step.text +
                leafText.slice(step.offset),
            };

            return {
              afterNode: { ...node, children: [nextLeaf] },
              change: insertTextChange(
                docIndex,
                [...loc.path, 0],
                step.offset,
                step.text
              ),
              nodePath: loc.path,
              root: loc.root,
            };
          }
        }
        afterChildren = applyInsertTextToChildren(
          beforeChildren,
          step.offset,
          step.text,
          step.marks,
          step.target
        ).children;
      } else if (step.op === 'delete_text') {
        if (step.length === 0) {
          return { change: RootChange.empty(docIndex.length), root: loc.root };
        }
        if (beforeChildren.length === 1 && isTextNode(beforeChildren[0])) {
          const leaf = beforeChildren[0];

          if (
            step.offset >= 0 &&
            step.offset + step.length <= leaf.text.length &&
            step.length < leaf.text.length
          ) {
            const removed = leaf.text.slice(
              step.offset,
              step.offset + step.length
            );
            const nextLeaf = {
              ...leaf,
              text:
                leaf.text.slice(0, step.offset) +
                leaf.text.slice(step.offset + step.length),
            };

            return {
              afterNode: { ...node, children: [nextLeaf] },
              change: removeTextChange(
                docIndex,
                [...loc.path, 0],
                step.offset,
                removed
              ),
              nodePath: loc.path,
              root: loc.root,
            };
          }
        }
        afterChildren = applyDeleteTextToChildren(
          beforeChildren,
          step.offset,
          step.length,
          step.target
        ).children;
      } else if (step.op === 'format_text') {
        const formatted = applyFormatTextToChildren(
          beforeChildren,
          step.offset,
          step.length,
          step,
          step.target
        );

        if (formatted.noop) {
          return {
            change: RootChange.empty(docIndex.length),
            root: loc.root,
          };
        }
        afterChildren = formatted.children;

        const propPatchOf = (
          beforeProps: JsonRecord,
          afterProps: JsonRecord
        ) => {
          const newProps: JsonRecord = {};
          const oldProps: JsonRecord = {};
          const keys = new Set([
            ...Object.keys(beforeProps),
            ...Object.keys(afterProps),
          ]);

          for (const key of keys) {
            if (jsonEqual(beforeProps[key], afterProps[key])) continue;
            if (Object.hasOwn(beforeProps, key)) {
              oldProps[key] = beforeProps[key];
            }
            if (Object.hasOwn(afterProps, key)) {
              newProps[key] = afterProps[key];
            }
          }

          return Object.keys(newProps).length > 0 ||
            Object.keys(oldProps).length > 0
            ? { newProps, oldProps }
            : null;
        };

        if (
          step.length === 0 &&
          beforeChildren.length === 1 &&
          isTextNode(beforeChildren[0]) &&
          beforeChildren[0].text.length === 0 &&
          afterChildren.length === 1 &&
          isTextNode(afterChildren[0])
        ) {
          const beforeProps = nodeProps(beforeChildren[0]);
          const afterProps = nodeProps(afterChildren[0]);
          const delta = propPatchOf(beforeProps, afterProps);

          if (delta) {
            return {
              afterNode: { ...node, children: afterChildren },
              change: setNodeChange(
                docIndex,
                [...loc.path, 0],
                delta.newProps,
                delta.oldProps
              ),
              nodePath: loc.path,
              root: loc.root,
            };
          }
        }

        if (step.length > 0) {
          let cursor = 0;
          let propChange: RootChange | null = null;
          const splits: Array<Readonly<{ at: number; props: JsonRecord }>> = [];
          const pieces: Array<
            Readonly<{
              isText: boolean;
              props: JsonRecord | null;
              tokenLen: number;
            }>
          > = [];

          for (let index = 0; index < beforeChildren.length; index += 1) {
            const child = beforeChildren[index];
            const childRange = docIndex.nodeRange([...loc.path, index]);
            const childTokenLen = childRange.to - childRange.from;

            if (!isTextNode(child)) {
              cursor += 1;
              pieces.push({
                isText: false,
                props: null,
                tokenLen: childTokenLen,
              });
              continue;
            }

            const childLen = child.text.length;
            const childStart = cursor;
            const childEnd = cursor + childLen;

            cursor = childEnd;

            const beforeProps = nodeProps(child);
            const ovStart = Math.max(0, step.offset - childStart);
            const ovEnd = Math.min(
              childLen,
              step.offset + step.length - childStart
            );

            if (ovStart >= ovEnd) {
              pieces.push({
                isText: true,
                props: beforeProps,
                tokenLen: childTokenLen,
              });
              continue;
            }

            const afterProps = applyPropDeltaToRecord(beforeProps, step);
            const delta = propPatchOf(beforeProps, afterProps);

            if (!delta) {
              pieces.push({
                isText: true,
                props: beforeProps,
                tokenLen: childTokenLen,
              });
              continue;
            }

            if (ovStart === 0 && ovEnd === childLen) {
              const patch = setNodeChange(
                docIndex,
                [...loc.path, index],
                delta.newProps,
                delta.oldProps
              );

              propChange = propChange ? propChange.compose(patch) : patch;
              pieces.push({
                isText: true,
                props: afterProps,
                tokenLen: childTokenLen,
              });
            } else if (ovStart === 0) {
              const patch = setNodeChange(
                docIndex,
                [...loc.path, index],
                delta.newProps,
                delta.oldProps
              );

              propChange = propChange ? propChange.compose(patch) : patch;
              splits.push({
                at: childRange.from + 1 + ovEnd,
                props: beforeProps,
              });
              pieces.push(
                { isText: true, props: afterProps, tokenLen: ovEnd + 2 },
                {
                  isText: true,
                  props: beforeProps,
                  tokenLen: childLen - ovEnd + 2,
                }
              );
            } else if (ovEnd === childLen) {
              splits.push({
                at: childRange.from + 1 + ovStart,
                props: afterProps,
              });
              pieces.push(
                { isText: true, props: beforeProps, tokenLen: ovStart + 2 },
                {
                  isText: true,
                  props: afterProps,
                  tokenLen: childLen - ovStart + 2,
                }
              );
            } else {
              splits.push(
                { at: childRange.from + 1 + ovStart, props: afterProps },
                { at: childRange.from + 1 + ovEnd, props: beforeProps }
              );
              pieces.push(
                { isText: true, props: beforeProps, tokenLen: ovStart + 2 },
                {
                  isText: true,
                  props: afterProps,
                  tokenLen: ovEnd - ovStart + 2,
                },
                {
                  isText: true,
                  props: beforeProps,
                  tokenLen: childLen - ovEnd + 2,
                }
              );
            }
          }

          if (propChange || splits.length > 0) {
            let finalChange = propChange ?? RootChange.empty(docIndex.length);

            if (splits.length > 0) {
              const sections: number[] = [];
              const data: Array<PreparedTokenSlice | null> = [];
              let at = 0;

              for (const { at: splitAt, props } of splits) {
                if (splitAt > at) {
                  sections.push(splitAt - at, -1);
                  data.push(null);
                }
                const boundary = PreparedTokenSlice.fromTokens([
                  closeToken('text'),
                  openToken('text', props),
                ]);

                sections.push(0, boundary.length);
                data.push(boundary);
                at = splitAt;
              }
              if (docIndex.length > at) {
                sections.push(docIndex.length - at, -1);
                data.push(null);
              }
              finalChange = finalChange.compose(
                RootChange.fromSections(sections, data)
              );
            }

            const coalesceRanges: Array<readonly [number, number]> = [];
            let pos = docIndex.nodeRange(loc.path).from + 1;

            for (let index = 0; index < pieces.length; index += 1) {
              const piece = pieces[index];

              if (
                index + 1 < pieces.length &&
                piece.isText &&
                pieces[index + 1].isText &&
                jsonEqual(piece.props, pieces[index + 1].props)
              ) {
                coalesceRanges.push([
                  pos + piece.tokenLen - 1,
                  pos + piece.tokenLen + 1,
                ]);
              }
              pos += piece.tokenLen;
            }

            if (coalesceRanges.length > 0) {
              const postSplitLen = docIndex.length + splits.length * 2;
              const sections: Array<RootChangeJson[number]> = [];
              let at = 0;

              for (const [delFrom, delTo] of coalesceRanges) {
                if (delFrom > at) sections.push({ length: delFrom - at });
                sections.push({ length: delTo - delFrom, replacement: [] });
                at = delTo;
              }
              if (postSplitLen > at) {
                sections.push({ length: postSplitLen - at });
              }
              finalChange = finalChange.compose(RootChange.fromJSON(sections));
            }

            return {
              afterNode: { ...node, children: afterChildren },
              change: finalChange,
              nodePath: loc.path,
              root: loc.root,
            };
          }
        }
      } else {
        const stream = toV4TextStream(beforeChildren);
        const wrapped = stream.units.splice(step.offset, step.length);
        const wrapper: JsonElementNode = {
          ...cloneJson(step.node),
          children: fromV4TextStream(wrapped),
        };

        stream.units.splice(step.offset, 0, { kind: 'inline', node: wrapper });
        afterChildren = fromV4TextStream(stream.units, stream.emptyLeafMarks);
      }

      if (jsonEqual(beforeChildren, afterChildren)) {
        return { change: RootChange.empty(docIndex.length), root: loc.root };
      }

      const range = docIndex.nodeRange(loc.path);
      let alignedLocal: RootChange | null = null;

      if (
        step.op === 'wrap_inline' ||
        ((step.op === 'insert_text' || step.op === 'delete_text') &&
          (beforeChildren.some(isElementNode) ||
            afterChildren.some(isElementNode)))
      ) {
        const beforeFull = DocumentIndex.fromValue(beforeChildren);
        const afterFull = DocumentIndex.fromValue(afterChildren);

        if (step.op === 'wrap_inline') {
          const wrapperId =
            typeof step.node.id === 'string' && step.node.id.length > 0
              ? step.node.id
              : null;
          const wrapperChildIdx = afterChildren.findIndex(
            (child) =>
              isElementNode(child) &&
              (wrapperId !== null
                ? child.id === wrapperId
                : child.type === step.node.type)
          );

          if (wrapperChildIdx !== -1) {
            const wRange = afterFull.nodeRange([wrapperChildIdx]);

            alignedLocal = alignAroundInlineWrapper(
              beforeFull,
              afterFull,
              new Set(),
              new Set([wRange.from, wRange.to - 1])
            );
          }
        } else if (step.op === 'insert_text') {
          alignedLocal = alignAroundInlineWrapper(
            beforeFull,
            afterFull,
            new Set(),
            streamSliceTokenPositions(
              afterFull,
              afterChildren,
              step.offset,
              step.text.length
            )
          );
        } else {
          alignedLocal = alignAroundInlineWrapper(
            beforeFull,
            afterFull,
            streamSliceTokenPositions(
              beforeFull,
              beforeChildren,
              step.offset,
              step.length
            ),
            new Set()
          );
        }
      }

      if (alignedLocal !== null) {
        return {
          afterNode: { ...node, children: afterChildren },
          change: alignedLocal.embed(docIndex.length, range.from + 1),
          nodePath: loc.path,
          root: loc.root,
        };
      }

      let prefix = 0;

      while (
        prefix < beforeChildren.length &&
        prefix < afterChildren.length &&
        jsonEqual(beforeChildren[prefix], afterChildren[prefix])
      ) {
        prefix += 1;
      }

      let suffix = 0;

      while (
        suffix < beforeChildren.length - prefix &&
        suffix < afterChildren.length - prefix &&
        jsonEqual(
          beforeChildren[beforeChildren.length - 1 - suffix],
          afterChildren[afterChildren.length - 1 - suffix]
        )
      ) {
        suffix += 1;
      }

      const beforeSlice = beforeChildren.slice(
        prefix,
        beforeChildren.length - suffix
      );
      const afterSlice = afterChildren.slice(
        prefix,
        afterChildren.length - suffix
      );
      const embedAt =
        prefix === 0
          ? range.from + 1
          : prefix < beforeChildren.length
            ? docIndex.nodeRange([...loc.path, prefix]).from
            : range.to - 1;
      const beforeInner = DocumentIndex.fromValue(beforeSlice);
      const afterInner = DocumentIndex.fromValue(afterSlice);
      const local = RootChange.betweenWhole(beforeInner, afterInner);

      return {
        afterNode: { ...node, children: afterChildren },
        change: local.embed(docIndex.length, embedAt),
        nodePath: loc.path,
        root: loc.root,
      };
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

      const inlineUnit = parentStream.units[inlineIndex];

      if (inlineUnit.kind !== 'inline') return null;

      const innerStream = toV4TextStream(inlineUnit.node.children);

      parentStream.units.splice(inlineIndex, 1, ...innerStream.units);

      const afterChildren = fromV4TextStream(
        parentStream.units,
        parentStream.units.length === 0
          ? (innerStream.emptyLeafMarks ?? parentStream.emptyLeafMarks)
          : null
      );
      const range = docIndex.nodeRange(parentLoc.path);
      const beforeInner = DocumentIndex.fromValue(parentNode.children);
      const afterInner = DocumentIndex.fromValue(afterChildren);
      const inlineChildIdx = parentNode.children.findIndex(
        (child) => isElementNode(child) && child.id === step.id
      );
      const aligned =
        inlineChildIdx === -1
          ? null
          : (() => {
              const wRange = beforeInner.nodeRange([inlineChildIdx]);

              return alignAroundInlineWrapper(
                beforeInner,
                afterInner,
                new Set([wRange.from, wRange.to - 1]),
                new Set()
              );
            })();
      const local = aligned ?? RootChange.betweenWhole(beforeInner, afterInner);

      return {
        afterNode: { ...parentNode, children: afterChildren },
        change: local.embed(docIndex.length, range.from + 1),
        nodePath: parentLoc.path,
        root: parentLoc.root,
      };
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
      const newProps: JsonRecord = {};
      const oldProps: JsonRecord = {};
      const keys = new Set([
        ...Object.keys(beforeProps),
        ...Object.keys(afterProps),
      ]);

      for (const key of keys) {
        if (jsonEqual(beforeProps[key], afterProps[key])) continue;
        if (Object.hasOwn(beforeProps, key)) oldProps[key] = beforeProps[key];
        if (Object.hasOwn(afterProps, key)) newProps[key] = afterProps[key];
      }

      if (
        Object.keys(newProps).length === 0 &&
        Object.keys(oldProps).length === 0
      ) {
        return { change: RootChange.empty(docIndex.length), root: loc.root };
      }

      return {
        afterNode: { ...afterProps, children: node.children },
        change: setNodeChange(docIndex, loc.path, newProps, oldProps),
        nodePath: loc.path,
        root: loc.root,
      };
    }

    case 'insert_node': {
      if ('root' in step.to) {
        const docIndex = getIndex(step.to.root);

        return {
          change: insertNodeChange(docIndex, [step.to.index], step.node),
          root: step.to.root,
        };
      }
      if ('index' in step.to) {
        const parentLoc = lookup(step.to.id);

        if (!parentLoc) return null;

        const docIndex = getIndex(parentLoc.root);

        return {
          change: insertNodeChange(
            docIndex,
            [...parentLoc.path, step.to.index],
            step.node
          ),
          root: parentLoc.root,
        };
      }

      const parentLoc = lookup(step.to.id);

      if (!parentLoc) return null;

      const docIndex = getIndex(parentLoc.root);
      const parentNode = docIndex.node(parentLoc.path);

      if (!isElementNode(parentNode)) return null;

      const stream = toV4TextStream(parentNode.children);

      stream.units.splice(step.to.offset, 0, {
        kind: 'inline',
        node: cloneJson(step.node),
      });

      const afterChildren = fromV4TextStream(
        stream.units,
        stream.emptyLeafMarks
      );
      const range = docIndex.nodeRange(parentLoc.path);
      const local = RootChange.betweenWhole(
        DocumentIndex.fromValue(parentNode.children),
        DocumentIndex.fromValue(afterChildren)
      );

      return {
        change: local.embed(docIndex.length, range.from + 1),
        root: parentLoc.root,
      };
    }

    case 'remove_node': {
      const loc = lookup(step.id);

      if (!loc) return null;

      const docIndex = getIndex(loc.root);

      if (loc.path.length > 1) {
        const parentPath = loc.path.slice(0, -1);
        const parentNode = docIndex.node(parentPath);

        if (isElementNode(parentNode) && isTextBearingElement(parentNode)) {
          const stream = toV4TextStream(parentNode.children);
          const inlineIndex = stream.units.findIndex(
            (u) => u.kind === 'inline' && u.node.id === step.id
          );

          if (inlineIndex !== -1) {
            stream.units.splice(inlineIndex, 1);
            const afterChildren = fromV4TextStream(
              stream.units,
              stream.emptyLeafMarks
            );
            const range = docIndex.nodeRange(parentPath);
            const local = RootChange.betweenWhole(
              DocumentIndex.fromValue(parentNode.children),
              DocumentIndex.fromValue(afterChildren)
            );

            return {
              change: local.embed(docIndex.length, range.from + 1),
              root: loc.root,
            };
          }
        }
      }

      return {
        change: removeNodeChange(docIndex, loc.path),
        root: loc.root,
      };
    }

    case 'move_node': {
      const loc = lookup(step.id);

      if (!loc) return null;

      if ('root' in step.to && step.to.root === loc.root) {
        const docIndex = getIndex(loc.root);

        return {
          change: moveNodeChange(docIndex, loc.path, [step.to.index]),
          root: loc.root,
        };
      }
      if ('id' in step.to && 'index' in step.to) {
        const destLoc = lookup(step.to.id);

        if (!destLoc || destLoc.root !== loc.root) return null;

        const docIndex = getIndex(loc.root);

        return {
          change: moveNodeChange(docIndex, loc.path, [
            ...destLoc.path,
            step.to.index,
          ]),
          root: loc.root,
        };
      }

      return null;
    }

    case 'split_node': {
      const loc = lookup(step.id);

      if (!loc) return null;

      const docIndex = getIndex(loc.root);
      const node = docIndex.node(loc.path);

      if (!isElementNode(node) || node.id !== step.id) return null;

      if (!isTextBearingElement(node)) {
        const inherited = {
          ...nodeProps(node),
          ...step.props,
          id: step.newId,
        };

        return {
          change: splitNodeChange(docIndex, loc.path, step.at, inherited),
          root: loc.root,
        };
      }

      const { id: _oldId, ...inherited } = cloneJson(nodeProps(node));
      const rightProps: JsonRecord = { ...inherited };

      if (step.props) {
        for (const [key, value] of Object.entries(step.props)) {
          if (key === 'id') continue;
          if (value === undefined) delete rightProps[key];
          else rightProps[key] = cloneJson(value);
        }
      }
      rightProps.id = step.newId;

      const totalLen = node.children.reduce(
        (sum, child) => sum + (isElementNode(child) ? 1 : child.text.length),
        0
      );
      const emptyLeafOf = (): JsonNode => {
        const only = node.children[0];

        if (
          node.children.length === 1 &&
          only &&
          !isElementNode(only) &&
          only.text.length === 0
        ) {
          const { text: _t, ...marks } = only;

          return { ...cloneJson(marks), text: '' };
        }

        return { text: '' };
      };

      if (step.at === 0) {
        const ins = insertNodeChange(docIndex, [...loc.path, 0], emptyLeafOf());
        const doc1 = ins.apply(docIndex);
        const spl = splitNodeChange(doc1, loc.path, 1, rightProps);

        return { change: ins.compose(spl), root: loc.root };
      }

      if (step.at === totalLen) {
        const ins = insertNodeChange(
          docIndex,
          [...loc.path, node.children.length],
          emptyLeafOf()
        );
        const doc1 = ins.apply(docIndex);
        const spl = splitNodeChange(
          doc1,
          loc.path,
          node.children.length,
          rightProps
        );

        return { change: ins.compose(spl), root: loc.root };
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
          innerOffset = 0;
          break;
        }
      }

      if (splitChildIndex !== -1) {
        let curDoc = docIndex;
        let composed: RootChange | null = null;
        let elemSplitIndex = splitChildIndex;

        if (innerOffset > 0) {
          const leaf = getDefined(node.children[splitChildIndex]);

          if (!isElementNode(leaf)) {
            const { text: _t, ...leafMarks } = leaf;
            const leafSplit = splitNodeChange(
              curDoc,
              [...loc.path, splitChildIndex],
              innerOffset,
              leafMarks
            );

            curDoc = leafSplit.apply(curDoc);
            composed = leafSplit;
            elemSplitIndex = splitChildIndex + 1;
          }
        }

        const refreshedParent = curDoc.node(loc.path);

        if (isElementNode(refreshedParent)) {
          const leftLast = refreshedParent.children[elemSplitIndex - 1];
          const rightFirst = refreshedParent.children[elemSplitIndex];

          if (leftLast && isElementNode(leftLast)) {
            const padLeft = insertNodeChange(
              curDoc,
              [...loc.path, elemSplitIndex],
              { text: '' }
            );

            curDoc = padLeft.apply(curDoc);
            composed = composed ? composed.compose(padLeft) : padLeft;
            elemSplitIndex += 1;
          }
          if (rightFirst && isElementNode(rightFirst)) {
            const padRight = insertNodeChange(
              curDoc,
              [...loc.path, elemSplitIndex],
              { text: '' }
            );

            curDoc = padRight.apply(curDoc);
            composed = composed ? composed.compose(padRight) : padRight;
          }
        }

        const elemSplit = splitNodeChange(
          curDoc,
          loc.path,
          elemSplitIndex,
          rightProps
        );

        return {
          change: composed ? composed.compose(elemSplit) : elemSplit,
          root: loc.root,
        };
      }

      return null;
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

      if (
        !isTextBearingElement(targetNode) &&
        !isTextBearingElement(sourceNode)
      ) {
        return {
          change: mergeNodeChange(docIndex, sourceLoc.path),
          root: targetLoc.root,
        };
      }

      const merged = mergeNodeChange(docIndex, sourceLoc.path);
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
        const leftLen = targetNode.children.length;
        const rightLen = sourceNode.children.length;
        const { text: lText, ...lMarks } = leftLast;
        const { text: rText, ...rMarks } = rightFirst;

        if (
          lText.length === 0 &&
          leftLen === 1 &&
          (rightLen > 1 || rText.length > 0)
        ) {
          composed = composed.compose(
            removeNodeChange(curDoc, [...targetLoc.path, 0])
          );
        } else if (rText.length === 0 && rightLen === 1) {
          composed = composed.compose(
            removeNodeChange(curDoc, [...targetLoc.path, boundaryIdx])
          );
        } else if (rText.length === 0 && rightLen > 1) {
          composed = composed.compose(
            removeNodeChange(curDoc, [...targetLoc.path, boundaryIdx])
          );
        } else if (lText.length === 0 && leftLen > 1 && rText.length > 0) {
          composed = composed.compose(
            removeNodeChange(curDoc, [...targetLoc.path, boundaryIdx - 1])
          );
        } else if (jsonEqual(lMarks, rMarks)) {
          composed = composed.compose(
            mergeNodeChange(curDoc, [...targetLoc.path, boundaryIdx])
          );
        }
      }

      return { change: composed, root: targetLoc.root };
    }

    case 'create_root': {
      return { change: RootChange.empty(0), root: step.root };
    }

    case 'delete_root': {
      return { change: RootChange.empty(0), root: '' };
    }

    case 'patch_record': {
      return { change: RootChange.empty(0), root: '' };
    }
  }
  return null;
};

type CoalescableTextStep = Extract<
  V4Step,
  { op: 'delete_text' | 'insert_text' }
>;

const isCoalescableTextStep = (step: V4Step): step is CoalescableTextStep =>
  step.op === 'insert_text' || step.op === 'delete_text';

const collectCoalescableTextBatch = (
  steps: readonly V4Step[],
  startIndex: number,
  first: CoalescableTextStep
): readonly CoalescableTextStep[] => {
  const batch: CoalescableTextStep[] = [first];
  let sawDelete = first.op === 'delete_text';

  for (let i = startIndex + 1; i < steps.length; i += 1) {
    const next = getDefined(steps[i]);

    if (!isCoalescableTextStep(next) || next.target !== first.target) break;
    if (
      sawDelete &&
      next.op === 'insert_text' &&
      next.marks &&
      Object.keys(next.marks).length > 0
    ) {
      break;
    }
    if (next.op === 'delete_text') sawDelete = true;
    batch.push(next);
  }

  return batch;
};

const lowerCoalescedTextStepsOnIndex = (
  getIndex: (root: string) => DocumentIndex,
  lookup: ValueIdLookup,
  steps: readonly CoalescableTextStep[]
): Readonly<{
  afterNode: JsonElementNode;
  change: RootChange;
  nodePath: readonly number[];
  root: string;
}> | null => {
  const { target } = getDefined(steps[0]);
  const loc = lookup(target);

  if (!loc) return null;

  const docIndex = getIndex(loc.root);
  const node = docIndex.node(loc.path);

  if (!isElementNode(node)) return null;

  const beforeChildren = node.children;
  let afterChildren: JsonNode[] = [...beforeChildren];

  for (const step of steps) {
    if (step.op === 'insert_text') {
      afterChildren = applyInsertTextToChildren(
        afterChildren,
        step.offset,
        step.text,
        step.marks,
        step.target
      ).children;
    } else {
      afterChildren = applyDeleteTextToChildren(
        afterChildren,
        step.offset,
        step.length,
        step.target
      ).children;
    }
  }

  if (jsonEqual(beforeChildren, afterChildren)) {
    return {
      afterNode: node,
      change: RootChange.empty(docIndex.length),
      nodePath: loc.path,
      root: loc.root,
    };
  }

  const range = docIndex.nodeRange(loc.path);
  const local = RootChange.betweenWhole(
    DocumentIndex.fromValue(beforeChildren),
    DocumentIndex.fromValue(afterChildren)
  );

  return {
    afterNode: { ...node, children: afterChildren },
    change: local.embed(docIndex.length, range.from + 1),
    nodePath: loc.path,
    root: loc.root,
  };
};

const isInPlaceSparseStep = (step: V4Step): boolean =>
  step.op === 'insert_text' ||
  step.op === 'delete_text' ||
  step.op === 'format_text' ||
  step.op === 'set_props';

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

  const resolveLookup = (): ValueIdLookup => {
    const registered = getValueIdLookup(base);
    const explicit = options?.lookup;

    if (explicit) {
      let fallback: ValueIdLookup | null = null;

      return (id) => {
        const hit = explicit(id);

        if (hit) return hit;
        fallback ??= registered ?? coldLookupFor(base);

        return fallback(id);
      };
    }

    return registered ?? coldLookupFor(base);
  };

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

  if (nonRegisterSteps.length === 1) {
    const lookup = resolveLookup();
    const single = lowerSingleStepSparselyOnIndex(
      (root) => indexForRoot(base, root),
      lookup,
      getDefined(nonRegisterSteps[0])
    );

    if (single) {
      if (single.root.length > 0 && !single.change.empty) {
        roots.set(single.root, single.change);
        const beforeIndex = indexForRoot(base, single.root);

        if (single.afterNode && single.nodePath && single.nodePath.length > 0) {
          const afterIndex = beforeIndex.withSplicedNodes(
            single.nodePath.slice(0, -1),
            getDefined(single.nodePath.at(-1)),
            1,
            [single.afterNode]
          );

          classifications.set(
            single.root,
            classifyRootChange(single.change, beforeIndex, afterIndex)
          );
        }
      }

      return cacheResult(
        Object.freeze({
          classifications,
          createRoots,
          deleteRoots,
          roots,
        })
      );
    }
  } else if (
    nonRegisterSteps.length > 1 &&
    nonRegisterSteps.every(isInPlaceSparseStep)
  ) {
    const baseLookup = resolveLookup();
    const shiftedInlineIds = new Map<string, ValueElementLocation>();
    const lookup: ValueIdLookup = (id) =>
      shiftedInlineIds.get(id) ?? baseLookup(id);
    const refreshDescendantIds = (
      root: string,
      node: JsonElementNode,
      nodePath: readonly number[]
    ) => {
      const walk = (
        children: readonly JsonNode[],
        prefix: readonly number[]
      ) => {
        for (let i = 0; i < children.length; i += 1) {
          const child = children[i];

          if (!isElementNode(child)) continue;
          const childPath = [...prefix, i];

          if (typeof child.id === 'string') {
            shiftedInlineIds.set(child.id, { path: childPath, root });
          }
          walk(child.children, childPath);
        }
      };

      walk(node.children, nodePath);
    };
    const workingIndexes = new Map<string, DocumentIndex>();
    const getWorkingIndex = (root: string) => {
      let idx = workingIndexes.get(root);

      if (!idx) {
        idx = indexForRoot(base, root);
        workingIndexes.set(root, idx);
      }

      return idx;
    };
    let allSparse = true;

    for (let stepIdx = 0; stepIdx < nonRegisterSteps.length; stepIdx += 1) {
      const step = getDefined(nonRegisterSteps[stepIdx]);
      let lowered: ReturnType<typeof lowerSingleStepSparselyOnIndex>;

      if (isCoalescableTextStep(step)) {
        const batch = collectCoalescableTextBatch(
          nonRegisterSteps,
          stepIdx,
          step
        );

        stepIdx += batch.length - 1;
        lowered =
          batch.length > 1
            ? lowerCoalescedTextStepsOnIndex(getWorkingIndex, lookup, batch)
            : lowerSingleStepSparselyOnIndex(getWorkingIndex, lookup, step);
      } else {
        lowered = lowerSingleStepSparselyOnIndex(getWorkingIndex, lookup, step);
      }

      if (!lowered) {
        allSparse = false;
        break;
      }
      if (lowered.root.length > 0 && !lowered.change.empty) {
        const prev = roots.get(lowered.root);

        roots.set(
          lowered.root,
          prev ? prev.compose(lowered.change) : lowered.change
        );
        if (
          lowered.afterNode &&
          lowered.nodePath &&
          lowered.nodePath.length > 0
        ) {
          const curIdx = getWorkingIndex(lowered.root);
          const prevNode = curIdx.node(lowered.nodePath);
          const parentPath = lowered.nodePath.slice(0, -1);
          const childIndex = getDefined(lowered.nodePath.at(-1));

          workingIndexes.set(
            lowered.root,
            curIdx.withSplicedNodes(parentPath, childIndex, 1, [
              lowered.afterNode,
            ])
          );
          if (
            isElementNode(prevNode) &&
            inlineChildIndicesChanged(
              prevNode.children,
              lowered.afterNode.children
            )
          ) {
            refreshDescendantIds(
              lowered.root,
              lowered.afterNode,
              lowered.nodePath
            );
          }
        } else {
          allSparse = false;
          break;
        }
      }
    }

    if (allSparse) {
      for (const [root, change] of roots) {
        if (change.empty) {
          roots.delete(root);
        } else {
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
        Object.freeze({
          classifications,
          createRoots,
          deleteRoots,
          roots,
        })
      );
    }
    roots.clear();
    classifications.clear();
  }

  if (nonRegisterSteps.length > 1) {
    const baseLookup = resolveLookup();
    const workingIndexes = new Map<string, DocumentIndex>();
    const rootMaps = new Map<string, Map<string, readonly number[]>>();
    const structurallyModifiedRoots = new Set<string>();
    const mappedLargeRoots = new Set<string>();
    const consumedSteps = new Set<number>();
    const getWorkingIndex = (root: string) => {
      let idx = workingIndexes.get(root);

      if (!idx) {
        idx = indexForRoot(base, root);
        workingIndexes.set(root, idx);
      }

      return idx;
    };
    const buildRootMap = (root: string, idx: DocumentIndex) => {
      const map = new Map<string, readonly number[]>();
      const walk = (nodes: readonly JsonNode[], prefix: readonly number[]) => {
        for (let i = 0; i < nodes.length; i += 1) {
          const node = getDefined(nodes[i]);

          if (!isElementNode(node)) continue;
          const path = [...prefix, i];

          if (typeof node.id === 'string' && node.id.length > 0) {
            map.set(node.id, path);
          }
          walk(node.children, path);
        }
      };

      walk(idx.value, []);
      rootMaps.set(root, map);
    };
    const markRootModified = (
      root: string,
      nextIdx: DocumentIndex,
      stepIdx: number
    ): boolean => {
      structurallyModifiedRoots.add(root);
      if (stepIdx + 1 >= nonRegisterSteps.length) return true;
      if (nextIdx.length <= 512) {
        mappedLargeRoots.delete(root);
        buildRootMap(root, nextIdx);

        return true;
      }
      if (nonRegisterSteps.length - (stepIdx + 1) > 16) return false;
      rootMaps.delete(root);
      mappedLargeRoots.add(root);

      return true;
    };
    const findInLargeRoot = (
      root: string,
      id: string,
      basePath: readonly number[] | null
    ): readonly number[] | null => {
      const curIdx = getWorkingIndex(root);
      const composed = roots.get(root);

      if (basePath && composed) {
        const basePos = indexForRoot(base, root).nodeRange(basePath).from;

        for (const assoc of [1, -1] as const) {
          const mappedPos = composed.mapPos(basePos, assoc);

          if (mappedPos === null) continue;
          const hit = curIdx.nodeStartingAt(mappedPos);

          if (hit?.kind === 'element') {
            const node = curIdx.node(hit.path);

            if (isElementNode(node) && node.id === id) return hit.path;
          }
        }
      }
      if (composed) {
        let found: readonly number[] | null = null;

        composed.iterChangedRanges(
          (_fromBefore, _toBefore, fromAfter, toAfter) => {
            if (found) return;
            for (const entry of curIdx.nodeRangesTouching(fromAfter, toAfter)) {
              if (entry.kind !== 'element') continue;
              const node = curIdx.node(entry.path);

              if (isElementNode(node) && node.id === id) {
                found = entry.path;
                return;
              }
            }
          }
        );

        if (found) return found;
      }

      return null;
    };
    const dynamicLookup: ValueIdLookup = (id) => {
      for (const [root, map] of rootMaps) {
        const path = map.get(id);

        if (path) return { path, root };
      }

      const loc = baseLookup(id);

      if (loc) {
        if (!structurallyModifiedRoots.has(loc.root)) return loc;
        if (mappedLargeRoots.has(loc.root)) {
          const path = findInLargeRoot(loc.root, id, loc.path);

          if (path) return { path, root: loc.root };
        }
      }

      for (const root of mappedLargeRoots) {
        if (loc && loc.root === root) continue;
        const path = findInLargeRoot(root, id, null);

        if (path) return { path, root };
      }

      return null;
    };

    let allComposed = true;

    for (let stepIdx = 0; stepIdx < nonRegisterSteps.length; stepIdx += 1) {
      if (consumedSteps.has(stepIdx)) continue;
      const step = getDefined(nonRegisterSteps[stepIdx]);

      if (step.op === 'create_root') {
        workingIndexes.set(step.root, DocumentIndex.fromValue([]));
        structurallyModifiedRoots.add(step.root);
        rootMaps.set(step.root, new Map());
        continue;
      }

      if (
        step.op === 'insert_node' &&
        step.node.children.length === 0 &&
        typeof step.node.id === 'string' &&
        step.node.id.length > 0 &&
        !('offset' in step.to)
      ) {
        const shellId = step.node.id;
        const parentLoc = 'id' in step.to ? dynamicLookup(step.to.id) : null;
        const wrapRoot = 'root' in step.to ? step.to.root : parentLoc?.root;
        const wrapParentPath = 'root' in step.to ? [] : parentLoc?.path;
        const wrapIndex = step.to.index;

        if (wrapRoot !== undefined && wrapParentPath !== undefined) {
          let movedCount = 0;
          let contiguous = true;

          while (stepIdx + 1 + movedCount < nonRegisterSteps.length) {
            const nextStep = getDefined(
              nonRegisterSteps[stepIdx + 1 + movedCount]
            );

            if (
              nextStep.op !== 'move_node' ||
              !('id' in nextStep.to) ||
              !('index' in nextStep.to) ||
              nextStep.to.id !== shellId ||
              nextStep.to.index !== movedCount
            ) {
              break;
            }
            const childLoc = dynamicLookup(nextStep.id);

            if (
              !childLoc ||
              childLoc.root !== wrapRoot ||
              childLoc.path.length !== wrapParentPath.length + 1 ||
              !wrapParentPath.every((seg, idx) => childLoc.path[idx] === seg) ||
              childLoc.path.at(-1) !== wrapIndex + movedCount
            ) {
              contiguous = false;
              break;
            }
            movedCount += 1;
          }

          if (contiguous && movedCount > 0) {
            const curIdx = getWorkingIndex(wrapRoot);
            const wrapChange = wrapChildrenChange(
              curIdx,
              wrapParentPath,
              wrapIndex,
              movedCount,
              nodeProps(step.node)
            );
            const prev = roots.get(wrapRoot);

            roots.set(wrapRoot, prev ? prev.compose(wrapChange) : wrapChange);
            const nextIdx = wrapChange.apply(curIdx);

            workingIndexes.set(wrapRoot, nextIdx);
            stepIdx += movedCount;
            if (!markRootModified(wrapRoot, nextIdx, stepIdx)) {
              allComposed = false;
              break;
            }
            continue;
          }
        }
      }

      if (step.op === 'move_node' && !('offset' in step.to)) {
        const firstChildLoc = dynamicLookup(step.id);

        if (
          firstChildLoc &&
          firstChildLoc.path.length >= 2 &&
          firstChildLoc.path.at(-1) === 0
        ) {
          const wrapperPath = firstChildLoc.path.slice(0, -1);
          const unwrapRoot = firstChildLoc.root;
          const curIdx = getWorkingIndex(unwrapRoot);
          const wrapperNode = curIdx.node(wrapperPath);
          const wrapperId =
            isElementNode(wrapperNode) && typeof wrapperNode.id === 'string'
              ? wrapperNode.id
              : null;
          const childCount = isElementNode(wrapperNode)
            ? wrapperNode.children.length
            : 0;
          const wrapperParentPath = wrapperPath.slice(0, -1);
          const wrapperIndex = getDefined(wrapperPath.at(-1));
          const wrapperParentId =
            wrapperParentPath.length > 0
              ? (() => {
                  const p = curIdx.node(wrapperParentPath);

                  return isElementNode(p) && typeof p.id === 'string'
                    ? p.id
                    : null;
                })()
              : null;

          if (
            isElementNode(wrapperNode) &&
            wrapperId &&
            childCount > 0 &&
            stepIdx + childCount < nonRegisterSteps.length
          ) {
            const baseDestIndex =
              step.to.index === wrapperIndex ||
              step.to.index === wrapperIndex + 1
                ? step.to.index
                : -1;
            let matchesUnwrap = baseDestIndex !== -1;

            for (let k = 0; matchesUnwrap && k < childCount; k += 1) {
              const m = getDefined(nonRegisterSteps[stepIdx + k]);
              const childNode = wrapperNode.children[k];
              const childId =
                isElementNode(childNode) && typeof childNode.id === 'string'
                  ? childNode.id
                  : null;

              if (
                !childId ||
                m.op !== 'move_node' ||
                m.id !== childId ||
                'offset' in m.to
              ) {
                matchesUnwrap = false;
                break;
              }
              const destMatches =
                wrapperParentPath.length === 0
                  ? 'root' in m.to &&
                    m.to.root === unwrapRoot &&
                    m.to.index === baseDestIndex + k
                  : 'id' in m.to &&
                    m.to.id === wrapperParentId &&
                    m.to.index === baseDestIndex + k;

              if (!destMatches) {
                matchesUnwrap = false;
                break;
              }
            }

            let remIdx = -1;

            if (matchesUnwrap) {
              for (
                let scan = stepIdx + childCount;
                scan < nonRegisterSteps.length;
                scan += 1
              ) {
                const candidate = getDefined(nonRegisterSteps[scan]);

                if (
                  candidate.op === 'remove_node' &&
                  candidate.id === wrapperId
                ) {
                  remIdx = scan;
                  break;
                }
                if (
                  candidate.op !== 'set_props' ||
                  candidate.id === wrapperId
                ) {
                  break;
                }
              }
            }

            if (remIdx !== -1) {
              const unwrapChange = unwrapNodeChange(curIdx, wrapperPath);
              const prev = roots.get(unwrapRoot);

              roots.set(
                unwrapRoot,
                prev ? prev.compose(unwrapChange) : unwrapChange
              );
              const nextIdx = unwrapChange.apply(curIdx);

              workingIndexes.set(unwrapRoot, nextIdx);
              consumedSteps.add(remIdx);
              stepIdx += childCount - 1;
              if (!markRootModified(unwrapRoot, nextIdx, stepIdx)) {
                allComposed = false;
                break;
              }
              continue;
            }
          }
        }
      }

      if (
        (step.op === 'insert_node' &&
          'id' in step.to &&
          'index' in step.to &&
          step.node.children.length > 0) ||
        step.op === 'remove_node'
      ) {
        const batchOp = step.op;
        let batchRoot: string | null = null;
        const batchRuns: ChildRun[] = [];
        const seenParents = new Set<string>();
        const seenNodeIds = new Set<string>();
        const collectSubtreeIds = (node: JsonNode) => {
          if (!isElementNode(node)) return;
          if (typeof node.id === 'string' && node.id.length > 0) {
            seenNodeIds.add(node.id);
          }
          for (const child of node.children) collectSubtreeIds(child);
        };
        let endIdx = stepIdx;

        while (endIdx < nonRegisterSteps.length) {
          if (consumedSteps.has(endIdx)) break;
          const candidate = getDefined(nonRegisterSteps[endIdx]);

          if (candidate.op !== batchOp) break;

          if (candidate.op === 'insert_node') {
            if (
              !('id' in candidate.to) ||
              !('index' in candidate.to) ||
              candidate.node.children.length === 0 ||
              seenNodeIds.has(candidate.to.id)
            ) {
              break;
            }
            const parentLoc = dynamicLookup(candidate.to.id);

            if (!parentLoc) break;
            if (batchRoot === null) {
              batchRoot = parentLoc.root;
            } else if (batchRoot !== parentLoc.root) {
              break;
            }
            const parentKey = parentLoc.path.join(',');

            if (seenParents.has(parentKey)) break;
            seenParents.add(parentKey);
            collectSubtreeIds(candidate.node);
            batchRuns.push({
              children: [candidate.node],
              index: candidate.to.index,
              path: parentLoc.path,
              removeCount: 0,
            });
          } else {
            const loc = dynamicLookup(candidate.id);

            if (!loc || loc.path.length === 0) break;
            if (batchRoot === null) {
              batchRoot = loc.root;
            } else if (batchRoot !== loc.root) {
              break;
            }
            const curIdx = getWorkingIndex(batchRoot);
            const parentPath = loc.path.slice(0, -1);

            if (parentPath.length > 0) {
              const parentNode = curIdx.node(parentPath);

              if (
                isElementNode(parentNode) &&
                isTextBearingElement(parentNode)
              ) {
                break;
              }
            }
            const parentKey = parentPath.join(',');

            if (seenParents.has(parentKey)) break;
            seenParents.add(parentKey);
            batchRuns.push({
              children: [],
              index: getDefined(loc.path.at(-1)),
              path: parentPath,
              removeCount: 1,
            });
          }
          endIdx += 1;
        }

        if (batchRoot !== null && batchRuns.length >= 2) {
          const allSameDepth = batchRuns.every(
            (run) => run.path.length === batchRuns[0].path.length
          );

          if (allSameDepth) {
            batchRuns.sort((left, right) => {
              const length = Math.min(left.path.length, right.path.length);

              for (let i = 0; i < length; i += 1) {
                if (left.path[i] !== right.path[i]) {
                  return left.path[i] - right.path[i];
                }
              }

              return (
                left.path.length - right.path.length || left.index - right.index
              );
            });
            const curIdx = getWorkingIndex(batchRoot);
            const batchChange = replaceChildRunsChange(curIdx, batchRuns);
            const prev = roots.get(batchRoot);

            roots.set(
              batchRoot,
              prev ? prev.compose(batchChange) : batchChange
            );
            const nextIdx = batchChange.apply(curIdx);

            workingIndexes.set(batchRoot, nextIdx);
            stepIdx = endIdx - 1;
            if (!markRootModified(batchRoot, nextIdx, stepIdx)) {
              allComposed = false;
              break;
            }
            continue;
          }
        }
      }

      let lowered: ReturnType<typeof lowerSingleStepSparselyOnIndex>;

      if (isCoalescableTextStep(step)) {
        const batch = collectCoalescableTextBatch(
          nonRegisterSteps,
          stepIdx,
          step
        );

        stepIdx += batch.length - 1;
        lowered =
          batch.length > 1
            ? lowerCoalescedTextStepsOnIndex(
                getWorkingIndex,
                dynamicLookup,
                batch
              )
            : lowerSingleStepSparselyOnIndex(
                getWorkingIndex,
                dynamicLookup,
                step
              );
      } else {
        lowered = lowerSingleStepSparselyOnIndex(
          getWorkingIndex,
          dynamicLookup,
          step
        );
      }

      if (!lowered) {
        allComposed = false;
        break;
      }

      if (lowered.root.length > 0 && !lowered.change.empty) {
        const prev = roots.get(lowered.root);

        roots.set(
          lowered.root,
          prev ? prev.compose(lowered.change) : lowered.change
        );
        const curIdx = getWorkingIndex(lowered.root);
        const prevNode =
          lowered.afterNode && lowered.nodePath && lowered.nodePath.length > 0
            ? curIdx.node(lowered.nodePath)
            : null;
        const nextIdx =
          lowered.afterNode && lowered.nodePath && lowered.nodePath.length > 0
            ? curIdx.withSplicedNodes(
                lowered.nodePath.slice(0, -1),
                getDefined(lowered.nodePath.at(-1)),
                1,
                [lowered.afterNode]
              )
            : lowered.change.apply(curIdx);

        workingIndexes.set(lowered.root, nextIdx);
        const shiftedInlineChildren =
          lowered.afterNode !== undefined &&
          prevNode !== null &&
          isElementNode(prevNode) &&
          inlineChildIndicesChanged(
            prevNode.children,
            lowered.afterNode.children
          );

        if (
          (!isInPlaceSparseStep(step) || shiftedInlineChildren) &&
          !markRootModified(lowered.root, nextIdx, stepIdx)
        ) {
          allComposed = false;
          break;
        }
      }
    }

    if (allComposed) {
      for (const [root, change] of roots) {
        if (change.empty || deleteRoots.has(root)) {
          roots.delete(root);
        } else {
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
        Object.freeze({
          classifications,
          createRoots,
          deleteRoots,
          roots,
        })
      );
    }
    roots.clear();
    classifications.clear();
  }

  // Multi-step or cross-root lowering: apply steps once and diff only roots
  // that actually changed, using fast sparse DocumentIndex when available.
  if (nonRegisterSteps.length > 0) {
    const after = applyV4Steps(base, nonRegisterSteps);
    const sameRoots = base.roots === after.roots;
    const touchedRoots = sameRoots
      ? new Set<string>(['main'])
      : new Set<string>([
          'main',
          ...visitRootNames(base.roots),
          ...visitRootNames(after.roots),
        ]);

    for (const root of touchedRoots) {
      if (deleteRoots.has(root)) continue;
      if (root === 'main') {
        const beforeLazy = lazyRootOf(base, 'children');
        const afterLazy = lazyRootOf(after, 'children');

        if (
          (beforeLazy !== undefined && beforeLazy === afterLazy) ||
          (beforeLazy === undefined &&
            afterLazy === undefined &&
            base.children === after.children)
        ) {
          continue;
        }
      } else {
        const hasBefore = Object.hasOwn(base.roots ?? {}, root);
        const hasAfter = Object.hasOwn(after.roots ?? {}, root);

        if (hasBefore && hasAfter) {
          const beforeLazy = lazyRootOf(base.roots, root);
          const afterLazy = lazyRootOf(after.roots, root);

          if (beforeLazy !== undefined && beforeLazy === afterLazy) {
            continue;
          }
          if (
            beforeLazy === undefined &&
            afterLazy === undefined &&
            readNamedRootChildren(base.roots, root) ===
              readNamedRootChildren(after.roots, root)
          ) {
            continue;
          }
        }
      }
      const beforeIndex = indexForRoot(base, root);
      const afterNodes = readDocumentRootChildren(after, root) ?? [];
      const afterIndex = DocumentIndex.fromValue(afterNodes);
      const rootChange = RootChange.betweenChangedBlocks(
        beforeIndex,
        afterIndex,
        { root: root === 'main' ? null : root }
      );

      if (!rootChange.empty) {
        roots.set(root, rootChange);
        classifications.set(
          root,
          classifyRootChange(rootChange, beforeIndex, afterIndex)
        );
      }
    }
  }

  return cacheResult(
    Object.freeze({
      classifications,
      createRoots,
      deleteRoots,
      roots,
    })
  );
};
