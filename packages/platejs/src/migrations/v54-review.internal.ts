import type { ElementNode, TextNode } from '../core';
import type { AuthoredMark } from './authored.internal';
import {
  type Descendant,
  type DocumentValue,
  type EditorJsonValue,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  sameValue,
  coalesceText,
  visitElements,
  mapStable,
  type Selection,
} from './detached.internal';
import type { DocumentMigrationTarget } from './document-migrations';
import { isTextSelection } from './envelope.internal';
import type { MigrationSchema } from './schema-plugins.internal';
import {
  V53_RETIRED_TEXT_MARKS,
  builtinsFor,
  forEachDocumentRoot,
  getMigrationSchema,
  isRecord,
  mapDocumentRoots,
  propertyOwnership,
  v54Fail,
  withoutKeys,
  type NodeContext,
  type StageInput,
} from './v54-context.internal';
import {
  normalizeListIndent,
  normalizeListStyle,
} from './v54-profile.internal';

type MigAuthoredMark =
  | AuthoredMark
  | Readonly<{
      at: number;
      author: string;
      before?: EditorJsonValue;
      change: string;
      id: string;
      key: string;
      kind: 'format';
      write:
        | Readonly<{ kind: 'remove' }>
        | Readonly<{ kind: 'set'; value: EditorJsonValue }>;
    }>;
type LegacySugData = Readonly<{
  createdAt: number;
  id: string;
  isLineBreak?: boolean;
  newProperties?: Readonly<Record<string, EditorJsonValue>>;
  properties?: Readonly<Record<string, EditorJsonValue>>;
  type: 'insert' | 'remove' | 'update';
  userId: string;
}>;

const SUG_PREFIX = 'suggestion_';
const TRANSIENT_KEYS = new Set(['suggestionData', 'suggestionTransient']);
const INSERT_REMOVE_KEYS = new Set([
  'createdAt',
  'id',
  'type',
  'userId',
  'isLineBreak',
]);
const UPDATE_KEYS = new Set([
  'createdAt',
  'id',
  'type',
  'userId',
  'newProperties',
  'properties',
]);
const RESERVED_SNAPSHOT_KEYS = [
  'children',
  'suggestion',
  'suggestionData',
  'suggestionTransient',
  'text',
];

const isJson = (v: unknown): v is EditorJsonValue =>
  v === null ||
  typeof v === 'boolean' ||
  typeof v === 'string' ||
  (typeof v === 'number' && Number.isFinite(v)) ||
  (Array.isArray(v) && v.every(isJson)) ||
  (isRecord(v) && Object.values(v).every(isJson));

const assertPropSet = (v: unknown, loc: string) => {
  if (v !== undefined && !(isRecord(v) && Object.values(v).every(isJson))) {
    v54Fail(
      `cannot convert legacy suggestion at ${loc}: property snapshots must be JSON objects.`
    );
  }
  if (v && RESERVED_SNAPSHOT_KEYS.some((k) => Object.hasOwn(v, k))) {
    v54Fail(
      `cannot convert legacy suggestion at ${loc}: property snapshots contain reserved document fields.`
    );
  }
};

const parseSugData = (
  v: unknown,
  loc: string,
  keyedId?: string
): LegacySugData => {
  if (!isRecord(v)) {
    v54Fail(
      `cannot convert legacy suggestion at ${loc}: metadata must be an object.`
    );
  }
  const { createdAt, id, type, userId } = v;
  if (typeof id !== 'string' || !id.length || id !== (keyedId ?? id)) {
    v54Fail(
      `cannot convert legacy suggestion at ${loc}: identity does not match its property key.`
    );
  }
  if (
    !Number.isSafeInteger(createdAt) ||
    (createdAt as number) < 0 ||
    typeof userId !== 'string' ||
    !userId.length
  ) {
    v54Fail(
      `cannot convert legacy suggestion "${id}" at ${loc}: author or creation time is invalid.`
    );
  }
  if (type !== 'insert' && type !== 'remove' && type !== 'update') {
    v54Fail(
      `cannot convert legacy suggestion "${id}" at ${loc}: type is invalid.`
    );
  }
  const bad = Object.keys(v).find(
    (k) => !(type === 'update' ? UPDATE_KEYS : INSERT_REMOVE_KEYS).has(k)
  );
  if (bad) {
    v54Fail(
      `cannot convert legacy suggestion "${id}" at ${loc}: property "${bad}" has no native meaning.`
    );
  }
  if (type === 'update') {
    assertPropSet(v.properties, `${loc}.properties`);
    assertPropSet(v.newProperties, `${loc}.newProperties`);
    if (
      !Object.keys(v.properties ?? {}).length &&
      !Object.keys(v.newProperties ?? {}).length
    ) {
      v54Fail(`cannot convert empty legacy update "${id}" at ${loc}.`);
    }
  } else if (
    v.isLineBreak !== undefined &&
    typeof v.isLineBreak !== 'boolean'
  ) {
    v54Fail(
      `cannot convert legacy suggestion "${id}" at ${loc}: isLineBreak must be a boolean.`
    );
  }
  return v as LegacySugData;
};

const sugKeys = (n: Descendant) =>
  Object.keys(n).filter((k) => k.startsWith(SUG_PREFIX));
const reviewMarks = (n: Descendant) =>
  (n.authored as readonly MigAuthoredMark[] | undefined) ?? [];
const covers = (m: MigAuthoredMark) =>
  m.kind === 'insert' || m.kind === 'delete';
const markedText = (
  text: string,
  marks: readonly MigAuthoredMark[]
): TextNode => (marks.length ? { authored: marks, text } : { text });

export const replacementText = (
  nodes: readonly Descendant[],
  text: string,
  loc: string
): TextNode => {
  let shared: readonly MigAuthoredMark[] | undefined;
  const visit = (n: Descendant) => {
    const marks = reviewMarks(n).filter((m) => m.kind !== 'format');
    shared ??= marks;
    if (
      marks.length !== shared.length ||
      marks.some((m) => !covers(m) || !shared?.some((o) => sameValue(o, m)))
    ) {
      v54Fail(
        `cannot merge the texts at ${loc} into one source text without losing their review marks.`
      );
    }
    if (isElementNode(n)) n.children.forEach(visit);
  };
  nodes.forEach(visit);
  return markedText(text, shared ?? []);
};

export const drawingText = (drawing: ElementNode, code: string): TextNode =>
  markedText(code, reviewMarks(drawing).filter(covers));

const markOf = (d: LegacySugData): MigAuthoredMark => ({
  at: d.createdAt,
  author: d.userId,
  change: d.id,
  kind:
    d.type === 'insert'
      ? d.isLineBreak
        ? 'split'
        : 'insert'
      : d.isLineBreak
        ? 'join'
        : 'delete',
});

export const migrateSuggestions = (
  document: DocumentValue
): Readonly<{ changes: number; review: DocumentValue }> | null => {
  const annotations = new WeakMap<object, LegacySugData>();
  const records = new Map<
    string,
    { authorId: string; createdAt: number; kinds: Set<LegacySugData['type']> }
  >();
  let foundLegacy = false;
  let foundNative = false;

  const record = (d: LegacySugData) => {
    const cur = records.get(d.id);
    if (!cur) {
      records.set(d.id, {
        authorId: d.userId,
        createdAt: d.createdAt,
        kinds: new Set([d.type]),
      });
      return;
    }
    if (cur.authorId !== d.userId || cur.createdAt !== d.createdAt) {
      v54Fail(
        `cannot convert legacy suggestion "${d.id}": its author or creation time is inconsistent.`
      );
    }
    cur.kinds.add(d.type);
    if (cur.kinds.has('update') && cur.kinds.size > 1) {
      v54Fail(
        `cannot convert legacy suggestion "${d.id}": updates cannot share an identity with inserted or removed content.`
      );
    }
  };

  const inspectNode = (node: Descendant, loc: string): Set<string> => {
    const keys = sugKeys(node);
    const marker = node.suggestion;
    const localLegacy =
      Object.hasOwn(node, 'suggestion') ||
      Object.hasOwn(node, 'suggestionData') ||
      Object.hasOwn(node, 'suggestionTransient') ||
      keys.length > 0;
    if (localLegacy) foundLegacy = true;
    if (Object.hasOwn(node, 'authored') && node.authored !== undefined) {
      foundNative = true;
    }

    const data: LegacySugData[] = [];
    if (isRecord(marker)) {
      if (keys.length) {
        v54Fail(
          `cannot convert overlapping block and inline suggestions at ${loc}.`
        );
      }
      data.push(parseSugData(marker, `${loc}.suggestion`));
    } else if (keys.length) {
      if (marker !== true) {
        v54Fail(
          `cannot convert legacy suggestion data at ${loc} without suggestion: true.`
        );
      }
      data.push(
        ...keys.map((k) =>
          parseSugData(
            Reflect.get(node, k),
            `${loc}.${k}`,
            k.slice(SUG_PREFIX.length)
          )
        )
      );
    } else if (marker === true) {
      v54Fail(
        `cannot convert legacy suggestion marker at ${loc} without identity data.`
      );
    } else if (marker !== undefined && marker !== false && localLegacy) {
      v54Fail(`cannot convert legacy suggestion metadata at ${loc}.`);
    }
    if (data.length > 1) {
      v54Fail(
        `cannot convert ambiguous overlapping suggestion identities at ${loc}.`
      );
    }

    const own = data[0];
    if (own) {
      if (own.isLineBreak && !isElementNode(node)) {
        v54Fail(
          `cannot convert line-break suggestion "${own.id}" on non-element ${loc}.`
        );
      }
      if (own.type === 'update') {
        const prop = own.newProperties ?? {};
        const prev = own.properties ?? {};
        for (const k of new Set([...Object.keys(prev), ...Object.keys(prop)])) {
          const he = Object.hasOwn(prop, k);
          if (
            he !== Object.hasOwn(node, k) ||
            (he && !sameValue(Reflect.get(node, k), prop[k]))
          ) {
            v54Fail(
              `cannot convert legacy update "${own.id}" at ${loc}: current property "${k}" does not match newProperties.`
            );
          }
        }
      }
      annotations.set(node, own);
      record(own);
    }
    const desc = new Set<string>();
    if (isElementNode(node)) {
      node.children.forEach((c, i) =>
        inspectNode(c, `${loc}.children.${i}`).forEach((id) => desc.add(id))
      );
    }
    if (own && [...desc].some((id) => id !== own.id)) {
      v54Fail(
        `cannot convert overlapping suggestions at ${loc}: "${own.id}" contains another suggestion identity.`
      );
    }
    if (own) desc.add(own.id);
    return desc;
  };

  forEachDocumentRoot(document, (kids, root) => {
    const loc = root === MAIN_ROOT_KEY ? 'main' : `roots.${root}`;
    const subIds = kids.map((n, i) => inspectNode(n, `${loc}.${i}`));
    kids.forEach((n, i) => {
      const d = annotations.get(n);
      if (!d?.isLineBreak) return;
      const next = kids[i + 1];
      if (!next || !isElementNode(next)) {
        v54Fail(
          `cannot convert line-break suggestion "${d.id}" at ${loc}.${i}: the following sibling must be an element.`
        );
      }
      if (subIds[i + 1] && [...subIds[i + 1]].some((id) => id !== d.id)) {
        v54Fail(
          `cannot convert line-break suggestion "${d.id}" at ${loc}.${i}: the following sibling belongs to another suggestion.`
        );
      }
    });
  });

  if (!foundLegacy) return null;
  const hasNativeRecs =
    isRecord(document.records) &&
    Object.entries(document.records).some(
      ([set, e]) =>
        set.startsWith('authored-') && isRecord(e) && Object.keys(e).length > 0
    );
  if (
    records.size > 0 &&
    (document.meta?.authored !== undefined || foundNative || hasNativeRecs)
  ) {
    v54Fail(
      'cannot combine legacy suggestions with existing native authored metadata.'
    );
  }

  const reviewChildren = (
    kids: readonly Descendant[],
    inherited: readonly MigAuthoredMark[] = []
  ): Descendant[] => {
    const reviewed = kids.map((node): Record<string, unknown> => {
      const data = annotations.get(node);
      const res = Object.fromEntries(
        Object.entries(node).filter(
          ([k]) =>
            k !== 'suggestion' &&
            !TRANSIENT_KEYS.has(k) &&
            !k.startsWith(SUG_PREFIX)
        )
      );
      const marks = [...inherited];
      let carried = inherited;
      if (data && !data.isLineBreak && data.type !== 'update') {
        const m = markOf(data);
        if (!marks.some((o) => o.change === m.change)) marks.push(m);
        carried = marks;
      }
      if (data?.type === 'update') {
        const before = data.properties ?? {};
        const after = data.newProperties ?? {};
        for (const k of [
          ...new Set([...Object.keys(before), ...Object.keys(after)]),
        ].sort()) {
          const val = after[k];
          marks.push({
            at: data.createdAt,
            author: data.userId,
            ...(Object.hasOwn(before, k) ? { before: before[k] } : {}),
            change: data.id,
            id: `${data.id}:${k}`,
            key: k,
            kind: 'format',
            write:
              val === undefined || val === null
                ? { kind: 'remove' }
                : { kind: 'set', value: val },
          });
        }
      }
      if (isElementNode(node)) {
        res.children = reviewChildren(node.children, carried);
      }
      return marks.length ? { ...res, authored: marks } : res;
    });
    kids.forEach((n, i) => {
      const d = annotations.get(n);
      const next = reviewed[i + 1];
      if (d?.isLineBreak && next) {
        next.authored = [
          ...((next.authored as MigAuthoredMark[] | undefined) ?? []),
          markOf(d),
        ];
      }
    });
    return reviewed as unknown as Descendant[];
  };
  return Object.freeze({
    changes: records.size,
    review: mapDocumentRoots(document, (k) => reviewChildren(k)),
  });
};

const undeclaredRetired = (target: DocumentMigrationTarget) => {
  const c = getMigrationSchema(target);
  return c
    ? V53_RETIRED_TEXT_MARKS.filter((k) => !c.declaresText(k))
    : [...V53_RETIRED_TEXT_MARKS];
};

export const migrateRetiredMarks = ({
  document,
  target,
}: StageInput): DocumentValue => {
  const retired = undeclaredRetired(target);
  if (!retired.length) return document;
  const { ownsProperty } = propertyOwnership(target);
  const changedByUpdate = (
    props: Readonly<Record<string, unknown>>,
    key: string
  ) =>
    Object.entries(props).some(
      ([n, d]) =>
        (n === 'suggestion' || n.startsWith(SUG_PREFIX)) &&
        isRecord(d) &&
        [d.properties, d.newProperties].some(
          (c) => isRecord(c) && Object.hasOwn(c, key)
        )
    );
  const migNode = (node: unknown, ctx: NodeContext): unknown => {
    if (isTextNode(node)) {
      return withoutKeys(
        node,
        retired.filter((k) => !changedByUpdate(node, k))
      );
    }

    if (typeof node !== 'object' || node === null) return node;
    const rec = node as Readonly<Record<string, unknown>>;
    const type = String(rec.type);
    const cCtx = { ancestors: [type, ...ctx.ancestors], root: ctx.root };
    const ch: Array<readonly [string, unknown]> = [];
    for (const key of ['caption', 'children'] as const) {
      const list = rec[key];
      if (
        !Array.isArray(list) ||
        (key === 'caption' && ownsProperty(type, key, ctx))
      ) {
        continue;
      }

      const m = mapStable(list, (child) => migNode(child, cCtx));
      if (m !== list) ch.push([key, m]);
    }
    return ch.length ? { ...rec, ...Object.fromEntries(ch) } : rec;
  };
  return mapDocumentRoots(document, (rc, r) => {
    const ctx = { ancestors: [], root: r === MAIN_ROOT_KEY ? null : r };
    return mapStable(rc, (n) => migNode(n, ctx) as Descendant);
  });
};

export const retainedSelectionMarks = (
  target: DocumentMigrationTarget,
  sel: Exclude<Selection, null>
) =>
  isTextSelection(sel) && sel.marks !== undefined
    ? withoutKeys(sel.marks, undeclaredRetired(target))
    : undefined;

const LIST_TYPES = new Set<unknown>(['bulleted', 'numbered', 'task']);
const LIST_FMT_KEYS = new Set(['indent', 'listStyle', 'listType']);
type FormatMark = AuthoredMark & {
  key: string;
  kind: 'format';
  before?: unknown;
};
const isFormat = (m: AuthoredMark): m is FormatMark =>
  m.kind === 'format' && typeof m.key === 'string';
const marksOf = (el: Descendant): readonly AuthoredMark[] =>
  Array.isArray(el.authored) ? (el.authored as readonly AuthoredMark[]) : [];
const listIdOf = (el: ElementNode) =>
  typeof el.listId === 'string' ? el.listId : undefined;
const fmtMark = (node: ElementNode, matches: (m: FormatMark) => boolean) =>
  marksOf(node).find((m): m is FormatMark => isFormat(m) && matches(m));
const baseProp = (el: ElementNode, k: string) => {
  const m = fmtMark(el, (x) => x.key === k);
  return !m
    ? Reflect.get(el, k)
    : Object.hasOwn(m, 'before')
      ? m.before
      : undefined;
};

export const assignListIdentity = (
  target: DocumentMigrationTarget,
  document: DocumentValue
): DocumentValue => {
  const { declared, elementType } = builtinsFor(target);
  if (!declared.list.size) return document;
  const { declares } = propertyOwnership(target);
  const headingType = elementType('heading');
  const used = new Set<string>();
  visitElements(document, (node) => {
    const id = listIdOf(node);
    if (id) used.add(id);
  });

  let nextId = 0;
  let nextFmt = 0;
  const allocId = () => {
    while (used.has(`list.${nextId}`)) nextId += 1;
    const id = `list.${nextId}`;
    nextId += 1;
    used.add(id);
    return id;
  };
  const visit = (
    children: readonly Descendant[],
    ctx: NodeContext
  ): readonly Descendant[] => {
    const els = children.filter(isElementNode);
    function ids(base?: Map<ElementNode, string>) {
      const byIndent = new Map<
        number,
        {
          items: ElementNode[];
          type: unknown;
          style: unknown;
          heading: boolean;
        }
      >();
      const runs: ElementNode[][] = [];
      for (const node of els) {
        if (
          marksOf(node).some((m) => m.kind === (base ? 'delete' : 'insert'))
        ) {
          continue;
        }
        const read = (key: string) => (base ? node[key] : baseProp(node, key));
        const indent = normalizeListIndent(read('indent'));
        for (const depth of byIndent.keys()) {
          if (depth > indent) byIndent.delete(depth);
        }
        const type = read('listType');
        if (
          !LIST_TYPES.has(type) ||
          !declares(declared.list, node.type, 'listId', ctx)
        ) {
          byIndent.delete(indent);
          continue;
        }
        const style = normalizeListStyle(type, read('listStyle'));
        const heading = node.type === headingType;
        let run = byIndent.get(indent);
        if (
          !run ||
          run.type !== type ||
          run.style !== style ||
          run.heading !== heading
        ) {
          run = { items: [], type, style, heading };
          runs.push(run.items);
          byIndent.set(indent, run);
        }
        run.items.push(node);
      }
      const result = new Map<ElementNode, string>();
      const claimed = new Set<string>();
      for (const run of runs) {
        let id =
          run.map(listIdOf).find(Boolean) ??
          (base &&
            run
              .map((n) => base.get(n))
              .find((x) => x !== undefined && !claimed.has(x))) ??
          allocId();
        for (const node of run) {
          id = listIdOf(node) || id;
          claimed.add(id);
          result.set(node, id);
        }
      }
      return result;
    }
    const baseIds = ids();
    const propIds = ids(baseIds);
    const relMark = (el: ElementNode) =>
      fmtMark(el, (m) => LIST_FMT_KEYS.has(m.key)) ??
      marksOf(el).find((m) => m.kind === 'insert' || m.kind === 'delete');
    const findMark = (idx: number): AuthoredMark | undefined => {
      const own = fmtMark(els[idx], (m) => LIST_FMT_KEYS.has(m.key));
      if (own) return own;
      for (let i = idx - 1; i >= 0; i--) {
        const m = relMark(els[i]);
        if (m) return m;
      }
      for (let i = idx + 1; i < els.length; i++) {
        const m = relMark(els[i]);
        if (m) return m;
      }
      return undefined;
    };
    const idxByNode = new Map(els.map((n, i) => [n, i] as const));
    return mapStable(children, (node) => {
      if (!isElementNode(node)) return node;
      const nested = visit(node.children, {
        ancestors: [node.type, ...ctx.ancestors],
        root: ctx.root,
      });
      const held = listIdOf(node);
      const bId = baseIds.get(node);
      const pId = propIds.get(node);
      let nextListId: string | undefined = held;
      let listIdMark: Record<string, unknown> | undefined;
      if (marksOf(node).some((m) => m.kind === 'insert')) {
        nextListId = held ?? pId;
      } else if (marksOf(node).some((m) => m.kind === 'delete')) {
        nextListId = held ?? bId;
      } else if (bId === pId) nextListId = held ?? pId;
      else {
        nextListId = pId;
        const ei = idxByNode.get(node) ?? -1;
        const src = ei >= 0 ? findMark(ei) : undefined;
        if (src) {
          const fmtId = nextFmt;
          nextFmt += 1;
          listIdMark = {
            at: src.at,
            author: src.author,
            ...(bId === undefined ? {} : { before: bId }),
            change: src.change,
            id: `${src.change}:listId:${fmtId}`,
            key: 'listId',
            kind: 'format',
            write:
              pId === undefined
                ? { kind: 'remove' }
                : { kind: 'set', value: pId },
          };
        }
      }
      if (nextListId === held && !listIdMark && nested === node.children) {
        return node;
      }

      const { listId: _l, ...rest } = node;
      return {
        ...rest,
        ...(nextListId !== undefined ? { listId: nextListId } : {}),
        ...(listIdMark ? { authored: [...marksOf(node), listIdMark] } : {}),
        children: nested,
      } as ElementNode;
    });
  };
  return mapDocumentRoots(document, (rc, r) =>
    visit(rc, { ancestors: [], root: r === MAIN_ROOT_KEY ? null : r })
  );
};

interface MaterializedReviewOp {
  readonly at?: number;
  readonly from?: number;
  readonly kind:
    | 'blockProps'
    | 'delete'
    | 'format'
    | 'insert'
    | 'paragraphBreak';
  readonly mode?: 'split';
  readonly nodes?: readonly Descendant[];
  readonly previous?: Readonly<Record<string, unknown>>;
  readonly root?: string;
  readonly to?: number;
}

interface MaterializedProposal {
  readonly author: string;
  readonly createdAt: number;
  readonly id: string;
  readonly ops: MaterializedReviewOp[];
  readonly order: number;
}

const stripAuthoredTree = (node: Descendant): Descendant => {
  const { authored: _, ...rest } = node;
  return isElementNode(node)
    ? ({
        ...rest,
        children: node.children.map(stripAuthoredTree),
      } as ElementNode)
    : rest;
};

/**
 * Converts an intermediate v54 review document carrying inline `authored` arrays into
 * Wave 2's detached `records['review-proposals']` format on a clean proposed tree.
 */
export const materializeWave2ReviewProposals = (
  document: DocumentValue,
  schema: MigrationSchema
): DocumentValue => {
  const proposals = new Map<string, MaterializedProposal>();
  const ensureProposal = (mark: AuthoredMark): MaterializedProposal | null => {
    const id =
      typeof mark.change === 'string' && mark.change ? mark.change : mark.id;
    if (!id) return null;
    let existing = proposals.get(id);
    if (!existing) {
      existing = {
        author: mark.author || 'Unknown',
        createdAt: typeof mark.at === 'number' ? mark.at : 0,
        id,
        ops: [],
        order: proposals.size,
      };
      proposals.set(id, existing);
    }
    return existing;
  };

  const materializeRoot = (
    rootNodes: readonly Descendant[],
    rootName: string
  ): readonly Descendant[] => {
    const rootProp = rootName === MAIN_ROOT_KEY ? {} : { root: rootName };
    let cursor = 0;

    const walk = (
      nodes: readonly Descendant[],
      coveredInsertId?: string
    ): Descendant[] => {
      const kept: Descendant[] = [];
      let prevElementStart: number | null = null;

      for (const node of nodes) {
        const marks = marksOf(node);
        const delMark = marks.find((m) => m.kind === 'delete');
        if (delMark) {
          const prop = ensureProposal(delMark);
          if (prop) {
            prop.ops.push({
              at: cursor,
              kind: 'delete',
              nodes: [stripAuthoredTree(node)],
              ...rootProp,
            });
          }
          continue;
        }

        const splitMark = marks.find((m) => m.kind === 'split');
        if (splitMark && prevElementStart !== null) {
          const prop = ensureProposal(splitMark);
          if (prop) {
            prop.ops.push({
              at: prevElementStart,
              kind: 'paragraphBreak',
              mode: 'split',
              ...rootProp,
            });
          }
        }

        const insMark = marks.find((m) => m.kind === 'insert');
        const insId = insMark?.change ?? insMark?.id;
        const from = cursor;
        const { authored: _, ...clean } = node;
        const text = isTextNode(node);
        if (text) {
          cursor += node.text.length;
          kept.push(clean);
          if (cursor === from) continue;
        } else if (isElementNode(node)) {
          prevElementStart = from;
          let children: Descendant[] = [];
          if (!schema.element(node.type)?.behavior.void) {
            cursor += 1;
            children = coalesceText(
              walk(node.children, insId ?? coveredInsertId),
              'review'
            );
          }
          cursor += 1;
          kept.push({
            ...clean,
            children: children.length ? children : [{ text: '' }],
          } as ElementNode);
        } else continue;

        if (insMark && insId !== coveredInsertId) {
          ensureProposal(insMark)?.ops.push({
            from,
            kind: 'insert',
            to: cursor,
            ...rootProp,
          });
          continue;
        }
        const byChange = new Map<string, FormatMark[]>();
        for (const mark of marks) {
          if (!isFormat(mark)) continue;
          const id = mark.change ?? mark.id;
          if (!id) continue;
          const group = byChange.get(id);
          if (group) group.push(mark);
          else byChange.set(id, [mark]);
        }
        for (const group of byChange.values()) {
          const proposal = ensureProposal(group[0]);
          if (!proposal) continue;
          const previous: Record<string, unknown> = text ? { ...clean } : {};
          delete previous.text;
          for (const mark of group) {
            const before = Object.hasOwn(mark, 'before')
              ? mark.before
              : undefined;
            if (text && before === undefined) delete previous[mark.key];
            else previous[mark.key] = before ?? null;
          }
          proposal.ops.push(
            text
              ? { from, kind: 'format', previous, to: cursor, ...rootProp }
              : { at: from, kind: 'blockProps', previous, ...rootProp }
          );
        }
      }

      return kept;
    };

    const result = walk(rootNodes);
    return result.length > 0
      ? result
      : [{ children: [{ text: '' }], type: 'paragraph' }];
  };

  const cleanDoc = mapDocumentRoots(document, materializeRoot);
  if (proposals.size === 0) return cleanDoc;

  const reviewRecords = Object.fromEntries(
    [...proposals].filter(([, p]) => p.ops.length)
  );
  const { 'authored-reserves': _reserves, ...others } = cleanDoc.records ?? {};
  const records = Object.keys(reviewRecords).length
    ? { ...others, 'review-proposals': reviewRecords }
    : others;
  return Object.keys(records).length
    ? { ...cleanDoc, records: records as DocumentValue['records'] }
    : cleanDoc;
};
