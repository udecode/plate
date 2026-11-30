import type {
  EditorSchemaElementStructure,
  EditorStateSchemaApi,
  SchemaContentRootStructure,
  Value,
} from '../..';
import { isRecord, jsonEqual, type JsonRecord } from '../../core/change/json';
import {
  isElementNode,
  isTextNode,
  nodeProps,
  type JsonNode,
} from '../../core/change/tokens';
import { readNamedRootChildren } from '../../internal/root-location';
import type { ComparisonDocument } from './comparison-internal';
import { comparisonHash, stableStringify } from './comparison-internal';
import type { ComparisonSpan } from './comparison-types';

export type ComparisonTextSegment = Readonly<{
  from: number;
  offsetFrom: number;
  offsetTo: number;
  properties: Readonly<JsonRecord>;
  text: string;
  to: number;
}>;

export type ComparisonIndexNode = Readonly<{
  blockContainer: boolean;
  canonical: string;
  childIndexes: readonly number[];
  contentFrom: number;
  contentTo: number;
  exactHash: string;
  from: number;
  index: number;
  inline: boolean;
  kind: 'element' | 'text';
  node: JsonNode;
  parentIndex: number | null;
  path: readonly number[];
  properties: Readonly<JsonRecord>;
  root: string | null;
  span: ComparisonSpan;
  structure: EditorSchemaElementStructure | null;
  text: string;
  textSegments: readonly ComparisonTextSegment[];
  to: number;
  type: string | null;
  void: boolean;
}>;

export type ComparisonRootIndex = Readonly<{
  length: number;
  name: string | null;
  nodeIndexes: readonly number[];
  structure: SchemaContentRootStructure | null;
  topLevelIndexes: readonly number[];
}>;

export type ComparisonDocumentIndex = Readonly<{
  nodes: readonly ComparisonIndexNode[];
  roots: ReadonlyMap<string | null, ComparisonRootIndex>;
  textUnits: number;
}>;

const rootChildren = <V extends Value>(
  document: ComparisonDocument<V>,
  root: string | null
): readonly JsonNode[] =>
  (root === null
    ? document.children
    : (readNamedRootChildren(document.roots, root) ??
      [])) as readonly JsonNode[];

const span = (root: string | null, from: number, to: number) =>
  Object.freeze({ from, root, to });

const elementType = (node: JsonNode) =>
  isElementNode(node) && typeof node.type === 'string' ? node.type : null;

export const createComparisonIndex = <V extends Value>(
  document: ComparisonDocument<V>,
  schema: EditorStateSchemaApi<V>
): ComparisonDocumentIndex => {
  const nodes: ComparisonIndexNode[] = [];
  const rootIndexes: Array<Omit<ComparisonRootIndex, 'structure'>> = [];
  const rootStructures = new Map<string, SchemaContentRootStructure>();
  const rootNames: Array<string | null> = [
    null,
    ...Object.keys(document.roots ?? {}).sort(),
  ];
  let textUnits = 0;

  for (const root of rootNames) {
    let position = 0;
    const rootNodeIndexes: number[] = [];
    const topLevelIndexes: number[] = [];

    const visit = (
      node: JsonNode,
      path: readonly number[],
      parentIndex: number | null
    ): number => {
      const index = nodes.length;
      const from = position;

      position += 1;
      nodes.push(undefined as never);

      const contentFrom = position;
      const childIndexes: number[] = [];
      let text: string;
      let textSegments: ComparisonTextSegment[];

      if (isTextNode(node)) {
        const { text: nodeText } = node;

        text = nodeText;
        textUnits += nodeText.length;
        position += nodeText.length;
        textSegments = [
          Object.freeze({
            from: contentFrom,
            offsetFrom: 0,
            offsetTo: nodeText.length,
            properties: nodeProps(node),
            text: nodeText,
            to: contentFrom + nodeText.length,
          }),
        ];
      } else {
        for (const [childIndex, child] of node.children.entries()) {
          childIndexes.push(visit(child, [...path, childIndex], index));
        }
        let offset = 0;

        textSegments = childIndexes.flatMap((childIndex) =>
          nodes[childIndex].textSegments.map((segment) => {
            const length = segment.offsetTo - segment.offsetFrom;
            const result = Object.freeze({
              ...segment,
              offsetFrom: offset,
              offsetTo: offset + length,
            });

            offset += length;

            return result;
          })
        );
        text = childIndexes
          .map((childIndex) => nodes[childIndex].text)
          .join('');
      }

      const contentTo = position;

      position += 1;
      const to = position;
      const canonical = stableStringify(node);
      const properties = nodeProps(node);
      const type = elementType(node);
      const element = type === null ? null : schema.element(type);
      const record: ComparisonIndexNode = Object.freeze({
        blockContainer: childIndexes.some(
          (childIndex) =>
            nodes[childIndex].kind === 'element' && !nodes[childIndex].inline
        ),
        canonical,
        childIndexes: Object.freeze(childIndexes),
        contentFrom,
        contentTo,
        exactHash: comparisonHash(canonical),
        from,
        index,
        inline: element?.behavior.inline ?? false,
        kind: isElementNode(node) ? 'element' : 'text',
        node,
        parentIndex,
        path: Object.freeze([...path]),
        properties,
        root,
        span: span(root, from, to),
        structure: element?.structure ?? null,
        text,
        textSegments: Object.freeze(textSegments),
        to,
        type,
        void: element?.behavior.void ?? false,
      });

      nodes[index] = record;
      rootNodeIndexes.push(index);

      const { childRoots } = node;

      if (element && isRecord(childRoots)) {
        for (const [slot, contentRoot] of Object.entries(
          element.contentRoots
        )) {
          const childRoot = Object.hasOwn(childRoots, slot)
            ? childRoots[slot]
            : undefined;

          if (contentRoot.structure && typeof childRoot === 'string') {
            rootStructures.set(childRoot, contentRoot.structure);
          }
        }
      }

      return index;
    };

    rootChildren(document, root).forEach((node, index) => {
      topLevelIndexes.push(visit(node, [index], null));
    });
    rootIndexes.push({
      length: position,
      name: root,
      nodeIndexes: Object.freeze(rootNodeIndexes),
      topLevelIndexes: Object.freeze(topLevelIndexes),
    });
  }

  return Object.freeze({
    nodes: Object.freeze(nodes),
    roots: new Map(
      rootIndexes.map((rootIndex) => [
        rootIndex.name,
        Object.freeze({
          ...rootIndex,
          structure:
            rootIndex.name === null
              ? null
              : (rootStructures.get(rootIndex.name) ?? null),
        }),
      ])
    ),
    textUnits,
  });
};

export const comparisonTextSpans = (
  node: ComparisonIndexNode,
  from: number,
  to: number
) => {
  if (from === to) return Object.freeze([]);

  return Object.freeze(
    node.textSegments.flatMap((segment) => {
      const overlapFrom = Math.max(from, segment.offsetFrom);
      const overlapTo = Math.min(to, segment.offsetTo);

      return overlapFrom < overlapTo
        ? [
            span(
              node.root,
              segment.from + overlapFrom - segment.offsetFrom,
              segment.from + overlapTo - segment.offsetFrom
            ),
          ]
        : [];
    })
  );
};

export const comparisonTextPoint = (
  node: ComparisonIndexNode,
  offset: number
): ComparisonSpan => {
  const bounded = Math.max(0, Math.min(offset, node.text.length));
  const segment =
    node.textSegments.find(
      (candidate) =>
        candidate.offsetFrom <= bounded && bounded <= candidate.offsetTo
    ) ?? node.textSegments.at(-1);
  const position = segment
    ? segment.from +
      Math.max(0, Math.min(bounded - segment.offsetFrom, segment.text.length))
    : node.contentFrom;

  return span(node.root, position, position);
};

export const comparisonTextRuns = (node: ComparisonIndexNode) => {
  const runs: Array<
    Readonly<{
      from: number;
      properties: Readonly<JsonRecord>;
      text: string;
      to: number;
    }>
  > = [];

  for (const segment of node.textSegments) {
    const previous = runs.at(-1);

    if (
      previous &&
      stableStringify(previous.properties) ===
        stableStringify(segment.properties)
    ) {
      runs[runs.length - 1] = Object.freeze({
        from: previous.from,
        properties: previous.properties,
        text: previous.text + segment.text,
        to: segment.to,
      });
      continue;
    }
    runs.push(
      Object.freeze({
        from: segment.from,
        properties: segment.properties,
        text: segment.text,
        to: segment.to,
      })
    );
  }

  return Object.freeze(runs);
};

const mergeTextSegments = (segments: readonly ComparisonTextSegment[]) => {
  const runs: Array<
    Readonly<{
      properties: Readonly<JsonRecord>;
      text: string;
    }>
  > = [];

  for (const segment of segments) {
    const previous = runs.at(-1);

    if (
      previous &&
      stableStringify(previous.properties) ===
        stableStringify(segment.properties)
    ) {
      runs[runs.length - 1] = {
        properties: previous.properties,
        text: previous.text + segment.text,
      };
      continue;
    }
    runs.push({ properties: segment.properties, text: segment.text });
  }

  return runs;
};

const keptSegmentMarksChanged = (
  beforeSegments: readonly ComparisonTextSegment[],
  afterSegments: readonly ComparisonTextSegment[]
): boolean => {
  const before = beforeSegments.filter((segment) => segment.text.length > 0);
  const after = afterSegments.filter((segment) => segment.text.length > 0);

  if (before.length === 0 || after.length === 0) return false;

  const beforeKeys = before.map((segment) =>
    stableStringify(segment.properties)
  );
  const afterKeys = after.map((segment) => stableStringify(segment.properties));
  const beforeLen = before.reduce(
    (sum, segment) => sum + segment.text.length,
    0
  );
  const afterLen = after.reduce((sum, segment) => sum + segment.text.length, 0);
  const shorter = Math.min(beforeLen, afterLen);

  let prefix = 0;
  let bi = 0;
  let bo = 0;
  let ai = 0;
  let ao = 0;

  while (prefix < shorter) {
    if (before[bi].text[bo] !== after[ai].text[ao]) break;
    if (beforeKeys[bi] !== afterKeys[ai]) return true;
    prefix += 1;
    bo += 1;
    if (bo === before[bi].text.length) {
      bi += 1;
      bo = 0;
    }
    ao += 1;
    if (ao === after[ai].text.length) {
      ai += 1;
      ao = 0;
    }
  }

  const remaining = shorter - prefix;

  if (remaining <= 0) return false;

  let suffix = 0;

  bi = before.length - 1;
  bo = before[bi].text.length - 1;
  ai = after.length - 1;
  ao = after[ai].text.length - 1;

  while (suffix < remaining) {
    if (before[bi].text[bo] !== after[ai].text[ao]) break;
    if (beforeKeys[bi] !== afterKeys[ai]) return true;
    suffix += 1;
    bo -= 1;
    if (bo < 0) {
      bi -= 1;
      bo = bi >= 0 ? before[bi].text.length - 1 : 0;
    }
    ao -= 1;
    if (ao < 0) {
      ai -= 1;
      ao = ai >= 0 ? after[ai].text.length - 1 : 0;
    }
  }

  return false;
};

const segmentListMarksChanged = (
  beforeSegments: readonly ComparisonTextSegment[],
  afterSegments: readonly ComparisonTextSegment[]
): boolean => {
  const beforeRuns = mergeTextSegments(beforeSegments);
  const afterRuns = mergeTextSegments(afterSegments);
  const beforeText = beforeRuns.map((run) => run.text).join('');
  const afterText = afterRuns.map((run) => run.text).join('');

  if (beforeText === afterText) {
    return (
      beforeRuns.length !== afterRuns.length ||
      beforeRuns.some(
        (run, index) =>
          run.text !== afterRuns[index].text ||
          !jsonEqual(run.properties, afterRuns[index].properties)
      )
    );
  }
  if (
    beforeRuns.length !== afterRuns.length ||
    beforeRuns.some(
      (run, index) => !jsonEqual(run.properties, afterRuns[index].properties)
    )
  ) {
    return true;
  }

  return keptSegmentMarksChanged(beforeSegments, afterSegments);
};

const directTextUnits = (
  index: ComparisonDocumentIndex,
  node: ComparisonIndexNode
): ReadonlyArray<readonly ComparisonTextSegment[]> | null => {
  let hasTextChild = false;
  let hasElementChild = false;

  for (const childIndex of node.childIndexes) {
    if (index.nodes[childIndex].kind === 'text') hasTextChild = true;
    else hasElementChild = true;
  }
  if (!hasTextChild || !hasElementChild) return null;

  const units: ComparisonTextSegment[][] = [];
  let current: ComparisonTextSegment[] | null = null;

  for (const childIndex of node.childIndexes) {
    const child = index.nodes[childIndex];

    if (child.kind === 'text') {
      if (!current) {
        current = [];
        units.push(current);
      }
      current.push(...child.textSegments);
    } else {
      current = null;
    }
  }

  return units;
};

/** True when any text-run mark or kept-character mark boundary changed between two matched nodes. */
export const nodeTextMarksChanged = (
  beforeIndex: ComparisonDocumentIndex,
  source: ComparisonIndexNode,
  afterIndex: ComparisonDocumentIndex,
  target: ComparisonIndexNode
): boolean => {
  if (segmentListMarksChanged(source.textSegments, target.textSegments)) {
    return true;
  }

  const beforeUnits = directTextUnits(beforeIndex, source);
  const afterUnits = directTextUnits(afterIndex, target);

  if (beforeUnits && afterUnits && beforeUnits.length === afterUnits.length) {
    for (let index = 0; index < beforeUnits.length; index += 1) {
      if (segmentListMarksChanged(beforeUnits[index], afterUnits[index])) {
        return true;
      }
    }
  }

  return false;
};
