import {
  applyStep,
  cloneValue,
  type CommitDraft,
  type CommitRewriteResult,
  contributionFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  facet,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  mapPath,
  mapPoint,
  mapSelection,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pluginElementType,
  type Point,
  sameValue,
  type Selection,
  type Step,
  type TextNode,
} from '../../core';
import { transformStepLists } from '../../core/ot';
import { invertStep } from '../../core/step-invert';
import { normalizeRoot } from '../../core/step-validate';
import {
  isTrustedEditorInit,
  isTrustedInternalOriginActive,
  isTrustedRemoteActive,
} from '../../core/trusted-remote';
import {
  GRID_CONTAINER_MESSAGE,
  GRID_DELETED_MESSAGE,
  GRID_PENDING_MESSAGE,
  GRID_UNSUPPORTED_MESSAGE,
} from '../contracts';
import { conflictsWithGridEdit, editsStruckGrid } from '../grid-conflicts';
import { getTableGridPending, hasAnyPendingGrid } from '../grid-pending';
import {
  containsTableElement,
  findEdgeContentBlockPath,
  getAuthoredEntries,
  getChildrenAt,
  getDocRootNodes,
  getMarkAuthor,
  getMarkChangeId,
  getSingleInlineAuthor,
  hasAuthoredKind,
  hasOtherAuthorMarksInSubtree,
  isBlockContainerElement,
  isCollapsedTextSel,
  isEmptyTextBlock,
  isFormatMark,
  isInlineOrLinkType,
  isPathPrefix,
  isRequiredPrefixSlot,
  isSafePropKey,
  isSingleTextElement,
  isStruckBlockWithoutJoin,
  isStruckNode,
  isTableCellElement,
  isTableElement,
  isTablePart,
  isTableRowElement,
  isVoidElementLike,
  makeCollapsedTextSel,
  nonReviewLeafProps,
  orderRangePoints,
  readMarkBeforeValue,
  stripReviewMarksFromNode,
  toAuthoredProp,
} from '../node-helpers';
import { markPastedNodesInserted } from '../paste';
import { getBlockPlainText } from '../review/inline';
import {
  docHasAnyInlineAuthored,
  isLockPropOnlySetProps,
  isPlainRecord,
  stepIntroducesInlineAuthored,
} from '../verdict-helpers';
import {
  type AuthoredSession,
  currentAuthorId,
  emitGridRefusalOnSession,
  emitRefusal,
  getHostEditor,
  isPreviewViewActive,
  isProposingActive,
  isTargetLocked,
  nextChangeId,
  nextMonotonicCreatedAt,
} from './session';

const isCoordStep = (step: Step): boolean =>
  step.kind === 'spliceText' ||
  step.kind === 'spliceChildren' ||
  step.kind === 'splitNode' ||
  step.kind === 'joinNodes' ||
  step.kind === 'moveNode' ||
  step.kind === 'rootOp';

const samePropsObj = (
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean => {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => sameValue(a[k], b[k]));
};

const readCellSpan = (
  cell: Readonly<Record<string, unknown>>,
  key: 'colSpan' | 'rowSpan'
): number => {
  const raw = cell[key];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 1
    ? Math.floor(raw)
    : 1;
};

const isSpanPropValid = (
  cellRec: Readonly<Record<string, unknown>>,
  props: Readonly<Record<string, unknown>>,
  key: 'colSpan' | 'rowSpan'
): boolean => {
  if (!Object.hasOwn(props, key)) return true;
  const cur = readCellSpan(cellRec, key);
  const next = props[key];
  return (
    (next == null && cur > 1) ||
    (typeof next === 'number' && Number.isSafeInteger(next) && next > cur)
  );
};

const toFormatWrite = (value: unknown) =>
  value === undefined
    ? { kind: 'unset' }
    : { kind: 'set', value: cloneValue(value) };

const findTableAncestors = (
  doc: DocumentValue,
  path: Path,
  docRoot: string | undefined
): {
  cell?: ElementNode;
  cellPath?: Path;
  row?: ElementNode;
  rowPath?: Path;
  table?: ElementNode;
  tablePath?: Path;
} => {
  const result: {
    cell?: ElementNode;
    cellPath?: Path;
    row?: ElementNode;
    rowPath?: Path;
    table?: ElementNode;
    tablePath?: Path;
  } = {};
  for (let len = 1; len <= path.length; len += 1) {
    const p = path.slice(0, len);
    const n = getNodeAtDoc(doc, p, docRoot);
    if (!n || !isElementNode(n)) continue;
    if (isTableElement(n)) {
      result.table = n;
      result.tablePath = p;
    } else if (isTableRowElement(n)) {
      result.row = n;
      result.rowPath = p;
    } else if (isTableCellElement(n)) {
      result.cell = n;
      result.cellPath = p;
    }
  }
  return result;
};

const findFirstTextPoint = (
  doc: DocumentValue,
  basePath: Path,
  docRoot: string | undefined
): Point | null => {
  const walk = (node: Descendant, path: Path): Point | null => {
    if (isTextNode(node)) return { offset: 0, path };
    for (let i = 0; i < node.children.length; i += 1) {
      const hit = walk(node.children[i], [...path, i]);
      if (hit) return hit;
    }
    return null;
  };
  const start = getNodeAtDoc(doc, basePath, docRoot);
  return start ? walk(start, basePath) : null;
};

const findLastTextPoint = (
  doc: DocumentValue,
  basePath: Path,
  docRoot: string | undefined
): Point | null => {
  const walk = (node: Descendant, path: Path): Point | null => {
    if (isTextNode(node)) return { offset: node.text.length, path };
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const hit = walk(node.children[i], [...path, i]);
      if (hit) return hit;
    }
    return null;
  };
  const start = getNodeAtDoc(doc, basePath, docRoot);
  return start ? walk(start, basePath) : null;
};

const findLiveEndPoint = (
  doc: DocumentValue,
  blockPath: Path,
  docRoot: string | undefined
): Point | null => {
  const block = getNodeAtDoc(doc, blockPath, docRoot);
  if (!block || !isElementNode(block)) return null;
  let lastLive: Point | null = null;
  let lastAny: Point | null = null;
  const walk = (node: Descendant, path: Path): void => {
    if (isTextNode(node)) {
      const pt = { offset: node.text.length, path };
      lastAny = pt;
      if (!isStruckNode(node)) lastLive = pt;
      return;
    }
    if (!isStruckNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...path, i]);
      }
    }
  };
  walk(block, blockPath);
  return lastLive ?? lastAny;
};

const findBlockAncestorPath = (
  editor: Editor | undefined,
  doc: DocumentValue,
  path: Path,
  docRoot: string | undefined
): Path => {
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const p = path.slice(0, len);
    const n = getNodeAtDoc(doc, p, docRoot);
    if (isElementNode(n) && !isInlineOrLinkType(editor, n.type)) return p;
  }
  return path.slice(0, 1);
};

const findNearestLiveBlock = (
  editor: Editor | undefined,
  doc: DocumentValue,
  blockPath: Path,
  dir: -1 | 1,
  docRoot: string | undefined
): Path | null => {
  if (blockPath.length === 0) return null;
  const parentPath = blockPath.slice(0, -1);
  const siblings = getChildrenAt(doc, parentPath, docRoot);
  for (
    let i = (blockPath.at(-1) ?? 0) + dir;
    i >= 0 && i < siblings.length;
    i += dir
  ) {
    const cand = siblings[i];
    if (!isElementNode(cand) || isStruckNode(cand)) continue;
    if (isVoidElementLike(editor, cand) || isTableElement(cand)) return null;
    return [...parentPath, i];
  }
  return null;
};

const findNearestLiveSiblingElement = (
  doc: DocumentValue,
  blockPath: Path,
  dir: -1 | 1,
  docRoot: string | undefined
): Path | null => {
  if (blockPath.length === 0) return null;
  const parentPath = blockPath.slice(0, -1);
  const siblings = getChildrenAt(doc, parentPath, docRoot);
  for (
    let i = (blockPath.at(-1) ?? 0) + dir;
    i >= 0 && i < siblings.length;
    i += dir
  ) {
    const cand = siblings[i];
    if (isElementNode(cand) && !isStruckNode(cand)) {
      return [...parentPath, i];
    }
  }
  return null;
};

const isEffectivelyEmptyTextBlock = (
  editor: Editor | undefined,
  node: Descendant | null | undefined
): boolean =>
  Boolean(
    isElementNode(node) &&
    !isStruckNode(node) &&
    !isBlockContainerElement(editor, node) &&
    !isVoidElementLike(editor, node) &&
    node.children.length > 0 &&
    node.children.every(
      (ch) => isStruckNode(ch) || (isTextNode(ch) && ch.text.length === 0)
    )
  );

const tableRowsGridWidth = (rows: readonly Descendant[]): number => {
  let maxCols = 0;
  for (const row of rows) {
    if (!isTableRowElement(row)) continue;
    let cols = 0;
    for (const cell of row.children) {
      if (isTableCellElement(cell)) cols += readCellSpan(cell, 'colSpan');
    }
    if (cols > maxCols) maxCols = cols;
  }
  return maxCols;
};

const findNearestLiveLeafInParent = (
  doc: DocumentValue,
  parentPath: Path,
  leafIdx: number,
  dir: -1 | 1,
  docRoot: string | undefined
): { readonly leaf: TextNode; readonly path: Path } | null => {
  const parent = getNodeAtDoc(doc, parentPath, docRoot);
  if (!parent || !isElementNode(parent)) return null;
  for (let i = leafIdx + dir; i >= 0 && i < parent.children.length; i += dir) {
    const cand = parent.children[i];
    if (isTextNode(cand) && cand.text.length > 0 && !isStruckNode(cand)) {
      return { leaf: cand, path: [...parentPath, i] };
    }
  }
  return null;
};

const findStruckTableBefore = (
  doc: DocumentValue,
  parentPath: Path,
  blockIdx: number,
  docRoot: string | undefined
): boolean => {
  const siblings = getChildrenAt(doc, parentPath, docRoot);
  for (let i = blockIdx - 1; i >= 0; i -= 1) {
    const cand = siblings[i];
    if (isTableElement(cand) && isStruckNode(cand)) return true;
    if (isElementNode(cand) && !isStruckNode(cand)) break;
  }
  return false;
};

const rowMoveBreaksVerticalSpan = (
  table: ElementNode,
  fromIdx: number,
  toIdx: number
): boolean => {
  const gap = toIdx > fromIdx ? toIdx + 1 : toIdx;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isTableRowElement(row)) continue;
    for (const cell of row.children) {
      if (!isTableCellElement(cell)) continue;
      const rs = readCellSpan(cell, 'rowSpan');
      if (rs <= 1) continue;
      const end = r + rs;
      if ((r <= fromIdx && end > fromIdx) || (r < gap && end > gap)) {
        return true;
      }
    }
  }
  return false;
};

const rowRemovalBreaksVerticalSpan = (
  table: ElementNode,
  startIdx: number,
  count: number
): boolean => {
  const delEnd = startIdx + count;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isTableRowElement(row)) continue;
    for (const cell of row.children) {
      if (!isTableCellElement(cell)) continue;
      const rs = readCellSpan(cell, 'rowSpan');
      if (rs <= 1) continue;
      const spanEnd = r + rs;
      if (r < delEnd && spanEnd > startIdx) {
        return true;
      }
    }
  }
  return false;
};

type DeltaEntry = {
  readonly assocBias?: -1;
  readonly joinMarkKey?: string;
  readonly joinMarkRoot?: string;
  readonly step: Step;
};

function checkAuthoredVetoes(
  session: AuthoredSession,
  draft: CommitDraft
): CommitRewriteResult | null {
  if (session.options.vetoes === false) return null;
  const hostEditor = getHostEditor(session);
  if (!hostEditor) return null;
  type VetoFn = (
    element: Readonly<Record<string, unknown>>,
    touch: 'boundary' | 'content' | 'inside' | 'properties' | 'whole'
  ) => string | null;
  const vetoes: VetoFn[] = facet(hostEditor, contributionFacet)
    .filter(
      (item): item is typeof item & { readonly value: VetoFn } =>
        item.id === 'authored.veto' && typeof item.value === 'function'
    )
    .map((item) => item.value);
  if (vetoes.length === 0) return null;
  const vetoReasons = new Set<string>();
  const checkEl = (
    el: Descendant | null | undefined,
    touch: 'boundary' | 'content' | 'inside' | 'properties' | 'whole'
  ): void => {
    if (!isElementNode(el)) return;
    for (const vetoFn of vetoes) {
      const res = vetoFn(el, touch);
      if (typeof res === 'string' && res.length > 0) vetoReasons.add(res);
    }
  };
  const checkSubtree = (
    list: readonly Descendant[],
    touch: 'inside' | 'whole'
  ): void => {
    for (const item of list) {
      if (!isElementNode(item)) continue;
      checkEl(item, touch);
      if (item.children.length > 0) checkSubtree(item.children, 'inside');
    }
  };
  const checkAncestors = (
    doc: DocumentValue,
    path: Path,
    root: string | undefined
  ): void => {
    for (let len = 1; len < path.length; len += 1) {
      checkEl(getNodeAtDoc(doc, path.slice(0, len), root), 'content');
    }
  };
  for (const step of draft.steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'recordOp' ||
      step.kind === 'setMeta'
    ) {
      continue;
    }
    if (step.kind === 'setProps') {
      checkEl(getNodeAtDoc(draft.before, step.path, step.root), 'properties');
      checkEl(getNodeAtDoc(draft.after, step.path, step.root), 'properties');
      checkAncestors(draft.before, step.path, step.root);
    } else if (step.kind === 'spliceText' || step.kind === 'setLeafMarks') {
      checkAncestors(draft.before, step.path, step.root);
    } else if (step.kind === 'spliceChildren') {
      checkEl(getNodeAtDoc(draft.before, step.path, step.root), 'content');
      checkAncestors(draft.before, step.path, step.root);
      if (step.insert.length > 0) checkSubtree(step.insert, 'whole');
      if (step.removed.length > 0) checkSubtree(step.removed, 'whole');
    } else if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
      checkEl(getNodeAtDoc(draft.before, step.path, step.root), 'boundary');
      checkAncestors(draft.before, step.path, step.root);
    } else if (step.kind === 'moveNode') {
      checkEl(getNodeAtDoc(draft.before, step.from, step.fromRoot), 'boundary');
      checkAncestors(draft.before, step.from, step.fromRoot);
      checkAncestors(draft.after, step.to, step.toRoot);
    }
  }
  if (vetoReasons.size === 0) return null;
  const reasons = [...vetoReasons];
  emitRefusal(session, {
    code: 'veto',
    message: `Authored change refused by veto: ${reasons.join(', ')}.`,
    reasons,
  });
  return { allow: false, reason: 'authored-veto' };
}

class CommitRewriter {
  cleanDoc: DocumentValue;
  curDoc: DocumentValue;
  deltaSteps: DeltaEntry[] = [];
  readonly outSteps: Step[] = [];
  readonly actor: string;
  readonly editor: Editor | undefined;
  readonly isPaste: boolean;
  readonly isProposeTag: boolean;
  readonly preferForward: boolean;
  readonly proposeData: Readonly<Record<string, unknown>> | undefined;
  readonly proposeGroupId: string | undefined;
  redirectedSelection: Selection | null = null;
  clearStoredMarks = false;
  refusal: CommitRewriteResult | null = null;
  sharedChangeId: string | null = null;
  txCellSpanExpanded = false;
  txColumnDeleted = false;
  txGridInsertedInTx = false;
  txTableWidthUpdated = false;
  withdrawingColumn: string | null = null;
  lastCustomDelta: DeltaEntry[] | null = null;
  lastPendingJoinKey: string | null = null;
  readonly ignoreGridIds = new Set<string>();
  readonly keptColumnGroups = new Set<string>();
  readonly keptPrefixSlots = new Set<string>();
  readonly coordOverrides = new Map<number, Step>();
  readonly deferredPrefixRetype = new Map<string, Record<string, unknown>>();
  readonly txTableInsertedRows = new Map<
    string,
    { readonly cols: number; readonly rows: number }
  >();
  readonly txTableRemovedRows = new Map<
    string,
    { readonly cols: number; readonly rows: number }
  >();
  skippedStruckTextSplit: {
    readonly blockPath: Path;
    readonly leafIdx: number;
    readonly root: string | undefined;
  } | null = null;

  readonly session: AuthoredSession;
  readonly draft: CommitDraft;
  readonly proposing: boolean;
  readonly bypassedIndices: ReadonlySet<number>;

  constructor(
    session: AuthoredSession,
    draft: CommitDraft,
    proposing: boolean,
    bypassedIndices: ReadonlySet<number> = new Set()
  ) {
    this.session = session;
    this.draft = draft;
    this.proposing = proposing;
    this.bypassedIndices = bypassedIndices;
    this.cleanDoc = draft.before;
    this.curDoc = draft.before;
    this.actor = currentAuthorId(session);
    this.editor = getHostEditor(session);
    this.isPaste =
      session.pasteState.active > 0 ||
      session.pasteState.pendingHtml > 0 ||
      draft.meta.origin === 'clipboard:paste' ||
      Boolean(draft.meta.tags?.includes('paste'));
    this.isProposeTag = Boolean(
      session.pendingPropose || draft.meta.tags?.includes('authored:propose')
    );
    this.preferForward = Boolean(
      draft.meta.origin === 'input:deleteForward' ||
      draft.meta.origin?.endsWith('Forward')
    );
    this.proposeGroupId = session.pendingPropose?.changeId;
    this.proposeData = session.pendingPropose?.data;
    if (this.proposeGroupId) this.ignoreGridIds.add(this.proposeGroupId);
  }

  mintId(): string {
    return nextChangeId(this.session, this.actor);
  }

  getSharedId(): string {
    if (this.proposeGroupId) return this.proposeGroupId;
    if (!this.sharedChangeId) {
      this.sharedChangeId = this.mintId();
      this.ignoreGridIds.add(this.sharedChangeId);
    }
    return this.sharedChangeId;
  }

  mintBoundaryKey(): string {
    const id = `bk_${this.session.state.nextSugId}`;
    this.session.state.nextSugId += 1;
    return id;
  }

  makeMark(
    kind: string,
    prev?: Readonly<Record<string, unknown>>,
    changeId?: string,
    extra?: Readonly<Record<string, unknown>>
  ): Record<string, unknown> {
    const id = changeId ?? this.proposeGroupId ?? this.getSharedId();
    return {
      at: nextMonotonicCreatedAt(this.session),
      author: this.actor,
      change: id,
      ...(this.proposeGroupId && this.proposeGroupId !== id
        ? { groupId: this.proposeGroupId }
        : {}),
      ...(this.proposeData ? { data: cloneValue(this.proposeData) } : {}),
      kind,
      ...(prev && Object.keys(prev).length > 0
        ? { prev: cloneValue(prev) }
        : {}),
      ...extra,
    };
  }

  refuseGrid(message: string): void {
    if (!this.refusal) {
      this.refusal = emitGridRefusalOnSession(this.session, message);
    }
  }

  refuseSingleText(): void {
    if (!this.refusal) {
      emitRefusal(this.session, {
        code: 'unrepresentable',
        message:
          'Cannot suggest edits inside an element that holds one text node.',
        reasons: ['single-text-element'],
      });
      this.refusal = { allow: false, reason: 'authored-refusal' };
    }
  }

  emit(step: Step): void {
    this.outSteps.push(step);
    if (step.kind !== 'setSelection') {
      this.curDoc = applyStep(this.curDoc, step);
    }
  }

  emitInsertText(
    path: Path,
    offset: number,
    text: string,
    root?: string
  ): void {
    if (!text.length) return;
    this.emit({
      insert: text,
      kind: 'spliceText',
      offset,
      path,
      removed: '',
      ...(root !== undefined ? { root } : {}),
    });
  }

  emitDeleteText(
    path: Path,
    offset: number,
    length: number,
    root?: string
  ): void {
    if (length <= 0) return;
    const node = getNodeAtDoc(this.curDoc, path, root);
    if (!isTextNode(node)) return;
    const removed = node.text.slice(offset, offset + length);
    if (!removed.length) return;
    this.emit({
      insert: '',
      kind: 'spliceText',
      offset,
      path,
      removed,
      ...(root !== undefined ? { root } : {}),
    });
  }

  emitInsertNodes(
    parentPath: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ): void {
    if (!nodes.length) return;
    this.emit({
      index,
      insert: cloneValue(nodes),
      kind: 'spliceChildren',
      path: parentPath,
      removed: [],
      ...(root !== undefined ? { root } : {}),
    });
  }

  emitRemoveNodes(
    parentPath: Path,
    index: number,
    count: number,
    root?: string
  ): void {
    if (count <= 0) return;
    const siblings = getChildrenAt(this.curDoc, parentPath, root);
    const removed = siblings.slice(index, index + count);
    if (!removed.length) return;
    this.emit({
      index,
      insert: [],
      kind: 'spliceChildren',
      path: parentPath,
      removed: cloneValue(removed),
      ...(root !== undefined ? { root } : {}),
    });
  }

  emitRemoveEmptyLeaf(
    parentPath: Path,
    leafIdx: number,
    preferPrev: boolean,
    root?: string
  ): void {
    const siblings = getChildrenAt(this.curDoc, parentPath, root);
    const prev = leafIdx > 0 ? siblings[leafIdx - 1] : undefined;
    const next = siblings[leafIdx + 1];
    const rootOpt = root !== undefined ? { root } : {};
    const coordStep: Step | null =
      isTextNode(prev) && (preferPrev || !isTextNode(next))
        ? {
            kind: 'joinNodes',
            path: [...parentPath, leafIdx],
            position: prev.text.length,
            prevProps: {},
            ...rootOpt,
          }
        : isTextNode(next)
          ? {
              kind: 'joinNodes',
              path: [...parentPath, leafIdx + 1],
              position: 0,
              prevProps: {},
              ...rootOpt,
            }
          : null;
    const stepIdx = this.outSteps.length;
    this.emitRemoveNodes(parentPath, leafIdx, 1, root);
    if (coordStep && this.outSteps.length > stepIdx) {
      this.coordOverrides.set(stepIdx, coordStep);
    }
  }

  emitSetProps(
    path: Path,
    patch: Readonly<Record<string, unknown>>,
    root?: string
  ): void {
    const node = getNodeAtDoc(this.curDoc, path, root);
    if (!node) return;
    const rec = node as Readonly<Record<string, unknown>>;
    const prev: Record<string, unknown> = {};
    const next: Record<string, unknown> = {};
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      const cur = Object.hasOwn(rec, k) ? rec[k] : undefined;
      if (sameValue(cur, v)) continue;
      changed = true;
      if (cur !== undefined) prev[k] = cloneValue(cur);
      if (v !== undefined) next[k] = cloneValue(v);
    }
    if (!changed) return;
    this.emit({
      kind: isTextNode(node) ? 'setLeafMarks' : 'setProps',
      next,
      path,
      prev,
      ...(root !== undefined ? { root } : {}),
    });
  }

  emitSplitNode(
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ): void {
    const node = getNodeAtDoc(this.curDoc, path, root);
    if (!node) return;
    let finalProps: Record<string, unknown>;
    if (props !== undefined) {
      finalProps = cloneValue(props);
    } else if (isTextNode(node)) {
      finalProps = {};
      for (const [k, v] of Object.entries(node)) {
        if (k !== 'text' && v !== undefined) finalProps[k] = cloneValue(v);
      }
    } else {
      finalProps = {};
      for (const [k, v] of Object.entries(node)) {
        if (k !== 'children' && k !== 'id' && v !== undefined) {
          finalProps[k] = cloneValue(v);
        }
      }
    }
    this.emit({
      kind: 'splitNode',
      path,
      position,
      props: finalProps,
      ...(root !== undefined ? { root } : {}),
    });
  }

  emitJoinNodes(path: Path, root?: string): void {
    const idx = path.at(-1) ?? 0;
    if (idx <= 0) return;
    const prevPath = [...path.slice(0, -1), idx - 1];
    const prevNode = getNodeAtDoc(this.curDoc, prevPath, root);
    const curNode = getNodeAtDoc(this.curDoc, path, root);
    if (!prevNode || !curNode) return;
    const position = isTextNode(prevNode)
      ? prevNode.text.length
      : prevNode.children.length;
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(curNode)) {
      if (k !== 'children' && k !== 'text' && v !== undefined) {
        props[k] = cloneValue(v);
      }
    }
    this.emit({
      kind: 'joinNodes',
      path,
      position,
      prevProps: props,
      ...(root !== undefined ? { root } : {}),
    });
  }

  appendMark(path: Path, mark: Record<string, unknown>, root?: string): void {
    const node = getNodeAtDoc(this.curDoc, path, root);
    if (!node) return;
    const next = [...getAuthoredEntries(node), mark];
    this.emitSetProps(path, { authored: next }, root);
  }

  setEntries(
    path: Path,
    entries: ReadonlyArray<Record<string, unknown>>,
    root?: string
  ): void {
    this.emitSetProps(path, { authored: toAuthoredProp(entries) }, root);
  }

  setCaret(pt: Point, root?: string): Point {
    this.redirectedSelection = makeCollapsedTextSel(pt, root);
    return pt;
  }

  mapPathFromClean(path: Path, root?: string): Path | null {
    let cur: Path | null = path;
    for (const entry of this.deltaSteps) {
      if (!cur) return null;
      cur = mapPath(cur, entry.step, root);
    }
    return cur;
  }

  mapPointFromClean(
    pt: Point,
    root?: string,
    assoc: -1 | 1 = 1,
    ignoreBias = false
  ): Point | null {
    let cur: Point | null = pt;
    for (const entry of this.deltaSteps) {
      if (!cur) return null;
      cur = mapPoint(
        cur,
        entry.step,
        root,
        ignoreBias ? assoc : (entry.assocBias ?? assoc)
      );
    }
    return cur;
  }

  mapGapFromClean(
    parentPath: Path,
    index: number,
    root?: string,
    assoc: -1 | 1 = 1
  ): { readonly index: number; readonly parentPath: Path } | null {
    let curParent: Path | null = parentPath;
    let curIdx = index;
    for (let di = 0; di < this.deltaSteps.length; di += 1) {
      const entry = this.deltaSteps[di];
      const s = entry.step;
      const effAssoc = entry.assocBias ?? assoc;
      const sRoot = 'root' in s ? normalizeRoot(s.root) : undefined;
      if (!curParent) return null;
      if (s.kind === 'spliceChildren' && sRoot === root) {
        if (pathEquals(s.path, curParent)) {
          if (curIdx > s.index + s.removed.length) {
            curIdx = curIdx - s.removed.length + s.insert.length;
          } else if (curIdx > s.index) {
            curIdx = effAssoc === -1 ? s.index : s.index + s.insert.length;
          } else if (
            curIdx === s.index &&
            effAssoc === 1 &&
            s.insert.length > 0
          ) {
            curIdx = s.index + s.insert.length;
          }
          continue;
        }
      } else if (s.kind === 'splitNode' && sRoot === root) {
        if (pathEquals(s.path, curParent)) {
          if (
            curIdx > s.position ||
            (effAssoc === 1 && curIdx === s.position)
          ) {
            curParent = [
              ...curParent.slice(0, -1),
              (curParent.at(-1) ?? 0) + 1,
            ];
            curIdx -= s.position;
          }
          continue;
        }
        if (
          s.path.length === curParent.length + 1 &&
          pathEquals(s.path.slice(0, -1), curParent)
        ) {
          const splitIdx = s.path.at(-1) ?? 0;
          if (curIdx > splitIdx) curIdx += 1;
          continue;
        }
      } else if (s.kind === 'joinNodes' && sRoot === root) {
        if (pathEquals(s.path, curParent)) {
          curParent = [
            ...curParent.slice(0, -1),
            Math.max(0, (curParent.at(-1) ?? 1) - 1),
          ];
          curIdx += s.position;
          continue;
        }
        if (
          s.path.length === curParent.length + 1 &&
          pathEquals(s.path.slice(0, -1), curParent)
        ) {
          const joinIdx = s.path.at(-1) ?? 0;
          if (curIdx === joinIdx && joinIdx > 0) {
            let pt: Point | null = {
              offset: s.position,
              path: [...curParent, joinIdx - 1],
            };
            for (let ri = di + 1; ri < this.deltaSteps.length; ri += 1) {
              if (!pt) break;
              const remEntry = this.deltaSteps[ri];
              pt = mapPoint(pt, remEntry.step, root, remEntry.assocBias ?? 1);
            }
            if (pt && pt.path.length > 0) {
              const pParent = pt.path.slice(0, -1);
              const pIdx = pt.path.at(-1) ?? 0;
              const pLen = getChildrenAt(this.curDoc, pParent, root).length;
              return {
                index: Math.max(
                  0,
                  Math.min(pt.offset === 0 ? pIdx : pIdx + 1, pLen)
                ),
                parentPath: pParent,
              };
            }
          }
          if (curIdx > joinIdx) curIdx -= 1;
          continue;
        }
      } else if (s.kind === 'moveNode') {
        const fRoot = normalizeRoot(s.fromRoot);
        const tRoot = normalizeRoot(s.toRoot ?? s.fromRoot);
        if (
          fRoot === root &&
          s.from.length === curParent.length + 1 &&
          pathEquals(s.from.slice(0, -1), curParent)
        ) {
          const fromIdx = s.from.at(-1) ?? 0;
          if (curIdx > fromIdx) curIdx -= 1;
        }
        if (curParent.length > 0) {
          curParent = mapPath(curParent, s, root);
          if (!curParent) return null;
        }
        if (
          tRoot === root &&
          s.to.length === curParent.length + 1 &&
          pathEquals(s.to.slice(0, -1), curParent)
        ) {
          const toIdx = s.to.at(-1) ?? 0;
          if (curIdx > toIdx || (effAssoc === 1 && curIdx === toIdx)) {
            curIdx += 1;
          }
        }
        continue;
      }
      if (curParent.length > 0) {
        curParent = mapPath(curParent, s, root);
      }
    }
    if (!curParent) return null;
    const len = getChildrenAt(this.curDoc, curParent, root).length;
    return {
      index: Math.max(0, Math.min(curIdx, len)),
      parentPath: curParent,
    };
  }

  commuteThroughDelta(
    step: Step,
    root: string | undefined,
    allowCancel: boolean
  ): {
    readonly cancelledEntry?: DeltaEntry;
    readonly nextDelta: DeltaEntry[];
    readonly nextStep: Step | null;
  } | null {
    let cur: Step = step;
    const patchStep = <T extends Step>(base: T, patch: Partial<T>): T =>
      Object.assign({}, base, patch);
    const nextDelta: DeltaEntry[] = [];
    for (let i = 0; i < this.deltaSteps.length; i += 1) {
      const entry = this.deltaSteps[i];
      const d = entry.step;
      const dRoot = 'root' in d ? normalizeRoot(d.root) : undefined;
      if (dRoot !== root) {
        nextDelta.push(entry);
        continue;
      }
      if (d.kind === 'moveNode') return null;
      const effAssoc = entry.assocBias ?? 1;

      if (cur.kind === 'spliceText' && cur.removed.length === 0) {
        const len = cur.insert.length;
        if (d.kind === 'spliceText' && pathEquals(d.path, cur.path)) {
          if (
            cur.offset < d.offset ||
            (cur.offset === d.offset && effAssoc === -1)
          ) {
            nextDelta.push({
              ...entry,
              step: { ...d, offset: d.offset + len },
            });
          } else if (cur.offset >= d.offset + d.removed.length) {
            cur = patchStep(cur, {
              offset: cur.offset - d.removed.length + d.insert.length,
            });
            nextDelta.push(entry);
          } else {
            return null;
          }
          continue;
        }
        if (d.kind === 'splitNode' && pathEquals(d.path, cur.path)) {
          if (
            cur.offset > d.position ||
            (effAssoc === 1 && cur.offset === d.position)
          ) {
            cur = patchStep(cur, {
              offset: cur.offset - d.position,
              path: [...cur.path.slice(0, -1), (cur.path.at(-1) ?? 0) + 1],
            });
            nextDelta.push(entry);
          } else {
            nextDelta.push({
              ...entry,
              step: { ...d, position: d.position + len },
            });
          }
          continue;
        }
        if (
          d.kind === 'joinNodes' &&
          cur.path.length === d.path.length &&
          pathEquals(cur.path.slice(0, -1), d.path.slice(0, -1))
        ) {
          const joinIdx = d.path.at(-1) ?? 0;
          const curIdx = cur.path.at(-1) ?? 0;
          if (curIdx === joinIdx - 1) {
            nextDelta.push({
              ...entry,
              step: { ...d, position: d.position + len },
            });
            continue;
          }
          if (curIdx === joinIdx) {
            cur = patchStep(cur, {
              offset: cur.offset + d.position,
              path: [...d.path.slice(0, -1), joinIdx - 1],
            });
            nextDelta.push(entry);
            continue;
          }
        }
        const np = mapPath(cur.path, d, root);
        if (!np) return null;
        cur = patchStep(cur, { path: np });
        nextDelta.push(entry);
        continue;
      }

      if (cur.kind === 'spliceChildren' && cur.removed.length === 0) {
        const k = cur.insert.length;
        if (d.kind === 'splitNode') {
          if (pathEquals(d.path, cur.path)) {
            if (
              cur.index > d.position ||
              (effAssoc === 1 && cur.index === d.position)
            ) {
              cur = patchStep(cur, {
                index: cur.index - d.position,
                path: [...cur.path.slice(0, -1), (cur.path.at(-1) ?? 0) + 1],
              });
              nextDelta.push(entry);
            } else {
              nextDelta.push({
                ...entry,
                step: { ...d, position: d.position + k },
              });
            }
            continue;
          }
          if (
            d.path.length === cur.path.length + 1 &&
            pathEquals(d.path.slice(0, -1), cur.path)
          ) {
            const splitIdx = d.path.at(-1) ?? 0;
            if (cur.index <= splitIdx) {
              nextDelta.push({
                ...entry,
                step: { ...d, path: [...cur.path, splitIdx + k] },
              });
            } else {
              cur = patchStep(cur, { index: cur.index + 1 });
              nextDelta.push(entry);
            }
            continue;
          }
        } else if (d.kind === 'joinNodes') {
          if (pathEquals(d.path, cur.path)) {
            cur = patchStep(cur, {
              index: cur.index + d.position,
              path: [
                ...cur.path.slice(0, -1),
                Math.max(0, (cur.path.at(-1) ?? 1) - 1),
              ],
            });
            nextDelta.push(entry);
            continue;
          }
          if (
            d.path.length === cur.path.length &&
            pathEquals(d.path.slice(0, -1), cur.path.slice(0, -1)) &&
            (cur.path.at(-1) ?? -1) === (d.path.at(-1) ?? 0) - 1
          ) {
            nextDelta.push({
              ...entry,
              step: { ...d, position: d.position + k },
            });
            continue;
          }
          if (
            d.path.length === cur.path.length + 1 &&
            pathEquals(d.path.slice(0, -1), cur.path)
          ) {
            const joinIdx = d.path.at(-1) ?? 0;
            if (cur.index < joinIdx) {
              nextDelta.push({
                ...entry,
                step: { ...d, path: [...cur.path, joinIdx + k] },
              });
              continue;
            }
            if (cur.index > joinIdx) {
              cur = patchStep(cur, { index: cur.index - 1 });
              nextDelta.push(entry);
              continue;
            }
            return null;
          }
        } else if (
          d.kind === 'spliceChildren' &&
          pathEquals(d.path, cur.path)
        ) {
          if (
            cur.index < d.index ||
            (cur.index === d.index && effAssoc === -1)
          ) {
            nextDelta.push({ ...entry, step: { ...d, index: d.index + k } });
          } else if (cur.index >= d.index + d.removed.length) {
            cur = patchStep(cur, {
              index: cur.index - d.removed.length + d.insert.length,
            });
            nextDelta.push(entry);
          } else {
            return null;
          }
          continue;
        }
        const ncp = cur.path.length > 0 ? mapPath(cur.path, d, root) : cur.path;
        const ndp =
          'path' in d && d.path.length > 0
            ? mapPath(d.path, cur, root)
            : 'path' in d
              ? d.path
              : null;
        if (!ncp || !ndp) return null;
        cur = patchStep(cur, { path: ncp });
        nextDelta.push({ ...entry, step: { ...d, path: ndp } as Step });
        continue;
      }

      if (cur.kind === 'splitNode') {
        if (d.kind === 'splitNode') {
          if (pathEquals(d.path, cur.path)) {
            if (d.position === cur.position) {
              if (!allowCancel) return null;
              for (let r = i + 1; r < this.deltaSteps.length; r += 1) {
                nextDelta.push(this.deltaSteps[r]);
              }
              return { cancelledEntry: entry, nextDelta, nextStep: null };
            }
            if (d.position > cur.position) {
              nextDelta.push({
                ...entry,
                step: {
                  ...d,
                  path: [...d.path.slice(0, -1), (d.path.at(-1) ?? 0) + 1],
                  position: d.position - cur.position,
                },
              });
            } else {
              cur = patchStep(cur, {
                path: [...cur.path.slice(0, -1), (cur.path.at(-1) ?? 0) + 1],
                position: cur.position - d.position,
              });
              nextDelta.push(entry);
            }
            continue;
          }
          if (
            cur.path.length === d.path.length + 1 &&
            pathEquals(cur.path.slice(0, -1), d.path)
          ) {
            const cIdx = cur.path.at(-1) ?? 0;
            if (cIdx < d.position) {
              nextDelta.push({
                ...entry,
                step: { ...d, position: d.position + 1 },
              });
            } else {
              cur = patchStep(cur, {
                path: [
                  ...d.path.slice(0, -1),
                  (d.path.at(-1) ?? 0) + 1,
                  cIdx - d.position,
                ],
              });
              nextDelta.push(entry);
            }
            continue;
          }
          if (
            d.path.length === cur.path.length + 1 &&
            pathEquals(d.path.slice(0, -1), cur.path)
          ) {
            const dIdx = d.path.at(-1) ?? 0;
            if (dIdx < cur.position) {
              cur = patchStep(cur, { position: cur.position + 1 });
              nextDelta.push(entry);
            } else {
              nextDelta.push({
                ...entry,
                step: {
                  ...d,
                  path: [
                    ...cur.path.slice(0, -1),
                    (cur.path.at(-1) ?? 0) + 1,
                    dIdx - cur.position,
                  ],
                },
              });
            }
            continue;
          }
        } else if (d.kind === 'spliceText' && pathEquals(d.path, cur.path)) {
          if (d.offset >= cur.position) {
            nextDelta.push({
              ...entry,
              step: {
                ...d,
                offset: d.offset - cur.position,
                path: [...d.path.slice(0, -1), (d.path.at(-1) ?? 0) + 1],
              },
            });
          } else if (d.offset + d.removed.length <= cur.position) {
            cur = patchStep(cur, {
              position: cur.position - d.removed.length + d.insert.length,
            });
            nextDelta.push(entry);
          } else {
            return null;
          }
          continue;
        } else if (
          d.kind === 'spliceChildren' &&
          pathEquals(d.path, cur.path)
        ) {
          if (d.index >= cur.position) {
            nextDelta.push({
              ...entry,
              step: {
                ...d,
                index: d.index - cur.position,
                path: [...d.path.slice(0, -1), (d.path.at(-1) ?? 0) + 1],
              },
            });
          } else if (d.index + d.removed.length <= cur.position) {
            cur = patchStep(cur, {
              position: cur.position - d.removed.length + d.insert.length,
            });
            nextDelta.push(entry);
          } else {
            return null;
          }
          continue;
        } else if (d.kind === 'joinNodes') {
          if (pathEquals(d.path, cur.path)) {
            cur = patchStep(cur, {
              path: [
                ...d.path.slice(0, -1),
                Math.max(0, (d.path.at(-1) ?? 1) - 1),
              ],
              position: cur.position + d.position,
            });
            nextDelta.push(entry);
            continue;
          }
          if (
            d.path.length === cur.path.length &&
            pathEquals(d.path.slice(0, -1), cur.path.slice(0, -1)) &&
            (cur.path.at(-1) ?? -1) === (d.path.at(-1) ?? 0) - 1
          ) {
            nextDelta.push({
              ...entry,
              step: {
                ...d,
                path: [...d.path.slice(0, -1), (d.path.at(-1) ?? 0) + 1],
                position: d.position - cur.position,
              },
            });
            continue;
          }
          if (
            cur.path.length === d.path.length + 1 &&
            pathEquals(cur.path.slice(0, -1), d.path)
          ) {
            cur = patchStep(cur, {
              path: [
                ...d.path.slice(0, -1),
                Math.max(0, (d.path.at(-1) ?? 1) - 1),
                (cur.path.at(-1) ?? 0) + d.position,
              ],
            });
            nextDelta.push(entry);
            continue;
          }
          if (
            cur.path.length === d.path.length + 1 &&
            pathEquals(cur.path.slice(0, -1), [
              ...d.path.slice(0, -1),
              Math.max(0, (d.path.at(-1) ?? 1) - 1),
            ])
          ) {
            nextDelta.push({
              ...entry,
              step: { ...d, position: d.position + 1 },
            });
            continue;
          }
          if (
            d.path.length === cur.path.length + 1 &&
            pathEquals(d.path.slice(0, -1), cur.path)
          ) {
            const joinIdx = d.path.at(-1) ?? 0;
            if (joinIdx < cur.position) {
              cur = patchStep(cur, { position: cur.position - 1 });
              nextDelta.push(entry);
              continue;
            }
            if (joinIdx > cur.position) {
              nextDelta.push({
                ...entry,
                step: {
                  ...d,
                  path: [
                    ...cur.path.slice(0, -1),
                    (cur.path.at(-1) ?? 0) + 1,
                    joinIdx - cur.position,
                  ],
                },
              });
              continue;
            }
            return null;
          }
        }
        const ncp = mapPath(cur.path, d, root);
        const ndp =
          'path' in d && d.path.length > 0
            ? mapPath(d.path, cur, root)
            : 'path' in d
              ? d.path
              : null;
        if (!ncp || !ndp) return null;
        cur = patchStep(cur, { path: ncp });
        nextDelta.push({ ...entry, step: { ...d, path: ndp } as Step });
        continue;
      }

      return null;
    }
    return { nextDelta, nextStep: cur };
  }

  advanceClean(rawSteps: readonly Step[], emittedStart: number): void {
    const emittedCoord: Step[] = [];
    for (let idx = emittedStart; idx < this.outSteps.length; idx += 1) {
      const s = this.coordOverrides.get(idx) ?? this.outSteps[idx];
      if (isCoordStep(s)) emittedCoord.push(s);
    }
    const rawCoord = rawSteps.filter(isCoordStep);
    for (const raw of rawSteps) {
      if (raw.kind !== 'setSelection') {
        this.cleanDoc = applyStep(this.cleanDoc, raw);
      }
    }
    if (
      this.deltaSteps.length === 0 &&
      rawCoord.length === emittedCoord.length &&
      rawCoord.every((r, idx) => sameValue(r, emittedCoord[idx]))
    ) {
      this.lastPendingJoinKey = null;
      return;
    }
    const inv: DeltaEntry[] = [];
    for (let i = rawCoord.length - 1; i >= 0; i -= 1) {
      const raw = rawCoord[i];
      if (raw.kind === 'joinNodes') {
        inv.push({
          assocBias: -1,
          ...(this.lastPendingJoinKey
            ? {
                joinMarkKey: this.lastPendingJoinKey,
                joinMarkRoot: normalizeRoot(raw.root),
              }
            : {}),
          step: invertStep(raw),
        });
      } else {
        inv.push({ step: invertStep(raw) });
      }
    }
    this.lastPendingJoinKey = null;
    this.deltaSteps = [
      ...inv,
      ...this.deltaSteps,
      ...emittedCoord.map((step) => ({ step })),
    ];
  }

  checkInsideStruckTable(path: Path, root?: string): boolean {
    const isStruckOutside = (node: ElementNode | undefined): boolean =>
      Boolean(
        node &&
        getAuthoredEntries(node).some((m) => {
          if (m.kind !== 'delete') return false;
          const cid = getMarkChangeId(m);
          return !(cid && this.ignoreGridIds.has(cid));
        })
      );
    const anc = findTableAncestors(this.curDoc, path, root);
    if (
      isStruckOutside(anc.table) ||
      isStruckOutside(anc.row) ||
      isStruckOutside(anc.cell)
    ) {
      this.refuseGrid(GRID_DELETED_MESSAGE);
      return true;
    }
    return false;
  }

  refuseTablePendingOrStruck(
    tableNode: ElementNode,
    opts?: {
      readonly checkStruckRowOnly?: boolean;
      readonly pendingBeforeStruck?: boolean;
    }
  ): boolean {
    const pending = getTableGridPending(tableNode, this.ignoreGridIds);
    if (opts?.pendingBeforeStruck) {
      if (hasAnyPendingGrid(pending)) {
        this.refuseGrid(GRID_PENDING_MESSAGE);
        return true;
      }
      if (pending.hasStruckTable) {
        this.refuseGrid(GRID_DELETED_MESSAGE);
        return true;
      }
      return false;
    }
    if (pending.hasStruckTable) {
      this.refuseGrid(GRID_DELETED_MESSAGE);
      return true;
    }
    if (
      opts?.checkStruckRowOnly &&
      pending.hasStruckRow &&
      !pending.hasPendingColumn &&
      !pending.hasPendingColumnWidths &&
      !pending.hasPendingSpan
    ) {
      this.refuseGrid(GRID_DELETED_MESSAGE);
      return true;
    }
    if (hasAnyPendingGrid(pending)) {
      this.refuseGrid(GRID_PENDING_MESSAGE);
      return true;
    }
    return false;
  }

  mergeAdjacentEqualLeaves(
    parentPath: Path,
    anchorIdx: number,
    root: string | undefined,
    caret: Point
  ): Point {
    let pt = caret;
    const parent = getNodeAtDoc(this.curDoc, parentPath, root);
    if (!parent || !isElementNode(parent)) return pt;
    const sameMarks = (a: TextNode, b: TextNode): boolean => {
      if (!samePropsObj(nonReviewLeafProps(a), nonReviewLeafProps(b))) {
        return false;
      }
      const ma = getAuthoredEntries(a);
      const mb = getAuthoredEntries(b);
      return (
        ma.length === mb.length &&
        ma.every(
          (e, i) =>
            e.kind === mb[i].kind &&
            getMarkChangeId(e) === getMarkChangeId(mb[i]) &&
            getMarkAuthor(e) === getMarkAuthor(mb[i]) &&
            e.key === mb[i].key
        )
      );
    };
    const leftIdx = Math.max(0, anchorIdx - 1);
    const rightIdx = Math.min(parent.children.length - 1, anchorIdx + 1);
    for (let i = rightIdx; i > leftIdx; i -= 1) {
      const liveParent = getNodeAtDoc(this.curDoc, parentPath, root);
      if (!liveParent || !isElementNode(liveParent)) break;
      const left = liveParent.children[i - 1];
      const right = liveParent.children[i];
      if (isTextNode(left) && isTextNode(right) && sameMarks(left, right)) {
        const leftLen = left.text.length;
        const leftPath = [...parentPath, i - 1];
        const rightPath = [...parentPath, i];
        this.emitJoinNodes(rightPath, root);
        if (pathEquals(pt.path, rightPath)) {
          pt = { offset: leftLen + pt.offset, path: leftPath };
        }
      }
    }
    return pt;
  }

  markSubtreeDeleted(
    nodePath: Path,
    root: string | undefined,
    changeId: string,
    sharedDeleteMark?: Record<string, unknown>
  ): void {
    const cur = getNodeAtDoc(this.curDoc, nodePath, root);
    if (!cur) return;
    const existing = getAuthoredEntries(cur);
    if (
      isTextNode(cur) &&
      nodePath.length > 0 &&
      existing.length > 0 &&
      existing.every(
        (m) => m.kind === 'insert' && getMarkAuthor(m) === this.actor
      )
    ) {
      const parentPath = nodePath.slice(0, -1);
      const parent = getNodeAtDoc(this.curDoc, parentPath, root);
      if (parent && isElementNode(parent) && parent.children.length > 1) {
        this.emitRemoveNodes(parentPath, nodePath.at(-1) ?? 0, 1, root);
        return;
      }
    }
    const delMark =
      sharedDeleteMark ?? this.makeMark('delete', undefined, changeId);
    const alreadyMarked = existing.some(
      (m) =>
        m.kind === 'delete' &&
        (getMarkChangeId(m) === changeId ||
          (m.move === undefined && getMarkAuthor(m) === this.actor))
    );
    if (!alreadyMarked) {
      this.appendMark(nodePath, delMark, root);
    }
    if (isTablePart(cur)) return;
    if (isElementNode(cur)) {
      for (let i = cur.children.length - 1; i >= 0; i -= 1) {
        this.markSubtreeDeleted([...nodePath, i], root, changeId, delMark);
      }
      const updated = getNodeAtDoc(this.curDoc, nodePath, root);
      if (updated && isElementNode(updated) && updated.children.length > 1) {
        this.mergeAdjacentEqualLeaves(
          nodePath,
          updated.children.length - 1,
          root,
          { offset: 0, path: [...nodePath, 0] }
        );
      }
    }
  }

  markInsertedSubtree(node: Descendant, groupId: string): Descendant {
    if (isTextNode(node)) {
      return {
        ...node,
        authored: [
          ...getAuthoredEntries(node),
          this.makeMark('insert', undefined, groupId),
        ],
      };
    }
    if (isElementNode(node)) {
      return {
        ...node,
        children: node.children.map((ch) =>
          this.markInsertedSubtree(ch, groupId)
        ),
      };
    }
    return node;
  }

  markEmptiedAncestorsDeleted(
    startAncPath: Path,
    minDepth: number,
    root: string | undefined,
    groupId: string
  ): void {
    for (
      let ancPath = startAncPath;
      ancPath.length >= minDepth;
      ancPath = ancPath.slice(0, -1)
    ) {
      const ancNode = getNodeAtDoc(this.curDoc, ancPath, root);
      if (
        !ancNode ||
        !isElementNode(ancNode) ||
        isTableElement(ancNode) ||
        isTargetLocked(this.session, ancPath, root) ||
        !ancNode.children.every((ch) => isStruckNode(ch))
      ) {
        break;
      }
      if (
        !getAuthoredEntries(ancNode).some(
          (m) => m.kind === 'delete' && getMarkChangeId(m) === groupId
        )
      ) {
        this.appendMark(
          ancPath,
          this.makeMark('delete', undefined, groupId),
          root
        );
      }
    }
  }

  appendJoinMark(
    path: Path,
    root: string | undefined,
    forcedId?: string
  ): void {
    const node = getNodeAtDoc(this.curDoc, path, root);
    if (!node || !isElementNode(node) || hasAuthoredKind(node, 'join')) return;
    const key = this.mintBoundaryKey();
    this.lastPendingJoinKey = key;
    this.appendMark(
      path,
      this.makeMark('join', undefined, forcedId, { key }),
      root
    );
  }

  removePendingJoinByKey(key: string, root: string | undefined): void {
    const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (!isElementNode(n)) continue;
        const p = [...prefix, i];
        const entries = getAuthoredEntries(n);
        const idx = entries.findIndex(
          (m) => m.kind === 'join' && m.key === key
        );
        if (idx !== -1) {
          this.setEntries(
            p,
            entries.filter((_, ei) => ei !== idx),
            root
          );
          return true;
        }
        if (walk(n.children, p)) return true;
      }
      return false;
    };
    walk(getDocRootNodes(this.curDoc, root), []);
  }

  makeInsertedEmptyPara(changeId: string): ElementNode {
    return {
      authored: [this.makeMark('insert', undefined, changeId)],
      children: [
        { authored: [this.makeMark('insert', undefined, changeId)], text: '' },
      ],
      type: 'paragraph',
    };
  }

  buildFormatMarks(
    curNode: Readonly<Record<string, unknown>>,
    props: Readonly<Record<string, unknown>>,
    sharedId: string
  ): {
    readonly changed: boolean;
    readonly nextAuthored: Array<Record<string, unknown>>;
    readonly nextProps: Record<string, unknown>;
  } {
    const existing = getAuthoredEntries(curNode).map(cloneValue);
    const nextProps: Record<string, unknown> = {};
    let changed = false;
    const normalizeFalse = isTextNode(curNode);
    const normVal = (v: unknown) =>
      normalizeFalse && v === false ? undefined : v;
    const orderedKeys = Object.keys(props).sort((a, b) =>
      a === 'type' ? -1 : b === 'type' ? 1 : 0
    );
    for (const k of orderedKeys) {
      if (!isSafePropKey(k)) continue;
      const prevNorm = normVal(
        Object.hasOwn(curNode, k) ? curNode[k] : undefined
      );
      const rawNext = props[k];
      const nextNorm = normVal(rawNext);
      if (sameValue(prevNorm, nextNorm)) continue;
      changed = true;
      nextProps[k] = rawNext;

      let ownIdx = -1;
      let priorFormatId: string | undefined;
      for (let i = existing.length - 1; i >= 0; i -= 1) {
        const m = existing[i];
        if (!isFormatMark(m) || m.key !== k) continue;
        priorFormatId ??= getMarkChangeId(m) || undefined;
        if (getMarkAuthor(m) === this.actor) {
          ownIdx = i;
          break;
        }
      }
      if (ownIdx >= 0) {
        const ownMark = existing[ownIdx];
        if (
          sameValue(normVal(readMarkBeforeValue(ownMark, k).value), nextNorm)
        ) {
          existing.splice(ownIdx, 1);
        } else {
          existing[ownIdx] = {
            ...ownMark,
            ...(isTableRowElement(curNode) && k === 'height'
              ? { change: sharedId }
              : {}),
            write: toFormatWrite(nextNorm),
          };
        }
        continue;
      }

      existing.push(
        this.makeMark(
          'format',
          prevNorm === undefined ? undefined : { [k]: prevNorm },
          sharedId,
          {
            ...(priorFormatId ? { after: priorFormatId } : {}),
            ...(prevNorm === undefined ? {} : { before: prevNorm }),
            key: k,
            write: toFormatWrite(nextNorm),
          }
        )
      );
    }
    return { changed, nextAuthored: existing, nextProps };
  }

  handleTextDelete(
    path: Path,
    offset: number,
    length: number,
    root: string | undefined
  ): Point | null {
    if (this.refusal || length <= 0) return null;
    if (isTargetLocked(this.session, path, root)) return null;
    if (this.checkInsideStruckTable(path, root)) return null;
    const leaf = getNodeAtDoc(this.curDoc, path, root);
    if (!leaf || !isTextNode(leaf)) return null;
    const parentPath = path.slice(0, -1);
    const leafIdx = path.at(-1) ?? 0;
    const parent = getNodeAtDoc(this.curDoc, parentPath, root);
    if (!parent || !isElementNode(parent)) return null;
    if (this.proposing && isSingleTextElement(this.editor, parent.type)) {
      this.refuseSingleText();
      return null;
    }

    const start = Math.max(0, Math.min(offset, leaf.text.length));
    const end = Math.max(start, Math.min(offset + length, leaf.text.length));
    const delLen = end - start;
    const overflow = Math.max(0, offset + length - leaf.text.length);
    const continueOverflow = (pt: Point | null): Point | null => {
      if (overflow <= 0 || this.refusal) return pt;
      if (pt) {
        const ptLeaf = getNodeAtDoc(this.curDoc, pt.path, root);
        if (
          isTextNode(ptLeaf) &&
          !isStruckNode(ptLeaf) &&
          pt.offset < ptLeaf.text.length
        ) {
          return this.handleTextDelete(pt.path, pt.offset, overflow, root);
        }
      }
      const liveParent = getNodeAtDoc(this.curDoc, parentPath, root);
      if (!liveParent || !isElementNode(liveParent)) return pt;
      const nextIdx =
        (pt && pathEquals(pt.path.slice(0, -1), parentPath)
          ? (pt.path.at(-1) ?? leafIdx)
          : leafIdx) + 1;
      for (let i = nextIdx; i < liveParent.children.length; i += 1) {
        const sib = liveParent.children[i];
        if (!isTextNode(sib) || isStruckNode(sib)) continue;
        return this.handleTextDelete([...parentPath, i], 0, overflow, root);
      }
      if (parentPath.length > 0) {
        const gp = parentPath.slice(0, -1);
        const nextBlockPath = [...gp, (parentPath.at(-1) ?? 0) + 1];
        const nextBlock = getNodeAtDoc(this.curDoc, nextBlockPath, root);
        if (isElementNode(nextBlock) && hasAuthoredKind(nextBlock, 'join')) {
          for (let i = 0; i < nextBlock.children.length; i += 1) {
            const sib = nextBlock.children[i];
            if (!isTextNode(sib) || isStruckNode(sib)) continue;
            return this.handleTextDelete(
              [...nextBlockPath, i],
              0,
              overflow,
              root
            );
          }
        }
      }
      return pt;
    };
    if (delLen <= 0) {
      return overflow > 0
        ? continueOverflow({ offset: start, path })
        : { offset: start, path };
    }

    if (isStruckNode(leaf)) {
      if (delLen === 1) {
        const liveNeighbor = findNearestLiveLeafInParent(
          this.curDoc,
          parentPath,
          leafIdx,
          this.preferForward ? 1 : -1,
          root
        );
        if (liveNeighbor) {
          const targetOff = this.preferForward
            ? 0
            : liveNeighbor.leaf.text.length - 1;
          if (!this.proposing) {
            this.emitDeleteText(liveNeighbor.path, targetOff, 1, root);
            return this.setCaret(
              { offset: targetOff, path: liveNeighbor.path },
              root
            );
          }
          return this.handleTextDelete(liveNeighbor.path, targetOff, 1, root);
        }
      }
      const pt: Point = this.preferForward
        ? { offset: end, path }
        : { offset: start, path };
      return this.setCaret(pt, root);
    }

    if (!this.proposing) {
      this.emitDeleteText(path, start, delLen, root);
      if (
        start === 0 &&
        delLen === leaf.text.length &&
        hasAuthoredKind(leaf, 'insert')
      ) {
        const remaining = getAuthoredEntries(leaf).filter(
          (e) => e.kind !== 'insert'
        );
        this.setEntries(path, remaining, root);
        this.clearStoredMarks = true;
      }
      return continueOverflow({ offset: start, path });
    }

    const leafEntries = getAuthoredEntries(leaf);
    const lastEntry = leafEntries.at(-1);
    const isOwnInsertLeaf =
      lastEntry !== undefined &&
      leafEntries.every((m) => m.kind === 'insert') &&
      getMarkAuthor(lastEntry) === this.actor;
    if (isOwnInsertLeaf) {
      this.emitDeleteText(path, start, delLen, root);
      if (delLen === leaf.text.length) {
        if (parent.children.length > 1) {
          this.emitRemoveEmptyLeaf(parentPath, leafIdx, true, root);
          const afterParent = getNodeAtDoc(this.curDoc, parentPath, root);
          if (afterParent && isElementNode(afterParent)) {
            const prev =
              leafIdx > 0 ? afterParent.children[leafIdx - 1] : undefined;
            const nextLeaf = afterParent.children[leafIdx];
            let pt: Point =
              prev && isTextNode(prev)
                ? {
                    offset: prev.text.length,
                    path: [...parentPath, leafIdx - 1],
                  }
                : nextLeaf && isTextNode(nextLeaf)
                  ? { offset: 0, path: [...parentPath, leafIdx] }
                  : { offset: 0, path: [...parentPath, 0] };
            pt = this.mergeAdjacentEqualLeaves(
              parentPath,
              Math.max(0, leafIdx - 1),
              root,
              pt
            );
            return continueOverflow(this.setCaret(pt, root));
          }
        } else {
          const erasedId = getMarkChangeId(lastEntry);
          if (erasedId && !this.sharedChangeId && !this.proposeGroupId) {
            this.sharedChangeId = erasedId;
            this.ignoreGridIds.add(erasedId);
          }
          const remaining = leafEntries.slice(0, -1);
          this.setEntries(path, remaining, root);
        }
      }
      return continueOverflow(this.setCaret({ offset: start, path }, root));
    }

    const deletedText = leaf.text.slice(start, end);
    const nextSib = parent.children[leafIdx + 1];
    const prevSib = leafIdx > 0 ? parent.children[leafIdx - 1] : undefined;
    const isOwnAdjacentDelete = (sib: unknown): sib is TextNode => {
      if (!isTextNode(sib) || this.isPaste) return false;
      if (getSingleInlineAuthor(sib, 'delete') !== this.actor) return false;
      if (!samePropsObj(nonReviewLeafProps(sib), nonReviewLeafProps(leaf))) {
        return false;
      }
      const mark = getAuthoredEntries(sib)[0];
      if (!mark || mark.move !== undefined) return false;
      if (
        this.proposeGroupId &&
        getMarkChangeId(mark) !== this.proposeGroupId
      ) {
        return false;
      }
      return sameValue(
        isPlainRecord(mark.data) ? mark.data : undefined,
        this.proposeData
      );
    };

    if (
      end === leaf.text.length &&
      leafEntries.length === 0 &&
      isOwnAdjacentDelete(nextSib)
    ) {
      const nextPath = [...parentPath, leafIdx + 1];
      this.emitDeleteText(path, start, delLen, root);
      this.emitInsertText(nextPath, 0, deletedText, root);
      if (start === 0 && parent.children.length > 1) {
        this.emitRemoveEmptyLeaf(parentPath, leafIdx, false, root);
        const pt: Point = isTextNode(prevSib)
          ? {
              offset: prevSib.text.length,
              path: [...parentPath, leafIdx - 1],
            }
          : { offset: 0, path: [...parentPath, leafIdx] };
        return continueOverflow(this.setCaret(pt, root));
      }
      return continueOverflow(this.setCaret({ offset: start, path }, root));
    }

    if (
      start === 0 &&
      leafEntries.length === 0 &&
      isOwnAdjacentDelete(prevSib)
    ) {
      const prevPath = [...parentPath, leafIdx - 1];
      const prevLen = prevSib.text.length;
      const afterStruck: Point = {
        offset: prevLen + deletedText.length,
        path: prevPath,
      };
      this.emitInsertText(prevPath, prevLen, deletedText, root);
      this.emitDeleteText(path, 0, delLen, root);
      if (end === leaf.text.length && parent.children.length > 1) {
        this.emitRemoveEmptyLeaf(parentPath, leafIdx, true, root);
        return continueOverflow(this.setCaret(afterStruck, root));
      }
      return continueOverflow(this.setCaret({ offset: 0, path }, root));
    }

    const hasSuffix = end < leaf.text.length;
    if (hasSuffix) this.emitSplitNode(path, end, undefined, root);
    if (start > 0) this.emitSplitNode(path, start, undefined, root);
    const struckIndex = start > 0 ? leafIdx + 1 : leafIdx;
    const struckPath = [...parentPath, struckIndex];
    this.appendMark(struckPath, this.makeMark('delete'), root);
    const struckEnd: Point = { offset: delLen, path: struckPath };
    let pt: Point = { offset: start, path };
    if (this.preferForward) {
      pt = hasSuffix
        ? { offset: 0, path: [...parentPath, struckIndex + 1] }
        : struckEnd;
    } else if (start === 0 && !hasSuffix && prevSib && isTextNode(prevSib)) {
      pt = { offset: prevSib.text.length, path: [...parentPath, leafIdx - 1] };
    }
    if (overflow > 0) {
      let handledOverflow = false;
      const liveParent = getNodeAtDoc(this.curDoc, parentPath, root);
      if (liveParent && isElementNode(liveParent)) {
        for (let i = struckIndex + 1; i < liveParent.children.length; i += 1) {
          const sib = liveParent.children[i];
          if (!isTextNode(sib) || isStruckNode(sib)) continue;
          this.handleTextDelete([...parentPath, i], 0, overflow, root);
          handledOverflow = true;
          break;
        }
      }
      if (!handledOverflow && parentPath.length > 0) {
        const gp = parentPath.slice(0, -1);
        const nextBlockPath = [...gp, (parentPath.at(-1) ?? 0) + 1];
        const nextBlock = getNodeAtDoc(this.curDoc, nextBlockPath, root);
        if (isElementNode(nextBlock) && hasAuthoredKind(nextBlock, 'join')) {
          for (let i = 0; i < nextBlock.children.length; i += 1) {
            const sib = nextBlock.children[i];
            if (!isTextNode(sib) || isStruckNode(sib)) continue;
            this.handleTextDelete([...nextBlockPath, i], 0, overflow, root);
            break;
          }
        }
      }
    }
    return this.setCaret(pt, root);
  }

  lastInsertBridge: Step[] | null = null;

  handleTextInsert(
    path: Path,
    offset: number,
    text: string,
    root: string | undefined
  ): Point | null {
    this.lastInsertBridge = null;
    if (this.refusal || !text.length) return null;
    if (isTargetLocked(this.session, path, root)) return null;
    if (this.checkInsideStruckTable(path, root)) return null;

    const blockPath = findBlockAncestorPath(
      this.editor,
      this.curDoc,
      path,
      root
    );
    const curBlock = getNodeAtDoc(this.curDoc, blockPath, root);
    if (isStruckBlockWithoutJoin(curBlock)) {
      const prevLive = findNearestLiveBlock(
        this.editor,
        this.curDoc,
        blockPath,
        -1,
        root
      );
      if (prevLive) {
        const endPt = findLiveEndPoint(this.curDoc, prevLive, root);
        if (endPt) {
          return this.handleTextInsert(endPt.path, endPt.offset, text, root);
        }
      }
      const nextLive = findNearestLiveBlock(
        this.editor,
        this.curDoc,
        blockPath,
        1,
        root
      );
      const startPt =
        nextLive && findFirstTextPoint(this.curDoc, nextLive, root);
      if (startPt) {
        return this.handleTextInsert(startPt.path, startPt.offset, text, root);
      }
      const bp = blockPath.slice(0, -1);
      const bIdx = blockPath.at(-1) ?? 0;
      const newPara: ElementNode = this.proposing
        ? (() => {
            const ins = this.makeMark('insert');
            return {
              authored: [ins],
              children: [{ authored: [ins], text }],
              type: 'paragraph',
            };
          })()
        : { children: [{ text }], type: 'paragraph' };
      this.emitInsertNodes(bp, bIdx, [newPara], root);
      return this.setCaret(
        { offset: text.length, path: [...bp, bIdx, 0] },
        root
      );
    }

    const leaf = getNodeAtDoc(this.curDoc, path, root);
    if (!leaf || !isTextNode(leaf)) return null;
    const parentPath = path.slice(0, -1);
    const leafIdx = path.at(-1) ?? 0;
    const parent = getNodeAtDoc(this.curDoc, parentPath, root);
    if (!parent || !isElementNode(parent)) return null;
    if (this.proposing && isSingleTextElement(this.editor, parent.type)) {
      this.refuseSingleText();
      return null;
    }

    const clampedOff = Math.max(0, Math.min(offset, leaf.text.length));
    const struck = isStruckNode(leaf);
    let baseProps = nonReviewLeafProps(leaf);
    if (
      struck &&
      Object.keys(baseProps).length === 0 &&
      clampedOff > 0 &&
      clampedOff < leaf.text.length
    ) {
      const nextLive = findNearestLiveLeafInParent(
        this.curDoc,
        parentPath,
        leafIdx,
        1,
        root
      );
      if (nextLive && pathEquals(nextLive.path.slice(0, -1), parentPath)) {
        const nextMarks = nonReviewLeafProps(nextLive.leaf);
        if (Object.keys(nextMarks).length > 0) baseProps = nextMarks;
      }
    }

    const makeInsertedLeaf = (
      outerInsertions: ReadonlyArray<Record<string, unknown>> = []
    ): TextNode =>
      this.proposing
        ? {
            ...baseProps,
            authored: [...outerInsertions, this.makeMark('insert')],
            text,
          }
        : { ...baseProps, text };

    const matchesInsertion = (mark: Record<string, unknown>) =>
      getMarkAuthor(mark) === this.actor &&
      (!this.proposeGroupId || getMarkChangeId(mark) === this.proposeGroupId) &&
      sameValue(
        isPlainRecord(mark.data) ? mark.data : undefined,
        this.proposeData
      );

    const canExtend = (node: TextNode): boolean => {
      if (this.isPaste) return false;
      if (!samePropsObj(nonReviewLeafProps(node), baseProps)) return false;
      const entries = getAuthoredEntries(node);
      if (!this.proposing) return entries.length === 0;
      const last = entries.at(-1);
      if (!last || entries.some((m) => m.kind !== 'insert')) return false;
      return node === leaf
        ? matchesInsertion(last)
        : entries.every(matchesInsertion);
    };

    const insertBeside = (after: boolean): Point => {
      const index = leafIdx + (after ? 1 : -1);
      const sibling = parent.children[index];
      const rootField = root !== undefined ? { root } : {};
      if (isTextNode(sibling) && canExtend(sibling)) {
        const target = [...parentPath, index];
        const start = after ? 0 : sibling.text.length;
        this.emitInsertText(target, start, text, root);
        if (after && clampedOff === leaf.text.length) {
          this.lastInsertBridge = [
            {
              kind: 'splitNode',
              path,
              position: clampedOff,
              props: {},
              ...rootField,
            },
            {
              kind: 'joinNodes',
              path: [...parentPath, leafIdx + 2],
              position: text.length,
              prevProps: {},
              ...rootField,
            },
          ];
        } else if (!after && clampedOff === 0) {
          this.lastInsertBridge = [
            {
              kind: 'splitNode',
              path,
              position: text.length,
              props: {},
              ...rootField,
            },
            {
              kind: 'joinNodes',
              path,
              position: sibling.text.length,
              prevProps: {},
              ...rootField,
            },
          ];
        }
        return this.setCaret(
          { offset: start + text.length, path: target },
          root
        );
      }
      const at = after ? index : leafIdx;
      this.emitInsertNodes(parentPath, at, [makeInsertedLeaf()], root);
      if (after && clampedOff === leaf.text.length) {
        this.lastInsertBridge = [
          {
            kind: 'splitNode',
            path,
            position: clampedOff,
            props: {},
            ...rootField,
          },
        ];
      } else if (!after && clampedOff === 0) {
        this.lastInsertBridge = [
          {
            kind: 'splitNode',
            path,
            position: text.length,
            props: {},
            ...rootField,
          },
        ];
      }
      return this.setCaret(
        { offset: text.length, path: [...parentPath, at] },
        root
      );
    };

    if (struck) {
      if (this.isPaste) {
        return insertBeside(clampedOff >= leaf.text.length);
      }
      if (clampedOff >= leaf.text.length) {
        return insertBeside(true);
      }
      if (clampedOff === 0) return insertBeside(false);
      this.emitSplitNode(path, clampedOff, undefined, root);
      this.emitInsertNodes(parentPath, leafIdx + 1, [makeInsertedLeaf()], root);
      return this.setCaret(
        { offset: text.length, path: [...parentPath, leafIdx + 1] },
        root
      );
    }

    if (!this.proposing) {
      this.emitInsertText(path, clampedOff, text, root);
      return this.setCaret({ offset: clampedOff + text.length, path }, root);
    }

    if (canExtend(leaf)) {
      this.emitInsertText(path, clampedOff, text, root);
      return this.setCaret({ offset: clampedOff + text.length, path }, root);
    }

    if (leaf.text.length === 0 && getAuthoredEntries(leaf).length === 0) {
      this.emitSetProps(
        path,
        { ...baseProps, authored: [this.makeMark('insert')] },
        root
      );
      this.emitInsertText(path, 0, text, root);
      return this.setCaret({ offset: text.length, path }, root);
    }

    if (clampedOff === 0) return insertBeside(false);
    if (clampedOff >= leaf.text.length) return insertBeside(true);
    this.emitSplitNode(path, clampedOff, undefined, root);
    const outerInsertions = getAuthoredEntries(leaf).filter(
      (m) => m.kind === 'insert'
    );
    this.emitInsertNodes(
      parentPath,
      leafIdx + 1,
      [makeInsertedLeaf(outerInsertions)],
      root
    );
    const rootField = root !== undefined ? { root } : {};
    this.lastInsertBridge = [
      {
        kind: 'splitNode',
        path,
        position: clampedOff + text.length,
        props: {},
        ...rootField,
      },
      {
        kind: 'splitNode',
        path,
        position: clampedOff,
        props: {},
        ...rootField,
      },
    ];
    return this.setCaret(
      { offset: text.length, path: [...parentPath, leafIdx + 1] },
      root
    );
  }

  handleRemoveNodes(
    parentPath: Path,
    index: number,
    count: number,
    root: string | undefined
  ): void {
    if (this.refusal || count <= 0) return;
    const parentBefore =
      parentPath.length === 0
        ? null
        : getNodeAtDoc(this.curDoc, parentPath, root);

    if (!this.proposing) {
      if (
        parentPath.length > 0 &&
        this.checkInsideStruckTable(parentPath, root)
      ) {
        return;
      }
      for (let off = 0; off < count; off += 1) {
        if (this.checkInsideStruckTable([...parentPath, index + off], root)) {
          return;
        }
      }
      this.emitRemoveNodes(parentPath, index, count, root);
      return;
    }

    const siblingsBefore = getChildrenAt(this.curDoc, parentPath, root);
    if (
      siblingsBefore
        .slice(index, index + count)
        .some(
          (node) =>
            isElementNode(node) && node.children.some(containsTableElement)
        )
    ) {
      this.refuseGrid(GRID_CONTAINER_MESSAGE);
      return;
    }
    if (
      this.txCellSpanExpanded &&
      parentBefore &&
      (isTableElement(parentBefore) || isTableRowElement(parentBefore))
    ) {
      this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
      return;
    }
    if (parentBefore && isTableElement(parentBefore)) {
      if (
        !hasAuthoredKind(parentBefore, 'insert') &&
        rowRemovalBreaksVerticalSpan(parentBefore, index, count)
      ) {
        this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
        return;
      }
      const pending = getTableGridPending(parentBefore, this.ignoreGridIds);
      const targetRow = parentBefore.children[index];
      const ownInsertedRowWithOther =
        targetRow &&
        isTableRowElement(targetRow) &&
        hasAuthoredKind(targetRow, 'insert') &&
        hasOtherAuthorMarksInSubtree(targetRow, this.actor, this.ignoreGridIds);
      const hasStruckOutside = parentBefore.children
        .slice(index, index + count)
        .some((row) =>
          getAuthoredEntries(row).some((m) => {
            if (m.kind !== 'delete') return false;
            const cid = getMarkChangeId(m);
            return !(cid && this.ignoreGridIds.has(cid));
          })
        );
      if (hasStruckOutside) {
        this.refuseGrid(GRID_DELETED_MESSAGE);
        return;
      }
      if (
        ownInsertedRowWithOther ||
        pending.hasPendingSpan ||
        (pending.hasPendingColumnWidths && !pending.hasStruckCell)
      ) {
        this.refuseGrid(GRID_PENDING_MESSAGE);
        return;
      }
      const tableKey = `${root ?? ''}:${parentPath.join(',')}`;
      const removedSlice = parentBefore.children.slice(index, index + count);
      const prevRec = this.txTableRemovedRows.get(tableKey);
      this.txTableRemovedRows.set(tableKey, {
        cols: Math.max(prevRec?.cols ?? 0, tableRowsGridWidth(removedSlice)),
        rows: (prevRec?.rows ?? 0) + count,
      });
    } else if (parentBefore && isTableRowElement(parentBefore)) {
      const tablePath = parentPath.slice(0, -1);
      const tableNode = getNodeAtDoc(this.curDoc, tablePath, root);
      if (tableNode && isTableElement(tableNode)) {
        const cell = parentBefore.children[index];
        if (
          getSingleInlineAuthor(cell, 'insert') === this.actor &&
          !hasOtherAuthorMarksInSubtree(cell, this.actor)
        ) {
          const id = getMarkChangeId(getAuthoredEntries(cell)[0]);
          if (id && !hasAuthoredKind(tableNode, 'insert')) {
            this.withdrawingColumn = id;
            this.ignoreGridIds.add(id);
          }
        }
        if (
          this.refuseTablePendingOrStruck(tableNode, {
            checkStruckRowOnly: true,
          })
        ) {
          return;
        }
      }
    } else {
      for (let off = 0; off < count; off += 1) {
        const cand = getNodeAtDoc(
          this.curDoc,
          [...parentPath, index + off],
          root
        );
        if (
          isTableElement(cand) &&
          this.refuseTablePendingOrStruck(cand, { pendingBeforeStruck: true })
        ) {
          return;
        }
      }
    }

    const sharedDelId = this.getSharedId();
    let keptNodeIdx = -1;
    for (let off = count - 1; off >= 0; off -= 1) {
      const targetIdx = index + off;
      const targetPath = [...parentPath, targetIdx];
      if (isTargetLocked(this.session, targetPath, root)) continue;
      const curNode = getNodeAtDoc(this.curDoc, targetPath, root);
      if (!curNode) continue;
      const parentChildCount = getChildrenAt(
        this.curDoc,
        parentPath,
        root
      ).length;

      if (
        isTextNode(curNode) &&
        curNode.text.length === 0 &&
        parentChildCount > 1
      ) {
        this.emitRemoveNodes(parentPath, targetIdx, 1, root);
        continue;
      }
      if (
        getSingleInlineAuthor(curNode, 'insert') === this.actor &&
        !hasOtherAuthorMarksInSubtree(
          curNode,
          this.actor,
          this.ignoreGridIds
        ) &&
        parentChildCount > 1
      ) {
        this.emitRemoveNodes(parentPath, targetIdx, 1, root);
        continue;
      }

      if (
        isElementNode(curNode) &&
        (isTablePart(curNode) || !isVoidElementLike(this.editor, curNode))
      ) {
        const effSelBefore = this.getEffectiveSelectionBefore();
        const isHangingEmptyBlockDelete = Boolean(
          effSelBefore?.kind === 'text' &&
          !isCollapsedTextSel(effSelBefore) &&
          normalizeRoot(effSelBefore.root) === root &&
          isPathPrefix(
            targetPath,
            orderRangePoints(effSelBefore.anchor, effSelBefore.focus)[0].path
          )
        );
        if (
          count === 1 &&
          targetIdx > 0 &&
          isHangingEmptyBlockDelete &&
          isEmptyTextBlock(curNode) &&
          !isStruckNode(curNode) &&
          !hasAuthoredKind(curNode, 'join') &&
          !isBlockContainerElement(this.editor, curNode) &&
          !isRequiredPrefixSlot(
            this.editor,
            this.curDoc,
            parentPath,
            targetIdx,
            root
          )
        ) {
          const prevSib = getChildrenAt(this.curDoc, parentPath, root)[
            targetIdx - 1
          ];
          if (
            isElementNode(prevSib) &&
            !isStruckNode(prevSib) &&
            !isVoidElementLike(this.editor, prevSib) &&
            !isTableElement(prevSib) &&
            !isBlockContainerElement(this.editor, prevSib) &&
            prevSib.type === curNode.type
          ) {
            this.appendJoinMark(targetPath, root, sharedDelId);
            keptNodeIdx = targetIdx;
            continue;
          }
        }
        if (
          isRequiredPrefixSlot(
            this.editor,
            this.curDoc,
            parentPath,
            targetIdx,
            root
          )
        ) {
          this.keptPrefixSlots.add(`${root ?? ''}:${targetPath.join(',')}`);
          const selStartPath =
            effSelBefore?.kind === 'text' &&
            normalizeRoot(effSelBefore.root) === root
              ? orderRangePoints(effSelBefore.anchor, effSelBefore.focus)[0]
                  .path
              : null;
          const pulledFromEarlierBlock = Boolean(
            selStartPath &&
            parentPath.length > 0 &&
            !isPathPrefix(parentPath, selStartPath) &&
            pathCompare(selStartPath, parentPath) < 0
          );
          if (pulledFromEarlierBlock) {
            this.markSubtreeDeleted(targetPath, root, sharedDelId);
          } else {
            for (let ci = curNode.children.length - 1; ci >= 0; ci -= 1) {
              this.markSubtreeDeleted([...targetPath, ci], root, sharedDelId);
            }
          }
        } else {
          this.markSubtreeDeleted(targetPath, root, sharedDelId);
        }
        keptNodeIdx = targetIdx;
        continue;
      }

      if (isStruckNode(curNode)) {
        keptNodeIdx = targetIdx;
        continue;
      }
      this.appendMark(
        targetPath,
        this.makeMark('delete', undefined, sharedDelId),
        root
      );
      keptNodeIdx = targetIdx;
    }

    if (
      keptNodeIdx >= 0 &&
      parentBefore &&
      parentBefore.type === 'columnGroup'
    ) {
      this.keptColumnGroups.add(`${root ?? ''}:${parentPath.join(',')}`);
    }

    if (
      !this.txTableWidthUpdated &&
      !this.withdrawingColumn &&
      parentBefore &&
      isTableRowElement(parentBefore) &&
      count === 1
    ) {
      this.txColumnDeleted = true;
      const tablePath = parentPath.slice(0, -1);
      const liveTable = getNodeAtDoc(this.curDoc, tablePath, root);
      if (
        liveTable &&
        isTableElement(liveTable) &&
        Array.isArray(liveTable.columnWidths) &&
        index >= 0 &&
        index < liveTable.columnWidths.length &&
        liveTable.columnWidths.length > 1
      ) {
        this.txTableWidthUpdated = true;
        const oldWidths = cloneValue(
          liveTable.columnWidths as readonly number[]
        );
        const nextWidths = oldWidths.filter((_, ci) => ci !== index);
        this.appendMark(
          tablePath,
          this.makeMark('format', { columnWidths: oldWidths }, sharedDelId, {
            before: oldWidths,
            key: 'columnWidths',
            write: { kind: 'set', value: nextWidths },
          }),
          root
        );
      }
    }

    const selAfter = this.draft.selectionAfter;
    const rawMovesIntoNext =
      selAfter?.kind === 'text' &&
      normalizeRoot(selAfter.root) === root &&
      selAfter.anchor.path.length > parentPath.length &&
      pathEquals(
        selAfter.anchor.path.slice(0, parentPath.length),
        parentPath
      ) &&
      (selAfter.anchor.path[parentPath.length] ?? -1) >= index;
    if (
      keptNodeIdx >= 0 &&
      !(
        parentBefore &&
        (isTableElement(parentBefore) || isTableRowElement(parentBefore))
      )
    ) {
      const siblings = getChildrenAt(this.curDoc, parentPath, root);
      const prev = keptNodeIdx > 0 ? siblings[keptNodeIdx - 1] : undefined;
      const nextNode = siblings[keptNodeIdx + 1];
      if (this.preferForward || rawMovesIntoNext) {
        if (nextNode && isTextNode(nextNode)) {
          this.setCaret(
            { offset: 0, path: [...parentPath, keptNodeIdx + 1] },
            root
          );
        } else if (
          nextNode &&
          isElementNode(nextNode) &&
          !isStruckNode(nextNode)
        ) {
          const pt = findFirstTextPoint(
            this.curDoc,
            [...parentPath, keptNodeIdx + 1],
            root
          );
          if (pt) this.setCaret(pt, root);
        } else if (prev && isTextNode(prev)) {
          this.setCaret(
            {
              offset: prev.text.length,
              path: [...parentPath, keptNodeIdx - 1],
            },
            root
          );
        } else if (prev && isElementNode(prev) && !isStruckNode(prev)) {
          const pt = findLiveEndPoint(
            this.curDoc,
            [...parentPath, keptNodeIdx - 1],
            root
          );
          if (pt) this.setCaret(pt, root);
        }
      } else if (prev && isTextNode(prev)) {
        this.setCaret(
          { offset: prev.text.length, path: [...parentPath, keptNodeIdx - 1] },
          root
        );
      } else if (nextNode && isTextNode(nextNode)) {
        this.setCaret(
          { offset: 0, path: [...parentPath, keptNodeIdx + 1] },
          root
        );
      } else if (prev && isElementNode(prev) && !isStruckNode(prev)) {
        const pt = findLiveEndPoint(
          this.curDoc,
          [...parentPath, keptNodeIdx - 1],
          root
        );
        if (pt) this.setCaret(pt, root);
      } else if (
        nextNode &&
        isElementNode(nextNode) &&
        !isStruckNode(nextNode)
      ) {
        const pt = findFirstTextPoint(
          this.curDoc,
          [...parentPath, keptNodeIdx + 1],
          root
        );
        if (pt) this.setCaret(pt, root);
      }
    }
  }

  handleInsertNodes(
    parentPath: Path,
    index: number,
    nodes: readonly Descendant[],
    root: string | undefined
  ): void {
    if (this.refusal || !nodes.length) return;
    if (isTargetLocked(this.session, parentPath, root)) return;

    const parentBeforeInit =
      parentPath.length === 0
        ? null
        : getNodeAtDoc(this.curDoc, parentPath, root);
    if (
      isStruckBlockWithoutJoin(parentBeforeInit) &&
      nodes.every(
        (n) =>
          isTextNode(n) ||
          (isElementNode(n) && isInlineOrLinkType(this.editor, n.type))
      )
    ) {
      const prevLive = findNearestLiveBlock(
        this.editor,
        this.curDoc,
        parentPath,
        -1,
        root
      );
      if (prevLive) {
        const endPt = findLiveEndPoint(this.curDoc, prevLive, root);
        if (endPt) {
          const endParent = endPt.path.slice(0, -1);
          const endIdx = (endPt.path.at(-1) ?? 0) + 1;
          this.handleInsertNodes(endParent, endIdx, nodes, root);
          return;
        }
      }
      const nextLive = findNearestLiveBlock(
        this.editor,
        this.curDoc,
        parentPath,
        1,
        root
      );
      if (nextLive) {
        this.handleInsertNodes(nextLive, 0, nodes, root);
        return;
      }
    }

    if (!this.proposing) {
      const cleaned = this.isPaste
        ? nodes.map((n) => stripReviewMarksFromNode(n))
        : nodes;
      this.emitInsertNodes(parentPath, index, cleaned, root);
      if (this.isPaste && cleaned.length === 1 && isTextNode(cleaned[0])) {
        const endPt = this.mergeAdjacentEqualLeaves(parentPath, index, root, {
          offset: cleaned[0].text.length,
          path: [...parentPath, index],
        });
        this.setCaret(endPt, root);
      }
      return;
    }

    if (
      nodes.some(
        (n) => isElementNode(n) && n.children.some(containsTableElement)
      )
    ) {
      this.refuseGrid(GRID_CONTAINER_MESSAGE);
      return;
    }

    const parentBefore =
      parentPath.length === 0
        ? null
        : getNodeAtDoc(this.curDoc, parentPath, root);

    if (
      (isTableElement(parentBefore) || isTableRowElement(parentBefore)) &&
      !this.sharedChangeId &&
      !this.proposeGroupId
    ) {
      const prior = parentBefore.children[index - 1];
      const owner = isTableRowElement(parentBefore)
        ? getNodeAtDoc(this.curDoc, parentPath.slice(0, -1), root)
        : parentBefore;
      if (
        isTableElement(owner) &&
        !hasAuthoredKind(owner, 'insert') &&
        (!isTableRowElement(parentBefore) ||
          (!hasAuthoredKind(parentBefore, 'insert') &&
            !Array.isArray(owner.columnWidths))) &&
        getSingleInlineAuthor(prior, 'insert') === this.actor
      ) {
        this.sharedChangeId = getMarkChangeId(getAuthoredEntries(prior)[0]);
        if (this.sharedChangeId) this.ignoreGridIds.add(this.sharedChangeId);
      }
    }

    if (parentBefore && isTableElement(parentBefore)) {
      const tableKey = `${root ?? ''}:${parentPath.join(',')}`;
      const prevIns = this.txTableInsertedRows.get(tableKey);
      this.txTableInsertedRows.set(tableKey, {
        cols: Math.max(prevIns?.cols ?? 0, tableRowsGridWidth(nodes)),
        rows: (prevIns?.rows ?? 0) + nodes.length,
      });
      if (
        this.txTableRemovedRows.has(tableKey) &&
        !hasAuthoredKind(parentBefore, 'insert')
      ) {
        const pendingReplace = getTableGridPending(
          parentBefore,
          this.ignoreGridIds
        );
        if (hasAnyPendingGrid(pendingReplace)) {
          this.refuseGrid(GRID_PENDING_MESSAGE);
          return;
        }
      }
      if (this.txColumnDeleted) {
        this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
        return;
      }
      const pending = getTableGridPending(parentBefore, this.ignoreGridIds);
      if (
        pending.hasStruckTable ||
        (this.draft.selectionBefore?.kind === 'text' &&
          this.checkInsideStruckTable(
            this.draft.selectionBefore.anchor.path,
            root
          ))
      ) {
        this.refuseGrid(GRID_DELETED_MESSAGE);
        return;
      }
      if (
        pending.hasPendingColumn ||
        pending.hasPendingColumnWidths ||
        pending.hasPendingSpan
      ) {
        this.refuseGrid(GRID_PENDING_MESSAGE);
        return;
      }
    } else if (parentBefore && isTableRowElement(parentBefore)) {
      const tableNode = getNodeAtDoc(
        this.curDoc,
        parentPath.slice(0, -1),
        root
      );
      if (
        tableNode &&
        isTableElement(tableNode) &&
        this.refuseTablePendingOrStruck(tableNode, { checkStruckRowOnly: true })
      ) {
        return;
      }
    }

    const isGridInsert = Boolean(
      parentBefore &&
      (isTableElement(parentBefore) || isTableRowElement(parentBefore))
    );
    if (isGridInsert || nodes.some(isTableElement)) {
      this.txGridInsertedInTx = true;
    }
    const sharedInsId = this.getSharedId();
    const shouldMarkElements =
      isGridInsert ||
      this.isProposeTag ||
      nodes.some(
        (n) => isElementNode(n) && !isInlineOrLinkType(this.editor, n.type)
      );
    const tagged = markPastedNodesInserted(
      nodes,
      () => this.makeMark('insert', undefined, sharedInsId),
      shouldMarkElements
    );
    const lastInserted = tagged.at(-1);
    const curSiblings = getChildrenAt(this.curDoc, parentPath, root);
    if (
      parentBefore &&
      !isGridInsert &&
      isElementNode(lastInserted) &&
      isInlineOrLinkType(this.editor, lastInserted.type) &&
      !isTextNode(curSiblings[index])
    ) {
      tagged.push({
        authored: [this.makeMark('insert', undefined, sharedInsId)],
        text: '',
      });
    }
    this.redirectedSelection = null;
    this.emitInsertNodes(parentPath, index, tagged, root);
  }

  handleSetPropsOrMarks(
    path: Path,
    prev: Readonly<Record<string, unknown>>,
    next: Readonly<Record<string, unknown>>,
    isLeaf: boolean,
    root: string | undefined
  ): void {
    if (this.refusal) return;
    const patch: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
      patch[k] = Object.hasOwn(next, k) ? next[k] : undefined;
    }
    const propKeys = Object.keys(patch);
    if (!propKeys.length) return;
    if (!isLeaf && propKeys.every((k) => k === 'locked')) {
      this.emitSetProps(path, patch, root);
      return;
    }
    if (this.checkInsideStruckTable(path, root)) return;
    const curNode = getNodeAtDoc(this.curDoc, path, root);
    if (!curNode) return;

    if (!this.proposing) {
      this.emitSetProps(path, patch, root);
      return;
    }

    if (isLeaf) {
      if (!isTextNode(curNode)) return;
      const parent = getNodeAtDoc(this.curDoc, path.slice(0, -1), root);
      if (
        parent &&
        isElementNode(parent) &&
        isSingleTextElement(this.editor, parent.type)
      ) {
        this.refuseSingleText();
        return;
      }
      const { changed, nextAuthored, nextProps } = this.buildFormatMarks(
        curNode,
        patch,
        this.getSharedId()
      );
      if (!changed) return;
      this.redirectedSelection = null;
      this.emitSetProps(
        path,
        { ...nextProps, authored: toAuthoredProp(nextAuthored) },
        root
      );
      return;
    }

    if (
      isElementNode(curNode) &&
      (curNode.type === 'paragraph' || curNode.type === 'p') &&
      patch.type === 'blockquote' &&
      propKeys.length === 1
    ) {
      this.handleWrap(path, { children: [], type: 'blockquote' }, root);
      return;
    }

    if (
      isElementNode(curNode) &&
      typeof patch.type === 'string' &&
      patch.type !== curNode.type &&
      curNode.type !==
        (this.editor ? pluginElementType(this.editor, 'upload') : undefined) &&
      (isVoidElementLike(this.editor, curNode) ||
        this.editor?.state.schema.isVoid(patch.type))
    ) {
      const nextEl: Record<string, unknown> = {
        children: [{ text: '' }],
        type: patch.type,
      };
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'children' || k === 'authored' || v === undefined) continue;
        nextEl[k] = v;
      }
      const targetSchema = this.editor?.state.schema;
      if (
        targetSchema?.validateNodeProps &&
        !targetSchema.validateNodeProps(nextEl as unknown as ElementNode)
      ) {
        throw new Error(`Invalid node properties for type "${patch.type}".`);
      }
      const retypeId = this.proposeGroupId ?? this.mintId();
      const delMark = this.makeMark('delete', undefined, retypeId);
      this.markSubtreeDeleted(path, root, retypeId, delMark);
      const tagged = markPastedNodesInserted(
        [nextEl as unknown as ElementNode],
        () => this.makeMark('insert', undefined, retypeId),
        true
      );
      this.emitInsertNodes(
        path.slice(0, -1),
        (path.at(-1) ?? 0) + 1,
        tagged,
        root
      );
      return;
    }

    const touchesTableWidths =
      isTableElement(curNode) &&
      (Object.hasOwn(patch, 'columnWidths') ||
        Object.hasOwn(patch, 'colSizes'));
    if (touchesTableWidths) {
      if (this.txTableWidthUpdated) return;
      if (this.withdrawingColumn) {
        this.ignoreGridIds.add(this.withdrawingColumn);
      }
      if (this.refuseTablePendingOrStruck(curNode)) return;
      this.txTableWidthUpdated = true;
    }

    const touchesSpan =
      isTableCellElement(curNode) &&
      (Object.hasOwn(patch, 'colSpan') || Object.hasOwn(patch, 'rowSpan'));
    if (touchesSpan) {
      const cellRec = curNode as Readonly<Record<string, unknown>>;
      const tableNode =
        path.length >= 3
          ? getNodeAtDoc(this.curDoc, path.slice(0, -2), root)
          : null;
      const isOwnInsertedTable = Boolean(
        tableNode &&
        isTableElement(tableNode) &&
        hasAuthoredKind(tableNode, 'insert')
      );
      if (
        !isOwnInsertedTable &&
        (!isSpanPropValid(cellRec, patch, 'colSpan') ||
          !isSpanPropValid(cellRec, patch, 'rowSpan'))
      ) {
        this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
        return;
      }
      if (
        tableNode &&
        isTableElement(tableNode) &&
        this.refuseTablePendingOrStruck(tableNode)
      ) {
        return;
      }
      if (!isOwnInsertedTable) this.txCellSpanExpanded = true;
    }

    if (
      isElementNode(curNode) &&
      curNode.type ===
        (this.editor ? pluginElementType(this.editor, 'field') : undefined) &&
      propKeys.length === 1 &&
      propKeys[0] === 'value'
    ) {
      const marks = getAuthoredEntries(curNode);
      if (
        marks.length &&
        marks.every(
          (m) => m.kind === 'insert' && getMarkAuthor(m) === this.actor
        )
      ) {
        this.emitSetProps(path, patch, root);
        return;
      }
    }

    if (
      isElementNode(curNode) &&
      typeof patch.type === 'string' &&
      patch.type !== curNode.type &&
      path.length > 0 &&
      isRequiredPrefixSlot(
        this.editor,
        this.curDoc,
        path.slice(0, -1),
        path.at(-1) ?? 0,
        root
      )
    ) {
      this.deferredPrefixRetype.set(
        `${root ?? ''}:${path.join(',')}`,
        cloneValue(patch)
      );
      return;
    }

    const fmtId = this.getSharedId();
    let effectiveProps: Record<string, unknown> =
      touchesTableWidths && 'columnWidths' in patch && 'colSizes' in patch
        ? { columnWidths: patch.columnWidths }
        : patch;
    if (
      isElementNode(curNode) &&
      typeof effectiveProps.type === 'string' &&
      effectiveProps.type !== curNode.type
    ) {
      const schema = this.editor?.state.schema;
      if (schema?.property) {
        let nextPatch: Record<string, unknown> | null = null;
        for (const k of Object.keys(curNode)) {
          if (
            k === 'type' ||
            k === 'children' ||
            k === 'authored' ||
            k === 'id' ||
            Object.hasOwn(effectiveProps, k)
          ) {
            continue;
          }
          const prop = schema.property({
            key: k,
            placement: 'element',
            type: curNode.type,
          }) as
            | {
                readonly lifecycle?: { readonly typeChange?: string };
                readonly typeChange?: string;
              }
            | undefined;
          if (
            prop &&
            ((prop.lifecycle?.typeChange ?? prop.typeChange) === 'drop' ||
              !schema.property({
                key: k,
                placement: 'element',
                type: effectiveProps.type,
              }))
          ) {
            nextPatch ??= { ...effectiveProps };
            nextPatch[k] = undefined;
          }
        }
        if (nextPatch) effectiveProps = nextPatch;
      }
    }

    const { changed, nextAuthored, nextProps } = this.buildFormatMarks(
      curNode,
      effectiveProps,
      fmtId
    );
    if (this.withdrawingColumn && touchesTableWidths) {
      for (const mark of nextAuthored) {
        if (
          getMarkChangeId(mark) === this.withdrawingColumn &&
          mark.key === 'columnWidths'
        ) {
          mark.change = fmtId;
        }
      }
    }
    if (!changed) return;
    this.emitSetProps(
      path,
      { ...nextProps, authored: toAuthoredProp(nextAuthored) },
      root
    );
  }

  handleWrap(
    targetPath: Path,
    wrapper: ElementNode,
    root: string | undefined
  ): void {
    if (this.refusal || targetPath.length === 0) return;
    if (isTargetLocked(this.session, targetPath, root)) return;
    if (this.checkInsideStruckTable(targetPath, root)) return;
    const target = getNodeAtDoc(this.curDoc, targetPath, root);
    if (!target) return;
    if (containsTableElement(target)) {
      this.refuseGrid(GRID_CONTAINER_MESSAGE);
      return;
    }
    const wrapId = this.proposeGroupId ?? this.mintId();
    const wrappedNode: ElementNode = {
      ...stripReviewMarksFromNode(wrapper),
      authored: [
        this.makeMark('reserve', undefined, wrapId, { type: wrapper.type }),
        this.makeMark('wrap', undefined, wrapId),
      ],
      children: [cloneValue(target)],
    };
    const parentPath = targetPath.slice(0, -1);
    const idx = targetPath.at(-1) ?? 0;
    this.emitRemoveNodes(parentPath, idx, 1, root);
    this.emitInsertNodes(parentPath, idx, [wrappedNode], root);
  }

  handleUnwrap(targetPath: Path, root: string | undefined): void {
    if (this.refusal || targetPath.length === 0) return;
    if (isTargetLocked(this.session, targetPath, root)) return;
    if (this.checkInsideStruckTable(targetPath, root)) return;
    const target = getNodeAtDoc(this.curDoc, targetPath, root);
    if (!target || !isElementNode(target)) return;
    if (containsTableElement(target)) {
      this.refuseGrid(GRID_CONTAINER_MESSAGE);
      return;
    }
    const entries = getAuthoredEntries(target);
    const isOwnPendingWrap =
      entries.length > 0 &&
      entries.every(
        (m) =>
          (m.kind === 'wrap' || m.kind === 'reserve') &&
          getMarkAuthor(m) === this.actor
      ) &&
      entries.some((m) => m.kind === 'wrap');
    if (isOwnPendingWrap) {
      const parentPath = targetPath.slice(0, -1);
      const idx = targetPath.at(-1) ?? 0;
      const children = cloneValue(target.children);
      this.emitRemoveNodes(parentPath, idx, 1, root);
      if (children.length > 0) {
        this.emitInsertNodes(parentPath, idx, children, root);
      }
      return;
    }
    if (!hasAuthoredKind(target, 'unwrap')) {
      this.appendMark(targetPath, this.makeMark('unwrap'), root);
    }
  }

  handleSplitNode(
    path: Path,
    position: number,
    props: Readonly<Record<string, unknown>> | undefined,
    root: string | undefined
  ): void {
    if (this.refusal) return;
    if (isTargetLocked(this.session, path, root)) return;
    if (this.checkInsideStruckTable(path, root)) return;
    const target = getNodeAtDoc(this.curDoc, path, root);
    if (!target) return;

    if (isTextNode(target)) {
      const blockPath = path.slice(0, -1);
      const blockNode = getNodeAtDoc(this.curDoc, blockPath, root);
      if (
        this.proposing &&
        isElementNode(blockNode) &&
        isSingleTextElement(this.editor, blockNode.type)
      ) {
        this.refuseSingleText();
        return;
      }
      if (
        isStruckBlockWithoutJoin(blockNode) ||
        (this.isPaste && isStruckNode(target))
      ) {
        if (
          this.isPaste &&
          isStruckNode(target) &&
          !isStruckBlockWithoutJoin(blockNode)
        ) {
          this.skippedStruckTextSplit = {
            blockPath,
            leafIdx: path.at(-1) ?? 0,
            root,
          };
        }
        return;
      }
      this.emitSplitNode(path, position, undefined, root);
      this.redirectedSelection = null;
      return;
    }

    if (!this.proposing) {
      if (isStruckBlockWithoutJoin(target)) {
        this.applyStruckBlockEnter(path, root, false);
        return;
      }
      this.emitSplitNode(path, position, props, root);
      this.redirectedSelection = null;
      return;
    }

    if (isInlineOrLinkType(this.editor, target.type)) {
      const splitId = this.getSharedId();
      const cutKey = this.mintBoundaryKey();
      this.emitSplitNode(path, position, props, root);
      for (const [sidePath, side] of [
        [path, 'end'],
        [[...path.slice(0, -1), (path.at(-1) ?? 0) + 1], 'start'],
      ] as const) {
        const sideNode = getNodeAtDoc(this.curDoc, sidePath, root);
        if (isElementNode(sideNode)) {
          this.appendMark(
            sidePath,
            this.makeMark('split', undefined, splitId, { cut: cutKey, side }),
            root
          );
        }
      }
      return;
    }

    if (isSingleTextElement(this.editor, target.type)) {
      this.refuseSingleText();
      return;
    }
    if (isStruckBlockWithoutJoin(target)) {
      this.applyStruckBlockEnter(path, root, true);
      return;
    }

    const splitId = this.getSharedId();
    const splitKey = this.mintBoundaryKey();
    this.redirectedSelection = null;
    this.emitSplitNode(path, position, props, root);
    if (path.length === 0) return;

    const clearEmptyLeafAuthored = (
      block: ElementNode,
      blockPath: Path,
      keepOwnInsert: boolean
    ) => {
      if (!isEmptyTextBlock(block)) return;
      const entries = getAuthoredEntries(block.children[0]);
      if (!entries.length) return;
      if (
        keepOwnInsert &&
        entries.some(
          (m) => m.kind === 'insert' && getMarkAuthor(m) === this.actor
        )
      ) {
        return;
      }
      this.emitSetProps([...blockPath, 0], { authored: undefined }, root);
    };

    const leftBlock = getNodeAtDoc(this.curDoc, path, root);
    const newBlockPath = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
    const newBlock = getNodeAtDoc(this.curDoc, newBlockPath, root);
    let priorEnds: Array<Record<string, unknown>> = [];
    if (isElementNode(leftBlock)) {
      clearEmptyLeafAuthored(leftBlock, path, false);
      if (isElementNode(newBlock)) {
        const marks = getAuthoredEntries(leftBlock);
        priorEnds = marks.filter((m) => m.kind === 'end');
        this.emitSetProps(
          path,
          {
            authored: [
              ...marks.filter((m) => m.kind !== 'end'),
              this.makeMark('end', undefined, splitId, { key: splitKey }),
            ],
          },
          root
        );
      }
    }
    if (isElementNode(newBlock)) {
      clearEmptyLeafAuthored(newBlock, newBlockPath, true);
      const keptMarks = getAuthoredEntries(newBlock).filter(
        (m) =>
          m.kind !== 'split' &&
          m.kind !== 'join' &&
          m.kind !== 'end' &&
          !(
            isFormatMark(m) &&
            typeof m.key === 'string' &&
            Object.hasOwn(target, m.key) &&
            !Object.hasOwn(newBlock, m.key)
          )
      );
      this.emitSetProps(
        newBlockPath,
        {
          authored: [
            ...keptMarks,
            ...priorEnds,
            this.makeMark('split', undefined, splitId, { key: splitKey }),
          ],
        },
        root
      );
    }
  }

  applyStruckBlockEnter(
    blockPath: Path,
    root: string | undefined,
    proposing: boolean
  ): void {
    const bp = blockPath.slice(0, -1);
    const bIdx = blockPath.at(-1) ?? 0;
    const prevLive = findNearestLiveBlock(
      this.editor,
      this.curDoc,
      blockPath,
      -1,
      root
    );
    const insertIdx = prevLive ? (prevLive.at(-1) ?? 0) + 1 : bIdx;
    let newPara: ElementNode = { children: [{ text: '' }], type: 'paragraph' };
    if (proposing) {
      const splitId = this.getSharedId();
      const splitKey = this.mintBoundaryKey();
      let priorEnds: Array<Record<string, unknown>> = [];
      if (prevLive) {
        const leftNode = getNodeAtDoc(this.curDoc, prevLive, root);
        if (isElementNode(leftNode)) {
          const marks = getAuthoredEntries(leftNode);
          priorEnds = marks.filter((m) => m.kind === 'end');
          this.emitSetProps(
            prevLive,
            {
              authored: [
                ...marks.filter((m) => m.kind !== 'end'),
                this.makeMark('end', undefined, splitId, { key: splitKey }),
              ],
            },
            root
          );
        }
      }
      newPara = {
        authored: [
          ...priorEnds,
          this.makeMark('split', undefined, splitId, { key: splitKey }),
        ],
        children: [{ text: '' }],
        type: 'paragraph',
      };
    }
    this.emitInsertNodes(bp, insertIdx, [newPara], root);
    this.setCaret({ offset: 0, path: [...bp, insertIdx, 0] }, root);
  }

  pullContainerFirstBlock(
    targetPath: Path,
    insertParentPath: Path,
    insertIdx: number,
    containerPath: Path,
    root: string | undefined,
    groupId: string
  ): boolean {
    const targetNode = getNodeAtDoc(this.curDoc, targetPath, root);
    if (
      !targetNode ||
      !isElementNode(targetNode) ||
      isTableElement(targetNode) ||
      isVoidElementLike(this.editor, targetNode) ||
      this.editor?.state.schema.nodes.get(targetNode.type)?.isolating
    ) {
      return false;
    }
    const firstBlockPath = findEdgeContentBlockPath(
      this.editor,
      this.curDoc,
      containerPath,
      root,
      'first',
      true
    );
    if (!firstBlockPath) return false;
    const firstBlock = getNodeAtDoc(this.curDoc, firstBlockPath, root);
    if (
      !firstBlock ||
      !isElementNode(firstBlock) ||
      isTargetLocked(this.session, firstBlockPath, root)
    ) {
      return false;
    }
    if (
      this.editor &&
      !this.editor.state.schema.canPlace(firstBlock.children, {
        parentType: targetNode.type,
      })
    ) {
      return false;
    }
    const clonedChildren = cloneValue(firstBlock.children).map((ch) =>
      this.markInsertedSubtree(ch, groupId)
    );
    const insertedCopy: ElementNode = {
      ...(typeof targetNode.level === 'number'
        ? { level: targetNode.level }
        : {}),
      authored: [
        this.makeMark('join', undefined, groupId, {
          key: this.mintBoundaryKey(),
        }),
        this.makeMark('insert', undefined, groupId),
      ],
      children: clonedChildren,
      type: targetNode.type,
    };
    this.emitInsertNodes(insertParentPath, insertIdx, [insertedCopy], root);
    const containerParentPath = containerPath.slice(0, -1);
    const containerIdx = containerPath.at(-1) ?? 0;
    const shiftedContainerPath =
      pathEquals(insertParentPath, containerParentPath) &&
      insertIdx <= containerIdx
        ? [...containerParentPath, containerIdx + 1]
        : containerPath;
    const shiftedFirstBlockPath = [
      ...shiftedContainerPath,
      ...firstBlockPath.slice(containerPath.length),
    ];
    this.markSubtreeDeleted(shiftedFirstBlockPath, root, groupId);
    this.markEmptiedAncestorsDeleted(
      shiftedFirstBlockPath.slice(0, -1),
      shiftedContainerPath.length,
      root,
      groupId
    );
    return true;
  }

  handleJoinNodes(path: Path, root: string | undefined): void {
    if (this.refusal) return;
    if (path.length === 0 || (path.at(-1) ?? 0) <= 0) return;
    if (isTargetLocked(this.session, path, root)) return;
    if (this.checkInsideStruckTable(path, root)) return;
    const block = getNodeAtDoc(this.curDoc, path, root);
    if (!block) return;

    if (isTextNode(block)) {
      if (!this.proposing) this.emitJoinNodes(path, root);
      return;
    }

    const parentPath = path.slice(0, -1);
    const blockIdx = path.at(-1) ?? 1;
    const prevPath = [...parentPath, blockIdx - 1];
    const prevBlock = getNodeAtDoc(this.curDoc, prevPath, root);
    if (!prevBlock || !isElementNode(prevBlock)) return;

    const isTableStruckOutside = (node: ElementNode): boolean =>
      getAuthoredEntries(node).some((m) => {
        if (m.kind !== 'delete') return false;
        const cid = getMarkChangeId(m);
        return !(cid && this.ignoreGridIds.has(cid));
      });
    if (isTableElement(prevBlock) || isTableElement(block)) {
      if (
        (isTableElement(prevBlock) && isTableStruckOutside(prevBlock)) ||
        (isTableElement(block) && isTableStruckOutside(block))
      ) {
        this.refuseGrid(GRID_DELETED_MESSAGE);
        return;
      }
      if (
        this.proposing &&
        isTableElement(prevBlock) &&
        isStruckNode(prevBlock) &&
        !isTableElement(block)
      ) {
        this.appendJoinMark(path, root, this.getSharedId());
        const livePrev = findNearestLiveBlock(
          this.editor,
          this.curDoc,
          path,
          -1,
          root
        );
        const pt =
          (livePrev && findLiveEndPoint(this.curDoc, livePrev, root)) ??
          findFirstTextPoint(this.curDoc, path, root);
        if (pt) this.setCaret(pt, root);
        return;
      }
      if (!this.proposing) {
        this.emitJoinNodes(path, root);
      }
      return;
    }
    if (findStruckTableBefore(this.curDoc, parentPath, blockIdx, root)) {
      const siblings = getChildrenAt(this.curDoc, parentPath, root);
      let struckOutside = false;
      for (let i = blockIdx - 1; i >= 0; i -= 1) {
        const cand = siblings[i];
        if (isTableElement(cand) && isStruckNode(cand)) {
          struckOutside = isTableStruckOutside(cand);
          break;
        }
        if (isElementNode(cand) && !isStruckNode(cand)) break;
      }
      if (struckOutside) return;
    }

    if (
      !isStruckNode(block) &&
      hasAuthoredKind(block, 'join') &&
      isCollapsedTextSel(this.getEffectiveSelectionBefore())
    ) {
      const livePrev = findNearestLiveBlock(
        this.editor,
        this.curDoc,
        path,
        -1,
        root
      );
      const endPt = livePrev && findLiveEndPoint(this.curDoc, livePrev, root);
      if (endPt && endPt.offset > 0) {
        this.handleTextDelete(endPt.path, endPt.offset - 1, 1, root);
        return;
      }
    }

    const nearestPrevElPath = findNearestLiveSiblingElement(
      this.curDoc,
      path,
      -1,
      root
    );
    const nearestPrevEl =
      nearestPrevElPath && getNodeAtDoc(this.curDoc, nearestPrevElPath, root);
    if (
      isStruckNode(prevBlock) &&
      nearestPrevElPath &&
      isElementNode(nearestPrevEl) &&
      isVoidElementLike(this.editor, nearestPrevEl)
    ) {
      const voidPt = findFirstTextPoint(this.curDoc, nearestPrevElPath, root);
      if (voidPt) this.setCaret(voidPt, root);
      return;
    }

    if (!this.proposing) {
      if (isStruckNode(prevBlock)) {
        this.appendJoinMark(path, root);
        const livePrev = findNearestLiveBlock(
          this.editor,
          this.curDoc,
          path,
          -1,
          root
        );
        const pt = livePrev && findLiveEndPoint(this.curDoc, livePrev, root);
        if (pt) this.setCaret(pt, root);
        return;
      }
      if (isStruckNode(block)) {
        const liveNext = findNearestLiveBlock(
          this.editor,
          this.curDoc,
          prevPath,
          1,
          root
        );
        const liveNextNode =
          liveNext && getNodeAtDoc(this.curDoc, liveNext, root);
        if (
          liveNext &&
          isElementNode(liveNextNode) &&
          !isTableElement(liveNextNode)
        ) {
          this.appendJoinMark(liveNext, root);
          const pt = findFirstTextPoint(this.curDoc, liveNext, root);
          if (pt) this.setCaret(pt, root);
        }
        return;
      }
      if (
        isEffectivelyEmptyTextBlock(this.editor, prevBlock) &&
        !isVoidElementLike(this.editor, block) &&
        prevBlock.type !== block.type
      ) {
        this.appendJoinMark(path, root);
        const pt = findFirstTextPoint(this.curDoc, path, root);
        if (pt) this.setCaret(pt, root);
        return;
      }
      this.emitJoinNodes(path, root);
      return;
    }

    if (isStruckNode(block)) {
      const liveNextPath = findNearestLiveSiblingElement(
        this.curDoc,
        prevPath,
        1,
        root
      );
      if (!liveNextPath) return;
      const liveNext = getNodeAtDoc(this.curDoc, liveNextPath, root);
      if (!liveNext || !isElementNode(liveNext) || isTableElement(liveNext)) {
        return;
      }
      if (isBlockContainerElement(this.editor, liveNext)) {
        const prevIsContainer = isBlockContainerElement(this.editor, prevBlock);
        const targetPath = prevIsContainer
          ? findEdgeContentBlockPath(
              this.editor,
              this.curDoc,
              prevPath,
              root,
              'last',
              true
            )
          : prevPath;
        if (
          targetPath &&
          this.pullContainerFirstBlock(
            targetPath,
            prevIsContainer
              ? targetPath.slice(0, -1)
              : liveNextPath.slice(0, -1),
            prevIsContainer
              ? (targetPath.at(-1) ?? 0) + 1
              : (liveNextPath.at(-1) ?? 0),
            liveNextPath,
            root,
            this.getSharedId()
          )
        ) {
          const targetPt = findLiveEndPoint(this.curDoc, prevPath, root);
          if (targetPt) this.setCaret(targetPt, root);
        }
        return;
      }
      this.appendJoinMark(liveNextPath, root);
      const wasForward =
        isCollapsedTextSel(this.draft.selectionBefore) &&
        isPathPrefix(prevPath, this.draft.selectionBefore.anchor.path);
      const targetPt =
        (wasForward
          ? findFirstTextPoint(this.curDoc, liveNextPath, root)
          : null) ?? findLiveEndPoint(this.curDoc, prevPath, root);
      if (targetPt) this.setCaret(targetPt, root);
      return;
    }

    const blockMarks = getAuthoredEntries(block);
    const nonEndBlockMarks = blockMarks.filter((m) => m.kind !== 'end');
    const ownSplitMark =
      nonEndBlockMarks.length === 1 &&
      nonEndBlockMarks[0].kind === 'split' &&
      getMarkAuthor(nonEndBlockMarks[0]) === this.actor
        ? nonEndBlockMarks[0]
        : null;

    if (ownSplitMark && !isStruckNode(prevBlock)) {
      const prevMarks = getAuthoredEntries(prevBlock);
      const prevOwnSplit = prevMarks.find(
        (m) => m.kind === 'split' && getMarkAuthor(m) === this.actor
      );
      if (isEmptyTextBlock(prevBlock) && prevOwnSplit && blockIdx >= 2) {
        const prevSplitKey =
          typeof prevOwnSplit.key === 'string' ? prevOwnSplit.key : null;
        const transferredEnds = prevMarks.filter(
          (m) =>
            m.kind === 'end' &&
            (prevSplitKey === null || m.key !== prevSplitKey)
        );
        const prevPrevPath = [...parentPath, blockIdx - 2];
        const prevPrev = getNodeAtDoc(this.curDoc, prevPrevPath, root);
        if (prevPrev && isElementNode(prevPrev)) {
          const keptPrevPrev = getAuthoredEntries(prevPrev).filter(
            (m) =>
              !(
                m.kind === 'end' &&
                prevSplitKey !== null &&
                m.key === prevSplitKey
              )
          );
          this.setEntries(
            prevPrevPath,
            [...keptPrevPrev, ...transferredEnds],
            root
          );
        }
        this.emitRemoveNodes(parentPath, blockIdx - 1, 1, root);
        this.setCaret(
          { offset: 0, path: [...parentPath, blockIdx - 1, 0] },
          root
        );
        return;
      }
      if (
        isEmptyTextBlock(prevBlock) &&
        !prevOwnSplit &&
        block.children.some((ch) => isStruckNode(ch))
      ) {
        this.markSubtreeDeleted(prevPath, root, this.getSharedId());
        this.setCaret({ offset: 0, path: [...path, 0] }, root);
        return;
      }
      const splitKey =
        typeof ownSplitMark.key === 'string' ? ownSplitMark.key : null;
      const carryEnds = blockMarks.filter((m) => m.kind === 'end');
      const keptPrev = prevMarks.filter(
        (m) => !(m.kind === 'end' && splitKey !== null && m.key === splitKey)
      );
      const nextPrev = [...keptPrev, ...carryEnds];
      if (nextPrev.length !== prevMarks.length || carryEnds.length > 0) {
        this.setEntries(prevPath, nextPrev, root);
      }
      const endPrev = findLastTextPoint(this.curDoc, prevPath, root);
      const onlyChild = block.children[0];
      if (
        block.children.length === 1 &&
        isTextNode(onlyChild) &&
        onlyChild.text === '' &&
        getAuthoredEntries(onlyChild).some(
          (m) => m.kind === 'insert' && getMarkAuthor(m) === this.actor
        )
      ) {
        this.emitRemoveNodes(parentPath, blockIdx, 1, root);
      } else {
        this.emitSetProps(path, { authored: undefined }, root);
        this.emitJoinNodes(path, root);
        if (endPrev) {
          const mergedPt = this.mergeAdjacentEqualLeaves(
            prevPath,
            prevBlock.children.length - 1,
            root,
            endPrev
          );
          this.setCaret(mergedPt, root);
          return;
        }
      }
      if (endPrev) this.setCaret(endPrev, root);
      return;
    }

    const livePrevPath = isStruckNode(prevBlock)
      ? findNearestLiveBlock(this.editor, this.curDoc, path, -1, root)
      : prevPath;
    const fallbackEndPrev =
      livePrevPath && findLiveEndPoint(this.curDoc, livePrevPath, root);
    const prevIsContainer = isBlockContainerElement(this.editor, prevBlock);
    const blockIsContainer = isBlockContainerElement(this.editor, block);

    if (!isStruckNode(prevBlock) && prevIsContainer && !blockIsContainer) {
      if (!hasAuthoredKind(block, 'delete')) {
        const lastTargetPath = findEdgeContentBlockPath(
          this.editor,
          this.curDoc,
          prevPath,
          root,
          'last',
          true
        );
        const lastTarget =
          lastTargetPath && getNodeAtDoc(this.curDoc, lastTargetPath, root);
        if (
          lastTargetPath &&
          lastTarget &&
          isElementNode(lastTarget) &&
          (!this.editor ||
            this.editor.state.schema.canPlace(block.children, {
              parentType: lastTarget.type,
            }))
        ) {
          const groupId = this.getSharedId();
          const { id: _id, ...clonedBlock } = cloneValue(block);
          const insertedCopy: ElementNode = {
            ...clonedBlock,
            authored: [
              ...getAuthoredEntries(clonedBlock),
              this.makeMark('join', undefined, groupId, {
                key: this.mintBoundaryKey(),
              }),
              this.makeMark('insert', undefined, groupId),
            ],
            children: clonedBlock.children.map((ch) =>
              this.markInsertedSubtree(ch, groupId)
            ),
          };
          this.emitInsertNodes(
            lastTargetPath.slice(0, -1),
            (lastTargetPath.at(-1) ?? 0) + 1,
            [insertedCopy],
            root
          );
          this.markSubtreeDeleted(path, root, groupId);
        }
      }
      if (fallbackEndPrev) this.setCaret(fallbackEndPrev, root);
      return;
    }

    if (!prevIsContainer && blockIsContainer) {
      const effectivePrevPath = livePrevPath ?? prevPath;
      const effectivePrev = getNodeAtDoc(this.curDoc, effectivePrevPath, root);
      if (
        effectivePrev &&
        isElementNode(effectivePrev) &&
        !isBlockContainerElement(this.editor, effectivePrev) &&
        this.pullContainerFirstBlock(
          effectivePrevPath,
          parentPath,
          blockIdx,
          path,
          root,
          this.getSharedId()
        ) &&
        fallbackEndPrev
      ) {
        this.setCaret(fallbackEndPrev, root);
      }
      return;
    }

    if (!isStruckNode(prevBlock) && prevIsContainer && blockIsContainer) {
      if (prevBlock.type === block.type) {
        if (!hasAuthoredKind(block, 'delete')) {
          const groupId = this.getSharedId();
          const joinKey = this.mintBoundaryKey();
          const clonedChildren = block.children.map((child, idx) => {
            const cloned = cloneValue(child);
            if (!isElementNode(cloned)) return cloned;
            return {
              ...cloned,
              authored: [
                ...getAuthoredEntries(cloned),
                this.makeMark('insert', undefined, groupId),
                ...(idx === 0
                  ? [
                      this.makeMark('join', undefined, groupId, {
                        key: joinKey,
                      }),
                    ]
                  : []),
              ],
            };
          });
          this.emitInsertNodes(
            prevPath,
            prevBlock.children.length,
            clonedChildren,
            root
          );
          this.appendMark(
            path,
            this.makeMark('delete', undefined, groupId),
            root
          );
        }
        if (fallbackEndPrev) this.setCaret(fallbackEndPrev, root);
        return;
      }
      const lastPrevPath = findEdgeContentBlockPath(
        this.editor,
        this.curDoc,
        prevPath,
        root,
        'last',
        true
      );
      if (
        lastPrevPath &&
        this.pullContainerFirstBlock(
          lastPrevPath,
          lastPrevPath.slice(0, -1),
          (lastPrevPath.at(-1) ?? 0) + 1,
          path,
          root,
          this.getSharedId()
        ) &&
        fallbackEndPrev
      ) {
        this.setCaret(fallbackEndPrev, root);
      }
      return;
    }

    this.appendJoinMark(path, root, this.getSharedId());
    const prevRequiredPrefix = isRequiredPrefixSlot(
      this.editor,
      this.curDoc,
      parentPath,
      blockIdx - 1,
      root
    );
    const prevEffectivelyEmpty =
      !isStruckNode(prevBlock) &&
      !prevIsContainer &&
      !blockIsContainer &&
      !isVoidElementLike(this.editor, prevBlock) &&
      !isVoidElementLike(this.editor, block) &&
      !prevRequiredPrefix &&
      prevBlock.type !== block.type &&
      prevBlock.children.length > 0 &&
      prevBlock.children.every(
        (ch) => isStruckNode(ch) || (isTextNode(ch) && ch.text.length === 0)
      );
    const blockStartPt = prevEffectivelyEmpty
      ? findFirstTextPoint(this.curDoc, path, root)
      : null;
    const nextPt = blockStartPt ?? fallbackEndPrev;
    if (nextPt) this.setCaret(nextPt, root);
  }

  handleMoveNode(
    from: Path,
    to: Path,
    fromRoot: string | undefined,
    toRoot: string | undefined
  ): void {
    if (this.refusal) return;
    const target = getNodeAtDoc(this.curDoc, from, fromRoot);
    if (!target) return;
    if (!this.proposing) {
      if (
        this.checkInsideStruckTable(from, fromRoot) ||
        (to.length > 0 && this.checkInsideStruckTable(to.slice(0, -1), toRoot))
      ) {
        return;
      }
      const emitTo = [...to];
      if (
        fromRoot === toRoot &&
        from.length > 0 &&
        from.length <= emitTo.length &&
        pathEquals(from.slice(0, -1), emitTo.slice(0, from.length - 1)) &&
        emitTo[from.length - 1] > (from.at(-1) ?? 0)
      ) {
        emitTo[from.length - 1] -= 1;
      }
      this.emit({
        from,
        kind: 'moveNode',
        to: emitTo,
        ...(fromRoot !== undefined ? { fromRoot } : {}),
        ...(toRoot !== undefined ? { toRoot } : {}),
      });
      return;
    }
    const anc = findTableAncestors(this.curDoc, from, fromRoot);
    const gridMove = isTableRowElement(target) || isTableCellElement(target);
    if (
      gridMove &&
      anc.table &&
      fromRoot === toRoot &&
      pathEquals(from.slice(0, -1), to.slice(0, -1))
    ) {
      const pending = getTableGridPending(anc.table, this.ignoreGridIds);
      if (pending.hasStruckTable || hasAnyPendingGrid(pending)) {
        this.refuseGrid(GRID_PENDING_MESSAGE);
        return;
      }
      const fromRowIdx = from.at(-1) ?? 0;
      const preToRowIdx = to.at(-1) ?? 0;
      const postToRowIdx =
        preToRowIdx > fromRowIdx ? preToRowIdx - 1 : preToRowIdx;
      if (
        isTableRowElement(target) &&
        rowMoveBreaksVerticalSpan(anc.table, fromRowIdx, postToRowIdx)
      ) {
        this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
        return;
      }
    } else if ((anc.table && !isTableElement(target)) || gridMove) {
      this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
      return;
    } else if (to.length > 0) {
      const toParent = to.slice(0, -1);
      if (
        toParent.length > 0 &&
        findTableAncestors(this.curDoc, toParent, toRoot).table
      ) {
        this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
        return;
      }
    }
    if (
      isTargetLocked(this.session, from, fromRoot) ||
      (to.length > 0 && isTargetLocked(this.session, to.slice(0, -1), toRoot))
    ) {
      return;
    }
    if (
      fromRoot === toRoot &&
      (pathEquals(from, to) ||
        pathIsAncestor(from, to) ||
        (from.length === to.length &&
          pathEquals(from.slice(0, -1), to.slice(0, -1)) &&
          (to.at(-1) ?? 0) === (from.at(-1) ?? 0) + 1))
    ) {
      return;
    }
    const moveChangeId = gridMove
      ? this.getSharedId()
      : (this.proposeGroupId ?? this.mintId());
    const moveId = `move_${this.session.state.nextSugId}`;
    this.session.state.nextSugId += 1;
    const deferredKey = `${fromRoot ?? ''}:${from.join(',')}`;
    const deferredPatch = this.deferredPrefixRetype.get(deferredKey);
    if (deferredPatch) this.deferredPrefixRetype.delete(deferredKey);
    const rawCloned = cloneValue(target);
    const cloned =
      deferredPatch && isElementNode(rawCloned)
        ? { ...rawCloned, ...deferredPatch }
        : rawCloned;
    const delMark = this.makeMark('delete', undefined, moveChangeId, {
      move: moveId,
    });
    if (gridMove) {
      this.appendMark(from, delMark, fromRoot);
    } else {
      this.markSubtreeDeleted(from, fromRoot, moveChangeId, delMark);
    }
    const toParent = to.slice(0, -1);
    const toIndex = to.at(-1) ?? 0;
    const maxIdx = getChildrenAt(this.curDoc, toParent, toRoot).length;
    const clampedIdx = Math.max(0, Math.min(toIndex, maxIdx));
    const insertMark = () =>
      this.makeMark('insert', undefined, moveChangeId, { move: moveId });
    const tagged =
      gridMove || isTableElement(cloned)
        ? [
            {
              ...cloned,
              authored: [...getAuthoredEntries(cloned), insertMark()],
            },
          ]
        : markPastedNodesInserted([cloned], insertMark, true);
    this.emitInsertNodes(toParent, clampedIdx, tagged, toRoot);
  }

  tryHandlePairPattern(
    cur: Step,
    next: Step | undefined,
    third?: Step,
    fourth?: Step
  ): number {
    if (!this.proposing || cur.kind !== 'spliceChildren') return 0;
    const root = normalizeRoot(cur.root);

    // Pattern 1: Wrap or Unwrap pair (remove R then insert I at same path+index)
    if (
      next?.kind === 'spliceChildren' &&
      normalizeRoot(next.root) === root &&
      pathEquals(cur.path, next.path) &&
      cur.index === next.index &&
      cur.insert.length === 0 &&
      cur.removed.length > 0 &&
      next.removed.length === 0 &&
      next.insert.length > 0
    ) {
      if (
        cur.removed.length === 1 &&
        isElementNode(cur.removed[0]) &&
        sameValue(next.insert, cur.removed[0].children)
      ) {
        const mappedParent = this.mapPathFromClean(cur.path, root);
        const gap = mappedParent
          ? this.mapGapFromClean(cur.path, cur.index, root, -1)
          : null;
        if (gap) {
          const wrapPath = [...gap.parentPath, gap.index];
          this.handleUnwrap(wrapPath, root);
          this.cleanDoc = applyStep(applyStep(this.cleanDoc, cur), next);
          const rootOpt = root !== undefined ? { root } : {};
          const rewrapSteps: DeltaEntry[] = [
            {
              step: {
                index: cur.index,
                insert: [{ ...cloneValue(cur.removed[0]), children: [] }],
                kind: 'spliceChildren',
                path: cur.path,
                removed: [],
                ...rootOpt,
              },
            },
            ...Array.from({ length: next.insert.length }, (_, k) => ({
              step: {
                from: [...cur.path, cur.index + 1],
                kind: 'moveNode' as const,
                to: [...cur.path, cur.index, k],
                ...(root !== undefined ? { fromRoot: root, toRoot: root } : {}),
              },
            })),
          ];
          this.deltaSteps = [...rewrapSteps, ...this.deltaSteps];
          const selAfter = this.draft.selectionAfter;
          if (
            selAfter?.kind === 'text' &&
            normalizeRoot(selAfter.root) === root &&
            selAfter.anchor.path.length > cur.path.length &&
            pathEquals(selAfter.anchor.path.slice(0, cur.path.length), cur.path)
          ) {
            const childIdx =
              (selAfter.anchor.path[cur.path.length] ?? 0) - cur.index;
            if (childIdx >= 0 && childIdx < next.insert.length) {
              const mappedAnchor: Point = {
                offset: selAfter.anchor.offset,
                path: [
                  ...wrapPath,
                  childIdx,
                  ...selAfter.anchor.path.slice(cur.path.length + 1),
                ],
              };
              const fIdx =
                (selAfter.focus.path[cur.path.length] ?? 0) - cur.index;
              const mappedFocus: Point =
                fIdx >= 0 && fIdx < next.insert.length
                  ? {
                      offset: selAfter.focus.offset,
                      path: [
                        ...wrapPath,
                        fIdx,
                        ...selAfter.focus.path.slice(cur.path.length + 1),
                      ],
                    }
                  : mappedAnchor;
              this.redirectedSelection = {
                anchor: mappedAnchor,
                focus: mappedFocus,
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              };
            }
          }
          return 1;
        }
      }

      if (
        cur.removed.length === 1 &&
        isElementNode(cur.removed[0]) &&
        cur.removed[0].type === 'columnGroup' &&
        cur.removed[0].children.length === 1 &&
        isElementNode(cur.removed[0].children[0]) &&
        sameValue(next.insert, cur.removed[0].children[0].children)
      ) {
        const gap = this.mapGapFromClean(cur.path, cur.index, root, -1);
        if (gap) {
          const groupPath = [...gap.parentPath, gap.index];
          const liveGroup = getNodeAtDoc(this.curDoc, groupPath, root);
          if (isElementNode(liveGroup) && liveGroup.type === 'columnGroup') {
            this.handleUnwrap(groupPath, root);
            let liveColIdx = -1;
            for (let ci = 0; ci < liveGroup.children.length; ci += 1) {
              const col = liveGroup.children[ci];
              if (isElementNode(col) && !isStruckNode(col)) {
                if (liveColIdx === -1) liveColIdx = ci;
                this.handleUnwrap([...groupPath, ci], root);
              }
            }
            this.cleanDoc = applyStep(applyStep(this.cleanDoc, cur), next);
            const rootOpt = root !== undefined ? { root } : {};
            const colEl = cur.removed[0].children[0];
            const rewrapColSteps: DeltaEntry[] = [
              {
                step: {
                  index: cur.index,
                  insert: [
                    {
                      ...cloneValue(cur.removed[0]),
                      children: [{ ...cloneValue(colEl), children: [] }],
                    },
                  ],
                  kind: 'spliceChildren',
                  path: cur.path,
                  removed: [],
                  ...rootOpt,
                },
              },
              ...Array.from({ length: next.insert.length }, (_, k) => ({
                step: {
                  from: [...cur.path, cur.index + 1],
                  kind: 'moveNode' as const,
                  to: [...cur.path, cur.index, 0, k],
                  ...(root !== undefined
                    ? { fromRoot: root, toRoot: root }
                    : {}),
                },
              })),
            ];
            this.deltaSteps = [...rewrapColSteps, ...this.deltaSteps];
            return 1;
          }
        }
      }

      // Wrap: inserted [pad?, W, pad?] where W.children equals cur.removed
      const wrappedElIdx = next.insert.findIndex(
        (n) => isElementNode(n) && sameValue(n.children, cur.removed)
      );
      if (wrappedElIdx !== -1) {
        const wrapper = next.insert[wrappedElIdx] as ElementNode;
        const paddingOk = next.insert.every(
          (n, idx) =>
            idx === wrappedElIdx || (isTextNode(n) && n.text.length === 0)
        );
        if (paddingOk) {
          const gap = this.mapGapFromClean(cur.path, cur.index, root, -1);
          if (gap) {
            const liveSlice = getChildrenAt(
              this.curDoc,
              gap.parentPath,
              root
            ).slice(gap.index, gap.index + cur.removed.length);
            if (liveSlice.some(containsTableElement)) {
              this.refuseGrid(GRID_CONTAINER_MESSAGE);
            } else {
              const wrapId = this.proposeGroupId ?? this.mintId();
              const wrappedNode: ElementNode = {
                ...stripReviewMarksFromNode(wrapper),
                authored: [
                  this.makeMark('reserve', undefined, wrapId, {
                    type: wrapper.type,
                  }),
                  this.makeMark('wrap', undefined, wrapId),
                ],
                children: cloneValue(liveSlice),
              };
              const replacement: Descendant[] = next.insert.map((n, idx) =>
                idx === wrappedElIdx ? wrappedNode : cloneValue(n)
              );
              this.emitRemoveNodes(
                gap.parentPath,
                gap.index,
                liveSlice.length,
                root
              );
              this.emitInsertNodes(
                gap.parentPath,
                gap.index,
                replacement,
                root
              );
            }
            this.cleanDoc = applyStep(applyStep(this.cleanDoc, cur), next);
            return 1;
          }
        }
      }
    }

    // Pattern 2: Cross-container backward join (insert inline nodes at end of container's last child + optional leaf join + remove outside block)
    const hasMidLeafJoin =
      next?.kind === 'joinNodes' &&
      normalizeRoot(next.root) === root &&
      next.path.length === cur.path.length + 1 &&
      pathEquals(next.path.slice(0, -1), cur.path);
    const remStep = hasMidLeafJoin ? third : next;
    if (
      remStep?.kind === 'spliceChildren' &&
      normalizeRoot(remStep.root) === root &&
      cur.removed.length === 0 &&
      cur.insert.length > 0 &&
      remStep.insert.length === 0 &&
      remStep.removed.length === 1 &&
      cur.path.length >= 2 &&
      cur.insert.every(
        (n) =>
          isTextNode(n) ||
          (isElementNode(n) && isInlineOrLinkType(this.editor, n.type))
      )
    ) {
      const containerPath = cur.path.slice(0, -1);
      const removedPath = [...remStep.path, remStep.index];
      if (
        pathEquals(containerPath.slice(0, -1), remStep.path) &&
        (containerPath.at(-1) ?? -2) + 1 === remStep.index &&
        cur.insert.map(getBlockPlainText).join('') ===
          getBlockPlainText(remStep.removed[0])
      ) {
        const mappedRemoved = this.mapPathFromClean(removedPath, root);
        if (mappedRemoved) {
          const start = this.outSteps.length;
          this.handleJoinNodes(mappedRemoved, root);
          this.advanceClean(
            hasMidLeafJoin && next ? [cur, next, remStep] : [cur, remStep],
            start
          );
          return hasMidLeafJoin ? 2 : 1;
        }
      }
    }

    // Pattern 2b: Cross-container backward join in remove-then-insert order (SliceDelete: remove container + insert inline nodes at end of prev container's last child + optional leaf join)
    if (
      next?.kind === 'spliceChildren' &&
      normalizeRoot(next.root) === root &&
      cur.insert.length === 0 &&
      cur.removed.length === 1 &&
      next.removed.length === 0 &&
      next.insert.length > 0 &&
      next.path.length >= 2 &&
      next.insert.every(
        (n) =>
          isTextNode(n) ||
          (isElementNode(n) && isInlineOrLinkType(this.editor, n.type))
      )
    ) {
      const containerPath = next.path.slice(0, -1);
      const removedPath = [...cur.path, cur.index];
      const hasTrailingLeafJoin =
        third?.kind === 'joinNodes' &&
        normalizeRoot(third.root) === root &&
        third.path.length === next.path.length + 1 &&
        pathEquals(third.path.slice(0, -1), next.path);
      if (
        pathEquals(containerPath.slice(0, -1), cur.path) &&
        (containerPath.at(-1) ?? -2) + 1 === cur.index &&
        next.insert.map(getBlockPlainText).join('') ===
          getBlockPlainText(cur.removed[0])
      ) {
        const mappedRemoved = this.mapPathFromClean(removedPath, root);
        if (mappedRemoved) {
          const start = this.outSteps.length;
          this.handleJoinNodes(mappedRemoved, root);
          this.advanceClean(
            hasTrailingLeafJoin && third ? [cur, next, third] : [cur, next],
            start
          );
          return hasTrailingLeafJoin ? 2 : 1;
        }
      }
    }

    // Pattern 2c: SliceDelete cross-container join (remove inner block of container + remove emptied container + insert inline nodes into prev container + optional leaf join)
    if (
      next?.kind === 'spliceChildren' &&
      third?.kind === 'spliceChildren' &&
      normalizeRoot(next.root) === root &&
      normalizeRoot(third.root) === root &&
      cur.insert.length === 0 &&
      cur.removed.length === 1 &&
      next.insert.length === 0 &&
      next.removed.length === 1 &&
      third.removed.length === 0 &&
      third.insert.length > 0 &&
      cur.path.length >= 1 &&
      pathEquals(cur.path, [...next.path, next.index]) &&
      third.path.length >= 2 &&
      third.insert.every(
        (n) =>
          isTextNode(n) ||
          (isElementNode(n) && isInlineOrLinkType(this.editor, n.type))
      )
    ) {
      const containerPath = third.path.slice(0, -1);
      const removedPath = [...next.path, next.index];
      const hasTrailingLeafJoin =
        fourth?.kind === 'joinNodes' &&
        normalizeRoot(fourth.root) === root &&
        fourth.path.length === third.path.length + 1 &&
        pathEquals(fourth.path.slice(0, -1), third.path);
      if (
        pathEquals(containerPath.slice(0, -1), next.path) &&
        (containerPath.at(-1) ?? -2) + 1 === next.index &&
        third.insert.map(getBlockPlainText).join('') ===
          getBlockPlainText(cur.removed[0])
      ) {
        const mappedRemoved = this.mapPathFromClean(removedPath, root);
        if (mappedRemoved) {
          const start = this.outSteps.length;
          this.handleJoinNodes(mappedRemoved, root);
          this.advanceClean(
            hasTrailingLeafJoin && fourth
              ? [cur, next, third, fourth]
              : [cur, next, third],
            start
          );
          return hasTrailingLeafJoin ? 3 : 2;
        }
      }
    }

    return 0;
  }

  getEffectiveSelectionBefore(): Selection | null {
    let sel = this.draft.selectionBefore;
    for (const step of this.draft.steps) {
      if (step.kind === 'setSelection') {
        sel = step.next;
      } else {
        break;
      }
    }
    return sel;
  }

  tryHandleMultiCellOrSelectAll(): boolean {
    const selBefore = this.getEffectiveSelectionBefore();
    if (
      !selBefore ||
      selBefore.kind !== 'text' ||
      isCollapsedTextSel(selBefore)
    ) {
      return false;
    }
    const root = normalizeRoot(selBefore.root);
    const [startPt, endPt] = orderRangePoints(
      selBefore.anchor,
      selBefore.focus
    );
    const startAnc = findTableAncestors(this.draft.before, startPt.path, root);
    const endAnc = findTableAncestors(this.draft.before, endPt.path, root);

    const isPureDeleteSteps =
      this.draft.steps.every(
        (s) =>
          s.kind === 'setSelection' ||
          (s.kind === 'spliceText' && s.insert.length === 0) ||
          (s.kind === 'spliceChildren' && s.insert.length === 0) ||
          s.kind === 'joinNodes'
      ) &&
      this.draft.steps.some(
        (s) =>
          (s.kind === 'spliceText' && s.removed.length > 0) ||
          (s.kind === 'spliceChildren' && s.removed.length > 0)
      );

    if (
      this.proposing &&
      startAnc.table &&
      startAnc.tablePath &&
      endAnc.tablePath &&
      startAnc.cellPath &&
      endAnc.cellPath &&
      pathEquals(startAnc.tablePath, endAnc.tablePath) &&
      !pathEquals(startAnc.cellPath, endAnc.cellPath) &&
      isPureDeleteSteps
    ) {
      if (this.refuseTablePendingOrStruck(startAnc.table)) return true;
      const rangeId = this.getSharedId();
      const cellPaths: Path[] = [];
      for (let r = 0; r < startAnc.table.children.length; r += 1) {
        const row = startAnc.table.children[r];
        if (!isTableRowElement(row)) continue;
        for (let c = 0; c < row.children.length; c += 1) {
          const cp = [...startAnc.tablePath, r, c];
          if (
            pathCompare(cp, startAnc.cellPath) >= 0 &&
            pathCompare(cp, endAnc.cellPath) <= 0
          ) {
            cellPaths.push(cp);
          }
        }
      }
      let lastPt: Point = startPt;
      for (const cp of cellPaths) {
        const cell = getNodeAtDoc(this.curDoc, cp, root);
        if (!cell || !isElementNode(cell)) continue;
        for (let ci = cell.children.length - 1; ci >= 0; ci -= 1) {
          this.markSubtreeDeleted([...cp, ci], root, rangeId);
        }
        const liveCell = getNodeAtDoc(this.curDoc, cp, root);
        const insIdx =
          liveCell && isElementNode(liveCell) ? liveCell.children.length : 1;
        this.emitInsertNodes(
          cp,
          insIdx,
          [this.makeInsertedEmptyPara(rangeId)],
          root
        );
        lastPt = { offset: 0, path: [...cp, insIdx, 0] };
      }
      this.setCaret(lastPt, root);
      return true;
    }

    const rootNodes = getDocRootNodes(this.draft.before, root);
    if (rootNodes.length > 1 && startPt.offset === 0) {
      const firstPt = findFirstTextPoint(this.draft.before, [0], root);
      const lastPt = findLastTextPoint(
        this.draft.before,
        [rootNodes.length - 1],
        root
      );
      const afterRootNodes = getDocRootNodes(this.draft.after, root);
      const emptiedDoc =
        afterRootNodes.length === 1 && isEmptyTextBlock(afterRootNodes[0]);
      const emptiedEnterDoc =
        afterRootNodes.length === 2 &&
        isEmptyTextBlock(afterRootNodes[0]) &&
        isEmptyTextBlock(afterRootNodes[1]);
      if (
        (emptiedDoc || emptiedEnterDoc) &&
        firstPt &&
        lastPt &&
        pathEquals(startPt.path, firstPt.path) &&
        pathEquals(endPt.path, lastPt.path) &&
        endPt.offset === lastPt.offset
      ) {
        if (!this.proposing) {
          const hasStruckTable = rootNodes.some(
            (n) => isTableElement(n) && isStruckNode(n)
          );
          if (!hasStruckTable) return false;
          for (let bi = rootNodes.length - 1; bi >= 0; bi -= 1) {
            const cand = rootNodes[bi];
            if (isTableElement(cand) && isStruckNode(cand)) continue;
            if (!isTargetLocked(this.session, [bi], root)) {
              this.emitRemoveNodes([], bi, 1, root);
            }
          }
          const insIdx = getDocRootNodes(this.curDoc, root).length;
          const insertedParas = emptiedEnterDoc
            ? [
                { children: [{ text: '' }], type: 'paragraph' as const },
                { children: [{ text: '' }], type: 'paragraph' as const },
              ]
            : [{ children: [{ text: '' }], type: 'paragraph' as const }];
          this.emitInsertNodes([], insIdx, insertedParas, root);
          this.setCaret(
            { offset: 0, path: [insIdx + (emptiedEnterDoc ? 1 : 0), 0] },
            root
          );
          return true;
        }
        for (const cand of rootNodes) {
          if (isTableElement(cand)) {
            const pending = getTableGridPending(cand, this.ignoreGridIds);
            if (!pending.hasStruckTable && hasAnyPendingGrid(pending)) {
              this.refuseGrid(GRID_PENDING_MESSAGE);
              return true;
            }
          } else if (containsTableElement(cand)) {
            this.refuseGrid(GRID_CONTAINER_MESSAGE);
            return true;
          }
        }
        const rangeId = this.getSharedId();
        for (let bi = rootNodes.length - 1; bi >= 0; bi -= 1) {
          if (
            !isTargetLocked(this.session, [bi], root) &&
            !(isTableElement(rootNodes[bi]) && isStruckNode(rootNodes[bi]))
          ) {
            this.markSubtreeDeleted([bi], root, rangeId);
          }
        }
        const insIdx = getDocRootNodes(this.curDoc, root).length;
        const makeReplacementFromAfter = (node: Descendant): ElementNode => {
          if (!isElementNode(node)) return this.makeInsertedEmptyPara(rangeId);
          const { id: _id, ...rest } = cloneValue(node);
          return {
            ...rest,
            authored: [this.makeMark('insert', undefined, rangeId)],
            children: [
              {
                authored: [this.makeMark('insert', undefined, rangeId)],
                text: '',
              },
            ],
          };
        };
        const insertedParas = afterRootNodes.map(makeReplacementFromAfter);
        this.emitInsertNodes([], insIdx, insertedParas, root);
        this.setCaret(
          { offset: 0, path: [insIdx + (emptiedEnterDoc ? 1 : 0), 0] },
          root
        );
        return true;
      }
    }

    return false;
  }

  run(): CommitRewriteResult {
    const rawSteps = this.draft.steps;

    if (this.tryHandleMultiCellOrSelectAll()) {
      return this.finish();
    }

    for (let i = 0; i < rawSteps.length && !this.refusal; i += 1) {
      const step = rawSteps[i];
      if (this.bypassedIndices.has(i)) {
        if (step.kind === 'setSelection') continue;
        if (this.deltaSteps.length === 0) {
          this.emit(step);
          this.cleanDoc = applyStep(this.cleanDoc, step);
        } else {
          const { aPrime, bPrime } = transformStepLists(
            [step],
            this.deltaSteps.map((d) => d.step),
            'pending'
          );
          for (const mappedStep of aPrime) {
            this.emit(mappedStep);
          }
          this.cleanDoc = applyStep(this.cleanDoc, step);
          this.deltaSteps = bPrime.map((s) => ({ step: s }));
        }
        continue;
      }
      if (
        step.kind === 'setSelection' ||
        step.kind === 'setMeta' ||
        step.kind === 'recordOp'
      ) {
        if (step.kind !== 'setSelection') this.emit(step);
        continue;
      }

      const consumedExtra = this.tryHandlePairPattern(
        step,
        rawSteps[i + 1],
        rawSteps[i + 2],
        rawSteps[i + 3]
      );
      if (consumedExtra > 0) {
        i += consumedExtra;
        continue;
      }

      const start = this.outSteps.length;
      const root = 'root' in step ? normalizeRoot(step.root) : undefined;

      switch (step.kind) {
        case 'spliceText': {
          const mappedStart = this.mapPointFromClean(
            { offset: step.offset, path: step.path },
            root,
            1,
            step.removed.length > 0
          );
          if (!mappedStart) break;
          let insPt: Point | null = mappedStart;
          if (step.removed.length > 0) {
            insPt =
              this.handleTextDelete(
                mappedStart.path,
                mappedStart.offset,
                step.removed.length,
                root
              ) ?? mappedStart;
          }
          if (step.insert.length > 0 && !this.refusal) {
            const liveLeaf = getNodeAtDoc(this.curDoc, insPt.path, root);
            if (
              step.removed.length > 0 &&
              isTextNode(liveLeaf) &&
              isStruckNode(liveLeaf) &&
              insPt.offset < liveLeaf.text.length
            ) {
              insPt = { offset: liveLeaf.text.length, path: insPt.path };
            } else {
              const parent = getNodeAtDoc(
                this.curDoc,
                insPt.path.slice(0, -1),
                root
              );
              const nextSibIdx = (insPt.path.at(-1) ?? 0) + 1;
              const nextSib = isElementNode(parent)
                ? parent.children[nextSibIdx]
                : undefined;
              const isJustStruck =
                isTextNode(nextSib) &&
                isStruckNode(nextSib) &&
                (step.removed.length > 0 ||
                  (this.sharedChangeId !== null &&
                    getAuthoredEntries(nextSib).some(
                      (m) =>
                        m.kind === 'delete' &&
                        getMarkChangeId(m) === this.sharedChangeId
                    )));
              if (
                isJustStruck &&
                isTextNode(liveLeaf) &&
                insPt.offset === liveLeaf.text.length
              ) {
                insPt = {
                  offset: nextSib.text.length,
                  path: [...insPt.path.slice(0, -1), nextSibIdx],
                };
              }
            }
            this.handleTextInsert(insPt.path, insPt.offset, step.insert, root);
          }
          break;
        }
        case 'spliceChildren': {
          const isRepairEmptyPara =
            this.proposing &&
            step.path.length === 0 &&
            step.removed.length === 0 &&
            step.insert.length === 1 &&
            isEmptyTextBlock(step.insert[0]) &&
            step.insert[0].type === 'paragraph' &&
            getDocRootNodes(this.cleanDoc, root).length === 0 &&
            getDocRootNodes(this.curDoc, root).length > 0;
          if (isRepairEmptyPara) {
            const hasLaterInsertIntoRepair = rawSteps
              .slice(i + 1)
              .some(
                (later) =>
                  later.kind === 'spliceText' && later.insert.length > 0
              );
            if (!hasLaterInsertIntoRepair) break;
          }
          const gap = this.mapGapFromClean(step.path, step.index, root, 1);
          if (!gap) break;
          if (
            this.proposing &&
            step.insert.length === 0 &&
            step.removed.length === 1 &&
            isTextNode(step.removed[0]) &&
            step.removed[0].text === ''
          ) {
            if (
              this.mapPathFromClean([...step.path, step.index], root) === null
            ) {
              break;
            }
            const curSibs = getChildrenAt(this.curDoc, gap.parentPath, root);
            let rmIdx = gap.index;
            while (rmIdx < curSibs.length) {
              const sib = curSibs[rmIdx];
              if (isTextNode(sib) && sib.text.length > 0 && isStruckNode(sib)) {
                rmIdx += 1;
              } else {
                break;
              }
            }
            const cand = curSibs[rmIdx];
            if (isTextNode(cand) && cand.text === '' && curSibs.length > 1) {
              this.emitRemoveNodes(gap.parentPath, rmIdx, 1, root);
            }
            break;
          }
          const isRepairEmptyTableRow =
            this.proposing &&
            step.removed.length === 0 &&
            step.insert.length === 1 &&
            isTableRowElement(step.insert[0]) &&
            step.insert[0].children.length === 0 &&
            getChildrenAt(this.cleanDoc, step.path, root).length === 0 &&
            getChildrenAt(this.curDoc, gap.parentPath, root).length > 0;
          if (isRepairEmptyTableRow) break;
          if (
            this.proposing &&
            step.removed.length === 1 &&
            isElementNode(step.removed[0]) &&
            step.removed[0].type === 'columnGroup' &&
            this.keptColumnGroups.has(
              `${root ?? ''}:${[...gap.parentPath, gap.index].join(',')}`
            )
          ) {
            break;
          }
          const liveParent =
            gap.parentPath.length > 0
              ? getNodeAtDoc(this.curDoc, gap.parentPath, root)
              : null;
          if (
            this.proposing &&
            liveParent &&
            isTableElement(liveParent) &&
            step.removed.length > 0 &&
            step.insert.length > 0 &&
            (step.removed.length !== step.insert.length ||
              tableRowsGridWidth(step.insert) !==
                tableRowsGridWidth(step.removed))
          ) {
            this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
            break;
          }
          const endGap =
            step.removed.length > 0
              ? this.mapGapFromClean(
                  step.path,
                  step.index + step.removed.length,
                  root,
                  -1
                )
              : null;
          const removeCount =
            endGap && pathEquals(endGap.parentPath, gap.parentPath)
              ? Math.max(step.removed.length, endGap.index - gap.index)
              : step.removed.length;
          const beforeRemoveLen = getChildrenAt(
            this.curDoc,
            gap.parentPath,
            root
          ).length;
          if (removeCount > 0) {
            this.handleRemoveNodes(
              gap.parentPath,
              gap.index,
              removeCount,
              root
            );
          }
          const afterRemoveLen = getChildrenAt(
            this.curDoc,
            gap.parentPath,
            root
          ).length;
          const keptCount = Math.max(
            0,
            removeCount - Math.max(0, beforeRemoveLen - afterRemoveLen)
          );
          if (step.insert.length > 0 && !this.refusal) {
            const insertIdx =
              removeCount > 0
                ? Math.min(gap.index + keptCount, afterRemoveLen)
                : gap.index;
            const beforeInsLen = getChildrenAt(
              this.curDoc,
              gap.parentPath,
              root
            ).length;
            this.handleInsertNodes(
              gap.parentPath,
              insertIdx,
              step.insert,
              root
            );
            const afterInsLen = getChildrenAt(
              this.curDoc,
              gap.parentPath,
              root
            ).length;
            const insertedActual = afterInsLen - beforeInsLen;
            if (!this.refusal && step.removed.length === 0) {
              const parentExpected =
                step.path.length === 0
                  ? []
                  : this.mapPathFromClean(step.path, root);
              if (
                parentExpected &&
                pathEquals(parentExpected, gap.parentPath)
              ) {
                if (
                  insertedActual === step.insert.length ||
                  (insertedActual === step.insert.length + 1 &&
                    isTextNode(
                      getChildrenAt(this.curDoc, gap.parentPath, root)[
                        insertIdx + step.insert.length
                      ]
                    ))
                ) {
                  const actualStep =
                    insertedActual === step.insert.length
                      ? step
                      : {
                          ...step,
                          insert: getChildrenAt(
                            this.curDoc,
                            gap.parentPath,
                            root
                          ).slice(insertIdx, insertIdx + insertedActual),
                        };
                  const commuted = this.commuteThroughDelta(
                    actualStep,
                    root,
                    false
                  );
                  if (commuted) {
                    this.deltaSteps = commuted.nextDelta;
                    this.lastCustomDelta = [];
                  }
                } else if (insertedActual > step.insert.length) {
                  const extra = getChildrenAt(
                    this.curDoc,
                    gap.parentPath,
                    root
                  ).slice(
                    insertIdx + step.insert.length,
                    insertIdx + insertedActual
                  );
                  this.lastCustomDelta = [
                    {
                      step: {
                        index: insertIdx + step.insert.length,
                        insert: cloneValue(extra),
                        kind: 'spliceChildren',
                        path: gap.parentPath,
                        removed: [],
                        ...(root !== undefined ? { root } : {}),
                      },
                    },
                  ];
                }
              }
            } else if (step.removed.length > 0 && !this.refusal) {
              const keptSlice = getChildrenAt(
                this.curDoc,
                gap.parentPath,
                root
              ).slice(gap.index, gap.index + keptCount);
              this.lastCustomDelta =
                keptSlice.length > 0
                  ? [
                      {
                        step: {
                          index: gap.index,
                          insert: cloneValue(keptSlice),
                          kind: 'spliceChildren',
                          path: gap.parentPath,
                          removed: [],
                          ...(root !== undefined ? { root } : {}),
                        },
                      },
                    ]
                  : [];
            }
          }
          break;
        }
        case 'setLeafMarks': {
          const cleanLeaf = getNodeAtDoc(this.cleanDoc, step.path, root);
          const mapped =
            isTextNode(cleanLeaf) && cleanLeaf.text.length > 0
              ? (this.mapPointFromClean(
                  { offset: 0, path: step.path },
                  root,
                  1,
                  true
                )?.path ?? this.mapPathFromClean(step.path, root))
              : this.mapPathFromClean(step.path, root);
          if (mapped) {
            this.handleSetPropsOrMarks(
              mapped,
              step.prev,
              step.next,
              true,
              root
            );
          }
          break;
        }
        case 'setProps': {
          const mapped = this.mapPathFromClean(step.path, root);
          if (
            this.proposing &&
            mapped &&
            mapped.length > 0 &&
            (mapped.at(-1) ?? 0) > 0 &&
            Object.hasOwn(step.next, 'type')
          ) {
            const prefixPath = [
              ...mapped.slice(0, -1),
              (mapped.at(-1) ?? 1) - 1,
            ];
            const prefixSlot = this.keptPrefixSlots.has(
              `${root ?? ''}:${prefixPath.join(',')}`
            )
              ? getNodeAtDoc(this.curDoc, prefixPath, root)
              : null;
            if (
              isElementNode(prefixSlot) &&
              prefixSlot.type === step.next.type
            ) {
              break;
            }
          }
          if (mapped) {
            this.handleSetPropsOrMarks(
              mapped,
              step.prev,
              step.next,
              false,
              root
            );
          }
          break;
        }
        case 'splitNode': {
          const cleanTarget = getNodeAtDoc(this.cleanDoc, step.path, root);
          const commuted = this.commuteThroughDelta(step, root, this.proposing);
          if (isTextNode(cleanTarget)) {
            if (commuted && commuted.nextStep === null) {
              this.deltaSteps = commuted.nextDelta;
              this.lastCustomDelta = [];
              break;
            }
            const mappedPt = this.mapPointFromClean(
              { offset: step.position, path: step.path },
              root,
              1
            );
            if (mappedPt) {
              const splitStart = this.outSteps.length;
              this.handleSplitNode(
                mappedPt.path,
                mappedPt.offset,
                step.props,
                root
              );
              const emittedSplit = this.outSteps
                .slice(splitStart)
                .filter(isCoordStep);
              if (
                commuted &&
                commuted.nextStep?.kind === 'splitNode' &&
                emittedSplit.length === 1 &&
                emittedSplit[0].kind === 'splitNode' &&
                pathEquals(emittedSplit[0].path, commuted.nextStep.path) &&
                emittedSplit[0].position === commuted.nextStep.position
              ) {
                this.deltaSteps = commuted.nextDelta;
                this.lastCustomDelta = [];
              }
            }
          } else {
            if (commuted && commuted.nextStep === null) {
              if (commuted.cancelledEntry?.joinMarkKey) {
                this.removePendingJoinByKey(
                  commuted.cancelledEntry.joinMarkKey,
                  root
                );
              }
              this.deltaSteps = commuted.nextDelta;
              this.lastCustomDelta = [];
              break;
            }
            const gap = this.mapGapFromClean(step.path, step.position, root, 1);
            if (gap) {
              const skipped = this.skippedStruckTextSplit;
              if (
                skipped &&
                skipped.root === root &&
                pathEquals(skipped.blockPath, gap.parentPath) &&
                gap.index === skipped.leafIdx + 1
              ) {
                this.skippedStruckTextSplit = null;
                this.handleSplitNode(
                  gap.parentPath,
                  gap.index,
                  step.props,
                  root
                );
                this.deltaSteps = [];
                this.lastCustomDelta = [];
                break;
              }
              const splitStart = this.outSteps.length;
              this.handleSplitNode(gap.parentPath, gap.index, step.props, root);
              const emittedSplit = this.outSteps
                .slice(splitStart)
                .filter(isCoordStep);
              if (
                commuted &&
                commuted.nextStep?.kind === 'splitNode' &&
                emittedSplit.length === 1 &&
                emittedSplit[0].kind === 'splitNode' &&
                pathEquals(emittedSplit[0].path, commuted.nextStep.path) &&
                emittedSplit[0].position === commuted.nextStep.position
              ) {
                this.deltaSteps = commuted.nextDelta;
                this.lastCustomDelta = [];
              }
            }
          }
          break;
        }
        case 'joinNodes': {
          const mapped = this.mapPathFromClean(step.path, root);
          if (mapped) this.handleJoinNodes(mapped, root);
          break;
        }
        case 'moveNode': {
          const fRoot = normalizeRoot(step.fromRoot);
          const tRoot = normalizeRoot(step.toRoot ?? step.fromRoot);
          const mappedFrom = this.mapPathFromClean(step.from, fRoot);
          const preTo = [...step.to];
          if (
            fRoot === tRoot &&
            step.from.length > 0 &&
            step.from.length <= preTo.length &&
            pathEquals(
              step.from.slice(0, -1),
              preTo.slice(0, step.from.length - 1)
            ) &&
            preTo[step.from.length - 1] >= (step.from.at(-1) ?? 0)
          ) {
            preTo[step.from.length - 1] += 1;
          }
          const toParent = preTo.slice(0, -1);
          const toGap = this.mapGapFromClean(
            toParent,
            preTo.at(-1) ?? 0,
            tRoot,
            -1
          );
          if (mappedFrom && toGap) {
            this.handleMoveNode(
              mappedFrom,
              [...toGap.parentPath, toGap.index],
              fRoot,
              tRoot
            );
          }
          break;
        }
        case 'rootOp': {
          if (!this.proposing) {
            this.emit(step);
          } else if (step.op === 'create' && step.next) {
            const sharedId = this.getSharedId();
            const tagged = markPastedNodesInserted(
              step.next,
              () => this.makeMark('insert', undefined, sharedId),
              true
            );
            this.emit({ ...step, next: tagged });
          } else if (step.op === 'delete') {
            const rootNodes = getDocRootNodes(this.curDoc, step.root);
            const sharedId = this.getSharedId();
            for (let ri = rootNodes.length - 1; ri >= 0; ri -= 1) {
              this.markSubtreeDeleted([ri], step.root, sharedId);
            }
          }
          break;
        }
      }

      if (!this.refusal) {
        if (this.lastCustomDelta !== null) {
          this.cleanDoc = applyStep(this.cleanDoc, step);
          this.deltaSteps = [...this.deltaSteps, ...this.lastCustomDelta];
          this.lastCustomDelta = null;
          this.lastInsertBridge = null;
        } else if (
          step.kind === 'spliceText' &&
          step.removed.length === 0 &&
          step.insert.length > 0 &&
          this.lastInsertBridge
        ) {
          const commuted = this.commuteThroughDelta(step, root, false);
          if (commuted) {
            this.cleanDoc = applyStep(this.cleanDoc, step);
            this.deltaSteps = [
              ...commuted.nextDelta,
              ...this.lastInsertBridge.map((s) => ({ step: s })),
            ];
            this.lastInsertBridge = null;
          } else {
            this.lastInsertBridge = null;
            this.advanceClean([step], start);
          }
        } else {
          this.lastInsertBridge = null;
          this.advanceClean([step], start);
        }
      }
    }

    if (!this.refusal && this.proposing) {
      for (const [tableKey, removedRec] of this.txTableRemovedRows) {
        const insertedRec = this.txTableInsertedRows.get(tableKey);
        if (
          insertedRec &&
          (insertedRec.rows !== removedRec.rows ||
            insertedRec.cols !== removedRec.cols)
        ) {
          this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
          break;
        }
      }
    }

    if (
      !this.refusal &&
      this.proposing &&
      this.txCellSpanExpanded &&
      !this.txGridInsertedInTx
    ) {
      this.refuseGrid(GRID_UNSUPPORTED_MESSAGE);
    }

    return this.finish();
  }

  finish(): CommitRewriteResult {
    if (this.refusal) return this.refusal;

    const hadSelection =
      this.draft.selectionBefore !== null || this.draft.selectionAfter !== null;
    let nextSel: Selection | null = hadSelection
      ? this.redirectedSelection
      : null;
    if (hadSelection && !nextSel && this.draft.selectionAfter) {
      let mapped: Selection | null = this.draft.selectionAfter;
      for (const entry of this.deltaSteps) {
        if (!mapped) break;
        mapped = mapSelection(mapped, entry.step, entry.assocBias ?? 1);
      }
      if (!mapped) {
        mapped = this.draft.selectionAfter;
        for (const entry of this.deltaSteps) {
          if (!mapped) break;
          mapped = mapSelection(mapped, entry.step, -1);
        }
      }
      nextSel = mapped ?? this.draft.selectionBefore;
    }

    const finalSteps =
      nextSel && !sameValue(nextSel, this.draft.selectionBefore)
        ? [
            ...this.outSteps,
            {
              kind: 'setSelection' as const,
              next: nextSel,
              prev: this.draft.selectionBefore,
            },
          ]
        : this.outSteps;

    return {
      after: this.curDoc,
      selectionAfter: nextSel,
      steps: finalSteps,
      ...(this.clearStoredMarks ? { storedMarksAfter: null } : {}),
    };
  }
}

export function handleRewriteCommit(
  session: AuthoredSession,
  draft: CommitDraft
): CommitRewriteResult | undefined {
  const { origin } = draft.meta;
  if (origin === 'editor:init' && isTrustedEditorInit(session.host)) {
    return undefined;
  }
  const bypassedIndices = new Set(session.bypassedStepIndices);
  const isTrustedRemote = isTrustedRemoteActive(session.host);
  const isTrustedHistory =
    (origin === 'history:undo' || origin === 'history:redo') &&
    isTrustedInternalOriginActive(session.host, origin);
  const isReadInvalidateOnly =
    origin === 'read:invalidate' &&
    draft.steps.every((s) => s.kind === 'setSelection');
  const allBypassed =
    bypassedIndices.size > 0 &&
    draft.steps.length > 0 &&
    draft.steps.every(
      (s, idx) => s.kind === 'setSelection' || bypassedIndices.has(idx)
    );
  if (
    isTrustedRemote ||
    isTrustedHistory ||
    isReadInvalidateOnly ||
    allBypassed ||
    session.decidingDepth > 0
  ) {
    return undefined;
  }

  if (isPreviewViewActive(session)) {
    return draft.steps.every((s) => s.kind === 'setSelection')
      ? undefined
      : { allow: false, reason: 'authored-preview-read-only' };
  }

  if (
    draft.steps.every(
      (s) =>
        s.kind === 'setSelection' ||
        s.kind === 'recordOp' ||
        s.kind === 'setMeta' ||
        isLockPropOnlySetProps(s)
    )
  ) {
    return undefined;
  }

  const proposing =
    isProposingActive(session) ||
    session.pendingPropose !== null ||
    Boolean(draft.meta.tags?.includes('authored:propose'));

  if (!proposing) {
    if (session.sessionHasInlineAuthored === null) {
      session.sessionHasInlineAuthored = docHasAnyInlineAuthored(draft.before);
    }
    if (
      !session.sessionHasInlineAuthored &&
      !draft.steps.some(stepIntroducesInlineAuthored)
    ) {
      return undefined;
    }
    const editingRewriter = new CommitRewriter(
      session,
      draft,
      false,
      bypassedIndices
    );
    if (editingRewriter.tryHandleMultiCellOrSelectAll()) {
      return editingRewriter.finish();
    }
    if (editsStruckGrid(draft.before, draft.steps)) {
      return emitGridRefusalOnSession(session, GRID_DELETED_MESSAGE);
    }
    if (conflictsWithGridEdit(draft.before, draft.steps)) {
      return emitGridRefusalOnSession(session, GRID_PENDING_MESSAGE);
    }
    const hostEditor = getHostEditor(session);
    const needsEditingRewrite = draft.steps.some((step) => {
      const root = 'root' in step ? normalizeRoot(step.root) : undefined;
      if (step.kind === 'spliceText') {
        const leaf = getNodeAtDoc(draft.before, step.path, root);
        const block = getNodeAtDoc(
          draft.before,
          findBlockAncestorPath(hostEditor, draft.before, step.path, root),
          root
        );
        return (
          isStruckNode(leaf) ||
          isStruckBlockWithoutJoin(block) ||
          (step.removed.length > 0 &&
            isTextNode(leaf) &&
            step.offset === 0 &&
            step.removed.length === leaf.text.length &&
            hasAuthoredKind(leaf, 'insert'))
        );
      }
      if (step.kind === 'joinNodes') {
        const idx = step.path.at(-1) ?? 0;
        const prev =
          idx > 0
            ? getNodeAtDoc(
                draft.before,
                [...step.path.slice(0, -1), idx - 1],
                root
              )
            : null;
        const cur = getNodeAtDoc(draft.before, step.path, root);
        return (
          isStruckNode(prev) ||
          isStruckNode(cur) ||
          hasAuthoredKind(cur, 'join') ||
          isEffectivelyEmptyTextBlock(hostEditor, prev)
        );
      }
      if (step.kind === 'splitNode') {
        const target = getNodeAtDoc(draft.before, step.path, root);
        const block = isTextNode(target)
          ? getNodeAtDoc(draft.before, step.path.slice(0, -1), root)
          : target;
        return isStruckNode(target) || isStruckBlockWithoutJoin(block);
      }
      if (step.kind === 'spliceChildren') {
        const parent =
          step.path.length > 0
            ? getNodeAtDoc(draft.before, step.path, root)
            : null;
        return (
          isStruckBlockWithoutJoin(parent) ||
          (step.insert.length > 0 && stepIntroducesInlineAuthored(step))
        );
      }
      return false;
    });
    if (!needsEditingRewrite) return undefined;
    return editingRewriter.run();
  }

  const vetoed = checkAuthoredVetoes(session, draft);
  if (vetoed) return vetoed;

  return new CommitRewriter(session, draft, true, bypassedIndices).run();
}
