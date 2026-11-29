import type { LetterPlace } from '../core/change/carried-projection';
import type { CarriedRun } from '../core/change/carried-run';
import {
  bindV4DocumentChange,
  createV4DocumentChange,
  DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RegisterSteps,
  getV4Steps,
  isExternalRootChangeOrigin,
  resolveV4HistoryDocumentChange,
  valueRoot,
  valueRootIndex,
  withInternalDocumentRootChange,
} from '../core/change/document-change';
import type { DocumentIndex } from '../core/change/document-index';
import { jsonEqual, type JsonRecord } from '../core/change/json';
import { visitRootNames } from '../core/change/lazy-root';
import { hasInternalDocumentChangeStepFirstAt } from '../core/change/replay-step-order';
import {
  type DocumentSetPropertyResolver,
  keptRunsOf,
  RootChange,
} from '../core/change/root-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  type JsonPoint,
  type JsonToken,
  tokensEqual,
} from '../core/change/tokens';
import {
  applyV4Steps,
  elementStreamLength,
  isTextBearingElement,
} from '../core/change/v4/apply';
import { extractV4Between } from '../core/change/v4/extract';
import { getValueIdLookup } from '../core/change/v4/lower';
import { rebaseV4Changes } from '../core/change/v4/rebase';
import type { V4Place, V4PropDelta, V4Step } from '../core/change/v4/types';
import { parseScopedElementId } from '../core/reserved-element-id';
import { mapSelectionThroughChange } from '../core/selection-protocol';
import type { AnyEditor, EditorDocumentValue } from '../interfaces/editor';
import { SelectionApi, type Selection } from '../interfaces/selection';
import { readNamedRootChildren } from '../internal/root-location';

type V4HistoryRebaseResult = Readonly<{
  a: DocumentChange;
  b: DocumentChange;
}>;

const indexElements = (
  value: JsonEditorValue
): Map<string, JsonElementNode> => {
  const byId = new Map<string, JsonElementNode>();
  const walk = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        byId.set(node.id, node);
      }
      walk(node.children);
    }
  };

  walk(value.children);
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (nodes) walk(nodes);
    }
  }

  return byId;
};

const collectElementIds = (
  nodes: readonly JsonNode[],
  into: Set<string>
): boolean => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (typeof node.id !== 'string' || node.id.length === 0) return false;
    into.add(node.id);
    if (!collectElementIds(node.children, into)) return false;
  }

  return true;
};

export const collectLiveElementIds = (
  value: JsonEditorValue
): Set<string> | null => {
  const ids = new Set<string>();

  if (!collectElementIds(value.children, ids)) return null;
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      if (
        !collectElementIds(readNamedRootChildren(value.roots, root) ?? [], ids)
      ) {
        return null;
      }
    }
  }

  return ids;
};

const isAuthoredMarkKey = (key: string): boolean => key.startsWith('authored');

const isUserFormatStep = (step: V4Step): boolean => {
  if (step.op !== 'format_text') return false;
  if (step.set && Object.keys(step.set).some(isAuthoredMarkKey)) return false;
  if (step.unset && step.unset.some(isAuthoredMarkKey)) return false;
  if (step.add && Object.keys(step.add).some(isAuthoredMarkKey)) return false;
  if (step.remove && Object.keys(step.remove).some(isAuthoredMarkKey)) {
    return false;
  }

  return true;
};

export const isPureV4FormatChange = (
  base: JsonEditorValue,
  change: DocumentChange,
  after: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver,
  allowAuthored = false
): boolean => {
  if (change.empty) return false;

  let steps = getV4Steps(change);

  if (!steps) {
    try {
      steps = extractV4Between(base, after, { isSetValued });
    } catch {
      return false;
    }
  }

  return (
    steps.length > 0 &&
    steps.every((step) =>
      allowAuthored ? step.op === 'format_text' : isUserFormatStep(step)
    )
  );
};

export type V4FormatSplit<T extends JsonEditorValue = JsonEditorValue> =
  Readonly<{
    format: DocumentChange;
    formatInverse: DocumentChange;
    structure: DocumentChange;
    structureAfter: T;
  }>;

type V4FormatTextStep = Extract<V4Step, { op: 'format_text' }>;

type FormatCharTarget = Readonly<{
  delta: V4PropDelta;
  id: string;
  offset: number;
}>;

const textPropsOf = (node: JsonNode): JsonRecord => {
  const out: JsonRecord = {};

  for (const [key, value] of Object.entries(node)) {
    if (key !== 'text') out[key] = value;
  }

  return out;
};

const diffUserMarkDelta = (
  beforeMarks: Readonly<JsonRecord>,
  afterMarks: Readonly<JsonRecord>
): V4PropDelta | null => {
  const set: JsonRecord = {};
  const unset: string[] = [];
  const keys = new Set([
    ...Object.keys(beforeMarks),
    ...Object.keys(afterMarks),
  ]);

  for (const key of keys) {
    if (isAuthoredMarkKey(key)) continue;
    if (jsonEqual(beforeMarks[key], afterMarks[key])) continue;
    if (Object.hasOwn(afterMarks, key)) {
      set[key] = afterMarks[key];
    } else {
      unset.push(key);
    }
  }

  if (Object.keys(set).length === 0 && unset.length === 0) return null;

  return {
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.length > 0 ? { unset } : {}),
  };
};

const formatStepDelta = (step: V4FormatTextStep): V4PropDelta => ({
  ...(step.set ? { set: step.set } : {}),
  ...(step.unset ? { unset: step.unset } : {}),
  ...(step.add ? { add: step.add } : {}),
  ...(step.remove ? { remove: step.remove } : {}),
});

const coalesceFormatCharTargets = (
  items: readonly FormatCharTarget[]
): readonly V4FormatTextStep[] => {
  const out: V4FormatTextStep[] = [];

  for (const item of items) {
    const prev = out.at(-1);

    if (
      prev &&
      prev.target === item.id &&
      prev.offset + prev.length === item.offset &&
      jsonEqual(formatStepDelta(prev), item.delta)
    ) {
      out[out.length - 1] = { ...prev, length: prev.length + 1 };
    } else {
      out.push({
        ...item.delta,
        length: 1,
        offset: item.offset,
        op: 'format_text',
        target: item.id,
      });
    }
  }

  return out;
};

const elementCharTokenPositions = (
  docIndex: DocumentIndex,
  elementPath: readonly number[]
): readonly number[] | null => {
  const node = docIndex.node(elementPath);

  if (!isElementNode(node) || !isTextBearingElement(node)) return null;

  const positions: number[] = [];
  let pos = docIndex.nodeRange(elementPath).from + 1;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];

    if (isTextNode(child)) {
      pos += 1;
      for (let c = 0; c < child.text.length; c += 1) {
        positions.push(pos + c);
      }
      pos += child.text.length + 1;
    } else {
      const childRange = docIndex.nodeRange([...elementPath, i]);

      positions.push(-1);
      pos += childRange.to - childRange.from;
    }
  }

  return positions;
};

const charTargetAtTokenPos = (
  docIndex: DocumentIndex,
  tokenPos: number
): Readonly<{ id: string; offset: number }> | null => {
  const context = docIndex.openContextAt(tokenPos);
  let hostEntry: (typeof context)[number] | undefined;

  for (let i = context.length - 1; i >= 0; i -= 1) {
    if (context[i]?.kind === 'element') {
      hostEntry = context[i];
      break;
    }
  }
  if (!hostEntry) return null;

  const hostNode = docIndex.node(hostEntry.path);

  if (
    !isElementNode(hostNode) ||
    !isTextBearingElement(hostNode) ||
    typeof hostNode.id !== 'string' ||
    hostNode.id.length === 0
  ) {
    return null;
  }

  let pos = hostEntry.from + 1;
  let offset = 0;

  for (let i = 0; i < hostNode.children.length; i += 1) {
    const child = hostNode.children[i];

    if (isTextNode(child)) {
      const textStart = pos + 1;
      const textEnd = textStart + child.text.length;

      if (tokenPos >= textStart && tokenPos < textEnd) {
        return { id: hostNode.id, offset: offset + (tokenPos - textStart) };
      }
      offset += child.text.length;
      pos = textEnd + 1;
    } else {
      const childRange = docIndex.nodeRange([...hostEntry.path, i]);

      offset += 1;
      pos += childRange.to - childRange.from;
    }
  }

  return null;
};

const locateElementById = (
  value: JsonEditorValue,
  targetId: string
): Readonly<{ path: readonly number[]; root: string }> | null => {
  const lookup = getValueIdLookup(value);

  if (lookup) {
    const found = lookup(targetId);

    if (found) return found;
  }

  const scan = (
    nodes: readonly JsonNode[],
    prefix: readonly number[]
  ): readonly number[] | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!isElementNode(node)) continue;
      const path = [...prefix, i];

      if (node.id === targetId) return path;
      const nested = scan(node.children, path);

      if (nested) return nested;
    }

    return null;
  };

  const mainPath = scan(value.children, []);

  if (mainPath) return { path: mainPath, root: 'main' };
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const path = scan(readNamedRootChildren(value.roots, root) ?? [], []);

      if (path) return { path, root };
    }
  }

  return null;
};

type RunStreamItem =
  | Readonly<{ ch: string; kind: 'char'; marks: JsonRecord; tokenPos: number }>
  | Readonly<{ kind: 'token'; token: JsonToken }>;

const extractRunStream = (
  docIndex: DocumentIndex,
  from: number,
  length: number
): readonly RunStreamItem[] => {
  const context = docIndex.openContextAt(from);
  const top = context.at(-1);
  let activeMarks: JsonRecord =
    top?.kind === 'text' ? textPropsOf(docIndex.node(top.path)) : {};
  const { tokens } = docIndex.slice(from, from + length);
  const items: RunStreamItem[] = [];
  let pos = from;

  for (const token of tokens) {
    if (token.kind === 'open' && token.nodeKind === 'text') {
      activeMarks = token.props;
      pos += 1;
    } else if (token.kind === 'close' && token.nodeKind === 'text') {
      activeMarks = {};
      pos += 1;
    } else if (token.kind === 'text') {
      for (let i = 0; i < token.text.length; i += 1) {
        items.push({
          ch: token.text[i],
          kind: 'char',
          marks: activeMarks,
          tokenPos: pos + i,
        });
      }
      pos += token.text.length;
    } else {
      items.push({ kind: 'token', token });
      pos += 1;
    }
  }

  return items;
};

const composeAndStripNoops = (
  base: JsonEditorValue,
  change: DocumentChange,
  formatInverse: DocumentChange
): DocumentChange => {
  let structure = change.compose(formatInverse, base);

  for (const [root, rootChange] of getInternalDocumentChangeEntries(
    structure
  )) {
    const cleaned = rootChange.stripNoopSections(valueRootIndex(base, root));

    if (cleaned !== rootChange) {
      structure = withInternalDocumentRootChange(structure, root, cleaned);
    }
  }

  return structure;
};

const splitCarriedRunFormatTail = <T extends JsonEditorValue>(
  base: T,
  change: DocumentChange,
  after: T,
  carried: readonly CarriedRun[]
): V4FormatSplit<T> | null => {
  const forwardChars: FormatCharTarget[] = [];
  const inverseChars: FormatCharTarget[] = [];

  for (const run of carried) {
    const baseIndex = valueRootIndex(base, run.root);
    const afterIndex = valueRootIndex(after, run.root);
    const baseItems = extractRunStream(baseIndex, run.source, run.length);
    const afterItems = extractRunStream(afterIndex, run.at, run.landed);

    if (baseItems.length !== afterItems.length) return null;

    for (let i = 0; i < baseItems.length; i += 1) {
      const left = baseItems[i];
      const right = afterItems[i];

      if (left.kind !== right.kind) return null;
      if (left.kind === 'token' && right.kind === 'token') {
        if (!tokensEqual(left.token, right.token)) return null;
        continue;
      }
      if (left.kind !== 'char' || right.kind !== 'char') return null;
      if (left.ch !== right.ch) return null;
      if (jsonEqual(left.marks, right.marks)) continue;

      const forwardDelta = diffUserMarkDelta(left.marks, right.marks);
      const inverseDelta = diffUserMarkDelta(right.marks, left.marks);

      if (!forwardDelta || !inverseDelta) return null;

      const target = charTargetAtTokenPos(afterIndex, right.tokenPos);

      if (!target) return null;
      forwardChars.push({
        delta: forwardDelta,
        id: target.id,
        offset: target.offset,
      });
      inverseChars.push({
        delta: inverseDelta,
        id: target.id,
        offset: target.offset,
      });
    }
  }

  if (forwardChars.length === 0) return null;

  const formatSteps = coalesceFormatCharTargets(forwardChars);
  const invFormatSteps = coalesceFormatCharTargets(inverseChars);

  try {
    const structureAfter = applyV4Steps(after, invFormatSteps);
    const format = bindV4DocumentChange(
      createV4DocumentChange(formatSteps),
      structureAfter
    );
    const formatInverse = bindV4DocumentChange(
      createV4DocumentChange(invFormatSteps),
      after
    );
    const structure = composeAndStripNoops(base, change, formatInverse);

    return {
      format,
      formatInverse,
      structure,
      structureAfter,
    };
  } catch {
    return null;
  }
};

export const splitV4FormatTail = <T extends JsonEditorValue>(
  base: T,
  change: DocumentChange,
  after: T,
  isSetValued: DocumentSetPropertyResolver,
  allowExtract = false,
  carried?: readonly CarriedRun[]
): V4FormatSplit<T> | null => {
  const attached = getV4Steps(change);

  if (attached || (allowExtract && !change.empty)) {
    let steps: readonly V4Step[] | null = null;

    try {
      steps = attached ?? extractV4Between(base, after, { isSetValued });
    } catch {
      steps = null;
    }

    if (steps && steps.length > 0) {
      let hasFormat = false;
      let hasStruct = false;

      for (const step of steps) {
        if (isUserFormatStep(step)) hasFormat = true;
        else hasStruct = true;
      }

      if (hasFormat && hasStruct) {
        const structSteps = steps.filter((step) => !isUserFormatStep(step));

        try {
          const structureAfter = applyV4Steps(base, structSteps);
          const formatSteps = extractV4Between(structureAfter, after, {
            isSetValued,
          });

          if (formatSteps.length > 0 && formatSteps.every(isUserFormatStep)) {
            const format = bindV4DocumentChange(
              createV4DocumentChange(formatSteps),
              structureAfter
            );
            const formatInverse = format.invert(structureAfter);
            const structure = composeAndStripNoops(base, change, formatInverse);

            return {
              format,
              formatInverse,
              structure,
              structureAfter,
            };
          }
        } catch {
          // Try carried-run mark split below.
        }
      }
    }
  }

  if (carried && carried.length > 0) {
    return splitCarriedRunFormatTail(base, change, after, carried);
  }

  return null;
};

export const rebaseCarriedFormatViaLetters = (
  structureAfter: JsonEditorValue,
  format: DocumentChange,
  recordedAfter: JsonEditorValue,
  letters: Readonly<{
    root: string;
    letterAt: (position: number) => LetterPlace;
  }>,
  structRepair: DocumentChange,
  repairedStructA: DocumentChange,
  repairedStructAfter: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver
): V4HistoryRebaseResult | null => {
  let formatSteps: readonly V4Step[];

  try {
    formatSteps =
      getV4Steps(format) ??
      extractV4Between(structureAfter, recordedAfter, { isSetValued });
  } catch {
    return null;
  }

  if (formatSteps.length === 0 || !formatSteps.every(isUserFormatStep)) {
    return null;
  }

  const structureIndex = valueRootIndex(structureAfter, letters.root);
  const repairedIndex = valueRootIndex(repairedStructAfter, letters.root);
  const repairRoot = structRepair.empty
    ? null
    : (getInternalDocumentRootChange(structRepair, letters.root) ?? null);
  const projectedChars: FormatCharTarget[] = [];
  const unprojectedChars: FormatCharTarget[] = [];
  const otherRootSteps: V4FormatTextStep[] = [];

  for (const step of formatSteps) {
    if (step.op !== 'format_text') return null;

    const loc = locateElementById(structureAfter, step.target);

    if (!loc) return null;
    if (loc.root !== letters.root) {
      otherRootSteps.push(step);
      continue;
    }

    const positions = elementCharTokenPositions(structureIndex, loc.path);

    if (!positions) return null;

    const delta = formatStepDelta(step);

    for (let k = 0; k < step.length; k += 1) {
      const charOffset = step.offset + k;
      const tokPos = positions[charOffset];

      if (tokPos === undefined || tokPos < 0) {
        unprojectedChars.push({ delta, id: step.target, offset: charOffset });
        continue;
      }

      const landed = letters.letterAt(tokPos);

      if (landed === null) {
        continue;
      }
      if (typeof landed === 'number') {
        const mappedPos = repairRoot ? repairRoot.mapPos(landed, 1) : landed;

        if (mappedPos === null) continue;

        const dest = charTargetAtTokenPos(repairedIndex, mappedPos);

        if (!dest) return null;
        projectedChars.push({ delta, id: dest.id, offset: dest.offset });
      } else {
        unprojectedChars.push({ delta, id: step.target, offset: charOffset });
      }
    }
  }

  const mappedSteps: V4FormatTextStep[] = [
    ...coalesceFormatCharTargets(projectedChars),
  ];
  const unprojectedSteps: V4FormatTextStep[] = [
    ...coalesceFormatCharTargets(unprojectedChars),
    ...otherRootSteps,
  ];

  if (unprojectedSteps.length > 0) {
    let editSteps: readonly V4Step[];

    try {
      editSteps =
        getV4Steps(repairedStructA) ??
        (repairedStructA.empty
          ? []
          : extractV4Between(structureAfter, repairedStructAfter, {
              isSetValued,
            }));
    } catch {
      return null;
    }

    try {
      const rebased = rebaseV4Changes(
        structureAfter,
        editSteps,
        unprojectedSteps,
        { formatConflictWinner: 'a', insertTieBreak: 'b' }
      );

      if (!rebased.ok) return null;
      for (const step of rebased.bPrime) {
        if (step.op !== 'format_text') return null;
        mappedSteps.push(step);
      }
    } catch {
      return null;
    }
  }

  try {
    const b = bindV4DocumentChange(
      createV4DocumentChange(mappedSteps),
      repairedStructAfter
    );
    const afterFmt = b.apply(repairedStructAfter);
    const a = DocumentChange.between(recordedAfter, afterFmt);

    return { a, b };
  } catch {
    return null;
  }
};

const locateTextPointById = (
  value: JsonEditorValue,
  root: string,
  point: JsonPoint
): Readonly<{ id: string; offset: number }> | null => {
  if (point.path.length < 2) return null;

  const hostPath = point.path.slice(0, -1);
  const leafIndex = point.path.at(-1);

  if (leafIndex === undefined) return null;

  let host: JsonNode;

  try {
    host = valueRootIndex(value, root).node(hostPath);
  } catch {
    return null;
  }

  if (
    !isElementNode(host) ||
    !isTextBearingElement(host) ||
    typeof host.id !== 'string' ||
    host.id.length === 0
  ) {
    return null;
  }

  let offset = 0;

  for (let i = 0; i < leafIndex; i += 1) {
    const child = host.children[i];

    if (!child) return null;
    offset += isTextNode(child) ? child.text.length : 1;
  }

  return { id: host.id, offset: offset + point.offset };
};

const resolveIdOffsetToPoint = (
  after: JsonEditorValue,
  root: string,
  targetId: string,
  targetOffset: number,
  hintPath?: readonly number[]
): JsonPoint | null => {
  let found: Readonly<{
    node: JsonElementNode;
    path: readonly number[];
  }> | null = null;

  if (hintPath && hintPath.length > 0) {
    try {
      const node = valueRootIndex(after, root).node(hintPath);

      if (isElementNode(node) && node.id === targetId) {
        found = { node, path: hintPath };
      }
    } catch {
      found = null;
    }
  }

  if (!found) {
    const lookup = getValueIdLookup(after);

    if (lookup) {
      const loc = lookup(targetId);

      if (loc && loc.root === root) {
        try {
          const node = valueRootIndex(after, root).node(loc.path);

          if (isElementNode(node) && node.id === targetId) {
            found = { node, path: loc.path };
          }
        } catch {
          found = null;
        }
      }
    }
  }

  if (!found) {
    const nodes = valueRoot(after, root);
    const find = (
      list: readonly JsonNode[],
      prefix: readonly number[]
    ): Readonly<{ node: JsonElementNode; path: readonly number[] }> | null => {
      for (let i = 0; i < list.length; i += 1) {
        const node = list[i];

        if (!isElementNode(node)) continue;
        const path = [...prefix, i];

        if (node.id === targetId) return { node, path };
        const nested = find(node.children, path);

        if (nested) return nested;
      }

      return null;
    };

    found = find(nodes, []);
  }

  if (!found || !isTextBearingElement(found.node)) return null;

  let cursor = 0;
  let lastTextIndex = -1;
  let lastTextLength = 0;

  for (let i = 0; i < found.node.children.length; i += 1) {
    const child = found.node.children[i];

    if (isTextNode(child)) {
      const end = cursor + child.text.length;

      if (targetOffset >= cursor && targetOffset <= end) {
        return {
          offset: targetOffset - cursor,
          path: [...found.path, i],
        };
      }
      lastTextIndex = i;
      lastTextLength = child.text.length;
      cursor = end;
    } else {
      cursor += 1;
    }
  }

  if (lastTextIndex !== -1) {
    return {
      offset: lastTextLength,
      path: [...found.path, lastTextIndex],
    };
  }

  return null;
};

const lookupTextBearingLength = (
  value: JsonEditorValue,
  targetId: string
): number | undefined => {
  const lookup = getValueIdLookup(value);

  if (lookup) {
    const loc = lookup(targetId);

    if (!loc) return undefined;
    try {
      const node = valueRootIndex(value, loc.root).node(loc.path);

      if (isElementNode(node) && isTextBearingElement(node)) {
        return elementStreamLength(node);
      }
    } catch {
      return undefined;
    }

    return undefined;
  }

  const node = indexElements(value).get(targetId);

  return node && isTextBearingElement(node)
    ? elementStreamLength(node)
    : undefined;
};

const mapPointThroughV4Steps = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  steps: readonly V4Step[],
  point: JsonPoint,
  root: string
): JsonPoint | null => {
  const located = locateTextPointById(before, root, point);

  if (!located) return null;

  let { id } = located;
  let { offset } = located;
  const needsLengths = steps.some(
    (step) => step.op === 'split_node' || step.op === 'join_nodes'
  );
  const lengths = new Map<string, number>();
  const getLength = (targetId: string): number | undefined => {
    if (!needsLengths) return undefined;
    if (lengths.has(targetId)) return lengths.get(targetId);
    const len = lookupTextBearingLength(before, targetId);

    if (len !== undefined) lengths.set(targetId, len);

    return len;
  };

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text': {
        if (step.target === id && step.offset < offset) {
          offset += step.text.length;
        }
        if (needsLengths) {
          const prev = getLength(step.target);

          if (prev !== undefined) {
            lengths.set(step.target, prev + step.text.length);
          }
        }
        break;
      }
      case 'delete_text': {
        if (step.target === id) {
          if (offset > step.offset + step.length) {
            offset -= step.length;
          } else if (offset > step.offset) {
            ({ offset } = step);
          }
        }
        if (needsLengths) {
          const prev = getLength(step.target);

          if (prev !== undefined) {
            lengths.set(step.target, Math.max(0, prev - step.length));
          }
        }
        break;
      }
      case 'split_node': {
        const prev = getLength(step.id);

        if (prev !== undefined) {
          lengths.set(step.id, step.at);
          lengths.set(step.newId, Math.max(0, prev - step.at));
        }
        if (step.id === id && offset > step.at) {
          id = step.newId;
          offset -= step.at;
        }
        break;
      }
      case 'join_nodes': {
        const leftLen = getLength(step.target);
        const rightLen = getLength(step.source);

        if (step.source === id) {
          if (leftLen === undefined) return null;
          id = step.target;
          offset += leftLen;
        }
        if (leftLen !== undefined && rightLen !== undefined) {
          lengths.set(step.target, leftLen + rightLen);
        }
        lengths.delete(step.source);
        break;
      }
      case 'remove_node': {
        if (step.id === id) return null;
        lengths.delete(step.id);
        break;
      }
      case 'insert_node': {
        if ('offset' in step.to) {
          if (step.to.id === id && step.to.offset < offset) {
            offset += 1;
          }
          if (needsLengths) {
            const prev = getLength(step.to.id);

            if (prev !== undefined) lengths.set(step.to.id, prev + 1);
          }
        }
        break;
      }
      case 'wrap_inline':
      case 'unwrap_inline': {
        if (
          (step.op === 'wrap_inline' && step.target === id) ||
          (step.op === 'unwrap_inline' &&
            (step.parent === id || step.id === id))
        ) {
          return null;
        }
        break;
      }
      default: {
        break;
      }
    }
  }

  return resolveIdOffsetToPoint(
    after,
    root,
    id,
    offset,
    id === located.id ? point.path.slice(0, -1) : undefined
  );
};

export const mapTextSelectionViaV4 = (
  editor: AnyEditor,
  selection: Selection,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  root: string,
  exact = false
): Selection => {
  if (exact || !selection || !SelectionApi.isText(selection)) {
    return mapSelectionThroughChange(
      editor,
      selection,
      change,
      before,
      after,
      root
    ).selection;
  }

  const steps = getV4Steps(change);

  if (steps) {
    const anchor = mapPointThroughV4Steps(
      before,
      after,
      steps,
      selection.anchor,
      root
    );
    const focus = mapPointThroughV4Steps(
      before,
      after,
      steps,
      selection.focus,
      root
    );

    if (anchor && focus) {
      return {
        ...selection,
        anchor: { ...selection.anchor, ...anchor },
        focus: { ...selection.focus, ...focus },
      };
    }
  }

  return mapSelectionThroughChange(
    editor,
    selection,
    change,
    before,
    after,
    root
  ).selection;
};

export const tryExternalYjsCarriedFormat = (
  base: JsonEditorValue,
  edit: DocumentChange,
  editAfter: JsonEditorValue,
  step: DocumentChange,
  stepAfter: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver
): Readonly<{ a: DocumentChange; b: DocumentChange }> | null => {
  const isExternalYjs =
    isExternalRootChangeOrigin(edit) ||
    hasInternalDocumentChangeStepFirstAt(edit);

  if (!isExternalYjs) return null;

  const attachedStepFast = getV4Steps(step);

  if (
    !attachedStepFast ||
    attachedStepFast.length === 0 ||
    !attachedStepFast.every(isUserFormatStep) ||
    getV4RegisterSteps(step).length > 0 ||
    getInternalDocumentChangeRecords(step).size > 0
  ) {
    return null;
  }

  const roots = [
    ...new Set([
      ...getInternalDocumentChangeRootKeys(edit),
      ...getInternalDocumentChangeRootKeys(step),
    ]),
  ];

  if (roots.length !== 1) return null;

  const root = roots[0];
  const beforeIndex = valueRootIndex(base, root);
  const afterIndex = valueRootIndex(editAfter, root);
  const direct = getInternalDocumentRootChange(edit, root);
  const directRuns = direct ? keptRunsOf(direct, 0, afterIndex.length) : [];
  const aligned = RootChange.aligned(beforeIndex, afterIndex);
  const alignedRuns = aligned ? keptRunsOf(aligned, 0, afterIndex.length) : [];
  const findIn = (
    runs: ReadonlyArray<Readonly<{ at: number; from: number; to: number }>>,
    pos: number
  ): number | null => {
    for (const run of runs) {
      const len = run.to - run.from;

      if (pos >= run.at && pos < run.at + len) {
        return run.from + (pos - run.at);
      }
    }

    return null;
  };
  const mapped = rebaseCarriedFormatViaLetters(
    base,
    step,
    stepAfter,
    {
      letterAt: (pos) => findIn(directRuns, pos) ?? findIn(alignedRuns, pos),
      root,
    },
    DocumentChange.empty,
    edit,
    editAfter,
    isSetValued
  );

  if (!mapped) return null;

  const origTargets = new Set(
    attachedStepFast
      .filter((s): s is V4FormatTextStep => s.op === 'format_text')
      .map((s) => s.target)
  );
  const mappedSteps = getV4Steps(mapped.b) ?? [];
  const movedAcrossElements = mappedSteps.some(
    (s) => s.op === 'format_text' && !origTargets.has(s.target)
  );

  return movedAcrossElements ? mapped : null;
};

export const tryV4HistoryRebase = (
  base: JsonEditorValue,
  edit: DocumentChange,
  editAfter: JsonEditorValue,
  step: DocumentChange,
  stepAfter: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver,
  exact = false,
  canRemoveEmptyParent = false
): V4HistoryRebaseResult | null =>
  tryExternalYjsCarriedFormat(
    base,
    edit,
    editAfter,
    step,
    stepAfter,
    isSetValued
  ) ??
  resolveV4HistoryDocumentChange(
    base,
    edit,
    editAfter,
    step,
    stepAfter,
    isSetValued,
    exact,
    canRemoveEmptyParent
  );

export const remintForeignRestoredV4Change = (
  change: DocumentChange,
  liveIds: ReadonlySet<string>,
  currentScope: string,
  mint: () => string,
  renamed: Map<string, string>
): DocumentChange => {
  const steps = getV4Steps(change);

  if (!steps || steps.length === 0) return change;

  let changed = false;

  const mapRef = (id: string): string => {
    const mapped = renamed.get(id);

    if (mapped !== undefined) {
      changed = true;
      return mapped;
    }

    return id;
  };

  const mintIfForeignNonLive = (id: string): string => {
    if (liveIds.has(id)) return id;

    const existing = renamed.get(id);

    if (existing !== undefined) {
      changed = true;
      return existing;
    }

    const parsed = parseScopedElementId(id);

    if (parsed && parsed.scope === currentScope) return id;

    const fresh = mint();

    renamed.set(id, fresh);
    changed = true;

    return fresh;
  };

  const remapNode = (node: JsonNode): JsonNode => {
    if (!isElementNode(node)) return node;

    const nextId =
      typeof node.id === 'string' ? mintIfForeignNonLive(node.id) : node.id;
    const nextChildren = node.children.map(remapNode);

    if (
      nextId === node.id &&
      nextChildren.every((child, index) => child === node.children[index])
    ) {
      return node;
    }

    return {
      ...node,
      ...(nextId === undefined ? {} : { id: nextId }),
      children: nextChildren,
    };
  };

  const remapPlace = (place: V4Place): V4Place =>
    'id' in place ? { ...place, id: mapRef(place.id) } : place;

  const nextSteps: V4Step[] = steps.map((step): V4Step => {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        return { ...step, target: mapRef(step.target) };
      }
      case 'insert_node': {
        return {
          ...step,
          node: remapNode(step.node) as JsonElementNode,
          to: remapPlace(step.to),
        };
      }
      case 'remove_node':
      case 'set_props': {
        return { ...step, id: mapRef(step.id) };
      }
      case 'move_node': {
        return {
          ...step,
          id: mapRef(step.id),
          to: remapPlace(step.to),
        };
      }
      case 'split_node': {
        return {
          ...step,
          id: mapRef(step.id),
          newId: mintIfForeignNonLive(step.newId),
        };
      }
      case 'join_nodes': {
        return {
          ...step,
          source: mapRef(step.source),
          target: mapRef(step.target),
        };
      }
      case 'wrap_inline': {
        return {
          ...step,
          node: remapNode(step.node) as JsonElementNode,
          target: mapRef(step.target),
        };
      }
      case 'unwrap_inline': {
        return {
          ...step,
          id: mapRef(step.id),
          parent: mapRef(step.parent),
        };
      }
      default: {
        return step;
      }
    }
  });

  if (!changed) return change;

  return createV4DocumentChange(nextSteps, {
    records: getInternalDocumentChangeRecords(change),
  });
};
