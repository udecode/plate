import {
  getElementAt,
  getNodeAt,
  getOwn,
  getProjectedCoalescedLeaves,
  getProjectedMaskLayers,
  getProjectedNodeOrigin,
  isSafeObjectKey,
  pathCompare,
  pathEquals,
  pathStartsWith,
  type ProjectedMaskSegment,
} from './clone';
import {
  EDITOR_INTERNALS,
  EMPTY_CHILDREN,
  EMPTY_ROOTS,
  EMPTY_STEPS,
  getDocRootNodes,
  unwrapProjectionOrigin,
  viewToDocumentValue,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { isFunction, isObj, isString } from './plugin-utils';
import {
  attachTxScope,
  mintRawPath,
  mintRawPoint,
  type RawOpts,
  type RawPath,
  type RawPoint,
  type TxScopeResolver,
} from './scope-coords';
import { VIEW_LENS_ERROR_FACTORIES } from './scope-root';
import {
  findMatchingBlockIndex,
  type KeySession,
  matchesOriginOrKey,
  walkList,
} from './scope-selection';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import { normalizeRoot } from './step-validate';
import type { Range } from './tree';
import { bindTxRun, buildTxReadState } from './tx';
import { isPointLike, isRangeLike } from './tx-delete';
import { getTxDraft, TX_DRAFT } from './tx-internal';
import type { RecordCollectionRef, Transaction } from './tx-types';
import { optRoot, readRecordSafe, resolveCollectionKey } from './tx-utils';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type ReadView,
  type Selection,
  type Step,
  type TextNode,
} from './types';

type OptRec = Record<string, unknown>;
type NodeTarget = Path | Descendant | NodeKey | string | number;

const isRec = (v: unknown): v is OptRec => isObj(v) && !Array.isArray(v);
const docChildren = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  root?: string
): readonly Descendant[] => getDocRootNodes(doc, normalizeRoot(root));
const getRootOpt = (v: unknown): string | undefined =>
  explicitRootOf(v) ?? trySelectionRoot(v as Selection | Range | undefined);

type RawToProjIndex = {
  readonly byKey: Map<NodeKey, readonly [Descendant, Path]>;
  readonly byNode: WeakMap<object, readonly [Descendant, Path]>;
  readonly byPath: Map<string, readonly [Descendant, Path]>;
};

export function wrapProjectedTransaction(
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<OptRec> | null,
  projectView: (
    raw: DocumentValue,
    sel: Selection | null,
    storedMarks: Readonly<OptRec> | null
  ) => ReadView,
  session: KeySession,
  txEditor?: Editor
): Transaction {
  const rawViewRoot = txEditor
    ? EDITOR_INTERNALS.get(txEditor)?.getViewFlags().root
    : undefined;
  const defaultRoot =
    isString(rawViewRoot) && rawViewRoot && rawViewRoot !== 'main'
      ? rawViewRoot
      : undefined;
  const effViewRoot = (root?: string): string => root ?? defaultRoot ?? 'main';
  const resolveRoot = (root?: string): string | undefined => {
    const r = effViewRoot(root);
    return r === 'main' ? undefined : r;
  };

  let cachedRaw: DocumentValue | null = null;
  let cachedSel: Selection | null | undefined;
  let cachedMarks: Readonly<OptRec> | null | undefined;
  let cachedView: ReadView | null = null;
  let cachedDoc: DocumentValue | null = null;
  let cachedRawToProj: Map<string, RawToProjIndex> | null = null;

  const getProjView = (): ReadView => {
    const raw = getRawValue();
    const sel = getRawSel();
    const marks = getRawStoredMarks();
    if (
      raw === cachedRaw &&
      sel === cachedSel &&
      marks === cachedMarks &&
      cachedView
    ) {
      return cachedView;
    }
    cachedRaw = raw;
    cachedSel = sel;
    cachedMarks = marks;
    cachedView = projectView(raw, sel, marks);
    cachedDoc = null;
    cachedRawToProj = null;
    return cachedView;
  };
  const getProjDoc = (): DocumentValue => {
    const view = getProjView();
    return (cachedDoc ??= viewToDocumentValue(view));
  };
  const getProjChildren = (r?: string) =>
    docChildren(getProjDoc(), resolveRoot(r));
  const getRawChildren = (r?: string) =>
    docChildren(getRawValue(), resolveRoot(r));

  const scopes = txEditor
    ? EDITOR_INTERNALS.get(txEditor)?.getViewScopeChain?.()
    : undefined;
  const hasLens = Boolean(scopes?.some((s) => Boolean(s.lens)));
  const blockParent = scopes?.find((s) => s.lens?.blockParent)?.lens
    ?.blockParent;
  const createLensError = txEditor
    ? VIEW_LENS_ERROR_FACTORIES.get(txEditor)
    : undefined;
  const lensErr = (msg: string, code?: string) =>
    createLensError
      ? createLensError(msg, code)
      : Object.assign(new Error(msg), code ? { code } : undefined);
  const failOutOfView = (): never => {
    throw lensErr(
      'Target is outside the projected view.',
      blockParent ? 'lens-outside-subtree' : 'lens-hidden-node'
    );
  };
  const failDeniedRoot = (): never => {
    throw lensErr('Target root is denied by this lens.', 'lens-root-denied');
  };
  const parentPath = (root?: string): Path => {
    const effRoot = resolveRoot(root);
    if (!blockParent || effRoot) return [];
    const index = blockParent(getRawChildren());
    if (index < 0) failOutOfView();
    return [index];
  };
  const hasInsertProjection = Boolean(
    blockParent || scopes?.some((s) => s.lens?.prepareInsert)
  );
  const prepareBlock = (node: Descendant) => {
    let next = node;
    for (const { lens } of scopes ?? []) {
      if (lens?.prepareInsert) next = lens.prepareInsert(next);
    }
    return next;
  };

  const isRootDenied = (root?: string): boolean => {
    const effRoot = resolveRoot(root);
    if (effRoot === undefined) return false;
    const projDoc = getProjDoc();
    if (projDoc.roots && Object.hasOwn(projDoc.roots, effRoot)) return false;
    const rawRoots = getRawValue().roots;
    return Boolean(hasLens || (rawRoots && Object.hasOwn(rawRoots, effRoot)));
  };

  const kidsAt = (list: readonly Descendant[], p: Path) =>
    p.length ? getElementAt(list, p)?.children : list;

  const tryMapPathToRaw = (path: Path, root?: string): RawPath | null => {
    if (!path.length) return mintRawPath(path);
    if (isRootDenied(root)) return null;
    const rawRoot = getRawChildren(root);
    let rawList: readonly Descendant[] = rawRoot;
    const mapped: number[] = [];
    if (blockParent && !resolveRoot(root)) {
      const pIdx = blockParent(rawRoot);
      const host = pIdx >= 0 ? rawRoot[pIdx] : undefined;
      if (!host || !isElementNode(host)) return null;
      mapped.push(pIdx);
      rawList = host.children;
    }
    let projList: readonly Descendant[] = getProjChildren(root);
    for (let d = 0; d < path.length; d += 1) {
      const seg = path[d];
      const projNode =
        Number.isInteger(seg) && seg >= 0 ? projList[seg] : undefined;
      let rawIdx = projNode
        ? findMatchingBlockIndex(projNode, rawList, session)
        : -1;
      if (rawIdx < 0 && projNode && isTextNode(projNode)) {
        const c0 = getProjectedCoalescedLeaves(projNode)?.[0];
        if (c0) rawIdx = findMatchingBlockIndex(c0, rawList, session);
      }
      if (rawIdx < 0) {
        return !hasLens && d > 0
          ? mintRawPath([...mapped, ...path.slice(d)])
          : null;
      }
      mapped.push(rawIdx);
      if (d + 1 < path.length) {
        const rawNode = rawList[rawIdx];
        if (!isElementNode(projNode) || !isElementNode(rawNode)) {
          return !hasLens && d > 0
            ? mintRawPath([...mapped, ...path.slice(d + 1)])
            : null;
        }
        projList = projNode.children;
        rawList = rawNode.children;
      }
    }
    return mintRawPath(mapped);
  };

  const mapPathToRaw = (path: Path, root?: string): RawPath =>
    isRootDenied(root)
      ? failDeniedRoot()
      : (tryMapPathToRaw(path, root) ?? failOutOfView());

  const mapInsertIdxInLists = (
    index: number,
    projKids: readonly Descendant[],
    rawKids: readonly Descendant[]
  ): number => {
    if (!Number.isInteger(index) || index < 0 || index > projKids.length) {
      failOutOfView();
    }
    if (index > 0) {
      const prevNode = projKids[index - 1];
      const target =
        (isTextNode(prevNode)
          ? getProjectedCoalescedLeaves(prevNode)?.at(-1)
          : undefined) ?? prevNode;
      const prev = findMatchingBlockIndex(target, rawKids, session);
      return prev !== -1 ? prev + 1 : failOutOfView();
    }
    if (projKids.length > 0) {
      const ri = findMatchingBlockIndex(projKids[0], rawKids, session);
      return ri !== -1 ? ri : failOutOfView();
    }
    return rawKids.length;
  };

  const mapInsertPathToRaw = (path: Path, root?: string): RawPath => {
    if (!path.length) return mintRawPath(path);
    if (isRootDenied(root)) failDeniedRoot();
    const viewParent = path.slice(0, -1);
    const rawParent = viewParent.length
      ? mapPathToRaw(viewParent, root)
      : parentPath(root);
    const projKids = kidsAt(getProjChildren(root), viewParent);
    const rawKids = kidsAt(getRawChildren(root), rawParent);
    if (!projKids || !rawKids) return failOutOfView();
    return mintRawPath([
      ...rawParent,
      mapInsertIdxInLists(path.at(-1) ?? 0, projKids, rawKids),
    ]);
  };

  const mapMovePathsToRaw = (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string,
    postRemoval = false
  ): readonly [RawPath, RawPath] => {
    const fr = effViewRoot(fromRoot);
    const tr = effViewRoot(toRoot);
    const rawFrom = mapPathToRaw(from, fr);
    if (isRootDenied(tr)) failDeniedRoot();
    if (fr === tr && from.length > 0) {
      const fromParent = from.slice(0, -1);
      const fromIdx = from.at(-1) ?? 0;
      const toParent = to.slice(0, -1);
      if (from.length === to.length && pathEquals(fromParent, toParent)) {
        const viewToIdx = to.at(-1) ?? 0;
        const projSiblings =
          kidsAt(getProjChildren(fr), fromParent) ?? EMPTY_CHILDREN;
        if (
          !Number.isInteger(viewToIdx) ||
          viewToIdx < 0 ||
          viewToIdx >= projSiblings.length
        ) {
          failOutOfView();
        }
        if (fromIdx === viewToIdx) return [rawFrom, rawFrom];
        const rawFromParent = rawFrom.slice(0, -1);
        const rawFromIdx = rawFrom.at(-1) ?? 0;
        const rawSiblings =
          kidsAt(getRawChildren(fr), rawFromParent) ?? EMPTY_CHILDREN;
        const rem = projSiblings.filter((_, i) => i !== fromIdx);
        const after = (node: Descendant): number => {
          const ri = findMatchingBlockIndex(node, rawSiblings, session);
          if (ri < 0) failOutOfView();
          return ri < rawFromIdx ? ri : ri - 1;
        };
        const rawToIdx =
          viewToIdx === 0
            ? rem.length > 0
              ? after(rem[0])
              : 0
            : after(rem[viewToIdx - 1]) + 1;
        return [rawFrom, mintRawPath([...rawFromParent, rawToIdx])];
      }
      if (
        postRemoval &&
        to.length > from.length &&
        pathStartsWith(toParent, fromParent) &&
        toParent[fromParent.length] >= fromIdx
      ) {
        const preTo = [...to];
        preTo[fromParent.length] += 1;
        const preRawTo = mapInsertPathToRaw(preTo, tr);
        const rawFromParent = rawFrom.slice(0, -1);
        const rawFromIdx = rawFrom.at(-1) ?? 0;
        if (
          preRawTo.length > rawFrom.length &&
          pathStartsWith(preRawTo, rawFromParent) &&
          rawFromIdx < preRawTo[rawFromParent.length]
        ) {
          const postRawTo = [...preRawTo];
          postRawTo[rawFromParent.length] -= 1;
          return [rawFrom, mintRawPath(postRawTo)];
        }
        return [rawFrom, preRawTo];
      }
    }
    return [rawFrom, mapInsertPathToRaw(to, tr)];
  };

  const failMasked = (): never => {
    throw lensErr(
      'Cannot edit inside a masked text span through this lens.',
      'LENS_MASKED_TEXT_WRITE'
    );
  };
  const liftWithSegments = (
    segments: readonly ProjectedMaskSegment[],
    offset: number,
    deleteLen: number,
    forWrite: boolean,
    biasEnd = false
  ): number => {
    let delta = 0;
    for (const seg of segments) {
      const zero = seg.projStart === seg.projEnd;
      if (
        forWrite &&
        (deleteLen > 0
          ? zero
            ? offset <= seg.projStart && offset + deleteLen > seg.projStart
            : offset < seg.projEnd && offset + deleteLen > seg.projStart
          : !zero && offset > seg.projStart && offset < seg.projEnd)
      ) {
        failMasked();
      }
      if (
        !forWrite &&
        !zero &&
        offset > seg.projStart &&
        offset < seg.projEnd
      ) {
        return biasEnd ? seg.rawEnd : seg.rawStart;
      }
      if (offset >= seg.projEnd) {
        delta += seg.rawEnd - seg.rawStart - (seg.projEnd - seg.projStart);
      }
    }
    return Math.max(0, offset + delta);
  };

  const liftLayers = (
    layers: ReadonlyArray<readonly ProjectedMaskSegment[]>,
    offset: number,
    deleteLen: number,
    forWrite: boolean,
    biasEnd: boolean
  ) => {
    let cur = offset;
    for (const segs of layers) {
      cur = liftWithSegments(segs, cur, deleteLen, forWrite, biasEnd);
    }
    return cur;
  };

  const liftOffsetToRaw = (
    projPath: Path,
    rawPath: Path,
    offset: number,
    root?: string,
    deleteLen = 0,
    forWrite = true,
    biasEnd = false
  ): number => {
    const projLeaf = getNodeAt(getProjChildren(root), projPath);
    const rawLeaf = getNodeAt(getRawChildren(root), rawPath);
    if (
      !isTextNode(projLeaf) ||
      !isTextNode(rawLeaf) ||
      getProjectedCoalescedLeaves(projLeaf) !== undefined
    ) {
      return offset;
    }
    const layers = getProjectedMaskLayers(projLeaf);
    if (layers?.length) {
      return liftLayers(layers, offset, deleteLen, forWrite, biasEnd);
    }
    if (!hasLens || projLeaf.text === rawLeaf.text) {
      return offset;
    }
    const c = rawLeaf.text;
    const p = projLeaf.text;
    const min = Math.min(c.length, p.length);
    let pref = 0;
    while (pref < min && c.charCodeAt(pref) === p.charCodeAt(pref)) pref += 1;
    let suff = 0;
    while (
      suff < min - pref &&
      c.charCodeAt(c.length - 1 - suff) === p.charCodeAt(p.length - 1 - suff)
    ) {
      suff += 1;
    }
    const pEnd = p.length - suff;
    if (
      forWrite &&
      (deleteLen > 0
        ? offset < pEnd && offset + deleteLen > pref
        : offset > pref && offset < pEnd)
    ) {
      failMasked();
    }
    return offset <= pref
      ? offset
      : offset < pEnd
        ? biasEnd
          ? c.length - suff
          : pref
        : Math.max(0, offset + c.length - p.length);
  };

  const findRawLeafPath = (
    target: TextNode,
    projBlockIdx: number,
    root?: string
  ): RawPath | null => {
    const targetOrigin = unwrapProjectionOrigin(target);
    const targetKey = session.hasNodeKey(target)
      ? session.getNodeKey(target)
      : session.hasNodeKey(targetOrigin)
        ? session.getNodeKey(targetOrigin)
        : undefined;
    const walk = (
      list: readonly Descendant[],
      prefix: Path
    ): RawPath | null => {
      for (const [n, p] of walkList(list)) {
        if (
          isTextNode(n) &&
          matchesOriginOrKey(n, target, targetOrigin, targetKey, session)
        ) {
          return mintRawPath([...prefix, ...p]);
        }
      }
      return null;
    };
    const rawChildren = getRawChildren(root);
    const pIdx = parentPath(root)[0];
    const rawIdx = blockParent
      ? pIdx
      : findMatchingBlockIndex(
          getProjChildren(root)[projBlockIdx],
          kidsAt(rawChildren, pIdx === undefined ? [] : [pIdx]) ?? rawChildren,
          session
        );
    const block = rawIdx >= 0 ? rawChildren[rawIdx] : undefined;
    if (block) {
      if (isElementNode(block)) {
        const hit = walk(block.children, [rawIdx]);
        if (hit) return hit;
      } else if (
        isTextNode(block) &&
        matchesOriginOrKey(block, target, targetOrigin, targetKey, session)
      ) {
        return mintRawPath([rawIdx]);
      }
    }
    return walk(rawChildren, []);
  };

  const mapLeafOrNodePathToRaw = (path: Path, root?: string): RawPath => {
    const projNode = getNodeAt(getProjChildren(root), path);
    if (isTextNode(projNode)) {
      const leafPath = findRawLeafPath(projNode, path[0] ?? 0, root);
      if (leafPath) return leafPath;
    }
    return mapPathToRaw(path, root);
  };

  const mapPt = (
    pt: Point,
    root?: string,
    deleteLen = 0,
    forWrite = true,
    biasEnd = false
  ): RawPoint => {
    const projLeaf = getNodeAt(getProjChildren(root), pt.path);
    const sources = isTextNode(projLeaf)
      ? getProjectedCoalescedLeaves(projLeaf)
      : undefined;
    const maskLayers = isTextNode(projLeaf)
      ? getProjectedMaskLayers(projLeaf)
      : undefined;
    if (hasLens && sources && maskLayers?.length && forWrite) {
      failMasked();
    }
    const lastSrc = sources?.at(-1);
    if (sources && lastSrc) {
      let rem = Math.max(0, pt.offset);
      if (maskLayers?.length) {
        rem = liftLayers(maskLayers, rem, deleteLen, false, biasEnd);
      }
      let targetSrc = lastSrc;
      let targetOff = lastSrc.text.length;
      for (const src of sources) {
        if (deleteLen > 0 ? rem < src.text.length : rem <= src.text.length) {
          targetSrc = src;
          targetOff = rem;
          break;
        }
        rem -= src.text.length;
      }
      targetOff = Math.max(0, Math.min(targetOff, targetSrc.text.length));
      if (
        hasLens &&
        forWrite &&
        deleteLen > 0 &&
        targetSrc !== lastSrc &&
        targetOff + deleteLen > targetSrc.text.length
      ) {
        failOutOfView();
      }
      const rawLeafPath = findRawLeafPath(targetSrc, pt.path[0] ?? 0, root);
      if (rawLeafPath) {
        return mintRawPoint({ ...pt, offset: targetOff, path: rawLeafPath });
      }
    }
    const rawPath = mapLeafOrNodePathToRaw(pt.path, root);
    return mintRawPoint({
      ...pt,
      offset: liftOffsetToRaw(
        pt.path,
        rawPath,
        pt.offset,
        root,
        deleteLen,
        forWrite,
        biasEnd
      ),
      path: rawPath,
    });
  };

  const mapTextPoint = (
    path: Path,
    offset: number,
    root?: string,
    deleteLen = 0
  ): RawPoint => {
    const vr = effViewRoot(root);
    return mapPt({ offset, path, ...optRoot(resolveRoot(vr)) }, vr, deleteLen);
  };

  const mapRangePts = (rng: Range, r?: string, forWrite = true) => {
    const cmp = pathCompare(rng.anchor.path, rng.focus.path);
    if (forWrite) {
      const checkMask = (p: Path, off: number, len: number) =>
        liftOffsetToRaw(p, mapLeafOrNodePathToRaw(p, r), off, r, len);
      if (cmp === 0 && rng.anchor.offset !== rng.focus.offset) {
        checkMask(
          rng.anchor.path,
          Math.min(rng.anchor.offset, rng.focus.offset),
          Math.abs(rng.focus.offset - rng.anchor.offset)
        );
      } else if (cmp !== 0) {
        const [startPt, endPt] =
          cmp < 0 ? [rng.anchor, rng.focus] : [rng.focus, rng.anchor];
        const projKids = getProjChildren(r);
        const startLeaf = getNodeAt(projKids, startPt.path);
        if (isTextNode(startLeaf) && startPt.offset < startLeaf.text.length) {
          checkMask(
            startPt.path,
            startPt.offset,
            startLeaf.text.length - startPt.offset
          );
        }
        const endLeaf = getNodeAt(projKids, endPt.path);
        if (isTextNode(endLeaf) && endPt.offset > 0) {
          checkMask(endPt.path, 0, endPt.offset);
        }
        for (const [n, p] of walkList(projKids)) {
          if (
            isTextNode(n) &&
            pathCompare(p, startPt.path) > 0 &&
            pathCompare(p, endPt.path) < 0 &&
            getProjectedMaskLayers(n)?.length
          ) {
            failMasked();
          }
        }
      }
    }
    const backward =
      cmp > 0 || (cmp === 0 && rng.anchor.offset > rng.focus.offset);
    const nonCollapsed = cmp !== 0 || rng.anchor.offset !== rng.focus.offset;
    const anchor = mapPt(rng.anchor, r, 0, forWrite, nonCollapsed && backward);
    const focus = mapPt(rng.focus, r, 0, forWrite, nonCollapsed && !backward);
    if (
      forWrite &&
      hasLens &&
      cmp === 0 &&
      !pathEquals(anchor.path, focus.path)
    ) {
      failOutOfView();
    }
    return { ...rng, anchor, focus, ...optRoot(resolveRoot(r)) };
  };

  const mapSelectionToRaw = (
    sel: Selection | null,
    forWrite = false
  ): Selection | null => {
    if (!sel || sel.kind === 'record') return sel;
    const rec = sel as unknown as OptRec;
    const vr = effViewRoot(getRootOpt(rec));
    const r = resolveRoot(vr);
    if (sel.kind === 'text' || isRangeLike(rec)) {
      return {
        ...rec,
        ...mapRangePts(sel as unknown as Range, vr, forWrite),
      };
    }
    if (isPointLike(rec)) {
      return mapPt(rec, vr, 0, forWrite) as unknown as Selection;
    }
    if (sel.kind === 'multi-range') {
      return {
        ...sel,
        ranges: sel.ranges.map((rng) => mapRangePts(rng, vr, forWrite)),
        ...optRoot(r),
      };
    }
    if (sel.kind === 'node') {
      const nsel = sel as unknown as OptRec & {
        readonly anchorPath?: Path;
        readonly focusPath?: Path;
        readonly kind: 'node';
        readonly paths: readonly Path[];
      };
      return {
        ...nsel,
        ...(Array.isArray(nsel.anchorPath) && {
          anchorPath: mapPathToRaw(nsel.anchorPath, vr),
        }),
        ...(Array.isArray(nsel.focusPath) && {
          focusPath: mapPathToRaw(nsel.focusPath, vr),
        }),
        paths: nsel.paths.map((p) => mapPathToRaw(p, vr)),
        ...optRoot(r),
      };
    }
    return sel.kind === 'grid'
      ? { ...sel, tablePath: mapPathToRaw(sel.tablePath, vr), ...optRoot(r) }
      : sel;
  };

  const findEntry = (
    target: NodeTarget,
    root: string | undefined,
    matchOrigin: boolean
  ): readonly [Descendant, Path, string | undefined] | undefined => {
    const isKey = isString(target) || typeof target === 'number';
    const keyStr = isKey ? String(target) : '';
    const origin =
      !isKey && matchOrigin ? unwrapProjectionOrigin(target) : null;
    const vr = root !== undefined ? effViewRoot(root) : defaultRoot;
    const hasKey = (n: object) =>
      session.hasNodeKey(n) && String(session.getNodeKey(n)) === keyStr;
    const rootsToSearch =
      vr === undefined
        ? ['main', ...Object.keys(getProjDoc().roots ?? EMPTY_ROOTS)]
        : [vr];
    for (const r of rootsToSearch) {
      if (r !== 'main' && isRootDenied(r)) continue;
      for (const [n, p] of walkList(getProjChildren(r))) {
        const orig = matchOrigin ? unwrapProjectionOrigin(n) : n;
        if (
          isKey
            ? hasKey(n) ||
              (isElementNode(n) && n.id === keyStr) ||
              (matchOrigin && orig !== n && hasKey(orig))
            : n === target || (matchOrigin && orig === origin)
        ) {
          return [n, p, r] as const;
        }
      }
    }
    return undefined;
  };

  const toRawHit = (
    hit: readonly [Descendant, Path, string | undefined]
  ): { readonly path: RawPath; readonly root?: string } => ({
    path: mapPathToRaw(hit[1], hit[2]),
    ...optRoot(hit[2] === 'main' && !defaultRoot ? undefined : hit[2]),
  });

  const resolveProjectedIdToRaw = (idOrKey: string | number, root?: string) => {
    const hit = findEntry(idOrKey, root, true);
    if (hit) return toRawHit(hit);
    if (hasLens || blockParent) failOutOfView();
    return null;
  };

  const findRawTargetForNode = (node: unknown, root?: string) => {
    const hit = findEntry(node as NodeTarget, root, false);
    return hit ? toRawHit(hit) : undefined;
  };

  const findRawPathForNode = (node: unknown, root?: string) =>
    findRawTargetForNode(node, root)?.path;

  const getRawToProjIndex = (root?: string): RawToProjIndex => {
    getProjView();
    const effRoot = effViewRoot(root);
    cachedRawToProj ??= new Map();
    const existing = cachedRawToProj.get(effRoot);
    if (existing) return existing;

    const byNode = new WeakMap<object, readonly [Descendant, Path]>();
    const byKey = new Map<NodeKey, readonly [Descendant, Path]>();
    const byPath = new Map<string, readonly [Descendant, Path]>();
    const index: RawToProjIndex = { byKey, byNode, byPath };
    cachedRawToProj.set(effRoot, index);

    if (isRootDenied(effRoot)) return index;
    const rawRoot = getRawChildren(effRoot);
    const bindRaw = (node: object, entry: readonly [Descendant, Path]) => {
      byNode.set(node, entry);
      if (session.hasNodeKey(node)) byKey.set(session.getNodeKey(node), entry);
    };
    for (const [n, p] of walkList(getProjChildren(effRoot))) {
      const entry: readonly [Descendant, Path] = [n, p];
      for (
        let cur: unknown = n, seen = new WeakSet<object>();
        isRec(cur) && !seen.has(cur);
        cur = getProjectedNodeOrigin(cur)
      ) {
        seen.add(cur);
        bindRaw(cur, entry);
      }
      if (isTextNode(n)) {
        for (const src of getProjectedCoalescedLeaves(n) ?? []) {
          bindRaw(src, entry);
          bindRaw(unwrapProjectionOrigin(src), entry);
        }
      }
      const rp = tryMapPathToRaw(p, effRoot);
      if (rp) {
        byPath.set(rp.join(','), entry);
        const rn = getNodeAt(rawRoot, rp);
        if (rn) bindRaw(rn, entry);
      }
    }
    return index;
  };

  const assertSubtreeFullyVisible = (rawPath: RawPath, root?: string): void => {
    if (!hasLens) return;
    if (isRootDenied(root)) failDeniedRoot();
    const pPrefix = parentPath(root);
    if (
      pPrefix.length &&
      (!pathStartsWith(rawPath, pPrefix) || rawPath.length <= pPrefix.length)
    ) {
      failOutOfView();
    }
    const rawNode = getNodeAt(getRawChildren(root), rawPath);
    if (!rawNode) return failOutOfView();
    const idx = getRawToProjIndex(root);
    const projHit =
      idx.byPath.get(rawPath.join(',')) ?? idx.byNode.get(rawNode);
    if (!projHit) return failOutOfView();
    const verifyVisible = (rNode: Descendant, pNode: Descendant): void => {
      if (isElementNode(rNode)) {
        if (
          !isElementNode(pNode) ||
          rNode.children.length !== pNode.children.length
        ) {
          return failOutOfView();
        }
        for (let i = 0; i < rNode.children.length; i += 1) {
          verifyVisible(rNode.children[i], pNode.children[i]);
        }
      } else if (isTextNode(rNode)) {
        if (!isTextNode(pNode)) return failOutOfView();
        if (
          getProjectedMaskLayers(pNode)?.length ||
          rNode.text !== pNode.text
        ) {
          return failMasked();
        }
      }
    };
    verifyVisible(rawNode, projHit[0]);
  };

  const wrapMatch = (
    matchFn: (node: Descendant, path: Path) => boolean,
    root?: string
  ): ((node: Descendant, path: Path) => boolean) => {
    const effRoot = effViewRoot(root);
    return (rawNode, rawPath) => {
      const idx = getRawToProjIndex(effRoot);
      const hit =
        idx.byNode.get(rawNode) ??
        (session.hasNodeKey(rawNode)
          ? idx.byKey.get(session.getNodeKey(rawNode))
          : undefined) ??
        (rawPath.length ? idx.byPath.get(rawPath.join(',')) : undefined);
      return hit ? matchFn(hit[0], hit[1]) : false;
    };
  };

  const mapIdTarget = (at: unknown, r?: string) =>
    isString(at) || typeof at === 'number'
      ? resolveProjectedIdToRaw(at, r)
      : isRec(at) && isString(at.id) && !('children' in at)
        ? resolveProjectedIdToRaw(at.id, isString(at.root) ? at.root : r)
        : undefined;

  const mapAtToRaw = (
    at: unknown,
    root?: string,
    insertRoot = false
  ): unknown => {
    if (at == null) return at;
    if (Array.isArray(at)) {
      return insertRoot
        ? mapInsertPathToRaw(at as Path, root)
        : mapPathToRaw(at as Path, root);
    }
    const idHit = mapIdTarget(at, root);
    if (idHit !== undefined) {
      return idHit ? (idHit.root !== undefined ? idHit : idHit.path) : at;
    }
    if (!isRec(at)) return at;
    const explicitR = getRootOpt(at) ?? root;
    const vr = effViewRoot(explicitR);
    const r = resolveRoot(vr);
    if (isRangeLike(at)) return mapRangePts(at, vr, true);
    if (isPointLike(at)) return mapPt(at, vr, 0, true);
    if (at.kind === 'node' || at.kind === 'multi-range' || at.kind === 'grid') {
      return mapSelectionToRaw(
        (r !== undefined && at.root === undefined
          ? { ...at, root: r }
          : at) as unknown as Selection,
        true
      );
    }
    if (Array.isArray(at.path)) {
      return { ...at, path: mapPathToRaw(at.path as Path, vr), ...optRoot(r) };
    }
    const found = findRawTargetForNode(at, explicitR);
    if (found) return found.root !== undefined ? found : found.path;
    if (hasLens || blockParent || 'children' in at || 'text' in at) {
      failOutOfView();
    }
    return at;
  };

  const unpackMappedTarget = (
    next: OptRec,
    key: 'at' | 'after' | 'before',
    mapped: unknown,
    explicitRoot?: string
  ): OptRec =>
    isRec(mapped) &&
    Array.isArray(mapped.path) &&
    !isPointLike(mapped) &&
    !isRangeLike(mapped) &&
    isString(mapped.root) &&
    (explicitRoot === undefined || mapped.root === explicitRoot)
      ? {
          ...next,
          [key]: mapped.path,
          ...(explicitRoot === undefined && { root: mapped.root }),
        }
      : { ...next, [key]: mapped };

  const mapOpts = <T extends OptRec | undefined>(
    opts: T,
    insertRoot = false
  ): RawOpts<T> => {
    if (!opts) {
      return (defaultRoot ? { root: defaultRoot } : opts) as RawOpts<T>;
    }
    const explicitOptRoot = isString(opts.root) ? opts.root : undefined;
    const explicitAtRoot = getRootOpt(opts.at);
    const effOptRoot = explicitOptRoot ?? explicitAtRoot;
    const vr = effViewRoot(effOptRoot);
    const r = resolveRoot(vr);
    let next: OptRec =
      explicitOptRoot === undefined && r !== undefined
        ? { ...opts, root: r }
        : opts;
    if (opts.at !== undefined) {
      const fromR = isString(opts.fromRoot) ? opts.fromRoot : effOptRoot;
      const idHit = mapIdTarget(opts.at, fromR);
      if (idHit !== undefined) {
        if (idHit) {
          next = {
            ...next,
            at: idHit.path,
            ...(idHit.root !== undefined &&
              opts.root === undefined && { root: idHit.root }),
          };
        }
      } else {
        next = unpackMappedTarget(
          next,
          'at',
          mapAtToRaw(opts.at, fromR, insertRoot),
          explicitOptRoot
        );
      }
    }
    for (const k of ['after', 'before'] as const) {
      if (opts[k] !== undefined) {
        next = unpackMappedTarget(
          next,
          k,
          mapAtToRaw(opts[k], explicitOptRoot),
          explicitOptRoot
        );
      }
    }
    if (Array.isArray(opts.to)) {
      next = {
        ...next,
        to: mapAtToRaw(
          opts.to,
          effViewRoot(isString(opts.toRoot) ? opts.toRoot : vr),
          true
        ),
      };
    }
    if (isFunction(opts.match)) {
      next = {
        ...next,
        match: wrapMatch(
          opts.match as (node: Descendant, path: Path) => boolean,
          effViewRoot(isString(next.root) ? next.root : (explicitAtRoot ?? vr))
        ),
      };
    }
    return next as RawOpts<T>;
  };

  const readRecord = (col: RecordCollectionRef, id?: string) => {
    const key = resolveCollectionKey(col);
    if (!isSafeObjectKey(key)) return undefined;
    const { records } = getProjDoc();
    return id === undefined
      ? getOwn(records, key)
      : readRecordSafe(records, key, id);
  };

  const canJoinAt = (viewPath: Path, root?: string): boolean => {
    const viewIdx = viewPath.at(-1) ?? 0;
    if (!viewPath.length || viewIdx <= 0) return false;
    const vr = effViewRoot(root);
    const rawPath = tryMapPathToRaw(viewPath, vr);
    const rawIdx = rawPath?.at(-1) ?? 0;
    return (
      Boolean(rawPath && rawIdx > 0) &&
      tryMapPathToRaw([...viewPath.slice(0, -1), viewIdx - 1], vr)?.at(-1) ===
        rawIdx - 1
    );
  };

  const mapJoinPathToRaw = (viewPath: Path, r?: string): RawPath | null => {
    const rawPath = mapPathToRaw(viewPath, r);
    const rawIdx = rawPath.at(-1) ?? 0;
    if (rawIdx <= 0) return null;
    const viewIdx = viewPath.at(-1) ?? 0;
    if (
      viewIdx <= 0 ||
      tryMapPathToRaw([...viewPath.slice(0, -1), viewIdx - 1], r)?.at(-1) !==
        rawIdx - 1
    ) {
      throw lensErr(
        'Cannot join into a hidden sibling.',
        'lens-hidden-block-write'
      );
    }
    return rawPath;
  };

  const mapSplitTarget = (path: Path, position: number, r?: string) => {
    const projNode = getNodeAt(getProjChildren(r), path);
    if (isTextNode(projNode)) {
      const pt = mapTextPoint(path, position, r, 0);
      return [pt.path, pt.offset] as const;
    }
    const mapped = mapInsertPathToRaw([...path, position], r);
    return [mapped.slice(0, -1), mapped.at(-1) ?? 0] as const;
  };

  const resolver: TxScopeResolver = {
    assertSubtreeFullyVisible,
    canJoinAt,
    defaultRoot,
    findRawPathForNode,
    findViewEntry: (target, root, matchOrigin) => {
      const hit = findEntry(target as NodeTarget, root, matchOrigin);
      return hit
        ? ([hit[0], hit[1], hit[2] === 'main' ? undefined : hit[2]] as const)
        : undefined;
    },
    getViewChildren: getProjChildren,
    getViewDoc: getProjDoc,
    getViewSelection: () => getProjView().selection,
    getViewStoredMarks: () => getProjView().storedMarks,
    hasInsertProjection,
    isProjected: true,
    prepareInsertBlock: prepareBlock,
    readViewRecord: readRecord,
    resolveRoot,
    toRawAt: mapAtToRaw,
    toRawLeafPath: mapLeafOrNodePathToRaw,
    toRawMovePaths: mapMovePathsToRaw,
    toRawOpts: mapOpts,
    toRawPath: (path, use, root) =>
      use === 'insert'
        ? mapInsertPathToRaw(path, root)
        : mapPathToRaw(path, root),
    toRawPoint: mapPt,
    toRawSelection: mapSelectionToRaw,
    toRawTextPoint: mapTextPoint,
    txEditor,
  };

  const insertNodes = (
    path: Path,
    index: number,
    list: readonly Descendant[],
    root?: string
  ) => {
    const vr = effViewRoot(root);
    const nodes =
      !path.length && hasInsertProjection ? list.map(prepareBlock) : list;
    const mapped = mapInsertPathToRaw([...path, index], vr);
    rawTx.insertNodes(
      mapped.slice(0, -1),
      mapped.at(-1) ?? 0,
      nodes,
      resolveRoot(vr)
    );
  };

  const mapArg0 = (p: Path, root: string | undefined, leaf = false) =>
    Array.isArray(p)
      ? leaf
        ? mapLeafOrNodePathToRaw(p, root)
        : mapPathToRaw(p, root)
      : p;

  const sameRoot = (raw: string | undefined, resolved: string | undefined) =>
    resolved === undefined || resolved === 'main'
      ? raw === undefined || raw === 'main'
      : raw === resolved;

  const removeDescIndices = (parent: Path, indices: number[], r?: string) => {
    const sorted = Array.from(new Set(indices)).sort((a, b) => b - a);
    for (const ri of sorted) rawTx.removeNodes(parent, ri, 1, r);
    return sorted;
  };

  const scopedTx: Transaction = {
    get '~state'() {
      return buildTxReadState(scopedTx);
    },
    children: (root?: string) => getProjChildren(root),
    createRoot: (name, children) => rawTx.createRoot(name, children),
    deleteRecord: (col, id) => rawTx.deleteRecord(col, id),
    deleteRoot: (name) => rawTx.deleteRoot(name),
    deleteText: (path: Path, offset: number, length: number, root?: string) => {
      const pt = mapTextPoint(path, offset, root, length);
      rawTx.deleteText(pt.path, pt.offset, length, resolveRoot(root));
    },
    emit: (effect, value) => rawTx.emit(effect, value),
    getField: (field) => rawTx.getField(field),
    getValue: getProjDoc,
    history: rawTx.history,
    insertNode: (path: Path, node: Descendant, r?: string) =>
      rawTx.insertNode(mapArg0(path, r), node, resolveRoot(r)),
    insertNodes,
    insertText: (
      a: Path | string,
      b?: number | OptRec,
      c?: string,
      r?: string
    ) => {
      if (isString(a)) {
        (rawTx.insertText as (...x: unknown[]) => void)(
          a,
          mapOpts(isRec(b) ? b : undefined)
        );
        return;
      }
      const pt = mapTextPoint(a, typeof b === 'number' ? b : 0, r, 0);
      rawTx.insertText(pt.path, pt.offset, c as string, resolveRoot(r));
    },
    joinNodes: (path: Path, root?: string) => {
      const vr = effViewRoot(root);
      const rawPath = mapJoinPathToRaw(path, vr);
      if (rawPath) rawTx.joinNodes(rawPath, resolveRoot(vr));
    },
    key: (node) => rawTx.key(node),
    moveNode: (from: Path, to: Path, fr?: string, tr?: string) => {
      const [rawFrom, rawTo] = mapMovePathsToRaw(from, to, fr, tr, true);
      rawTx.moveNode(rawFrom, rawTo, resolveRoot(fr), resolveRoot(tr));
    },
    pushStep: (step: Step) => {
      const emit = (same: boolean, mapped: Step) => {
        rawTx.pushStep(same ? step : mapped);
      };
      if (step.kind === 'moveNode') {
        const [frv, trv] = [
          effViewRoot(step.fromRoot),
          effViewRoot(step.toRoot),
        ];
        const [fr, tr] = [resolveRoot(frv), resolveRoot(trv)];
        const [from, to] = mapMovePathsToRaw(
          step.from,
          step.to,
          frv,
          trv,
          true
        );
        emit(
          sameRoot(step.fromRoot, fr) &&
            sameRoot(step.toRoot, tr) &&
            pathEquals(from, step.from) &&
            pathEquals(to, step.to),
          {
            ...step,
            from,
            ...(fr !== undefined && { fromRoot: fr }),
            to,
            ...(tr !== undefined && { toRoot: tr }),
          }
        );
      } else if (step.kind === 'setSelection') {
        const next = mapSelectionToRaw(step.next, false);
        const prev = mapSelectionToRaw(step.prev, false);
        emit(next === step.next && prev === step.prev, {
          ...step,
          next,
          prev,
        });
      } else {
        const vr =
          'root' in step ? effViewRoot(step.root) : (defaultRoot ?? 'main');
        const r = resolveRoot(vr);
        const emitRoot = (same: boolean, patch: OptRec) => {
          emit(sameRoot('root' in step ? step.root : undefined, r) && same, {
            ...step,
            ...patch,
            ...optRoot(r),
          });
        };
        if (step.kind === 'spliceText') {
          const pt = mapTextPoint(
            step.path,
            step.offset,
            vr,
            step.removed.length
          );
          emitRoot(
            pt.offset === step.offset && pathEquals(pt.path, step.path),
            {
              offset: pt.offset,
              path: pt.path,
            }
          );
        } else if (step.kind === 'spliceChildren') {
          const ins =
            !step.path.length && hasInsertProjection
              ? step.insert.map(prepareBlock)
              : step.insert;
          if (!step.removed.length) {
            const mapped = mapInsertPathToRaw([...step.path, step.index], vr);
            const path = mapped.slice(0, -1);
            const index = mapped.at(-1) ?? 0;
            emitRoot(
              index === step.index &&
                ins === step.insert &&
                pathEquals(path, step.path),
              { index, insert: ins, path }
            );
          } else {
            const rawChildrenPaths = step.removed.map((_, k) =>
              mapPathToRaw([...step.path, step.index + k], vr)
            );
            const rawParent = rawChildrenPaths[0].slice(0, -1);
            const rawIndices = rawChildrenPaths.map((p) => p.at(-1) ?? 0);
            if (
              rawIndices.every((ri, k) => k === 0 || ri === rawIndices[0] + k)
            ) {
              emitRoot(
                rawIndices[0] === step.index &&
                  ins === step.insert &&
                  pathEquals(rawParent, step.path),
                { index: rawIndices[0], insert: ins, path: rawParent }
              );
            } else {
              const sorted = removeDescIndices(rawParent, rawIndices, r);
              if (ins.length) {
                rawTx.insertNodes(rawParent, sorted.at(-1) ?? 0, ins, r);
              }
            }
          }
        } else if (step.kind === 'splitNode') {
          const [path, position] = mapSplitTarget(step.path, step.position, vr);
          emitRoot(position === step.position && pathEquals(path, step.path), {
            path,
            position,
          });
        } else if (step.kind === 'joinNodes') {
          const rawPath = mapJoinPathToRaw(step.path, vr);
          if (!rawPath) return;
          const prevView = [
            ...step.path.slice(0, -1),
            (step.path.at(-1) ?? 1) - 1,
          ];
          const prevRaw = [...rawPath.slice(0, -1), (rawPath.at(-1) ?? 1) - 1];
          const prevRawNode = getNodeAt(getRawChildren(vr), prevRaw);
          const prevProjNode = getNodeAt(getProjChildren(vr), prevView);
          const position = isElementNode(prevRawNode)
            ? isElementNode(prevProjNode) &&
              step.position === prevProjNode.children.length
              ? prevRawNode.children.length
              : (mapInsertPathToRaw([...prevView, step.position], vr).at(-1) ??
                step.position)
            : isTextNode(prevRawNode)
              ? liftOffsetToRaw(prevView, prevRaw, step.position, vr, 0)
              : step.position;
          emitRoot(
            position === step.position && pathEquals(rawPath, step.path),
            {
              path: rawPath,
              position,
            }
          );
        } else if ('path' in step && Array.isArray(step.path)) {
          const path =
            step.kind === 'setLeafMarks'
              ? mapLeafOrNodePathToRaw(step.path, vr)
              : mapPathToRaw(step.path, vr);
          emitRoot(pathEquals(path, step.path), { path });
        } else {
          rawTx.pushStep(step);
        }
      }
    },
    removeNodes: (path: Path, index: number, count: number, root?: string) => {
      if (count <= 0) return;
      const vr = effViewRoot(root);
      const rawPaths = Array.from({ length: count }, (_, k) =>
        mapPathToRaw([...path, index + k], vr)
      );
      removeDescIndices(
        rawPaths[0].slice(0, -1),
        rawPaths.map((p) => p.at(-1) ?? 0),
        resolveRoot(vr)
      );
    },
    run: null as unknown as Transaction['run'],
    schema: rawTx.schema,
    selection: () =>
      getProjView().selection as ReturnType<Transaction['selection']>,
    setField: (field, value) => rawTx.setField(field, value),
    setLeafMarks: (path, marks, r) =>
      rawTx.setLeafMarks(mapArg0(path, r, true), marks, resolveRoot(r)),
    setMeta: (patch) => rawTx.setMeta(patch),
    setNodeProps: (path, props, r) =>
      rawTx.setNodeProps(mapArg0(path, r), props, resolveRoot(r)),
    setRecord: (col, id, val) => rawTx.setRecord(col, id, val),
    setSelection: (sel: Selection | null) => {
      rawTx.setSelection(mapSelectionToRaw(sel, false));
    },
    setStoredMarks: (marks) => rawTx.setStoredMarks(marks),
    splitLeaf: (path: Path, position: number, root?: string) => {
      const pt = mapTextPoint(path, position, root, 0);
      rawTx.splitLeaf(pt.path, pt.offset, resolveRoot(root));
    },
    splitNode: (
      path: Path,
      position: number,
      props?: Readonly<OptRec>,
      root?: string
    ) => {
      const vr = effViewRoot(root);
      const [rawPath, rawPos] = mapSplitTarget(path, position, vr);
      rawTx.splitNode(rawPath, rawPos, props, resolveRoot(vr));
    },
    steps: EMPTY_STEPS,
    tags: rawTx.tags,
  };
  Object.defineProperty(scopedTx, TX_DRAFT, { value: getTxDraft(rawTx) });
  Object.defineProperty(scopedTx, 'run', {
    configurable: true,
    value: bindTxRun(rawTx, scopedTx),
  });
  attachTxScope(scopedTx, resolver);
  return scopedTx;
}
