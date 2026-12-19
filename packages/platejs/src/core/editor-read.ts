import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  cloneValue,
  getNodeAt,
  isSafeObjectKey,
  pathCompare,
  pathStartsWith,
  sameValue,
} from './clone';
import {
  DESTROYED_DOC_VALUE,
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
} from './commit-pipeline';
import { getEditorHistoryCoordinator } from './editor';
import type {
  EditorRead,
  EditorReadView,
  ReadNodesHelper,
  ReadNodesOptions,
  ReadSelectionHelper,
} from './editor-types';
import { countWork } from './ports';
import { extractSlice } from './schema';
import { getNodeAtDoc } from './steps';
import { SelectionApi } from './tree-api';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryReadSnapshot,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0
    ? cmp
    : a.offset < b.offset
      ? -1
      : a.offset > b.offset
        ? 1
        : 0;
}

type PointWithRoot = Point & { readonly root?: string };
type RangeLike = {
  readonly anchor: PointWithRoot;
  readonly focus: PointWithRoot;
  readonly root?: string;
};

interface PointStepOptions {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'block' | 'character' | 'line' | 'offset' | 'word';
  readonly voids?: boolean;
}

const isPointLike = (value: unknown): value is PointWithRoot =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { readonly path?: unknown }).path) &&
    typeof (value as { readonly offset?: unknown }).offset === 'number'
  );

const isRangeLike = (value: unknown): value is RangeLike =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    isPointLike((value as { readonly anchor?: unknown }).anchor) &&
    isPointLike((value as { readonly focus?: unknown }).focus)
  );

const inRange = (code: number, start: number, end: number): boolean =>
  code >= start && code <= end;

const isCjkScalar = (code: number): boolean =>
  inRange(code, 0x2e_80, 0x2f_ff) ||
  code === 0x30_07 ||
  inRange(code, 0x30_40, 0x30_ff) ||
  inRange(code, 0x31_00, 0x31_2f) ||
  inRange(code, 0x31_a0, 0x31_bf) ||
  inRange(code, 0x31_f0, 0x31_ff) ||
  inRange(code, 0x34_00, 0x4d_bf) ||
  inRange(code, 0x4e_00, 0x9f_ff) ||
  inRange(code, 0xac_00, 0xd7_a3) ||
  inRange(code, 0xf9_00, 0xfa_ff) ||
  inRange(code, 0x2_00_00, 0x2_a6_df) ||
  inRange(code, 0x2_a7_00, 0x2_b7_3f) ||
  inRange(code, 0x2_b7_40, 0x2_b8_1f) ||
  inRange(code, 0x2_b8_20, 0x2_ce_af) ||
  inRange(code, 0x2_ce_b0, 0x2_eb_ef) ||
  inRange(code, 0x2_eb_f0, 0x2_ee_5f) ||
  inRange(code, 0x2_f8_00, 0x2_fa_1f) ||
  inRange(code, 0x3_00_00, 0x3_34_7f);

const isCombiningContinuation = (code: number): boolean =>
  inRange(code, 0x03_00, 0x03_6f) ||
  inRange(code, 0x1a_b0, 0x1a_ff) ||
  inRange(code, 0x1d_c0, 0x1d_ff) ||
  inRange(code, 0x20_d0, 0x20_ff) ||
  inRange(code, 0x30_2a, 0x30_2f) ||
  inRange(code, 0x30_99, 0x30_9a) ||
  inRange(code, 0xfe_00, 0xfe_0f) ||
  inRange(code, 0xfe_20, 0xfe_2f) ||
  code === 0x1_6f_e4 ||
  inRange(code, 0x1_6f_f0, 0x1_6f_f1) ||
  inRange(code, 0xe_01_00, 0xe_01_ef);

const isEmojiBase = (code: number): boolean =>
  code === 0x00_a9 ||
  code === 0x00_ae ||
  code === 0x20_3c ||
  code === 0x20_49 ||
  code === 0x21_22 ||
  code === 0x21_39 ||
  inRange(code, 0x21_94, 0x21_ff) ||
  inRange(code, 0x23_00, 0x23_ff) ||
  inRange(code, 0x25_00, 0x27_bf) ||
  inRange(code, 0x2b_00, 0x2b_ff) ||
  inRange(code, 0x1_f0_00, 0x1_fa_ff);

const isEmojiContinuation = (code: number): boolean =>
  code === 0x20_0d ||
  code === 0x20_e3 ||
  inRange(code, 0xfe_00, 0xfe_0f) ||
  inRange(code, 0x1_f3_fb, 0x1_f3_ff) ||
  inRange(code, 0xe_00_20, 0xe_00_7f);

const isKeycapBase = (code: number): boolean =>
  code === 0x00_23 || code === 0x00_2a || inRange(code, 0x00_30, 0x00_39);

const isWordSeparator = (code: number): boolean =>
  code <= 0x00_2f ||
  inRange(code, 0x00_3a, 0x00_40) ||
  inRange(code, 0x00_5b, 0x00_60) ||
  inRange(code, 0x00_7b, 0x00_bf) ||
  code === 0x00_d7 ||
  code === 0x00_f7 ||
  inRange(code, 0x20_00, 0x20_cf) ||
  inRange(code, 0x21_00, 0x23_ff) ||
  inRange(code, 0x25_00, 0x2b_ff) ||
  inRange(code, 0x2e_00, 0x2e_7f) ||
  inRange(code, 0x30_00, 0x30_3f) ||
  inRange(code, 0xfe_10, 0xfe_1f) ||
  inRange(code, 0xfe_30, 0xfe_4f) ||
  inRange(code, 0xff_01, 0xff_0f) ||
  inRange(code, 0xff_1a, 0xff_20) ||
  inRange(code, 0xff_3b, 0xff_40) ||
  inRange(code, 0xff_5b, 0xff_65) ||
  inRange(code, 0xff_f0, 0xff_ff);

const isApostrophe = (code: number): boolean =>
  code === 0x00_27 || code === 0x20_19;

const isWordCore = (code: number): boolean =>
  !isCjkScalar(code) && !isEmojiBase(code) && !isWordSeparator(code);

const codePointAt = (text: string, offset: number) => {
  const code = text.codePointAt(offset) ?? 0;
  return { code, length: code > 0xff_ff ? 2 : 1 };
};

const consumeContinuations = (text: string, offset: number): number => {
  let cursor = offset;
  while (cursor < text.length) {
    const next = codePointAt(text, cursor);
    if (!isCombiningContinuation(next.code)) break;
    cursor += next.length;
  }
  return cursor;
};

const getEmojiLength = (text: string, offset: number): number => {
  const first = codePointAt(text, offset);
  let cursor = offset + first.length;
  if (isKeycapBase(first.code)) {
    const variation = cursor < text.length ? codePointAt(text, cursor) : null;
    if (variation?.code === 0xfe_0f) cursor += variation.length;
    const keycap = cursor < text.length ? codePointAt(text, cursor) : null;
    return keycap?.code === 0x20_e3 ? cursor + keycap.length - offset : 0;
  }
  if (!isEmojiBase(first.code)) return 0;
  while (cursor < text.length) {
    const next = codePointAt(text, cursor);
    if (next.code === 0x20_0d) {
      const joinedOffset = cursor + next.length;
      if (joinedOffset >= text.length) break;
      const joined = codePointAt(text, joinedOffset);
      if (!isEmojiBase(joined.code)) break;
      cursor = joinedOffset + joined.length;
      continue;
    }
    if (!isEmojiContinuation(next.code)) break;
    cursor += next.length;
  }
  return cursor - offset;
};

const getWordDistances = (text: string, isRTL: boolean): number[] => {
  const segments: Array<{
    readonly kind: 'emoji' | 'separator' | 'word';
    readonly length: number;
  }> = [];
  for (let offset = 0; offset < text.length;) {
    const emojiLength = getEmojiLength(text, offset);
    if (emojiLength > 0) {
      segments.push({ kind: 'emoji', length: emojiLength });
      offset += emojiLength;
      continue;
    }
    const first = codePointAt(text, offset);
    if (isCjkScalar(first.code)) {
      const end = consumeContinuations(text, offset + first.length);
      segments.push({ kind: 'word', length: end - offset });
      offset = end;
      continue;
    }
    if (isWordCore(first.code)) {
      let cursor = consumeContinuations(text, offset + first.length);
      while (cursor < text.length) {
        const next = codePointAt(text, cursor);
        if (isWordCore(next.code)) {
          cursor = consumeContinuations(text, cursor + next.length);
          continue;
        }
        if (isApostrophe(next.code)) {
          const afterOffset = cursor + next.length;
          const after =
            afterOffset < text.length ? codePointAt(text, afterOffset) : null;
          if (after && isWordCore(after.code)) {
            cursor = consumeContinuations(text, afterOffset + after.length);
            continue;
          }
        }
        break;
      }
      segments.push({ kind: 'word', length: cursor - offset });
      offset = cursor;
      continue;
    }
    segments.push({ kind: 'separator', length: first.length });
    offset += first.length;
  }
  const ordered = isRTL ? segments.reverse() : segments;
  const distances: number[] = [];
  let pendingDistance = 0;
  for (let index = 0; index < ordered.length;) {
    const segment = ordered[index];
    if (segment.kind === 'separator') {
      pendingDistance += segment.length;
      index += 1;
      continue;
    }
    if (segment.kind === 'word') {
      distances.push(pendingDistance + segment.length);
      pendingDistance = 0;
      index += 1;
      continue;
    }
    let distance = pendingDistance;
    pendingDistance = 0;
    while (ordered[index]?.kind === 'emoji') {
      distance += ordered[index].length;
      index += 1;
    }
    distances.push(distance);
  }
  if (pendingDistance > 0) distances.push(pendingDistance);
  return distances;
};

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

const stepCharacterOffset = (
  text: string,
  offset: number,
  reverse: boolean
): number => {
  if (reverse) {
    if (offset <= 0) return 0;
    if (GRAPHEME_SEGMENTER) {
      let prev = 0;
      for (const seg of GRAPHEME_SEGMENTER.segment(text.slice(0, offset))) {
        if (seg.index < offset) prev = seg.index;
      }
      return prev;
    }
    const low = text.charCodeAt(offset - 1);
    const high = offset >= 2 ? text.charCodeAt(offset - 2) : 0;
    return low >= 0xdc_00 &&
      low <= 0xdf_ff &&
      high >= 0xd8_00 &&
      high <= 0xdb_ff
      ? offset - 2
      : offset - 1;
  }
  if (offset >= text.length) return text.length;
  if (GRAPHEME_SEGMENTER) {
    const iter = GRAPHEME_SEGMENTER.segment(text.slice(offset))[
      Symbol.iterator
    ]();
    const first = iter.next();
    if (!first.done) {
      return Math.min(text.length, offset + first.value.segment.length);
    }
  }
  const cp = text.codePointAt(offset);
  return Math.min(
    text.length,
    offset + (cp !== undefined && cp > 0xff_ff ? 2 : 1)
  );
};

export function getOrderedSelectionEndpointsFromView(view: ReadView): {
  readonly end: Point;
  readonly root?: string;
  readonly start: Point;
} | null {
  const sel = view.selection;
  if (!sel || sel.kind !== 'text') return null;
  const anchorFirst = comparePoints(sel.anchor, sel.focus) <= 0;
  return {
    end: anchorFirst ? sel.focus : sel.anchor,
    root: sel.root,
    start: anchorFirst ? sel.anchor : sel.focus,
  };
}

const collectText = (node: Descendant): string =>
  isElementNode(node) ? node.children.map(collectText).join('') : node.text;

const noopUndef = () => undefined;
const getOwn = <T>(
  o: Readonly<Record<string, T>> | undefined,
  k: string
): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

const hasAuthoredDeleteMark = (node: Descendant): boolean => {
  const raw = (node as Record<string, unknown>).authored;
  if (!raw) return false;
  const entries = Array.isArray(raw) ? raw : [raw];
  for (const item of entries) {
    if (
      item &&
      typeof item === 'object' &&
      (item as Record<string, unknown>).kind === 'delete'
    ) {
      return true;
    }
  }
  return false;
};

const extractFilterNodeTypes = (
  typeSpec: unknown
): ReadonlySet<string> | null => {
  if (typeSpec === undefined || typeSpec === null) return null;
  const items = Array.isArray(typeSpec) ? typeSpec : [typeSpec];
  const out = new Set<string>();
  for (const item of items) {
    if (typeof item === 'string') {
      out.add(item);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const handle =
        rec.handle && typeof rec.handle === 'object'
          ? (rec.handle as Record<string, unknown>)
          : rec.base && typeof rec.base === 'object'
            ? (rec.base as Record<string, unknown>)
            : null;
      const spec =
        (handle?.spec && typeof handle.spec === 'object'
          ? (handle.spec as Record<string, unknown>)
          : null) ??
        (rec.spec && typeof rec.spec === 'object'
          ? (rec.spec as Record<string, unknown>)
          : null);
      const schemaSpec =
        (rec.schema && typeof rec.schema === 'object'
          ? (rec.schema as Record<string, unknown>)
          : null) ??
        (handle?.schema && typeof handle.schema === 'object'
          ? (handle.schema as Record<string, unknown>)
          : null) ??
        (spec?.schema && typeof spec.schema === 'object'
          ? (spec.schema as Record<string, unknown>)
          : null);
      const nodeSpec =
        (rec.node && typeof rec.node === 'object'
          ? (rec.node as Record<string, unknown>)
          : null) ??
        (handle?.node && typeof handle.node === 'object'
          ? (handle.node as Record<string, unknown>)
          : null) ??
        (spec?.node && typeof spec.node === 'object'
          ? (spec.node as Record<string, unknown>)
          : null);
      const resolved =
        typeof schemaSpec?.type === 'string' && schemaSpec.type.length > 0
          ? schemaSpec.type
          : typeof nodeSpec?.type === 'string' && nodeSpec.type.length > 0
            ? nodeSpec.type
            : typeof handle?.key === 'string' && handle.key.length > 0
              ? handle.key
              : typeof rec.key === 'string' && rec.key.length > 0
                ? rec.key
                : typeof handle?.name === 'string' && handle.name.length > 0
                  ? handle.name
                  : typeof rec.name === 'string' && rec.name.length > 0
                    ? rec.name
                    : undefined;
      if (resolved) out.add(resolved);
    }
  }
  return out;
};

interface IndexCacheEntry {
  readonly projectedView: ReadView | undefined;
  readonly readEpoch: number;
  readonly value: unknown;
  readonly version: number;
}

interface IndexArgCache {
  readonly objects: WeakMap<object, IndexCacheEntry>;
  readonly primitives: Map<unknown, IndexCacheEntry>;
}

export function createEditorRead(rt: EditorSurfaceRuntime): EditorRead {
  const { scopedRoot } = rt;
  const indexCache = new WeakMap<object, Map<object, IndexArgCache>>();
  let cachedRawSchema: ReturnType<typeof rt.getEditor>['kit']['schema'] | null =
    null;
  let cachedBoundSchema:
    | ReturnType<typeof rt.getEditor>['kit']['schema']
    | null = null;
  const getSchema = () => {
    const raw = rt.getEditor().kit.schema;
    if (cachedRawSchema === raw && cachedBoundSchema) {
      return cachedBoundSchema;
    }
    cachedRawSchema = raw;
    cachedBoundSchema = Object.freeze({
      ...raw,
      canPlace: (
        nodes: unknown,
        options?: Record<string, unknown>
      ): boolean => {
        if (
          options &&
          options.parentType === undefined &&
          options.parent === undefined &&
          Array.isArray(options.at) &&
          options.at.length >= 2 &&
          options.at.every((n) => typeof n === 'number')
        ) {
          const parentPath = (options.at as Path).slice(0, -1);
          const sel = read.selection();
          const rawRoot =
            typeof options.root === 'string'
              ? options.root
              : (scopedRoot ?? (sel ? sel.root : undefined));
          const targetRoot = rawRoot === 'main' ? undefined : rawRoot;
          const parentNode = read.node(parentPath, targetRoot);
          if (parentNode && isElementNode(parentNode)) {
            return raw.canPlace(nodes, {
              ...options,
              parent: parentNode,
              parentType: parentNode.type,
            });
          }
        }
        return raw.canPlace(nodes, options);
      },
    });
    return cachedBoundSchema;
  };
  const withReadMw = <A, R>(
    name: string,
    arg: A,
    base: (resolved: any) => R
  ): R =>
    rt.hasReadMiddleware(name)
      ? rt.runWithReadMiddleware(name, arg, base)
      : base(arg);

  const collectNodes = (
    opts?: ReadNodesOptions
  ): Array<readonly [Descendant, Path]> => {
    const targetTypes = extractFilterNodeTypes(opts?.type);
    const rawAt = opts?.at;
    let scopePath: Path | null = null;
    let rangeStart: Path | null = null;
    let rangeEnd: Path | null = null;
    let effectiveRoot = opts?.root;
    if (Array.isArray(rawAt)) {
      scopePath = rawAt.length > 0 ? (rawAt as Path) : null;
    } else if (rawAt && typeof rawAt === 'object') {
      if (
        effectiveRoot === undefined &&
        typeof (rawAt as { readonly root?: unknown }).root === 'string'
      ) {
        effectiveRoot = (rawAt as { readonly root: string }).root;
      }
      if (
        'anchor' in rawAt &&
        'focus' in rawAt &&
        rawAt.anchor &&
        rawAt.focus
      ) {
        const cmp = comparePoints(rawAt.anchor, rawAt.focus);
        rangeStart = cmp <= 0 ? rawAt.anchor.path : rawAt.focus.path;
        rangeEnd = cmp <= 0 ? rawAt.focus.path : rawAt.anchor.path;
      } else if ('path' in rawAt && Array.isArray(rawAt.path)) {
        rangeStart = rawAt.path as Path;
        rangeEnd = rawAt.path as Path;
      }
    }
    const isPrefixOf = (p: Path, target: Path): boolean =>
      p.length <= target.length && p.every((v, idx) => target[idx] === v);
    const entries: Array<readonly [Descendant, Path]> = [];
    const visit = (item: Descendant, p: Path, checkRange: boolean) => {
      if (
        checkRange &&
        rangeStart !== null &&
        rangeEnd !== null &&
        !isPrefixOf(p, rangeStart) &&
        !isPrefixOf(p, rangeEnd) &&
        !pathStartsWith(p, rangeEnd) &&
        (pathCompare(rangeStart, p) > 0 || pathCompare(p, rangeEnd) > 0)
      ) {
        return;
      }
      const matchesType =
        !targetTypes || (isElementNode(item) && targetTypes.has(item.type));
      if (matchesType && (!opts?.match || opts.match(item, p))) {
        entries.push([item, p]);
      }
      if (isElementNode(item)) {
        for (let i = 0; i < item.children.length; i += 1) {
          visit(item.children[i], [...p, i], checkRange);
        }
      }
    };
    if (scopePath !== null) {
      const target = read.node(scopePath, effectiveRoot);
      if (target) visit(target, [...scopePath], false);
    } else {
      const total = read.blockCount(effectiveRoot);
      const from = rangeStart?.length ? Math.max(0, rangeStart[0]) : 0;
      const to = rangeEnd?.length
        ? Math.min(total - 1, rangeEnd[0])
        : total - 1;
      const ranged = rangeStart !== null && rangeEnd !== null;
      for (let i = from; i <= to; i += 1) {
        const blk = read.blockAt(i, effectiveRoot);
        if (blk) visit(blk, [i], ranged);
      }
    }
    if (opts?.reverse) entries.reverse();
    return entries;
  };

  const nodesIter = function* (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    yield* collectNodes(opts);
  };

  interface RootNodeLookupIndex {
    byId: Map<string, readonly [Descendant, Path]> | null;
    byKey: Map<string, readonly [Descendant, Path]> | null;
    byProp: Map<string, Map<unknown, readonly [ElementNode, Path]>> | null;
    byRef: WeakMap<Descendant, Path> | null;
    kids: readonly Descendant[];
    readonly session: object;
    valueRef: object;
  }
  let cachedIndexValueRef: object | null = null;
  let cachedIndexDoc: DocumentValue | null = null;
  let cachedIndexSession: object | null = null;
  const rootNodeLookupCache = new Map<string, RootNodeLookupIndex>();

  const tryPatchLookupCacheForNonStructuralCommit = (
    session: ReturnType<typeof rt.getSession>,
    valueRef: object
  ): boolean => {
    if (
      rootNodeLookupCache.size === 0 ||
      cachedIndexSession !== session ||
      cachedIndexDoc === null ||
      rt.isProjected()
    ) {
      return false;
    }
    const lastCommit = rt.getLastCommit();
    if (
      !lastCommit ||
      lastCommit.before !== cachedIndexDoc ||
      lastCommit.after !== session.valueRef
    ) {
      return false;
    }
    const pathSteps: Array<{ readonly path: Path; readonly root?: string }> =
      [];
    for (const step of lastCommit.steps) {
      switch (step.kind) {
        case 'recordOp':
        case 'setMeta':
        case 'setSelection': {
          break;
        }
        case 'setLeafMarks':
        case 'spliceText': {
          pathSteps.push({ path: step.path, root: step.root });
          break;
        }
        case 'setProps': {
          if (
            Object.hasOwn(step.prev, 'id') ||
            Object.hasOwn(step.next, 'id')
          ) {
            return false;
          }
          pathSteps.push({ path: step.path, root: step.root });
          break;
        }
        default: {
          return false;
        }
      }
    }

    const beforeDoc = lastCommit.before;
    const afterDoc = lastCommit.after;
    const getDocRootKids = (
      doc: DocumentValue,
      rName: string | undefined
    ): readonly Descendant[] =>
      rName === undefined
        ? doc.children
        : doc.roots && isSafeObjectKey(rName) && Object.hasOwn(doc.roots, rName)
          ? doc.roots[rName]
          : EMPTY_CHILDREN;

    for (const { path, root: stepRoot } of pathSteps) {
      const rKey = stepRoot ?? '';
      const entry = rootNodeLookupCache.get(rKey);
      if (!entry) continue;
      let oldList = getDocRootKids(beforeDoc, stepRoot);
      const afterRootKids = getDocRootKids(afterDoc, stepRoot);
      let newList = afterRootKids;
      for (let d = 0; d < path.length; d += 1) {
        const idx = path[d];
        const oldNode = oldList[idx];
        const newNode = newList[idx];
        if (!oldNode || !newNode) return false;
        if (oldNode !== newNode) {
          const p = path.slice(0, d + 1);
          if (entry.byRef !== null) {
            entry.byRef.delete(oldNode);
            entry.byRef.set(newNode, p);
          }
          if (entry.byKey !== null) {
            const k = String(session.getNodeKey(newNode));
            const cur = entry.byKey.get(k);
            if (!cur || cur[0] === oldNode) {
              entry.byKey.set(k, [newNode, p]);
            }
          }
          if (
            entry.byId !== null &&
            isElementNode(newNode) &&
            typeof newNode.id === 'string' &&
            newNode.id.length > 0
          ) {
            const cur = entry.byId.get(newNode.id);
            if (cur && cur[0] === oldNode) {
              entry.byId.set(newNode.id, [newNode, p]);
            }
          }
        }
        if (d + 1 < path.length) {
          if (!isElementNode(oldNode) || !isElementNode(newNode)) return false;
          oldList = oldNode.children;
          newList = newNode.children;
        }
      }
      entry.kids = afterRootKids;
    }

    for (const entry of rootNodeLookupCache.values()) {
      entry.valueRef = valueRef;
    }
    cachedIndexValueRef = valueRef;
    cachedIndexDoc = afterDoc;
    return true;
  };

  const getRootNodeLookupIndex = (
    rootName: string | undefined,
    session: ReturnType<typeof rt.getSession>
  ): RootNodeLookupIndex => {
    const { valueRef } = session;
    if (
      cachedIndexValueRef !== valueRef &&
      !tryPatchLookupCacheForNonStructuralCommit(session, valueRef)
    ) {
      rootNodeLookupCache.clear();
      cachedIndexValueRef = valueRef;
      cachedIndexDoc = rt.isProjected() ? null : session.valueRef;
      cachedIndexSession = session;
    }
    const effectiveRoot = rootName ?? scopedRoot;
    const rootKey =
      effectiveRoot === undefined || effectiveRoot === 'main'
        ? 'main'
        : effectiveRoot;
    const kids = read.children(rootName);
    const cached = rootNodeLookupCache.get(rootKey);
    if (
      cached &&
      cached.valueRef === valueRef &&
      cached.kids === kids &&
      cached.session === session
    ) {
      return cached;
    }
    const fresh: RootNodeLookupIndex = {
      byId: null,
      byKey: null,
      byProp: null,
      byRef: null,
      kids,
      session,
      valueRef,
    };
    rootNodeLookupCache.set(rootKey, fresh);
    return fresh;
  };

  const ensurePropMap = (
    index: RootNodeLookupIndex,
    property: string
  ): Map<unknown, readonly [ElementNode, Path]> => {
    let { byProp } = index;
    if (byProp === null) {
      byProp = new Map();
      index.byProp = byProp;
    }
    let propMap = byProp.get(property);
    if (propMap !== undefined) return propMap;
    propMap = new Map();
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const item = nodes[i];
        if (!isElementNode(item)) continue;
        const p = [...prefix, i];
        if (Object.hasOwn(item, property)) {
          const val = (item as Readonly<Record<string, unknown>>)[property];
          if (val !== undefined && !propMap.has(val)) {
            propMap.set(val, [item, p]);
          }
        }
        if (
          item.children.length > 0 &&
          !(item.children.length === 1 && !isElementNode(item.children[0]))
        ) {
          walk(item.children, p);
        }
      }
    };
    walk(index.kids, []);
    byProp.set(property, propMap);
    return propMap;
  };

  const findByKeyOrRefWithRoot = (
    at: unknown,
    root?: string
  ):
    | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
    | undefined => {
    const byKey = typeof at === 'number' || typeof at === 'string';
    if (
      !byKey &&
      (!at || typeof at !== 'object' || !('text' in at || 'children' in at))
    ) {
      return undefined;
    }
    const session = rt.getSession();
    const keyStr = byKey ? String(at) : '';
    const ensureKeyMaps = (index: RootNodeLookupIndex) => {
      if (index.byKey !== null && index.byId !== null) return;
      const keyMap = new Map<string, readonly [Descendant, Path]>();
      const idMap = new Map<string, readonly [Descendant, Path]>();
      const walk = (nodes: readonly Descendant[], prefix: Path) => {
        for (let i = 0; i < nodes.length; i += 1) {
          const item = nodes[i];
          const p = [...prefix, i];
          const k = String(session.getNodeKey(item));
          if (!keyMap.has(k)) keyMap.set(k, [item, p]);
          if (isElementNode(item)) {
            if (
              typeof item.id === 'string' &&
              item.id.length > 0 &&
              !idMap.has(item.id)
            ) {
              idMap.set(item.id, [item, p]);
            }
            walk(item.children, p);
          }
        }
      };
      walk(index.kids, []);
      index.byKey = keyMap;
      index.byId = idMap;
    };
    const scanRoot = (
      rootName?: string,
      mode: 'id' | 'key' = 'key'
    ):
      | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
      | undefined => {
      const index = getRootNodeLookupIndex(rootName, session);
      if (byKey) {
        ensureKeyMaps(index);
        const entry =
          mode === 'key' ? index.byKey?.get(keyStr) : index.byId?.get(keyStr);
        return entry
          ? { entry, ...(rootName !== undefined ? { root: rootName } : {}) }
          : undefined;
      }
      if (index.byRef === null) {
        const map = new WeakMap<Descendant, Path>();
        const walk = (nodes: readonly Descendant[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const item = nodes[i];
            const p = [...prefix, i];
            if (!map.has(item)) map.set(item, p);
            if (isElementNode(item)) walk(item.children, p);
          }
        };
        walk(index.kids, []);
        index.byRef = map;
      }
      const p = index.byRef.get(at as Descendant);
      return p
        ? {
            entry: [at as Descendant, p] as const,
            ...(rootName !== undefined ? { root: rootName } : {}),
          }
        : undefined;
    };
    const direct = scanRoot(root, 'key');
    if (direct) return direct;
    if (root === undefined) {
      const allRoots = rt.getProjectedRead().roots;
      const rootNames = Object.keys(allRoots);
      for (const rootName of rootNames) {
        if (!Object.hasOwn(allRoots, rootName)) continue;
        const found = scanRoot(rootName, 'key');
        if (found) return found;
      }
      if (byKey) {
        const directId = scanRoot(root, 'id');
        if (directId) return directId;
        for (const rootName of rootNames) {
          if (!Object.hasOwn(allRoots, rootName)) continue;
          const found = scanRoot(rootName, 'id');
          if (found) return found;
        }
      }
      return undefined;
    }
    return byKey ? scanRoot(root, 'id') : undefined;
  };

  const findByKeyOrRef = (
    at: unknown,
    root?: string
  ): readonly [Descendant, Path] | undefined =>
    findByKeyOrRefWithRoot(at, root)?.entry;

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    above: (opts?: ReadNodesOptions) => {
      const targetTypes = extractFilterNodeTypes(opts?.type);
      const sel = read.selection();
      const rawAt = opts?.at !== undefined ? opts.at : sel;
      const isKeyAt = typeof rawAt === 'number' || typeof rawAt === 'string';
      const resolvedKey = isKeyAt
        ? findByKeyOrRefWithRoot(rawAt, opts?.root)
        : undefined;
      const targetRoot = isKeyAt
        ? resolvedKey?.root
        : (opts?.root ??
          (rawAt &&
          typeof rawAt === 'object' &&
          'root' in rawAt &&
          typeof (rawAt as { readonly root?: unknown }).root === 'string'
            ? (rawAt as { readonly root: string }).root
            : undefined));
      let targetPath: Path | undefined;
      let startLen = 0;
      if (Array.isArray(rawAt)) {
        targetPath = rawAt;
        startLen = targetPath.length - 1;
      } else if (isKeyAt) {
        targetPath = resolvedKey?.entry[1];
        startLen = targetPath ? targetPath.length - 1 : 0;
      } else if (
        rawAt &&
        typeof rawAt === 'object' &&
        'anchor' in rawAt &&
        'focus' in rawAt
      ) {
        const range = rawAt as {
          readonly anchor?: { readonly path?: unknown };
          readonly focus?: { readonly path?: unknown };
        };
        if (
          Array.isArray(range.anchor?.path) &&
          Array.isArray(range.focus?.path)
        ) {
          const anchorPath = range.anchor.path as Path;
          const focusPath = range.focus.path as Path;
          if (pathCompare(anchorPath, focusPath) === 0) {
            targetPath = anchorPath;
            startLen = targetPath.length - 1;
          } else {
            const maxLen = Math.min(anchorPath.length, focusPath.length);
            let commonLen = 0;
            while (
              commonLen < maxLen &&
              anchorPath[commonLen] === focusPath[commonLen]
            ) {
              commonLen += 1;
            }
            targetPath = anchorPath.slice(0, commonLen);
            startLen = commonLen;
          }
        }
      } else if (
        rawAt &&
        typeof rawAt === 'object' &&
        (rawAt as { readonly kind?: unknown }).kind === 'node' &&
        Array.isArray((rawAt as { readonly paths?: unknown }).paths)
      ) {
        const { paths } = rawAt as { readonly paths: readonly Path[] };
        if (paths.length === 1) {
          targetPath = paths[0];
          startLen = targetPath.length - 1;
        } else if (paths.length > 1) {
          let common = paths[0];
          let allEqual = true;
          for (let i = 1; i < paths.length; i += 1) {
            const cur = paths[i];
            if (pathCompare(common, cur) !== 0) allEqual = false;
            const maxLen = Math.min(common.length, cur.length);
            let commonLen = 0;
            while (commonLen < maxLen && common[commonLen] === cur[commonLen]) {
              commonLen += 1;
            }
            common = common.slice(0, commonLen);
          }
          targetPath = common;
          startLen = allEqual ? common.length - 1 : common.length;
        }
      } else if (
        rawAt &&
        typeof rawAt === 'object' &&
        'path' in rawAt &&
        Array.isArray((rawAt as { path?: unknown }).path)
      ) {
        targetPath = (rawAt as { path: Path }).path;
        startLen = targetPath.length - 1;
      }
      if (!targetPath) return undefined;
      for (let len = startLen; len >= 1; len -= 1) {
        const p = targetPath.slice(0, len);
        const n = read.node(p, targetRoot);
        if (
          n &&
          isElementNode(n) &&
          (!targetTypes || targetTypes.has(n.type)) &&
          (!opts?.match || opts.match(n, p))
        ) {
          return [n, p] as const;
        }
      }
      return undefined;
    },
    block: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => {
      const sel = read.selection();
      return readNodesHelper.blocks({
        ...(opts?.at === undefined && sel !== null ? { at: sel } : {}),
        mode: opts?.mode ?? 'lowest',
        ...opts,
      })[0];
    },
    blocks: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => {
      const mode = opts?.mode ?? 'all';
      const sel = read.selection();
      const rawAt =
        opts?.at !== undefined
          ? opts.at
          : opts?.mode !== undefined && sel !== null
            ? sel
            : undefined;
      const scopeCandidate = opts?.at !== undefined ? opts.at : sel;
      const resolveRootFrom = (target: unknown): string | undefined => {
        if (opts?.root !== undefined) return opts.root;
        if (!target || typeof target !== 'object') return undefined;
        if (typeof (target as { readonly root?: unknown }).root === 'string') {
          return (target as { readonly root: string }).root;
        }
        try {
          return SelectionApi.root(target as Selection);
        } catch {
          return undefined;
        }
      };
      const selRoot = resolveRootFrom(rawAt);
      const cellCandidateRoot = resolveRootFrom(scopeCandidate);
      const resolveScopedTarget = (
        target: unknown
      ): {
        readonly kind: 'cells' | 'nodes';
        readonly paths: readonly Path[];
      } | null => {
        if (!target || typeof target !== 'object' || Array.isArray(target)) {
          return null;
        }
        const rec = target as Record<string, unknown>;
        if (rec.kind === 'grid') {
          if (Array.isArray(rec.paths) && rec.paths.length > 0) {
            const validPaths = rec.paths.filter(
              (p): p is Path =>
                Array.isArray(p) && p.every((n) => typeof n === 'number')
            );
            if (validPaths.length > 0) {
              return { kind: 'cells', paths: validPaths };
            }
          }
          const { anchorCell, focusCell, tablePath } = rec;
          if (
            Array.isArray(tablePath) &&
            Array.isArray(anchorCell) &&
            Array.isArray(focusCell) &&
            typeof anchorCell[0] === 'number' &&
            typeof anchorCell[1] === 'number' &&
            typeof focusCell[0] === 'number' &&
            typeof focusCell[1] === 'number'
          ) {
            const minR = Math.min(anchorCell[0], focusCell[0]);
            const maxR = Math.max(anchorCell[0], focusCell[0]);
            const minC = Math.min(anchorCell[1], focusCell[1]);
            const maxC = Math.max(anchorCell[1], focusCell[1]);
            const derived: Path[] = [];
            for (let r = minR; r <= maxR; r += 1) {
              for (let c = minC; c <= maxC; c += 1) {
                derived.push([...(tablePath as Path), r, c]);
              }
            }
            if (derived.length > 0) return { kind: 'cells', paths: derived };
          }
          return { kind: 'cells', paths: [] };
        }
        if (
          rec.kind === 'node' &&
          Array.isArray(rec.paths) &&
          rec.paths.length > 0
        ) {
          const validPaths = rec.paths.filter(
            (p): p is Path =>
              Array.isArray(p) && p.every((n) => typeof n === 'number')
          );
          if (validPaths.length > 0) {
            return { kind: 'nodes', paths: validPaths };
          }
        }
        return null;
      };
      const scopedTarget = resolveScopedTarget(rawAt);
      const scopedCellPaths =
        scopedTarget?.kind === 'cells' ? scopedTarget.paths : null;
      const schema = getSchema();
      let scopePath: Path | null = null;
      let scopeIsBlock = true;
      let rangeStart: Path | null = null;
      let rangeEnd: Path | null = null;
      if (scopedTarget === null) {
        if (Array.isArray(rawAt)) {
          scopePath = rawAt as Path;
          if (scopePath.length > 0) {
            const sn = read.node(scopePath, selRoot);
            scopeIsBlock = Boolean(
              sn && isElementNode(sn) && !schema.isInline(sn.type)
            );
          }
        } else if (rawAt && typeof rawAt === 'object') {
          if (
            'anchor' in rawAt &&
            'focus' in rawAt &&
            rawAt.anchor &&
            rawAt.focus
          ) {
            const cmp = pathCompare(rawAt.anchor.path, rawAt.focus.path);
            rangeStart = cmp <= 0 ? rawAt.anchor.path : rawAt.focus.path;
            rangeEnd = cmp <= 0 ? rawAt.focus.path : rawAt.anchor.path;
          } else if ('path' in rawAt && Array.isArray(rawAt.path)) {
            rangeStart = rawAt.path as Path;
            rangeEnd = rawAt.path as Path;
          }
        }
      }
      const pathIntersectsScope = (p: Path): boolean => {
        if (scopedTarget?.kind === 'nodes') {
          return scopedTarget.paths.some(
            (np) =>
              (p.length <= np.length && p.every((v, i) => np[i] === v)) ||
              (p.length >= np.length && np.every((v, i) => p[i] === v))
          );
        }
        if (scopePath !== null) {
          if (scopePath.length === 0) return true;
          if (
            !scopeIsBlock &&
            p.length <= scopePath.length &&
            p.every((v, i) => scopePath[i] === v)
          ) {
            return true;
          }
          return (
            p.length >= scopePath.length &&
            scopePath.every((v, i) => p[i] === v)
          );
        }
        if (rangeStart !== null && rangeEnd !== null) {
          const isPrefixOfStart =
            p.length <= rangeStart.length &&
            p.every((v, i) => rangeStart[i] === v);
          const isPrefixOfEnd =
            p.length <= rangeEnd.length && p.every((v, i) => rangeEnd[i] === v);
          if (isPrefixOfStart || isPrefixOfEnd) return true;
          return (
            pathCompare(rangeStart, p) <= 0 && pathCompare(p, rangeEnd) <= 0
          );
        }
        return true;
      };
      const out: Array<readonly [ElementNode, Path]> = [];
      const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
        let anyMatched = false;
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          const p = [...prefix, i];
          if (!isElementNode(n) || schema.isInline(n.type)) continue;
          if (
            scopePath !== null &&
            scopePath.length > 0 &&
            scopeIsBlock &&
            p.length < scopePath.length &&
            p.every((v, idx) => scopePath[idx] === v)
          ) {
            if (walk(n.children, p)) {
              anyMatched = true;
            }
            continue;
          }
          if (!pathIntersectsScope(p)) continue;
          const selfMatches = !opts?.match || opts.match(n, p);
          if (mode === 'highest') {
            if (selfMatches) {
              out.push([n, p] as const);
              anyMatched = true;
            } else if (walk(n.children, p)) {
              anyMatched = true;
            }
          } else if (mode === 'lowest') {
            const childMatched = walk(n.children, p);
            if (!childMatched && selfMatches) {
              out.push([n, p] as const);
              anyMatched = true;
            } else if (childMatched) {
              anyMatched = true;
            }
          } else {
            if (selfMatches) {
              out.push([n, p] as const);
              anyMatched = true;
            }
            if (walk(n.children, p)) {
              anyMatched = true;
            }
          }
        }
        return anyMatched;
      };
      if (scopedCellPaths !== null) {
        const seenCells = new Set<string>();
        const sortedCells = [...scopedCellPaths].sort(pathCompare);
        for (const cellPath of sortedCells) {
          const key = cellPath.join(',');
          if (seenCells.has(key)) continue;
          seenCells.add(key);
          const cellNode = read.node(cellPath, cellCandidateRoot);
          if (cellNode && isElementNode(cellNode)) {
            walk(cellNode.children, cellPath);
          }
        }
        return out;
      }
      walk(read.children(selRoot), []);
      return out;
    },
    byId: (id: string | undefined, root?: string) => {
      if (!id) return null;
      const session = rt.getSession();
      for (const [node, path] of readNodesHelper.blocks({ at: [], root })) {
        if (node.id === id) {
          return {
            key: session.getNodeKey(node),
            node,
            path,
            root: root ?? scopedRoot,
          };
        }
      }
      return null;
    },
    byType: (
      type:
        | string
        | { readonly key: string }
        | ReadonlyArray<string | { readonly key: string }>,
      opts?: ReadNodesOptions
    ) => {
      const targetTypes = extractFilterNodeTypes(type) ?? new Set<string>();
      return readNodesHelper
        .blocks({ ...opts, match: (n) => targetTypes.has(n.type) })
        .map(([node, path]) => ({ node, path }));
    },
    children: (at?: Path | Selection | string, root?: string) => {
      if (typeof at === 'string') return read.children(at);
      const path = Array.isArray(at) ? at : [];
      if (path.length === 0) return read.children(root);
      const parent = read.node(path, root);
      return parent && isElementNode(parent) ? parent.children : [];
    },
    elementReadOnly: () => false,
    entries: nodesIter as ReadNodesHelper['entries'],
    find: (options?: ReadNodesOptions) => {
      const sel = options?.at === undefined ? read.selection() : null;
      const effectiveOpts =
        options?.at === undefined &&
        sel?.kind === 'text' &&
        (options?.root === undefined ||
          normalizeTransferRoot(options.root) ===
            normalizeTransferRoot(sel.root))
          ? { ...options, at: sel }
          : options;
      const first = readNodesHelper(effectiveOpts)[Symbol.iterator]().next();
      return first.done ? undefined : first.value;
    },
    first: (at?: Path | Selection) => {
      const p = Array.isArray(at) ? at : [];
      const n = p.length === 0 ? read.children()[0] : read.node(p);
      return n ? ([n, p.length === 0 ? [0] : p] as const) : undefined;
    },
    fragment: (at?: Path | Selection) => read.fragment(at),
    get: ((
      at?: Path | Selection | NodeKey | Descendant | string,
      opts?: string | Record<string, unknown>
    ) => {
      const root =
        typeof opts === 'string'
          ? opts
          : typeof opts?.root === 'string'
            ? opts.root
            : undefined;
      const found = Array.isArray(at)
        ? (() => {
            const node = read.node(at, root);
            return node ? ([node, at] as const) : undefined;
          })()
        : findByKeyOrRef(at, root);
      if (!found) return undefined;
      if (opts && typeof opts === 'object') {
        const targetTypes = extractFilterNodeTypes(opts.type);
        if (
          targetTypes &&
          (!isElementNode(found[0]) || !targetTypes.has(found[0].type))
        ) {
          return undefined;
        }
        if (
          typeof opts.match === 'function' &&
          !(opts.match as (node: Descendant, path: Path) => boolean)(
            found[0],
            found[1]
          )
        ) {
          return undefined;
        }
      }
      return found;
    }) as ReadNodesHelper['get'],
    isContent: (node: Descendant) =>
      isElementNode(node)
        ? !getSchema().isVoid(node.type)
        : !hasAuthoredDeleteMark(node),
    isEmpty: (at?: Descendant | Path | Selection) => {
      if (!at) return read.children().length === 0;
      const node = Array.isArray(at)
        ? read.node(at)
        : 'children' in at || 'text' in at
          ? at
          : null;
      if (!node) return true;
      if (!isElementNode(node)) return node.text.length === 0;
      const schema = getSchema();
      const hasContent = (cur: Descendant): boolean => {
        if (!isElementNode(cur)) return cur.text.length > 0;
        if (schema.isVoid(cur.type)) return true;
        for (const child of cur.children) {
          if (hasContent(child)) return true;
        }
        return false;
      };
      return !hasContent(node);
    },
    isInline: (node: Descendant) =>
      isElementNode(node) && getSchema().isInline(node.type),
    isVoid: (node: Descendant) =>
      isElementNode(node) && getSchema().isVoid(node.type),
    last: () => {
      const kids = read.children();
      const idx = kids.length - 1;
      return idx >= 0 ? ([kids[idx], [idx]] as const) : undefined;
    },
    leaf: (at?: Path | Selection) => {
      const n = Array.isArray(at) ? read.node(at) : null;
      return n && !isElementNode(n) ? n : null;
    },
    levels: nodesIter,
    next: noopUndef,
    parent: (at: Path | Descendant | NodeKey, root?: string) => {
      const resolvedPath = Array.isArray(at)
        ? (at as Path)
        : readNodesHelper.path(at, root);
      if (!resolvedPath || resolvedPath.length <= 1) return undefined;
      const p = resolvedPath.slice(0, -1);
      const n = read.node(p, root);
      return n && isElementNode(n) ? ([n, p] as const) : undefined;
    },
    path: (at: Path | Descendant | NodeKey | string, root?: string) =>
      Array.isArray(at)
        ? (at as Path)
        : (findByKeyOrRef(at, root)?.[1] ?? null),
    previous: noopUndef,
    some: (opts?: ReadNodesOptions) => {
      if (opts && opts.at === undefined) {
        const sel = read.selection();
        if (sel?.kind === 'text') {
          return collectNodes({ ...opts, at: sel }).length > 0;
        }
      }
      return collectNodes(opts).length > 0;
    },
    string: (at?: Path | Selection, root?: string) => {
      if (Array.isArray(at)) {
        if (at.length === 0) {
          return read.children(root).map(collectText).join('\n');
        }
        const n = read.node(at, root);
        return n ? collectText(n) : '';
      }
      if (
        at &&
        typeof at === 'object' &&
        'anchor' in at &&
        'focus' in at &&
        at.anchor &&
        at.focus
      ) {
        const rangeRoot =
          root ??
          ('root' in at && typeof at.root === 'string'
            ? at.root
            : (() => {
                try {
                  return SelectionApi.root(at);
                } catch {
                  return undefined;
                }
              })());
        const cmp = pathCompare(at.anchor.path, at.focus.path);
        const anchorFirst =
          cmp < 0 || (cmp === 0 && at.anchor.offset <= at.focus.offset);
        const start = anchorFirst ? at.anchor : at.focus;
        const end = anchorFirst ? at.focus : at.anchor;
        if (pathCompare(start.path, end.path) === 0) {
          const leaf = read.node(start.path, rangeRoot);
          return leaf && isTextNode(leaf)
            ? leaf.text.slice(start.offset, end.offset)
            : '';
        }
        let out = '';
        for (const [n, p] of nodesIter({ root: rangeRoot })) {
          if (!isTextNode(n)) continue;
          const cmpS = pathCompare(p, start.path);
          const cmpE = pathCompare(p, end.path);
          if (cmpS < 0 || cmpE > 0) continue;
          const sOff = cmpS === 0 ? start.offset : 0;
          const eOff = cmpE === 0 ? end.offset : n.text.length;
          out += n.text.slice(sOff, eOff);
        }
        return out;
      }
      return read.children(root).map(collectText).join('\n');
    },
    toArray: collectNodes,
  });

  const getSel = () => rt.getProjectedRead().selection;
  const getOrderedEndpoints = () =>
    getOrderedSelectionEndpointsFromView(rt.getProjectedRead());

  const matchSelectionTarget = (
    target: Path | Point | { readonly anchor: Point; readonly focus: Point },
    intersect: boolean
  ): boolean => {
    const ep = getOrderedEndpoints();
    if (!ep) return false;
    if (Array.isArray(target)) {
      return (
        (intersect &&
          (pathStartsWith(ep.start.path, target) ||
            pathStartsWith(ep.end.path, target))) ||
        (pathCompare(ep.start.path, target) <= 0 &&
          pathCompare(target, ep.end.path) <= 0)
      );
    }
    if ('anchor' in target && 'focus' in target) {
      const fwd = comparePoints(target.anchor, target.focus) <= 0;
      const s = fwd ? target.anchor : target.focus;
      const e = fwd ? target.focus : target.anchor;
      return (
        comparePoints(ep.start, intersect ? e : s) <= 0 &&
        comparePoints(intersect ? s : e, ep.end) <= 0
      );
    }
    return 'path' in target && 'offset' in target
      ? comparePoints(ep.start, target) <= 0 &&
          comparePoints(target, ep.end) <= 0
      : false;
  };

  const getTextRange = () => {
    const sel = getSel();
    return sel?.kind === 'text'
      ? { anchor: sel.anchor, focus: sel.focus }
      : null;
  };

  const readSelectionHelper: ReadSelectionHelper = Object.assign(
    () =>
      getSel() as
        | (Selection & {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          })
        | null,
    {
      contains: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => matchSelectionTarget(target, false),
      grid: (target?: unknown) => {
        const sel = (
          target !== undefined ? target : getSel()
        ) as Selection | null;
        if (!sel || sel.kind !== 'grid') return null;
        const rec = sel as unknown as Record<string, unknown>;
        let cellPaths: readonly Path[];
        if (Array.isArray(rec.paths) && rec.paths.length > 0) {
          cellPaths = rec.paths.filter(
            (p): p is Path =>
              Array.isArray(p) && p.every((n) => typeof n === 'number')
          );
        } else if (
          Array.isArray(sel.tablePath) &&
          Array.isArray(sel.anchorCell) &&
          Array.isArray(sel.focusCell)
        ) {
          const minR = Math.min(sel.anchorCell[0], sel.focusCell[0]);
          const maxR = Math.max(sel.anchorCell[0], sel.focusCell[0]);
          const minC = Math.min(sel.anchorCell[1], sel.focusCell[1]);
          const maxC = Math.max(sel.anchorCell[1], sel.focusCell[1]);
          const derived: Path[] = [];
          for (let r = minR; r <= maxR; r += 1) {
            for (let c = minC; c <= maxC; c += 1) {
              derived.push([...sel.tablePath, r, c]);
            }
          }
          cellPaths = derived;
        } else {
          cellPaths = [];
        }
        return {
          ...sel,
          cellPaths,
        };
      },
      intersects: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => matchSelectionTarget(target, true),
      isAcrossBlocks: () => {
        const ep = getOrderedEndpoints();
        return Boolean(ep && ep.start.path[0] !== ep.end.path[0]);
      },
      isAtBlockEnd: () => {
        const ep = getOrderedEndpoints();
        if (!ep || ep.end.path.length === 0) return false;
        const focusPath = ep.end.path;
        const block = read.node(focusPath.slice(0, 1), ep.root);
        const lastLeaf = read.node(focusPath, ep.root);
        if (
          !block ||
          !isElementNode(block) ||
          !lastLeaf ||
          isElementNode(lastLeaf) ||
          ep.end.offset !== lastLeaf.text.length
        ) {
          return false;
        }
        let cur: Descendant = block;
        for (let depth = 1; depth < focusPath.length; depth += 1) {
          if (
            !isElementNode(cur) ||
            focusPath[depth] !== cur.children.length - 1
          ) {
            return false;
          }
          cur = cur.children[focusPath[depth]];
        }
        return true;
      },
      isCollapsed: () => {
        const sel = getSel();
        return (
          !sel ||
          sel.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) === 0
        );
      },
      isExpanded: () => !readSelectionHelper.isCollapsed(),
      isValid: () => getSel() !== null,
      nodeMode: () => {
        const sel = getSel();
        return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
      },
      nodes: (opts?: Record<string, unknown>) => {
        const sel = getSel();
        if (!sel || sel.kind !== 'node') return [];
        const root =
          typeof opts?.root === 'string'
            ? opts.root
            : typeof sel.root === 'string'
              ? sel.root
              : undefined;
        const match =
          typeof opts?.match === 'function'
            ? (opts.match as (node: Descendant, path: Path) => boolean)
            : undefined;
        const out: Array<readonly [Descendant, Path]> = [];
        for (const p of sel.paths) {
          const n = read.node(p, root);
          if (n && (!match || match(n, p))) {
            out.push([n, p] as const);
          }
        }
        return out;
      },
      range: getTextRange,
      ranges: () => {
        const r = getTextRange();
        return r ? [r] : [];
      },
      value: getSel,
    }
  );

  const getCoordinator = () => getEditorHistoryCoordinator(rt.getEditor());
  const getHistoryPending = (): 'redo' | 'undo' | null =>
    getCoordinator()?.pending?.() ?? rt.getHistoryPort()?.pending?.() ?? null;
  const historyCan = (method: 'canRedo' | 'canUndo') => () =>
    !rt.isWriteBlocked() &&
    (getCoordinator()?.[method]() ?? rt.getHistoryPort()?.[method]() ?? false);
  const canRedo = historyCan('canRedo');
  const canUndo = historyCan('canUndo');
  const readHistoryHelper = Object.assign(
    (): HistoryReadSnapshot =>
      rt.getHistoryPort()?.getSnapshot?.() ?? {
        pending: getHistoryPending,
        redos: [],
        undos: [],
      },
    {
      canRedo,
      canUndo,
      hasRedo: canRedo,
      hasUndo: canUndo,
      pending: getHistoryPending,
    }
  );

  const fastChunks = (root?: string) => {
    const targetRoot = root ?? scopedRoot;
    return !rt.isDestroyed() &&
      !rt.isProjected() &&
      !rt.hasReadMiddleware('children') &&
      (targetRoot === undefined || targetRoot === 'main')
      ? getDocMainChunks(rt.getSession().valueRef)
      : null;
  };

  const resolveCollection = (collection: any) => {
    const key =
      typeof collection === 'string'
        ? collection
        : String(collection?.key ?? collection?.name ?? '');
    return isSafeObjectKey(key)
      ? getOwn(rt.getProjectedRead().records, key)
      : undefined;
  };

  const getRecord = (collection: any, id?: string) => {
    const col = resolveCollection(collection);
    return id === undefined ? col : getOwn(col, id);
  };

  const sessionNum = (k: 'docVersion' | 'selectionVersion' | 'version') => () =>
    rt.isDestroyed() ? 0 : rt.getSession()[k];
  const getVersion = sessionNum('version');

  interface TextSegment {
    readonly end: number;
    readonly path: Path;
    readonly start: number;
    readonly text: string;
  }

  const findEnclosingBlockPath = (leafPath: Path, root?: string): Path => {
    const schema = getSchema();
    for (let len = leafPath.length - 1; len >= 1; len -= 1) {
      const ancPath = leafPath.slice(0, len);
      const anc = read.node(ancPath, root);
      if (anc && isElementNode(anc) && !schema.isInline(anc.type)) {
        return ancPath;
      }
    }
    return leafPath.slice(0, 1);
  };

  const findEdgeTraversableLeaf = (
    node: Descendant,
    path: Path,
    fromEnd: boolean,
    voids: boolean
  ): readonly [TextNode, Path] | null => {
    if (isTextNode(node)) return [node, path];
    if (!voids && getSchema().isVoid(node.type)) return null;
    const start = fromEnd ? node.children.length - 1 : 0;
    const inc = fromEnd ? -1 : 1;
    for (let i = start; i >= 0 && i < node.children.length; i += inc) {
      const hit = findEdgeTraversableLeaf(
        node.children[i],
        [...path, i],
        fromEnd,
        voids
      );
      if (hit) return hit;
    }
    return null;
  };

  const findAdjacentLeaf = (
    fromPath: Path,
    dirReverse: boolean,
    voids: boolean,
    root?: string
  ): {
    readonly crossedVoid: boolean;
    readonly leaf: TextNode;
    readonly path: Path;
  } | null => {
    const schema = getSchema();
    let curPath = fromPath;
    let crossedVoid = false;
    while (curPath.length > 0) {
      const parentPath = curPath.slice(0, -1);
      const idx = curPath.at(-1) ?? 0;
      const siblings =
        parentPath.length === 0
          ? read.children(root)
          : (() => {
              const p = read.node(parentPath, root);
              return p && isElementNode(p) ? p.children : EMPTY_CHILDREN;
            })();
      const inc = dirReverse ? -1 : 1;
      for (
        let sibIdx = idx + inc;
        sibIdx >= 0 && sibIdx < siblings.length;
        sibIdx += inc
      ) {
        const sib = siblings[sibIdx];
        if (!voids && isElementNode(sib) && schema.isVoid(sib.type)) {
          crossedVoid = true;
          continue;
        }
        const hit = findEdgeTraversableLeaf(
          sib,
          [...parentPath, sibIdx],
          dirReverse,
          voids
        );
        if (hit) {
          return { crossedVoid, leaf: hit[0], path: hit[1] };
        }
      }
      curPath = parentPath;
    }
    return null;
  };

  const collectBlockRuns = (
    blockPath: Path,
    voids: boolean,
    root?: string
  ): Array<Array<{ readonly leaf: TextNode; readonly path: Path }>> => {
    const block = read.node(blockPath, root);
    if (!block) return [];
    const schema = getSchema();
    const runs: Array<Array<{ readonly leaf: TextNode; readonly path: Path }>> =
      [];
    let curRun: Array<{ readonly leaf: TextNode; readonly path: Path }> = [];
    const flush = () => {
      if (curRun.length > 0) {
        runs.push(curRun);
        curRun = [];
      }
    };
    const visit = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        curRun.push({ leaf: node, path });
        return;
      }
      if (!voids && schema.isVoid(node.type)) {
        flush();
        return;
      }
      if (path.length > blockPath.length && !schema.isInline(node.type)) {
        flush();
        return;
      }
      for (let i = 0; i < node.children.length; i += 1) {
        visit(node.children[i], [...path, i]);
      }
    };
    visit(block, blockPath);
    flush();
    return runs;
  };

  const mapLogicalOffsetToPoint = (
    segments: readonly TextSegment[],
    logicalOffset: number,
    boundary: 'backward' | 'forward'
  ): Point => {
    let consumed = 0;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const end = consumed + seg.text.length;
      if (logicalOffset < end) {
        return {
          offset: seg.start + (logicalOffset - consumed),
          path: seg.path,
        };
      }
      if (logicalOffset === end) {
        if (i === segments.length - 1 || boundary === 'backward') {
          return { offset: seg.end, path: seg.path };
        }
        const next = segments[i + 1];
        return { offset: next.start, path: next.path };
      }
      consumed = end;
    }
    const last = segments.at(-1);
    return last
      ? { offset: last.end, path: last.path }
      : { offset: 0, path: [] };
  };

  const resolveRangeEdgePoint = (
    loc: Path | Point | RangeLike | Descendant | NodeKey | string,
    edge: 'end' | 'start',
    root?: string
  ): Point | null => {
    if (isPointLike(loc)) {
      const r = root ?? loc.root;
      const leaf = read.node(loc.path, r);
      if (!leaf || !isTextNode(leaf)) return null;
      return {
        offset: Math.max(0, Math.min(leaf.text.length, loc.offset)),
        path: loc.path,
        ...(r !== undefined ? { root: r } : {}),
      };
    }
    if (isRangeLike(loc)) {
      const r =
        root ??
        loc.root ??
        (() => {
          try {
            return SelectionApi.root(loc);
          } catch {
            return undefined;
          }
        })();
      const anchorFirst = comparePoints(loc.anchor, loc.focus) <= 0;
      const pt =
        edge === 'start'
          ? anchorFirst
            ? loc.anchor
            : loc.focus
          : anchorFirst
            ? loc.focus
            : loc.anchor;
      return resolveRangeEdgePoint(pt, edge, r);
    }
    const targetPath = Array.isArray(loc)
      ? loc
      : readNodesHelper.path(loc, root);
    if (!targetPath) return null;
    const pt =
      edge === 'start'
        ? read.points.start(targetPath, root)
        : read.points.end(targetPath, root);
    return pt && root !== undefined ? { ...pt, root } : pt;
  };

  const stepPointFromTarget = (
    target: Path | Point | RangeLike | Descendant | NodeKey | string,
    direction: 'after' | 'before',
    opts: PointStepOptions,
    targetRoot?: string
  ): Point | null => {
    const reverse = direction === 'before';
    const unit = opts.unit ?? 'offset';
    const distance = Math.max(1, opts.distance ?? 1);
    const voids = Boolean(opts.voids);
    const attachRoot = (pt: Point): Point =>
      targetRoot !== undefined ? { ...pt, root: targetRoot } : pt;

    let originPt: Point | null = null;
    if (isPointLike(target)) {
      const leaf = read.node(target.path, targetRoot);
      if (!leaf || !isTextNode(leaf)) return null;
      originPt = {
        offset: Math.max(0, Math.min(leaf.text.length, target.offset)),
        path: target.path,
      };
    } else if (isRangeLike(target)) {
      const anchorFirst = comparePoints(target.anchor, target.focus) <= 0;
      const edgePt = reverse
        ? anchorFirst
          ? target.anchor
          : target.focus
        : anchorFirst
          ? target.focus
          : target.anchor;
      const leaf = read.node(edgePt.path, targetRoot);
      if (!leaf || !isTextNode(leaf)) return null;
      originPt = {
        offset: Math.max(0, Math.min(leaf.text.length, edgePt.offset)),
        path: edgePt.path,
      };
    } else {
      const targetPath = Array.isArray(target)
        ? target
        : readNodesHelper.path(target, targetRoot);
      if (!targetPath || targetPath.length === 0) return null;
      const edgePt = reverse
        ? read.points.start(targetPath, targetRoot)
        : read.points.end(targetPath, targetRoot);
      if (edgePt) {
        originPt = { offset: edgePt.offset, path: edgePt.path };
      } else {
        const adj = findAdjacentLeaf(targetPath, reverse, voids, targetRoot);
        if (!adj) return null;
        return attachRoot({
          offset: reverse ? adj.leaf.text.length : 0,
          path: adj.path,
        });
      }
    }

    if (unit === 'offset' || unit === 'character') {
      let cur = originPt;
      for (let s = 0; s < distance; s += 1) {
        const leaf = read.node(cur.path, targetRoot);
        if (!leaf || !isTextNode(leaf)) return null;
        if (reverse) {
          if (cur.offset > 0) {
            cur = {
              offset:
                unit === 'character'
                  ? stepCharacterOffset(leaf.text, cur.offset, true)
                  : cur.offset - 1,
              path: cur.path,
            };
          } else {
            const prev = findAdjacentLeaf(cur.path, true, voids, targetRoot);
            if (!prev) return null;
            const sameBlock =
              unit === 'character' &&
              !prev.crossedVoid &&
              pathCompare(
                findEnclosingBlockPath(cur.path, targetRoot),
                findEnclosingBlockPath(prev.path, targetRoot)
              ) === 0;
            cur = {
              offset:
                sameBlock && prev.leaf.text.length > 0
                  ? stepCharacterOffset(
                      prev.leaf.text,
                      prev.leaf.text.length,
                      true
                    )
                  : prev.leaf.text.length,
              path: prev.path,
            };
          }
        } else if (cur.offset < leaf.text.length) {
          cur = {
            offset:
              unit === 'character'
                ? stepCharacterOffset(leaf.text, cur.offset, false)
                : cur.offset + 1,
            path: cur.path,
          };
        } else {
          const next = findAdjacentLeaf(cur.path, false, voids, targetRoot);
          if (!next) return null;
          const sameBlock =
            unit === 'character' &&
            !next.crossedVoid &&
            pathCompare(
              findEnclosingBlockPath(cur.path, targetRoot),
              findEnclosingBlockPath(next.path, targetRoot)
            ) === 0;
          cur = {
            offset:
              sameBlock && next.leaf.text.length > 0
                ? stepCharacterOffset(next.leaf.text, 0, false)
                : 0,
            path: next.path,
          };
        }
      }
      return attachRoot(cur);
    }

    // unit === 'word' | 'line' | 'block'
    let d = 0;
    let best: Point | null = null;
    let curLeafPath: Path | null = originPt.path;
    let isFirstBlock = true;
    const boundary = reverse ? 'forward' : 'backward';

    while (curLeafPath && d <= distance) {
      const blockPath = findEnclosingBlockPath(curLeafPath, targetRoot);
      const runs = collectBlockRuns(blockPath, voids, targetRoot);
      const orderedRuns = reverse ? [...runs].reverse() : runs;
      let edgeLeafPath: Path = curLeafPath;

      for (const run of orderedRuns) {
        if (run.length === 0) continue;
        const segments: TextSegment[] = [];
        for (const item of run) {
          if (isFirstBlock) {
            const cmp = pathCompare(item.path, originPt.path);
            if (reverse) {
              if (cmp > 0) continue;
              const end = cmp === 0 ? originPt.offset : item.leaf.text.length;
              segments.push({
                end,
                path: item.path,
                start: 0,
                text: item.leaf.text.slice(0, end),
              });
            } else {
              if (cmp < 0) continue;
              const start = cmp === 0 ? originPt.offset : 0;
              segments.push({
                end: item.leaf.text.length,
                path: item.path,
                start,
                text: item.leaf.text.slice(start),
              });
            }
          } else {
            segments.push({
              end: item.leaf.text.length,
              path: item.path,
              start: 0,
              text: item.leaf.text,
            });
          }
        }
        if (segments.length === 0) continue;
        const firstSeg = segments[0];
        const lastSeg = segments.at(-1);
        if (!firstSeg || !lastSeg) continue;
        edgeLeafPath = reverse ? firstSeg.path : lastSeg.path;

        let runPoints: Point[];
        if (unit === 'line' || unit === 'block') {
          const runStart: Point = {
            offset: firstSeg.start,
            path: firstSeg.path,
          };
          const runEnd: Point = { offset: lastSeg.end, path: lastSeg.path };
          runPoints =
            comparePoints(runStart, runEnd) === 0
              ? [runStart]
              : reverse
                ? [runEnd, runStart]
                : [runStart, runEnd];
        } else {
          const text = segments.map((s) => s.text).join('');
          const logicalPositions = [reverse ? text.length : 0];
          let consumed = 0;
          for (const dist of getWordDistances(text, reverse)) {
            consumed = Math.min(text.length, consumed + dist);
            logicalPositions.push(reverse ? text.length - consumed : consumed);
          }
          runPoints = logicalPositions.map((pos) =>
            mapLogicalOffsetToPoint(segments, pos, boundary)
          );
        }

        for (const pt of runPoints) {
          if (d === 0 && comparePoints(pt, originPt) === 0) {
            d = 1;
            continue;
          }
          if (d === 0) d = 1;
          if (d > distance) break;
          best = pt;
          d += 1;
        }
        if (d > distance) break;
      }

      if (d > distance) break;
      isFirstBlock = false;
      const adj = findAdjacentLeaf(edgeLeafPath, reverse, voids, targetRoot);
      if (!adj) break;
      curLeafPath = adj.path;
    }

    return best ? attachRoot(best) : null;
  };

  const read = Object.assign(<T>(fn: (state: EditorRead) => T): T => fn(read), {
    blockAt: (index: number, root?: string) => {
      if (rt.isDestroyed()) return null;
      const c = fastChunks(root);
      return (c ? chunkedGet(c, index) : read.children(root)[index]) ?? null;
    },
    blockCount: (root?: string) =>
      rt.isDestroyed()
        ? 0
        : (fastChunks(root)?.length ?? read.children(root).length),
    children: (root?: string) =>
      withReadMw(
        'children',
        root,
        (resolvedRoot: unknown): readonly Descendant[] => {
          const targetRoot =
            typeof resolvedRoot === 'string'
              ? resolvedRoot
              : resolvedRoot === undefined
                ? scopedRoot
                : undefined;
          const v = rt.getProjectedRead();
          if (targetRoot === undefined || targetRoot === 'main') {
            return v.children;
          }
          return (
            (isSafeObjectKey(targetRoot)
              ? getOwn(v.roots, targetRoot)
              : undefined) ?? EMPTY_CHILDREN
          );
        }
      ),
    chunks: fastChunks,
    docVersion: sessionNum('docVersion'),
    fragment: (at?: Selection | Path) => {
      const target = at ?? read.selection();
      if (Array.isArray(target)) {
        if (target.length === 0) return read.children();
        const n = read.node(target);
        return n ? [cloneValue(n)] : [];
      }
      if (target && typeof target === 'object' && 'kind' in target) {
        if (target.kind === 'node') {
          const rootName =
            typeof target.root === 'string' ? target.root : undefined;
          const rootNodes = rootName ? read.root(rootName) : read.children();
          const out: Descendant[] = [];
          for (const p of target.paths) {
            const node = getNodeAt(rootNodes, p);
            if (node) out.push(cloneValue(node));
          }
          return out;
        }
        if (target.kind === 'text') {
          const rootNodes = target.root
            ? read.root(target.root)
            : read.children();
          const isCollapsed =
            pathCompare(target.anchor.path, target.focus.path) === 0 &&
            target.anchor.offset === target.focus.offset;
          if (isCollapsed) {
            const blockIdx = target.anchor.path[0] ?? 0;
            const block = rootNodes[blockIdx];
            return block ? [cloneValue(block)] : [];
          }
          return extractSlice(
            rootNodes,
            target.anchor,
            target.focus,
            getSchema()
          ).fragment.map((n) => cloneValue(n));
        }
      }
      return read.children();
    },
    getField: <T = unknown>(field: {
      readonly collab?: string;
      readonly initial: () => T;
      readonly key?: string;
      readonly persist?: {
        readonly decode?: (raw: unknown) => T;
        readonly encode?: (value: T) => unknown;
      };
    }): T => {
      if (rt.isDestroyed()) return field.initial();
      const key = typeof field.key === 'string' ? field.key : undefined;
      if (key && (field.persist !== undefined || field.collab === 'shared')) {
        const doc = rt.getProjectedRead();
        const recs = doc.records;
        if (recs && typeof recs === 'object') {
          for (const setName of ['shared-state', 'v4.registers'] as const) {
            const col = Object.hasOwn(recs, setName)
              ? recs[setName]
              : undefined;
            if (!col || typeof col !== 'object' || !Object.hasOwn(col, key)) {
              continue;
            }
            const entry = col[key];
            if (!entry || typeof entry !== 'object' || !('value' in entry)) {
              continue;
            }
            let raw = (entry as { readonly value?: unknown }).value;
            if (
              raw &&
              typeof raw === 'object' &&
              !Array.isArray(raw) &&
              'value' in raw &&
              (Object.keys(raw).length === 1 ||
                (Object.keys(raw).length === 2 && 'version' in raw))
            ) {
              raw = (raw as { readonly value?: unknown }).value;
            }
            return typeof field.persist?.decode === 'function'
              ? field.persist.decode(raw)
              : (raw as T);
          }
        }
        if (
          doc.meta &&
          typeof doc.meta === 'object' &&
          Object.hasOwn(doc.meta, key)
        ) {
          let raw = doc.meta[key];
          if (
            raw &&
            typeof raw === 'object' &&
            !Array.isArray(raw) &&
            'value' in raw &&
            (Object.keys(raw).length === 1 ||
              (Object.keys(raw).length === 2 && 'version' in raw))
          ) {
            raw = (raw as { readonly value?: unknown }).value;
          }
          return typeof field.persist?.decode === 'function'
            ? field.persist.decode(raw)
            : (raw as T);
        }
        return field.initial();
      }
      const { stateFields } = rt.getSession();
      return stateFields.has(field)
        ? (stateFields.get(field) as T)
        : field.initial();
    },
    history: readHistoryHelper,
    index: <T>(
      index: {
        readonly compute?: (ctx: any, arg?: any) => T;
        readonly equals?: (a: any, b: any) => boolean;
      },
      arg?: any
    ): T => {
      if (!index || typeof index.compute !== 'function') {
        return undefined as T;
      }
      const session = rt.getSession();
      let byIndex = indexCache.get(session);
      if (!byIndex) {
        byIndex = new Map();
        indexCache.set(session, byIndex);
      }
      let argCache = byIndex.get(index);
      if (!argCache) {
        argCache = { objects: new WeakMap(), primitives: new Map() };
        byIndex.set(index, argCache);
      }
      const isObjArg =
        arg !== null && (typeof arg === 'object' || typeof arg === 'function');
      const prevEntry = isObjArg
        ? argCache.objects.get(arg as object)
        : argCache.primitives.get(arg);
      const { readEpoch, version } = session;
      const projected = rt.isProjected();
      const projectedView = projected ? rt.getProjectedRead() : undefined;
      if (
        prevEntry &&
        prevEntry.version === version &&
        prevEntry.readEpoch === readEpoch &&
        (!projected || prevEntry.projectedView === projectedView)
      ) {
        return prevEntry.value as T;
      }
      const next = index.compute(read, arg);
      const resolved =
        prevEntry &&
        typeof index.equals === 'function' &&
        index.equals(prevEntry.value, next)
          ? (prevEntry.value as T)
          : next;
      const nextEntry: IndexCacheEntry = {
        projectedView,
        readEpoch,
        value: resolved,
        version,
      };
      if (isObjArg) {
        argCache.objects.set(arg as object, nextEntry);
      } else {
        argCache.primitives.set(arg, nextEntry);
      }
      return resolved;
    },
    key: (at: Path | Descendant | string, root?: string) => {
      if (rt.isDestroyed() || typeof at === 'string') return null;
      const target = Array.isArray(at)
        ? read.node(at as Path, root)
        : (at as Descendant);
      return target ? rt.getSession().getNodeKey(target) : null;
    },
    lastCommit: rt.getLastCommit,
    marks: () => {
      const view = rt.getProjectedRead();
      if (view.storedMarks !== null) return view.storedMarks;
      const sel = view.selection;
      if (!sel || sel.kind !== 'text') return null;
      const extractLeafMarks = (
        leaf: Descendant | null
      ): Record<string, unknown> | null => {
        if (!leaf || !isTextNode(leaf)) return null;
        let out: Record<string, unknown> | null = null;
        for (const k in leaf) {
          if (k === 'text' || !Object.hasOwn(leaf, k)) continue;
          const v = (leaf as Readonly<Record<string, unknown>>)[k];
          if (v !== undefined && v !== false) {
            (out ??= {})[k] = v;
          }
        }
        return out;
      };
      const pathCmp = pathCompare(sel.anchor.path, sel.focus.path);
      if (pathCmp === 0) {
        return extractLeafMarks(read.node(sel.anchor.path, sel.root));
      }
      const [start, end] =
        pathCmp < 0 ? [sel.anchor, sel.focus] : [sel.focus, sel.anchor];
      for (const [node, path] of collectNodes({ at: sel, root: sel.root })) {
        if (!isTextNode(node)) continue;
        const cmpS = pathCompare(path, start.path);
        const cmpE = pathCompare(path, end.path);
        if (cmpS < 0 || cmpE > 0) continue;
        if (
          cmpS === 0 &&
          node.text.length > 0 &&
          start.offset >= node.text.length
        ) {
          continue;
        }
        if (cmpE === 0 && end.offset === 0) continue;
        return extractLeafMarks(node);
      }
      return extractLeafMarks(read.node(start.path, sel.root));
    },
    meta: () => rt.getProjectedRead().meta,
    node: (at: Path, root?: string) =>
      rt.isDestroyed()
        ? null
        : fastChunks(root)
          ? getNodeAtDoc(rt.getSession().valueRef, at, undefined)
          : getNodeAt(read.children(root), at),
    nodes: readNodesHelper,
    persisted: (persistedOpts?: { readonly selection?: boolean }) => ({
      document: read.value() as DocumentValue & {
        readonly children: ReadonlyArray<
          ElementNode & { readonly children: readonly any[] }
        >;
      },
      schema: read.schema.identity(),
      ...(persistedOpts?.selection ? { selection: read.selection() } : {}),
    }),
    points: {
      after: (
        target: Path | Point | RangeLike | Descendant | NodeKey | string,
        optsOrRoot?: string | PointStepOptions
      ): Point | null => {
        const opts: PointStepOptions =
          typeof optsOrRoot === 'string'
            ? { root: optsOrRoot }
            : (optsOrRoot ?? {});
        const targetRoot =
          opts.root ??
          (isPointLike(target)
            ? target.root
            : isRangeLike(target)
              ? (target.root ??
                (() => {
                  try {
                    return SelectionApi.root(target);
                  } catch {
                    return undefined;
                  }
                })())
              : undefined);
        return stepPointFromTarget(target, 'after', opts, targetRoot);
      },
      before: (
        target: Path | Point | RangeLike | Descendant | NodeKey | string,
        optsOrRoot?: string | PointStepOptions
      ): Point | null => {
        const opts: PointStepOptions =
          typeof optsOrRoot === 'string'
            ? { root: optsOrRoot }
            : (optsOrRoot ?? {});
        const targetRoot =
          opts.root ??
          (isPointLike(target)
            ? target.root
            : isRangeLike(target)
              ? (target.root ??
                (() => {
                  try {
                    return SelectionApi.root(target);
                  } catch {
                    return undefined;
                  }
                })())
              : undefined);
        return stepPointFromTarget(target, 'before', opts, targetRoot);
      },
      end: (target?: Path | Descendant, root?: string): Point | null => {
        const targetPath =
          target === undefined
            ? []
            : Array.isArray(target)
              ? target
              : readNodesHelper.path(target, root);
        if (!targetPath) return null;
        let cur: Descendant | null;
        const p: number[] = [];
        if (targetPath.length === 0) {
          const kids = read.children(root);
          if (kids.length === 0) return null;
          p.push(kids.length - 1);
          cur = kids.at(-1) ?? null;
        } else {
          p.push(...targetPath);
          cur = read.node(targetPath, root);
        }
        while (cur && isElementNode(cur) && cur.children.length > 0) {
          const lastIdx = cur.children.length - 1;
          p.push(lastIdx);
          cur = cur.children[lastIdx] ?? null;
        }
        return cur && isTextNode(cur)
          ? { offset: cur.text.length, path: p, ...(root ? { root } : {}) }
          : null;
      },
      start: (target?: Path | Descendant, root?: string): Point | null => {
        const rawPath =
          target === undefined
            ? [0]
            : Array.isArray(target)
              ? target.length === 0
                ? [0]
                : target
              : readNodesHelper.path(target, root);
        if (!rawPath || rawPath.length === 0) return null;
        let cur = read.node(rawPath, root);
        const p = [...rawPath];
        while (cur && isElementNode(cur) && cur.children.length > 0) {
          p.push(0);
          cur = cur.children[0];
        }
        return cur && isTextNode(cur)
          ? { offset: 0, path: p, ...(root ? { root } : {}) }
          : null;
      },
    },
    ranges: {
      get: (
        anchorOrAt?: Path | Point | RangeLike | Descendant | NodeKey | string,
        focusOrRoot?:
          | Path
          | Point
          | RangeLike
          | Descendant
          | NodeKey
          | string
          | null,
        rootArg?: string
      ) => {
        let toLoc:
          | Path
          | Point
          | RangeLike
          | Descendant
          | NodeKey
          | string
          | undefined;
        let explicitRoot = rootArg;
        if (typeof focusOrRoot === 'string') {
          const docRoots = rt.getProjectedRead().roots;
          const isRootName =
            rootArg === undefined &&
            (focusOrRoot === 'main' ||
              Object.hasOwn(docRoots, focusOrRoot) ||
              !findByKeyOrRef(focusOrRoot, rootArg));
          if (isRootName) {
            explicitRoot = focusOrRoot;
          } else {
            toLoc = focusOrRoot;
          }
        } else if (focusOrRoot !== undefined && focusOrRoot !== null) {
          toLoc = focusOrRoot;
        }

        if (anchorOrAt === undefined) {
          const anchor = read.points.start([], explicitRoot);
          const focus = read.points.end([], explicitRoot);
          if (!anchor || !focus) return null;
          return {
            anchor:
              explicitRoot !== undefined
                ? { ...anchor, root: explicitRoot }
                : anchor,
            focus:
              explicitRoot !== undefined
                ? { ...focus, root: explicitRoot }
                : focus,
            ...(explicitRoot !== undefined ? { root: explicitRoot } : {}),
          };
        }

        if (isRangeLike(anchorOrAt) && toLoc === undefined) {
          const r =
            explicitRoot ??
            anchorOrAt.root ??
            (() => {
              try {
                return SelectionApi.root(anchorOrAt);
              } catch {
                return undefined;
              }
            })();
          const anchor = resolveRangeEdgePoint(anchorOrAt.anchor, 'start', r);
          const focus = resolveRangeEdgePoint(anchorOrAt.focus, 'end', r);
          if (!anchor || !focus) return null;
          return {
            anchor,
            focus,
            ...(r !== undefined ? { root: r } : {}),
          };
        }

        const resolvedRoot =
          explicitRoot ??
          (isPointLike(anchorOrAt)
            ? anchorOrAt.root
            : isRangeLike(anchorOrAt)
              ? (anchorOrAt.root ??
                (() => {
                  try {
                    return SelectionApi.root(anchorOrAt);
                  } catch {
                    return undefined;
                  }
                })())
              : undefined) ??
          (isPointLike(toLoc)
            ? toLoc.root
            : isRangeLike(toLoc)
              ? (toLoc.root ??
                (() => {
                  try {
                    return SelectionApi.root(toLoc);
                  } catch {
                    return undefined;
                  }
                })())
              : undefined);
        const anchor = resolveRangeEdgePoint(anchorOrAt, 'start', resolvedRoot);
        const focus = resolveRangeEdgePoint(
          toLoc ?? anchorOrAt,
          'end',
          resolvedRoot
        );
        if (!anchor || !focus) return null;
        return {
          anchor,
          focus,
          ...(resolvedRoot !== undefined ? { root: resolvedRoot } : {}),
        };
      },
    },
    readOnly: rt.isReadOnly,
    record: (collection: string, id: string) =>
      isSafeObjectKey(id) ? getRecord(collection, id) : undefined,
    records: Object.assign(() => rt.getProjectedRead().records, {
      entries: (collection: any) =>
        Object.entries(resolveCollection(collection) ?? {}),
      get: getRecord,
      list: (collection: any) =>
        Object.values(resolveCollection(collection) ?? {}),
    }),
    revision: getVersion,
    root: (name: string) => {
      if (!isSafeObjectKey(name)) {
        return undefined as unknown as readonly Descendant[];
      }
      if (name === 'main') return read.children('main');
      return getOwn(
        rt.getProjectedRead().roots,
        name
      ) as unknown as readonly Descendant[];
    },
    roots: () => {
      const projected = rt.getProjectedRead();
      const allRoots = projected.roots;
      const rootNames = Object.keys(allRoots);
      if (rootNames.length === 0) return [];
      const session = rt.getSession();
      const ownersByRoot = new Map<
        string,
        Array<{
          readonly key: NodeKey;
          readonly path: Path;
          readonly root: string;
          readonly slot: string;
        }>
      >();
      for (const name of rootNames) {
        ownersByRoot.set(name, []);
      }
      const collectOwners = (
        nodes: readonly Descendant[],
        ownerRoot: string,
        prefix: Path
      ): void => {
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          if (!isElementNode(n)) continue;
          const p = [...prefix, i];
          const rec = n as Readonly<Record<string, unknown>>;
          for (const field of ['childRoots', 'contentRoots'] as const) {
            const map = rec[field];
            if (!map || typeof map !== 'object') continue;
            for (const [slot, target] of Object.entries(
              map as Record<string, unknown>
            )) {
              if (typeof target !== 'string') continue;
              const list = ownersByRoot.get(target);
              if (!list) continue;
              if (
                !list.some(
                  (o) =>
                    o.root === ownerRoot &&
                    o.slot === slot &&
                    pathCompare(o.path, p) === 0
                )
              ) {
                list.push({
                  key: session.getNodeKey(n),
                  path: p,
                  root: ownerRoot,
                  slot,
                });
              }
            }
          }
          if (n.children.length > 0) {
            collectOwners(n.children, ownerRoot, p);
          }
        }
      };
      collectOwners(projected.children, 'main', []);
      for (const name of rootNames) {
        if (!Object.hasOwn(allRoots, name)) continue;
        const nodes = allRoots[name];
        if (Array.isArray(nodes)) {
          collectOwners(nodes, name, []);
        }
      }
      return rootNames.map((root) => ({
        owners: ownersByRoot.get(root) ?? [],
        root,
      }));
    },
    selection: readSelectionHelper,
    selectionVersion: sessionNum('selectionVersion'),
    slice: {
      fitContent: (
        input: unknown,
        options?: {
          readonly parent?: ElementNode | string;
          readonly parentType?: string;
        }
      ): readonly Descendant[] => {
        const schema = getSchema();
        const rawNodes: readonly Descendant[] = Array.isArray(input)
          ? (input as readonly Descendant[])
          : input &&
              typeof input === 'object' &&
              Array.isArray((input as { readonly content?: unknown }).content)
            ? (input as { readonly content: readonly Descendant[] }).content
            : [];
        const parentType =
          options?.parentType ??
          (typeof options?.parent === 'string'
            ? options.parent
            : options?.parent && typeof options.parent === 'object'
              ? options.parent.type
              : 'root');
        const fitNodesForParent = (
          nodes: readonly Descendant[],
          targetParentType: string
        ): Descendant[] => {
          const out: Descendant[] = [];
          const pendingInline: Descendant[] = [];
          const flushInline = () => {
            if (pendingInline.length === 0) return;
            const wrapper = schema.createDefaultChild(targetParentType);
            if (isElementNode(wrapper)) {
              out.push({
                ...cloneValue(wrapper),
                children: [...pendingInline],
              });
            } else {
              out.push(...pendingInline);
            }
            pendingInline.length = 0;
          };
          const allowsText = schema.allowsElementType(targetParentType, 'text');
          const expectsBlock =
            !allowsText && schema.isBlockContent(targetParentType);
          for (const node of nodes) {
            if (isTextNode(node)) {
              const cloned = cloneValue(node);
              if (allowsText) {
                out.push(cloned);
              } else if (expectsBlock) {
                pendingInline.push(cloned);
              }
              continue;
            }
            if (isElementNode(node)) {
              if (schema.isInline(node.type)) {
                const cloned: ElementNode = {
                  ...cloneValue(node),
                  children: fitNodesForParent(node.children, node.type),
                };
                if (schema.allowsElementType(targetParentType, node.type)) {
                  out.push(cloned);
                } else if (expectsBlock) {
                  pendingInline.push(cloned);
                }
                continue;
              }
              flushInline();
              if (schema.allowsElementType(targetParentType, node.type)) {
                out.push({
                  ...cloneValue(node),
                  children: schema.isVoid(node.type)
                    ? cloneValue(node.children)
                    : fitNodesForParent(node.children, node.type),
                });
              } else {
                const unwrapped = fitNodesForParent(
                  node.children,
                  targetParentType
                );
                out.push(...unwrapped);
              }
            }
          }
          flushInline();
          return out;
        };
        return fitNodesForParent(rawNodes, parentType);
      },
    },
    text: {
      string: (at?: Path | Selection, root?: string) =>
        withReadMw('text.string', { at, root }, (r: unknown) =>
          r && typeof r === 'object' && !Array.isArray(r)
            ? readNodesHelper.string(
                (r as { at?: Path | Selection; root?: string }).at,
                (r as { at?: Path | Selection; root?: string }).root
              )
            : readNodesHelper.string(at, root)
        ),
    },
    transfer: {
      check: (
        input?: unknown,
        options?: { readonly intent?: 'copy' | 'move' }
      ) =>
        rt.isWriteBlocked()
          ? { admitted: false, reason: 'read-only-target' }
          : withReadMw('transfer.check', input, (resolved) => {
              if (resolved === undefined || resolved === null) {
                return { admitted: true };
              }
              const plan = evaluateTransferPlan(
                rt,
                read,
                resolved,
                options?.intent ?? 'move'
              );
              return plan.admitted
                ? { admitted: true, to: plan.targetEdge }
                : { admitted: false, reason: plan.reason };
            }),
      nodes: (opts?: Record<string, unknown>) =>
        withReadMw('transfer.nodes', opts, (): readonly NodeKey[] => {
          if (rt.isDestroyed()) return [];
          const sel = getSel();
          const selRoot =
            sel && 'root' in sel && typeof sel.root === 'string'
              ? sel.root
              : undefined;
          const explicitRoot =
            typeof opts?.root === 'string' ? opts.root : undefined;
          const nodeArg = opts?.node;

          let targetRoot: string | undefined =
            explicitRoot ??
            (nodeArg === undefined ? (selRoot ?? scopedRoot) : scopedRoot);
          let resolvedNodePath: Path | null = null;

          if (nodeArg !== undefined) {
            if (Array.isArray(nodeArg)) {
              resolvedNodePath = nodeArg as Path;
            } else {
              const direct = findByKeyOrRef(nodeArg, targetRoot);
              if (direct) {
                resolvedNodePath = direct[1];
                if (targetRoot === undefined) {
                  const mainNode = read.node(direct[1]);
                  if (mainNode !== direct[0]) {
                    const allRoots = rt.getProjectedRead().roots;
                    for (const rootName of Object.keys(allRoots)) {
                      if (!Object.hasOwn(allRoots, rootName)) continue;
                      if (read.node(direct[1], rootName) === direct[0]) {
                        targetRoot = rootName;
                        break;
                      }
                    }
                  }
                }
              }
            }
            if (!resolvedNodePath) return [];
          }

          const sameRootAsSel = (selRoot ?? 'main') === (targetRoot ?? 'main');
          const selectedPaths =
            sel?.kind === 'node' && sameRootAsSel
              ? readSelectionHelper
                  .nodes(targetRoot ? { root: targetRoot } : undefined)
                  .map(([, p]) => p)
              : [];

          let rawPaths: Path[];
          if (resolvedNodePath) {
            rawPaths = selectedPaths.some(
              (candidate) => pathCompare(candidate, resolvedNodePath) === 0
            )
              ? selectedPaths
              : [resolvedNodePath];
          } else if (selectedPaths.length > 0) {
            rawPaths = selectedPaths;
          } else if (sel?.kind === 'text') {
            rawPaths = readNodesHelper
              .blocks({
                at: sel,
                mode: 'lowest',
                ...(targetRoot ? { root: targetRoot } : {}),
              })
              .map(([, blockPath]) => blockPath);
          } else if (sel?.kind === 'grid') {
            rawPaths = [sel.tablePath];
          } else {
            rawPaths = [];
          }

          if (rawPaths.length === 0) return [];

          const sorted = [...rawPaths].sort(pathCompare);
          const kept: Path[] = [];
          for (const p of sorted) {
            const prev = kept.at(-1);
            if (prev && pathStartsWith(p, prev)) continue;
            kept.push(p);
          }

          const keys: NodeKey[] = [];
          for (const p of kept) {
            const node = read.node(p, targetRoot);
            if (!node || !isElementNode(node)) continue;
            const key = read.key(node, targetRoot);
            if (key !== null) keys.push(key);
          }
          return keys;
        }),
    },
    unique: {
      holder: (
        property: string,
        value: unknown,
        opts?: { readonly root?: string }
      ) => {
        countWork('unique.holderQuery');
        if (rt.isDestroyed() || value === undefined) return null;
        const session = rt.getSession();
        const lookupInRoot = (
          rootName: string | undefined
        ): Readonly<{
          key: NodeKey;
          path: Path;
          root: string;
        }> | null => {
          const index = getRootNodeLookupIndex(rootName ?? 'main', session);
          const propMap = ensurePropMap(index, property);
          let match = propMap.get(value);
          if (!match && value !== null && typeof value === 'object') {
            for (const [candidate, entry] of propMap) {
              if (sameValue(candidate, value)) {
                match = entry;
                break;
              }
            }
          }
          if (!match) return null;
          return Object.freeze({
            key: session.getNodeKey(match[0]),
            path: match[1],
            root: rootName ?? 'main',
          });
        };
        const explicitRoot = opts?.root;
        if (explicitRoot !== undefined) {
          return lookupInRoot(
            explicitRoot === 'main' ? undefined : explicitRoot
          );
        }
        const inMain = lookupInRoot(undefined);
        if (inMain) return inMain;
        const allRoots = rt.getProjectedRead().roots;
        for (const rootName of Object.keys(allRoots)) {
          if (!Object.hasOwn(allRoots, rootName)) continue;
          const found = lookupInRoot(rootName);
          if (found) return found;
        }
        return null;
      },
    },
    value: () =>
      withReadMw('value', undefined, () => {
        if (rt.isDestroyed()) {
          return DESTROYED_DOC_VALUE as DocumentValue & {
            readonly children: readonly ElementNode[];
          };
        }
        const doc = rt.getDocValue();
        return (
          rt.hasReadMiddleware('children')
            ? { ...doc, children: read.children() }
            : doc
        ) as DocumentValue & { readonly children: readonly ElementNode[] };
      }),
    version: getVersion,
  }) as unknown as EditorRead;

  Object.defineProperties(read, {
    schema: { configurable: true, enumerable: true, get: getSchema },
    view: {
      configurable: true,
      enumerable: true,
      get: (): EditorReadView => ({
        ...rt.getProjectedRead(),
        ...(scopedRoot ? { children: read.children() } : {}),
        isFocused: rt.isFocused,
        isReadOnly: rt.isReadOnly,
        isViewing: rt.isViewing,
        root: rt.rootName,
      }),
    },
  });

  return new Proxy(read as unknown as Record<PropertyKey, unknown>, {
    get(target, prop, receiver) {
      if (prop in target) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === 'string' && prop !== 'then' && prop !== 'toJSON') {
        const ed = rt.getEditor();
        const entry = ed?.kit?.pluginsByKey?.get(prop);
        if (entry?.handle) {
          const inst = ed.plugin(entry.handle);
          return inst?.installed ? (inst.read ?? inst.api) : undefined;
        }
      }
      return undefined;
    },
  }) as unknown as EditorRead;
}

interface TransferMovePlan {
  readonly admitted: true;
  readonly fromRoot: string | undefined;
  readonly moves: ReadonlyArray<{
    readonly from: Path;
    readonly to: Path;
  }>;
  readonly sideDrop?: {
    readonly side: 'end' | 'start';
    readonly targetEntry: readonly [ElementNode, Path];
  };
  readonly sourceEntries: ReadonlyArray<readonly [ElementNode, Path]>;
  readonly targetEdge?: {
    readonly edge: 'after' | 'before' | 'inside';
    readonly key: NodeKey | null;
    readonly path: Path;
  };
  readonly targetRoot: string | undefined;
}

export type TransferPlanResult =
  | TransferMovePlan
  | { readonly admitted: false; readonly reason: string };

const normalizeTransferRoot = (root: unknown): string | undefined =>
  typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;

const collectTransferVetoes = (
  editor: ReturnType<EditorSurfaceRuntime['getEditor']>
): ReadonlyArray<(input: Record<string, unknown>, ed: unknown) => unknown> => {
  const out: Array<(input: Record<string, unknown>, ed: unknown) => unknown> =
    [];
  for (const entry of editor.kit.pluginsOrdered) {
    const contribs = entry.handle.spec.contributions;
    if (!Array.isArray(contribs)) continue;
    for (const item of contribs) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as {
        readonly point?: { readonly id?: unknown };
        readonly value?: unknown;
      };
      if (
        rec.point?.id === 'transfer.veto' &&
        typeof rec.value === 'function'
      ) {
        out.push(
          rec.value as (input: Record<string, unknown>, ed: unknown) => unknown
        );
      }
    }
  }
  return out;
};

const isSetStructuredContentRoot = (
  rt: EditorSurfaceRuntime,
  rootName: string | undefined
): boolean => {
  if (!rootName) return false;
  const setSlotsByType = new Map<string, Set<string>>();
  for (const entry of rt.getEditor().kit.pluginsOrdered) {
    const nodeSpec = entry.handle.spec.node as
      | {
          readonly contentRoots?: Readonly<
            Record<string, { readonly structure?: { readonly kind?: string } }>
          >;
          readonly type?: string;
        }
      | undefined;
    if (!nodeSpec?.contentRoots) continue;
    const nodeType =
      typeof nodeSpec.type === 'string' ? nodeSpec.type : entry.key;
    for (const [slot, cfg] of Object.entries(nodeSpec.contentRoots)) {
      if (cfg?.structure?.kind !== 'set') continue;
      let slots = setSlotsByType.get(nodeType);
      if (!slots) {
        slots = new Set();
        setSlotsByType.set(nodeType, slots);
      }
      slots.add(slot);
    }
  }
  if (setSlotsByType.size === 0) return false;

  const matchesTree = (nodes: readonly Descendant[]): boolean => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const slots = setSlotsByType.get(node.type);
      if (slots && node.childRoots && typeof node.childRoots === 'object') {
        for (const slot of slots) {
          if (node.childRoots[slot] === rootName) return true;
        }
      }
      if (node.children.length > 0 && matchesTree(node.children)) return true;
    }
    return false;
  };

  const view = rt.getProjectedRead();
  if (matchesTree(view.children)) return true;
  for (const [name, list] of Object.entries(view.roots)) {
    if (name !== rootName && matchesTree(list)) return true;
  }
  return false;
};

export function evaluateTransferPlan(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  rawInput: unknown,
  defaultIntent: 'copy' | 'move' = 'move'
): TransferPlanResult {
  if (rt.isDestroyed()) return { admitted: false, reason: 'destroyed' };
  if (rt.isWriteBlocked()) {
    return { admitted: false, reason: 'read-only-target' };
  }
  const input =
    rawInput && typeof rawInput === 'object'
      ? (rawInput as Record<string, unknown>)
      : {};
  const intent: 'copy' | 'move' =
    input.intent === 'copy' ? 'copy' : defaultIntent;
  const sel = read.selection();
  const selRoot =
    sel && 'root' in sel ? normalizeTransferRoot(sel.root) : undefined;
  const explicitRoot = normalizeTransferRoot(input.root);
  const scoped = normalizeTransferRoot(rt.scopedRoot);
  let targetRoot = explicitRoot ?? selRoot ?? scoped;

  const findEntryByKey = (
    key: unknown,
    preferredRoot: string | undefined
  ): readonly [ElementNode, Path, string | undefined] | null => {
    if (key === null || key === undefined) return null;
    const direct = read.nodes.get(key as NodeKey, preferredRoot);
    if (direct && isElementNode(direct[0])) {
      return [direct[0], direct[1], preferredRoot];
    }
    if (preferredRoot !== undefined) return null;
    const view = rt.getProjectedRead();
    for (const rootName of Object.keys(view.roots)) {
      if (!Object.hasOwn(view.roots, rootName)) continue;
      const found = read.nodes.get(key as NodeKey, rootName);
      if (found && isElementNode(found[0])) {
        return [found[0], found[1], rootName];
      }
    }
    return null;
  };

  const rawEntries: Array<readonly [ElementNode, Path]> = [];
  if (Array.isArray(input.nodes)) {
    if (input.nodes.length === 0) {
      return { admitted: false, reason: 'source-missing' };
    }
    for (const key of input.nodes) {
      const found = findEntryByKey(key, targetRoot);
      if (!found) return { admitted: false, reason: 'source-missing' };
      if (targetRoot === undefined && found[2] !== undefined) {
        targetRoot = found[2];
      }
      rawEntries.push([found[0], found[1]]);
    }
  } else {
    const keys = read.transfer.nodes(
      targetRoot !== undefined ? { root: targetRoot } : undefined
    );
    for (const key of keys) {
      const found = read.nodes.get(key, targetRoot);
      if (found && isElementNode(found[0])) {
        rawEntries.push([found[0], found[1]]);
      }
    }
  }

  if (rawEntries.length === 0) {
    return { admitted: false, reason: 'source-missing' };
  }

  rawEntries.sort((a, b) => pathCompare(a[1], b[1]));
  const sourceEntries: Array<readonly [ElementNode, Path]> = [];
  for (const entry of rawEntries) {
    const prev = sourceEntries.at(-1);
    if (prev && pathStartsWith(entry[1], prev[1])) continue;
    sourceEntries.push(entry);
  }

  const editor = rt.getEditor();
  const vetoes = collectTransferVetoes(editor);
  const sourceNodes = sourceEntries.map(([node]) => node);
  const parentKeys = sourceEntries.map(([, path]) =>
    path.length > 1 ? read.key(path.slice(0, -1), targetRoot) : null
  );
  const runVetoes = (
    edge: 'after' | 'before' | 'inside',
    target: readonly [ElementNode, Path]
  ): boolean => {
    if (vetoes.length === 0) return false;
    const vetoInput = {
      edge,
      from: editor,
      intent,
      payload: {
        kind: 'nodes',
        nodes: sourceNodes,
        parentKeys,
      },
      relation: 'document',
      target,
    };
    for (const veto of vetoes) {
      if (veto(vetoInput, editor)) return true;
    }
    return false;
  };

  const { to } = input;
  if (to === undefined) {
    if (runVetoes('after', sourceEntries[0])) {
      return { admitted: false, reason: 'policy' };
    }
    return {
      admitted: true,
      fromRoot: targetRoot,
      moves: [],
      sourceEntries,
      targetRoot,
    };
  }

  if (to === 'next' || to === 'previous') {
    const parentPath = sourceEntries[0][1].slice(0, -1);
    if (
      sourceEntries.some(
        ([, path]) =>
          path.length !== parentPath.length + 1 ||
          pathCompare(path.slice(0, -1), parentPath) !== 0
      )
    ) {
      return { admitted: false, reason: 'policy' };
    }
    const indices = sourceEntries.map(([, path]) => path.at(-1) ?? 0);
    const firstIdx = indices[0];
    const lastIdx = indices.at(-1) ?? firstIdx;
    if (lastIdx - firstIdx + 1 !== indices.length) {
      return { admitted: false, reason: 'policy' };
    }
    if (
      intent === 'move' &&
      parentPath.length === 0 &&
      isSetStructuredContentRoot(rt, targetRoot)
    ) {
      return { admitted: false, reason: 'policy' };
    }
    const parentNode =
      parentPath.length === 0 ? null : read.node(parentPath, targetRoot);
    const siblings: readonly Descendant[] =
      parentPath.length === 0
        ? read.children(targetRoot)
        : parentNode && isElementNode(parentNode)
          ? parentNode.children
          : EMPTY_CHILDREN;
    const edge: 'after' | 'before' = to === 'previous' ? 'before' : 'after';
    if (to === 'previous' ? firstIdx <= 0 : lastIdx >= siblings.length - 1) {
      if (runVetoes(edge, sourceEntries[0])) {
        return { admitted: false, reason: 'policy' };
      }
      return { admitted: false, reason: 'no-op' };
    }
    const targetIdx = to === 'previous' ? firstIdx - 1 : lastIdx + 1;
    const targetSibling = siblings[targetIdx];
    if (!targetSibling || !isElementNode(targetSibling)) {
      return { admitted: false, reason: 'target-missing' };
    }
    const targetPath = [...parentPath, targetIdx];
    if (runVetoes(edge, [targetSibling, targetPath])) {
      return { admitted: false, reason: 'policy' };
    }
    const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
    if (to === 'previous') {
      for (let k = 0; k < indices.length; k += 1) {
        moves.push({
          from: [...parentPath, firstIdx + k],
          to: [...parentPath, firstIdx - 1 + k],
        });
      }
    } else {
      for (let k = indices.length - 1; k >= 0; k -= 1) {
        moves.push({
          from: [...parentPath, firstIdx + k],
          to: [...parentPath, firstIdx + k + 1],
        });
      }
    }
    return {
      admitted: true,
      fromRoot: targetRoot,
      moves,
      sourceEntries,
      targetEdge: {
        edge,
        key: read.key(targetSibling, targetRoot),
        path: targetPath,
      },
      targetRoot,
    };
  }

  if (typeof to === 'object' && to !== null) {
    const toRec = to as {
      readonly edge?: 'after' | 'before' | 'inside';
      readonly key?: NodeKey;
      readonly path?: Path;
      readonly side?: 'end' | 'start';
    };
    let targetEntry: readonly [ElementNode, Path] | null = null;
    if (Array.isArray(toRec.path)) {
      const n = read.node(toRec.path, targetRoot);
      if (n && isElementNode(n)) targetEntry = [n, toRec.path];
    } else if (toRec.key !== undefined) {
      const found = findEntryByKey(toRec.key, targetRoot);
      if (found) targetEntry = [found[0], found[1]];
    }
    if (!targetEntry) return { admitted: false, reason: 'target-missing' };
    const [targetNode, targetPath] = targetEntry;
    if (
      sourceEntries.some(
        ([, p]) =>
          pathCompare(p, targetPath) === 0 || pathStartsWith(targetPath, p)
      )
    ) {
      return { admitted: false, reason: 'inside-source' };
    }
    if (toRec.side === 'start' || toRec.side === 'end') {
      const hasColumnPlugin =
        editor.kit.pluginsByKey.has('columnGroup') ||
        editor.kit.pluginsByKey.has('column') ||
        (Boolean(editor.kit.schema.element('columnGroup')) &&
          Boolean(editor.kit.schema.element('column')));
      if (!hasColumnPlugin) {
        return { admitted: false, reason: 'policy' };
      }
      const nonColumnWrappable = new Set([
        'column',
        'columnGroup',
        'detailsSummary',
        'summary',
        'tableCell',
        'tableHeaderCell',
        'tableRow',
        'table_cell',
        'table_row',
        'td',
        'th',
        'tr',
      ]);
      if (
        targetPath.length === 0 ||
        nonColumnWrappable.has(targetNode.type) ||
        sourceEntries.some(
          ([n, p]) =>
            nonColumnWrappable.has(n.type) || pathStartsWith(p, targetPath)
        )
      ) {
        return { admitted: false, reason: 'policy' };
      }
      const destParent = targetPath.slice(0, -1);
      if (
        intent === 'move' &&
        destParent.length === 0 &&
        isSetStructuredContentRoot(rt, targetRoot)
      ) {
        return { admitted: false, reason: 'policy' };
      }
      for (let len = 1; len < targetPath.length; len += 1) {
        const ancestor = read.node(targetPath.slice(0, len), targetRoot);
        if (
          ancestor &&
          isElementNode(ancestor) &&
          (ancestor.type === 'column' ||
            ancestor.type === 'columnGroup' ||
            ancestor.type === 'table' ||
            ancestor.type === 'tableRow' ||
            ancestor.type === 'tableCell' ||
            ancestor.type === 'tableHeaderCell' ||
            ancestor.type === 'tr' ||
            ancestor.type === 'td' ||
            ancestor.type === 'th')
        ) {
          return { admitted: false, reason: 'policy' };
        }
      }
      const sideEdge: 'after' | 'before' =
        toRec.side === 'start' ? 'before' : 'after';
      if (runVetoes(sideEdge, targetEntry)) {
        return { admitted: false, reason: 'policy' };
      }
      return {
        admitted: true,
        fromRoot: targetRoot,
        moves: [],
        sideDrop: {
          side: toRec.side,
          targetEntry,
        },
        sourceEntries,
        targetEdge: {
          edge: sideEdge,
          key: read.key(targetNode, targetRoot),
          path: targetPath,
        },
        targetRoot,
      };
    }
    const edge: 'after' | 'before' | 'inside' =
      toRec.edge === 'before' || toRec.edge === 'inside' ? toRec.edge : 'after';
    const destParent = edge === 'inside' ? targetPath : targetPath.slice(0, -1);
    if (
      intent === 'move' &&
      destParent.length === 0 &&
      isSetStructuredContentRoot(rt, targetRoot)
    ) {
      return { admitted: false, reason: 'policy' };
    }
    if (runVetoes(edge, targetEntry)) {
      return { admitted: false, reason: 'policy' };
    }
    const insertIdx =
      edge === 'inside'
        ? targetNode.children.length
        : (targetPath.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);
    const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
    const currentPaths = sourceEntries.map(([, p]) => p.slice());
    let nextInsert = insertIdx;
    for (let i = 0; i < currentPaths.length; i += 1) {
      const from = currentPaths[i];
      const sameParent =
        from.length === destParent.length + 1 &&
        pathCompare(from.slice(0, -1), destParent) === 0;
      const fromIdx = from.at(-1) ?? 0;
      let toIdx = nextInsert;
      if (sameParent && fromIdx < toIdx) {
        toIdx -= 1;
      } else {
        nextInsert += 1;
      }
      const destPath = [...destParent, toIdx];
      if (pathCompare(from, destPath) !== 0) {
        moves.push({ from, to: destPath });
      }
      for (let j = i + 1; j < currentPaths.length; j += 1) {
        const other = currentPaths[j];
        if (
          other.length === from.length &&
          pathCompare(other.slice(0, -1), from.slice(0, -1)) === 0
        ) {
          const oIdx = other.at(-1) ?? 0;
          if (sameParent) {
            if (fromIdx < oIdx && oIdx <= toIdx) {
              currentPaths[j] = [...destParent, oIdx - 1];
            } else if (toIdx <= oIdx && oIdx < fromIdx) {
              currentPaths[j] = [...destParent, oIdx + 1];
            }
          } else if (oIdx > fromIdx) {
            currentPaths[j] = [...from.slice(0, -1), oIdx - 1];
          }
        }
      }
    }
    if (moves.length === 0) return { admitted: false, reason: 'no-op' };
    return {
      admitted: true,
      fromRoot: targetRoot,
      moves,
      sourceEntries,
      targetEdge: {
        edge,
        key: read.key(targetNode, targetRoot),
        path: targetPath,
      },
      targetRoot,
    };
  }

  return { admitted: false, reason: 'target-missing' };
}
