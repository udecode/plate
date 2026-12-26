import { type Descendant, isElementNode, isTextNode } from '../../../core';
import type { DocxImportBlockProps } from '../../internal/docxMappingTypes.internal';
import {
  type AuthoredMark,
  dequal,
} from '../../internal/plateAdapter.internal';
import type { DecodeDocxNode } from './importDocxTypes.internal';
import type {
  ActiveWordRevision,
  CollectedWordRevision,
  WordBlockNode,
} from './readWordTypes';
import { canonicalizeValue } from './verifyReviewShared.internal';

const normalizeAuthoredMarks = (
  marks: readonly AuthoredMark[]
): readonly AuthoredMark[] => {
  const byKey = new Map<string, AuthoredMark>();

  for (const mark of marks) {
    const key = JSON.stringify(canonicalizeValue(mark));

    if (!byKey.has(key)) byKey.set(key, Object.freeze({ ...mark }));
  }

  return Object.freeze(
    [...byKey.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([, mark]) => mark)
  );
};

type FormatMarkValue = NonNullable<
  Extract<AuthoredMark, { kind: 'format' }>['before']
>;

export type StoryRevisionHelper = Readonly<{
  addAuthoredMarksDeep: <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ) => T;
  buildFormatTags: (
    revId: string,
    oldProps: Readonly<Record<string, unknown>>,
    newProps: Readonly<Record<string, unknown>>,
    skipKeys?: ReadonlySet<string>
  ) => readonly AuthoredMark[];
  isVisible: (active: readonly ActiveWordRevision[]) => boolean;
  mergeAuthoredMarks: <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ) => T;
  revisionsById: ReadonlyMap<string, CollectedWordRevision>;
  toAuthoredMarks: (
    active: readonly ActiveWordRevision[]
  ) => readonly AuthoredMark[];
  withAuthored: <T extends Descendant>(
    node: T,
    active: readonly ActiveWordRevision[]
  ) => T;
}>;

export const createStoryRevisionHelper = (
  mode: 'proposed' | 'review',
  revisions: readonly CollectedWordRevision[],
  selectedRevisionIds: ReadonlySet<string>
): StoryRevisionHelper => {
  const revisionsById = new Map(revisions.map((r) => [r.id, r]));

  const isVisible = (active: readonly ActiveWordRevision[]) =>
    mode === 'review' ||
    active.every(({ id, mode: revMode }) =>
      revMode === 'insert'
        ? selectedRevisionIds.has(id)
        : !selectedRevisionIds.has(id)
    );

  const pairedMoveNames = new Set<string>();
  const moveFromAuthorByName = new Map<string, string>();
  const moveToAuthorByName = new Map<string, string>();

  for (const rev of revisions) {
    if (!rev.moveName) continue;
    if (rev.kind === 'moveFrom') {
      moveFromAuthorByName.set(rev.moveName, rev.authorId);
    } else if (rev.kind === 'moveTo') {
      moveToAuthorByName.set(rev.moveName, rev.authorId);
    }
  }
  for (const [moveName, fromAuthor] of moveFromAuthorByName) {
    if (moveToAuthorByName.get(moveName) === fromAuthor) {
      pairedMoveNames.add(moveName);
    }
  }

  const changeIdFor = (rev: CollectedWordRevision) =>
    rev.moveName && pairedMoveNames.has(rev.moveName)
      ? `docx-move-${rev.moveName}`
      : `docx-${rev.id}`;

  const toAuthoredMarks = (
    active: readonly ActiveWordRevision[]
  ): readonly AuthoredMark[] => {
    if (mode !== 'review' || active.length === 0) return [];
    const marks: AuthoredMark[] = [];

    for (const { id, mode: revMode } of active) {
      const rev = revisionsById.get(id);

      if (!rev) continue;
      const isPairedMove = Boolean(
        rev.moveName && pairedMoveNames.has(rev.moveName)
      );

      marks.push({
        at: rev.createdAt,
        author: rev.authorId,
        change: changeIdFor(rev),
        ...(isPairedMove && rev.moveName
          ? { inc: `docx-move:${rev.moveName}`, move: rev.moveName }
          : {}),
        kind: revMode,
      });
    }

    return marks.length > 0 ? normalizeAuthoredMarks(marks) : [];
  };

  const mergeAuthoredMarks = <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ): T => {
    if (extra.length === 0) return node;
    const existing = Array.isArray((node as Record<string, unknown>).authored)
      ? ((node as Record<string, unknown>).authored as AuthoredMark[])
      : [];

    return {
      ...node,
      authored: normalizeAuthoredMarks([...existing, ...extra]),
    };
  };

  const addAuthoredMarksDeep = <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ): T => {
    if (extra.length === 0) return node;
    const marked = mergeAuthoredMarks(node, extra);

    if (!isElementNode(marked)) return marked;

    return {
      ...marked,
      children: marked.children.map((child) =>
        addAuthoredMarksDeep(child, extra)
      ),
    };
  };

  const buildFormatTags = (
    revId: string,
    oldProps: Readonly<Record<string, unknown>>,
    newProps: Readonly<Record<string, unknown>>,
    skipKeys?: ReadonlySet<string>
  ): readonly AuthoredMark[] => {
    const rev = revisionsById.get(revId);

    if (!rev) return [];
    const keys = new Set([...Object.keys(oldProps), ...Object.keys(newProps)]);
    const tags: AuthoredMark[] = [];
    const change = changeIdFor(rev);

    for (const key of keys) {
      if (skipKeys?.has(key)) continue;
      const oldVal = oldProps[key];
      const newVal = newProps[key];

      if (dequal(oldVal, newVal)) continue;
      tags.push({
        at: rev.createdAt,
        author: rev.authorId,
        ...(oldVal !== undefined ? { before: oldVal } : {}),
        change,
        id: `${change}:${key}`,
        key,
        kind: 'format',
        write:
          newVal === undefined
            ? { kind: 'remove' }
            : { kind: 'set', value: newVal as FormatMarkValue },
      });
    }

    return tags;
  };

  const withAuthored = <T extends Descendant>(
    node: T,
    active: readonly ActiveWordRevision[]
  ): T => mergeAuthoredMarks(node, toAuthoredMarks(active));

  return {
    addAuthoredMarksDeep,
    buildFormatTags,
    isVisible,
    mergeAuthoredMarks,
    revisionsById,
    toAuthoredMarks,
    withAuthored,
  };
};

const BLOCK_FORMAT_SKIP_KEYS = new Set(['authored', 'children', 'id']);

export type BlockFormatRevisionContext = Readonly<{
  applyBlockProps: (
    node: Descendant,
    props: DocxImportBlockProps | undefined
  ) => Descendant;
  decodeNode: DecodeDocxNode;
  defaultBlockType: string;
  mode: 'proposed' | 'review';
  revisionHelper: StoryRevisionHelper;
  selectedRevisionIds: ReadonlySet<string>;
}>;

export const applyBlockFormatRevision = (
  ctx: BlockFormatRevisionContext,
  decoded: Descendant | readonly Descendant[],
  block: Extract<WordBlockNode, { kind: 'heading' | 'paragraph' }>
): Descendant | readonly Descendant[] => {
  const fmt = block.formatRevision;

  if (!fmt || Array.isArray(decoded) || !isElementNode(decoded)) {
    return decoded;
  }
  const dummyChildren: Descendant[] = [{ text: '' }];
  let prevNode: Descendant | null = null;
  const prevMatch = ctx.decodeNode(
    fmt.previousKind === 'heading'
      ? {
          children: [],
          kind: 'heading',
          level: fmt.previousLevel ?? 1,
          ...(fmt.previousProps ? { props: fmt.previousProps } : {}),
        }
      : {
          children: [],
          kind: 'paragraph',
          ...(fmt.previousProps ? { props: fmt.previousProps } : {}),
        },
    { decodeInlines: () => dummyChildren, report: () => {} }
  );

  if (
    prevMatch?.decoded &&
    (isElementNode(prevMatch.decoded) || isTextNode(prevMatch.decoded))
  ) {
    prevNode = prevMatch.decoded;
  }
  if (!prevNode) {
    prevNode = { children: dummyChildren, type: ctx.defaultBlockType };
  }
  if (fmt.previousProps) {
    prevNode = ctx.applyBlockProps(prevNode, fmt.previousProps);
  }
  const newWithProps = block.props
    ? ctx.applyBlockProps(decoded, block.props)
    : decoded;

  if (!isElementNode(prevNode) || !isElementNode(newWithProps)) {
    return decoded;
  }
  if (ctx.mode === 'review') {
    const tags = ctx.revisionHelper.buildFormatTags(
      fmt.id,
      prevNode,
      newWithProps,
      BLOCK_FORMAT_SKIP_KEYS
    );

    return ctx.revisionHelper.mergeAuthoredMarks(newWithProps, tags);
  }
  if (!ctx.selectedRevisionIds.has(fmt.id)) {
    const { children } = newWithProps;
    const { children: _oldChildren, ...oldRest } = prevNode as Record<
      string,
      unknown
    >;

    return { ...oldRest, children } as Descendant;
  }

  return newWithProps;
};
