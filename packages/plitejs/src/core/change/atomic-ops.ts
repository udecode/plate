import { getDefined } from '../../internal/get-defined';
import { rememberDocumentNode } from '../clone';
import type { TreeIndexNode } from '../resolved-token-cursor';
import { type DocumentIndex, makeIndexedElementEntry } from './document-index';
import type { JsonRecord } from './json';
import {
  addSection,
  applyPropertyModifications,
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
): Readonly<{
  boundary: number;
  change: RootChange;
  indexedAfter: DocumentIndex;
}> => {
  if (splits.length === 0) {
    throw new Error('Split chain must contain at least one level.');
  }

  const first = getDefined(splits[0]);
  const firstEntry = document.treeEntry(first.path);
  const boundary = isTextNode(firstEntry.node)
    ? document.positionAt({ path: first.path, offset: first.position })
    : document.childPosition(first.path, first.position);

  const closes: JsonToken[] = [];
  const opens: JsonToken[] = [];
  let leftEntry: TreeIndexNode | undefined;
  let rightEntry: TreeIndexNode | undefined;

  for (let i = 0; i < splits.length; i += 1) {
    const { path, position, properties } = getDefined(splits[i]);

    if (path.length === 0) {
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

    const entry = i === 0 ? firstEntry : document.treeEntry(path);
    const { node } = entry;

    if (isTextNode(node)) {
      if (position < 0 || position > node.text.length) {
        throw new Error(`Cannot split text at offset ${position}.`);
      }
      const open = openToken('text', nodeProps({ ...properties, text: '' }));
      const makeText = (base: JsonRecord, text: string): TreeIndexNode => ({
        kind: 'text',
        length: text.length + 2,
        node: rememberDocumentNode(Object.freeze({ ...base, text })),
      });

      closes.push(closeToken('text'));
      opens.push(open);
      leftEntry = makeText(nodeProps(node), node.text.slice(0, position));
      rightEntry = makeText(open.props, node.text.slice(position));
    } else {
      if (position < 0 || position > node.children.length + (i === 0 ? 0 : 1)) {
        throw new Error(`Cannot split element at child index ${position}.`);
      }
      const type =
        typeof properties.type === 'string'
          ? properties.type
          : typeof node.type === 'string'
            ? node.type
            : undefined;
      const open = openToken(
        'element',
        nodeProps({
          ...(type !== undefined ? { type } : {}),
          ...properties,
          children: [],
        })
      );

      closes.push(closeToken('element'));
      opens.push(open);
      const childTree = getDefined(entry.children);
      const cut = i === 0 ? position : position - 1;
      const leftChildren = node.children.slice(0, cut);
      const rightChildren = node.children.slice(position);
      const leftInsert = i === 0 ? [] : [getDefined(leftEntry)];
      const rightInsert = i === 0 ? [] : [getDefined(rightEntry)];

      if (i > 0) {
        leftChildren.push(leftInsert[0].node);
        rightChildren.unshift(rightInsert[0].node);
      }

      leftEntry = makeIndexedElementEntry(
        { ...nodeProps(node), children: [] },
        childTree.splice(cut, childTree.size - cut, leftInsert),
        leftChildren
      );
      rightEntry = makeIndexedElementEntry(
        { ...open.props, children: [] },
        childTree.splice(0, position, rightInsert),
        rightChildren
      );
    }
  }

  opens.reverse();
  const outerPath = getDefined(splits.at(-1)).path;
  const left = getDefined(leftEntry);
  const right = getDefined(rightEntry);

  return {
    boundary,
    change: RootChange.create(document, {
      from: boundary,
      insert: PreparedTokenSlice.fromTokens([...closes, ...opens]),
    }),
    indexedAfter: document.withSplicedNodes(
      outerPath.slice(0, -1),
      getDefined(outerPath.at(-1)),
      1,
      [left.node, right.node],
      [left, right]
    ),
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
