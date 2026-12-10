import { getDefined } from '../../internal/get-defined';
import type { DocumentIndex } from './document-index';
import type { JsonRecord } from './json';
import {
  addSection,
  applyPropertyModifications,
  type ChildRun,
  type DocumentSetPropertyResolver,
  getDocumentPropertyContext,
  propertyDeltaFromModifications,
  RootChange,
  type RootChangeSection,
  type SectionData,
  semanticPropertyModifications,
} from './root-change';
import {
  closeToken,
  isTextNode,
  type JsonNode,
  type JsonToken,
  nodeProps,
  openToken,
  PreparedTokenSlice,
  PROPERTY_SECTION_LENGTH,
} from './tokens';

export const mergeNodeProps = (
  node: JsonNode,
  properties: JsonRecord,
  newProperties: JsonRecord,
  preserveNull: boolean
): JsonRecord => {
  const next = { ...node } as JsonRecord;

  for (const key of Object.keys(properties)) {
    if (!Object.hasOwn(newProperties, key)) delete next[key];
  }
  for (const [key, value] of Object.entries(newProperties)) {
    if (value === undefined || (value === null && !preserveNull)) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }

  return nodeProps(next as JsonNode);
};

const textSplitTokens = (props: JsonRecord) =>
  PreparedTokenSlice.fromTokens([closeToken('text'), openToken('text', props)]);

export const setNodesChangeWithIndex = (
  document: DocumentIndex,
  updates: ReadonlyArray<
    Readonly<{
      newProperties: JsonRecord;
      path: readonly number[];
      properties: JsonRecord;
    }>
  >,
  isSetValued: DocumentSetPropertyResolver = () => false,
  root: string | null = null,
  preserveNull = false
): Readonly<{ change: RootChange; indexedAfter: DocumentIndex }> => {
  const entries: Array<{
    from: number;
    index: number;
    modifications: ReturnType<typeof semanticPropertyModifications>;
    path: readonly number[];
    props: JsonRecord;
  }> = [];
  let sorted = true;
  let lastFrom = -1;

  for (let i = 0; i < updates.length; i += 1) {
    const { newProperties, path, properties } = getDefined(updates[i]);
    const node = document.node(path);
    const context = getDocumentPropertyContext(document, path, root);
    const origProps = nodeProps(node);
    const nextProps = mergeNodeProps(
      node,
      properties,
      newProperties,
      preserveNull
    );
    const modifications = semanticPropertyModifications(
      origProps,
      nextProps,
      (key) => isSetValued(node, key, context)
    );

    if (modifications.length === 0) continue;
    const { from } = document.nodeRange(path);

    if (from < lastFrom) sorted = false;
    lastFrom = from;
    entries.push({
      from,
      index: i,
      modifications,
      path,
      props: applyPropertyModifications(origProps, modifications),
    });
  }

  if (entries.length === 0) {
    return {
      change: RootChange.empty(document.length),
      indexedAfter: document,
    };
  }

  if (!sorted) {
    entries.sort(
      (left, right) => left.from - right.from || left.index - right.index
    );
  }

  const sections: number[] = [];
  const data: SectionData[] = [];
  let position = 0;

  for (const entry of entries) {
    if (entry.from < position) {
      throw new RangeError(
        `Invalid or overlapping change range ${entry.from}-${entry.from + 1}.`
      );
    }
    if (entry.from > position) {
      addSection(sections, data, entry.from - position, -1, null);
    }
    addSection(sections, data, 1, PROPERTY_SECTION_LENGTH, entry.modifications);
    position = entry.from + 1;
  }

  if (position < document.length) {
    addSection(sections, data, document.length - position, -1, null);
  }

  return {
    change: RootChange.fromSections(sections, data),
    indexedAfter: document.withNodeUpdates(entries),
  };
};

export const setNodesChange = (
  document: DocumentIndex,
  updates: ReadonlyArray<
    Readonly<{
      newProperties: JsonRecord;
      path: readonly number[];
      properties: JsonRecord;
    }>
  >,
  isSetValued: DocumentSetPropertyResolver = () => false,
  root: string | null = null,
  preserveNull = false
) =>
  setNodesChangeWithIndex(document, updates, isSetValued, root, preserveNull)
    .change;

export const setNodeChange = (
  document: DocumentIndex,
  path: readonly number[],
  newProperties: JsonRecord,
  properties: JsonRecord = {},
  isSetValued: DocumentSetPropertyResolver = () => false,
  root: string | null = null
) =>
  setNodesChange(
    document,
    [{ newProperties, path, properties }],
    isSetValued,
    root
  );

export type SplitChainLevel = Readonly<{
  path: readonly number[];
  position: number;
  properties: JsonRecord;
}>;

export const splitChainChange = (
  document: DocumentIndex,
  splits: readonly SplitChainLevel[]
): Readonly<{ boundary: number; change: RootChange }> => {
  if (splits.length === 0) {
    throw new Error('Split chain must contain at least one level.');
  }

  const first = getDefined(splits[0]);
  const firstNode = document.node(first.path);
  const boundary = isTextNode(firstNode)
    ? document.positionAt({ path: first.path, offset: first.position })
    : document.childPosition(first.path, first.position);

  const closes: JsonToken[] = [];
  const opens: JsonToken[] = [];

  for (let i = 0; i < splits.length; i += 1) {
    const { path, position, properties } = getDefined(splits[i]);
    const index = path.at(-1);

    if (index === undefined) {
      throw new Error('Cannot split the document root.');
    }

    if (i > 0) {
      const prev = getDefined(splits[i - 1]);

      if (
        prev.path.length !== path.length + 1 ||
        position !== getDefined(prev.path[path.length]) + 1 ||
        !path.every((seg, segIdx) => seg === prev.path[segIdx])
      ) {
        throw new Error('Split chain levels must be contiguous.');
      }
    }

    const node = document.node(path);

    if (isTextNode(node)) {
      if (position < 0 || position > node.text.length) {
        throw new Error(`Cannot split text at offset ${position}.`);
      }
      closes.push(closeToken('text'));
      opens.push(openToken('text', nodeProps({ ...properties, text: '' })));
    } else {
      const effectiveLimit =
        i === 0 ? node.children.length : node.children.length + 1;

      if (position < 0 || position > effectiveLimit) {
        throw new Error(`Cannot split element at child index ${position}.`);
      }

      const type =
        typeof properties.type === 'string'
          ? properties.type
          : typeof node.type === 'string'
            ? node.type
            : undefined;
      const after: JsonNode = {
        ...(type !== undefined ? { type } : {}),
        ...properties,
        children: [],
      };

      closes.push(closeToken('element'));
      opens.push(openToken('element', nodeProps(after)));
    }
  }

  opens.reverse();

  return {
    boundary,
    change: RootChange.create(document, {
      from: boundary,
      insert: PreparedTokenSlice.fromTokens([...closes, ...opens]),
    }),
  };
};

export const splitNodeChange = (
  document: DocumentIndex,
  path: readonly number[],
  position: number,
  properties: JsonRecord
) => splitChainChange(document, [{ path, position, properties }]).change;

export const splitAndSetTextMarksChange = (
  document: DocumentIndex,
  path: readonly number[],
  startOffset: number,
  endOffset: number,
  newProperties: JsonRecord,
  properties: JsonRecord,
  isSetValued: DocumentSetPropertyResolver = () => false,
  root: string | null = null
): Readonly<{ change: RootChange; indexedAfter: DocumentIndex }> => {
  const node = document.node(path);

  if (!isTextNode(node)) {
    throw new Error('splitAndSetTextMarksChange requires a text node.');
  }
  if (
    !Number.isInteger(startOffset) ||
    !Number.isInteger(endOffset) ||
    startOffset < 0 ||
    startOffset >= endOffset ||
    endOffset > node.text.length
  ) {
    throw new RangeError(`Invalid mark range [${startOffset}, ${endOffset}).`);
  }

  const origProps = nodeProps(node);
  const markedProps = mergeNodeProps(node, properties, newProperties, false);
  const context = getDocumentPropertyContext(document, path, root);
  const modifications = semanticPropertyModifications(
    origProps,
    markedProps,
    (key) => isSetValued(node, key, context)
  );

  if (modifications.length === 0) {
    return {
      change: RootChange.empty(document.length),
      indexedAfter: document,
    };
  }

  const normalizedMarkedProps = applyPropertyModifications(
    origProps,
    modifications
  );
  const { text } = node;
  const sections: RootChangeSection[] = [];
  const replacementLeaves: JsonNode[] = [];

  if (startOffset === 0) {
    const { from } = document.nodeRange(path);

    sections.push({
      from,
      properties: propertyDeltaFromModifications(modifications),
      to: from + 1,
    });
  } else {
    sections.push({
      from: document.positionAt({ path, offset: startOffset }),
      insert: textSplitTokens(normalizedMarkedProps),
    });
    replacementLeaves.push({ ...origProps, text: text.slice(0, startOffset) });
  }

  replacementLeaves.push({
    ...normalizedMarkedProps,
    text: text.slice(startOffset, endOffset),
  });

  if (endOffset < text.length) {
    sections.push({
      from: document.positionAt({ path, offset: endOffset }),
      insert: textSplitTokens(origProps),
    });
    replacementLeaves.push({ ...origProps, text: text.slice(endOffset) });
  }

  return {
    change: RootChange.create(document, sections),
    indexedAfter: document.withSplicedNodes(
      path.slice(0, -1),
      getDefined(path.at(-1)),
      1,
      replacementLeaves
    ),
  };
};

/**
 * Coalesce same-slot child runs in input order when an earlier pure insert
 * shares `(path, index)` with a subsequent run, so local `RootChange.create`
 * and descending V4 recording emit the same child order.
 *
 * @internal
 */
export const coalesceSameSlotChildRuns = (
  runs: readonly ChildRun[]
): readonly ChildRun[] => {
  if (runs.length <= 1) return runs;

  const bySlot = new Map<string, number>();
  let coalesced: ChildRun[] | null = null;

  for (let i = 0; i < runs.length; i += 1) {
    const run = getDefined(runs[i]);
    const slotKey = `${run.path.join(',')}:${run.index}`;
    const prevIdx = bySlot.get(slotKey);

    if (prevIdx !== undefined) {
      const targetList: ChildRun[] = coalesced ?? runs.slice(0, i);
      const prev = getDefined(targetList[prevIdx]);

      if (prev.removeCount === 0) {
        targetList[prevIdx] = {
          children: [...prev.children, ...run.children],
          index: prev.index,
          path: prev.path,
          removeCount: run.removeCount,
        };
        coalesced = targetList;
        continue;
      }
    }

    if (coalesced) {
      bySlot.set(slotKey, coalesced.length);
      coalesced.push(run);
    } else {
      bySlot.set(slotKey, i);
    }
  }

  return coalesced ?? runs;
};
