import {
  cloneValue,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pluginElementType,
  sameValue,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  GRID_PENDING_MESSAGE,
  GRID_UNSUPPORTED_MESSAGE,
  GRID_DELETED_MESSAGE,
} from '../contracts';
import { getTableGridPending } from '../grid-pending';
import {
  getAuthoredEntries,
  getMarkAuthor,
  getMarkChangeId,
  isTableCellElement,
  isTableElement,
  isTableRowElement,
  isSingleTextElement,
  isVoidElementLike,
} from '../node-helpers';
import { markPastedNodesInserted } from '../paste';
import { isPlainRecord } from '../verdict-helpers';
import { currentAuthorId, getHostEditor, isTargetLocked } from './session';
import { applyInlineWrap } from './track-structure';
import {
  type AuthoredTxContext,
  emitGridRefusal,
  getTxIgnoreGridIds,
  getTxSharedFormatId,
  getTxSharedGridId,
  makeInlineMark,
  makeSugId,
} from './tx-context';
import { refuseSingleTextEdit } from './tx-nav';
import { checkInsideStruckTable, markSubtreeDeleted } from './tx-table';

const buildFormatPropMarks = (
  ctx: AuthoredTxContext,
  curNode: Readonly<Record<string, unknown>>,
  props: Readonly<Record<string, unknown>>,
  actor: string,
  sharedId: string
): {
  readonly changed: boolean;
  readonly nextAuthored: Array<Record<string, unknown>>;
  readonly nextProps: Record<string, unknown>;
} => {
  const existing = getAuthoredEntries(curNode).map((m) => cloneValue(m));
  const nextProps: Record<string, unknown> = {};
  let changed = false;

  const normalizeFalse = isTextNode(curNode);
  const orderedKeys = Object.keys(props).sort((a, b) =>
    a === 'type' ? -1 : b === 'type' ? 1 : 0
  );
  for (const k of orderedKeys) {
    if (
      k === 'authored' ||
      k === 'children' ||
      k === 'text' ||
      !isSafeObjectKey(k)
    ) {
      continue;
    }
    const rawPrev = Object.hasOwn(curNode, k) ? curNode[k] : undefined;
    const prevNorm = normalizeFalse && rawPrev === false ? undefined : rawPrev;
    const rawNext = props[k];
    const nextNorm = normalizeFalse && rawNext === false ? undefined : rawNext;
    if (sameValue(prevNorm, nextNorm)) continue;
    changed = true;
    nextProps[k] = rawNext;

    // If reversing an existing own-author pending format mark for this key back to its before value, withdraw it.
    let ownIdx = -1;
    for (let i = existing.length - 1; i >= 0; i -= 1) {
      const m = existing[i];
      if (
        (m.kind === 'format' || m.kind === 'update') &&
        m.key === k &&
        getMarkAuthor(m) === actor
      ) {
        ownIdx = i;
        break;
      }
    }
    if (ownIdx >= 0) {
      const ownMark = existing[ownIdx];
      const ownBefore = Object.hasOwn(ownMark, 'before')
        ? ownMark.before
        : isPlainRecord(ownMark.prev) && Object.hasOwn(ownMark.prev, k)
          ? ownMark.prev[k]
          : undefined;
      const ownBeforeNorm =
        normalizeFalse && ownBefore === false ? undefined : ownBefore;
      if (sameValue(ownBeforeNorm, nextNorm)) {
        existing.splice(ownIdx, 1);
        continue;
      }
      existing[ownIdx] = {
        ...ownMark,
        ...(isTableRowElement(curNode) && k === 'height'
          ? { change: sharedId }
          : {}),
        write:
          nextNorm === undefined
            ? { kind: 'unset' }
            : { kind: 'set', value: cloneValue(nextNorm) },
      };
      continue;
    }

    let priorFormatId: string | undefined;
    for (let i = existing.length - 1; i >= 0; i -= 1) {
      const m = existing[i];
      if ((m.kind === 'format' || m.kind === 'update') && m.key === k) {
        priorFormatId = getMarkChangeId(m) || undefined;
        break;
      }
    }

    existing.push(
      makeInlineMark(
        ctx,
        'format',
        prevNorm === undefined ? undefined : { [k]: prevNorm },
        sharedId,
        {
          ...(priorFormatId ? { after: priorFormatId } : {}),
          ...(prevNorm === undefined ? {} : { before: prevNorm }),
          key: k,
          write:
            nextNorm === undefined
              ? { kind: 'unset' }
              : { kind: 'set', value: cloneValue(nextNorm) },
        }
      )
    );
  }

  return { changed, nextAuthored: existing, nextProps };
};

export const applyInlineSetLeafMarks = (
  ctx: AuthoredTxContext,
  path: Path,
  marks: Readonly<Record<string, unknown>>,
  root?: string
): void => {
  if (ctx.txRefused) return;
  const docRoot = normalizeRoot(root);
  if (isTargetLocked(ctx.session, path, docRoot)) return;
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
  const curNode = getNodeAtDoc(curDoc, path, docRoot);
  if (!curNode || !isTextNode(curNode)) return;
  const parent = getNodeAtDoc(curDoc, path.slice(0, -1), docRoot);
  if (
    parent &&
    isElementNode(parent) &&
    isSingleTextElement(getHostEditor(ctx.session), parent.type)
  ) {
    refuseSingleTextEdit(ctx);
    return;
  }
  const actor = currentAuthorId(ctx.session);
  const fmtId = getTxSharedFormatId(ctx);
  const { changed, nextAuthored, nextProps } = buildFormatPropMarks(
    ctx,
    curNode,
    marks,
    actor,
    fmtId
  );
  if (!changed) return;
  ctx.redirectedSelection = null;
  ctx.session.allowInternalInlineAuthored = true;
  ctx.origSetLeafMarks(
    path,
    {
      ...nextProps,
      authored: nextAuthored.length > 0 ? nextAuthored : undefined,
    },
    docRoot
  );
};

export const applyInlineSetNodeProps = (
  ctx: AuthoredTxContext,
  path: Path,
  props: Readonly<Record<string, unknown>>,
  root?: string
): void => {
  if (ctx.txRefused) return;
  const docRoot = normalizeRoot(root);
  const propKeys = Object.keys(props);
  if (propKeys.length > 0 && propKeys.every((k) => k === 'locked')) {
    ctx.origSetNodeProps(path, props, docRoot);
    return;
  }
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
  const curNode = getNodeAtDoc(curDoc, path, docRoot);
  if (!curNode) return;

  // Blockquote prefix rule (`> `) on a paragraph wraps in a blockquote container with [reserve, wrap].
  if (
    isElementNode(curNode) &&
    (curNode.type === 'paragraph' || curNode.type === 'p') &&
    props.type === 'blockquote' &&
    propKeys.length === 1
  ) {
    applyInlineWrap(
      ctx,
      { children: [], type: 'blockquote' },
      {
        at: path,
        root: docRoot,
      }
    );
    return;
  }

  // Cross-type retype involving a void element becomes a delete on the old node + insert of the new node.
  const hostEditor = getHostEditor(ctx.session);
  if (
    isElementNode(curNode) &&
    typeof props.type === 'string' &&
    props.type !== curNode.type &&
    curNode.type !==
      (hostEditor ? pluginElementType(hostEditor, 'upload') : undefined) &&
    (isVoidElementLike(hostEditor, curNode) ||
      hostEditor?.state.schema.isVoid(props.type))
  ) {
    const nextEl: Record<string, unknown> = {
      children: [{ text: '' }],
      type: props.type,
    };
    for (const [k, v] of Object.entries(props)) {
      if (k === 'children' || k === 'authored' || v === undefined) {
        continue;
      }
      nextEl[k] = v;
    }
    const targetSchema = hostEditor?.state.schema;
    if (
      targetSchema?.validateNodeProps &&
      !targetSchema.validateNodeProps(nextEl as unknown as ElementNode)
    ) {
      throw new Error(`Invalid node properties for type "${props.type}".`);
    }
    const retypeId = ctx.txProposeGroupId ?? makeSugId(ctx);
    const delMark = makeInlineMark(ctx, 'delete', undefined, retypeId);
    ctx.session.allowInternalInlineAuthored = true;
    markSubtreeDeleted(ctx, path, docRoot, retypeId, delMark);
    const parentPath = path.slice(0, -1);
    const insertIdx = (path.at(-1) ?? 0) + 1;
    const tagged = markPastedNodesInserted(
      [nextEl as unknown as ElementNode],
      () => makeInlineMark(ctx, 'insert', undefined, retypeId),
      true
    );
    ctx.session.allowInternalInlineAuthored = true;
    ctx.origInsertNodes(parentPath, insertIdx, tagged, docRoot);
    return;
  }

  // Table columnWidths / span refusal checks.
  const touchesTableWidths =
    isTableElement(curNode) &&
    (Object.hasOwn(props, 'columnWidths') || Object.hasOwn(props, 'colSizes'));
  if (touchesTableWidths) {
    if (ctx.txTableWidthUpdated) return;
    const ignored = getTxIgnoreGridIds(ctx);
    if (ctx.withdrawingColumn) ignored.add(ctx.withdrawingColumn);
    const pending = getTableGridPending(curNode, ignored);
    if (pending.hasStruckTable) {
      emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
      return;
    }
    if (
      pending.hasPendingColumn ||
      pending.hasPendingRow ||
      pending.hasPendingColumnWidths ||
      pending.hasPendingSpan
    ) {
      emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
      return;
    }
    ctx.txTableWidthUpdated = true;
  }
  const touchesSpan =
    isTableCellElement(curNode) &&
    (Object.hasOwn(props, 'colSpan') || Object.hasOwn(props, 'rowSpan'));
  if (touchesSpan) {
    const cellRec = curNode as Readonly<Record<string, unknown>>;
    const curColSpan =
      typeof cellRec.colSpan === 'number' &&
      Number.isFinite(cellRec.colSpan) &&
      cellRec.colSpan > 1
        ? Math.floor(cellRec.colSpan)
        : 1;
    const curRowSpan =
      typeof cellRec.rowSpan === 'number' &&
      Number.isFinite(cellRec.rowSpan) &&
      cellRec.rowSpan > 1
        ? Math.floor(cellRec.rowSpan)
        : 1;
    const colSpanValid =
      !Object.hasOwn(props, 'colSpan') ||
      (props.colSpan == null && curColSpan > 1) ||
      (typeof props.colSpan === 'number' &&
        Number.isSafeInteger(props.colSpan) &&
        props.colSpan > curColSpan);
    const rowSpanValid =
      !Object.hasOwn(props, 'rowSpan') ||
      (props.rowSpan == null && curRowSpan > 1) ||
      (typeof props.rowSpan === 'number' &&
        Number.isSafeInteger(props.rowSpan) &&
        props.rowSpan > curRowSpan);
    if (!colSpanValid || !rowSpanValid) {
      emitGridRefusal(ctx, GRID_UNSUPPORTED_MESSAGE);
      return;
    }
    const tablePath = path.length >= 3 ? path.slice(0, -2) : null;
    const tableNode = tablePath
      ? getNodeAtDoc(curDoc, tablePath, docRoot)
      : null;
    if (tableNode && isTableElement(tableNode)) {
      const pending = getTableGridPending(tableNode, getTxIgnoreGridIds(ctx));
      if (pending.hasStruckTable) {
        emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
        return;
      }
      if (
        pending.hasPendingColumn ||
        pending.hasPendingRow ||
        pending.hasPendingColumnWidths ||
        pending.hasPendingSpan
      ) {
        emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
        return;
      }
    }
    ctx.session.txCellSpanExpanded = true;
  }

  const actor = currentAuthorId(ctx.session);
  if (
    isElementNode(curNode) &&
    curNode.type ===
      (hostEditor ? pluginElementType(hostEditor, 'field') : undefined) &&
    propKeys.length === 1 &&
    propKeys[0] === 'value'
  ) {
    const marks = getAuthoredEntries(curNode);
    if (
      marks.length &&
      marks.every(
        (mark) => mark.kind === 'insert' && getMarkAuthor(mark) === actor
      )
    ) {
      ctx.session.allowInternalInlineAuthored = true;
      ctx.origSetNodeProps(path, props, docRoot);
      return;
    }
  }
  const fmtId =
    touchesTableWidths || touchesSpan
      ? getTxSharedGridId(ctx)
      : getTxSharedFormatId(ctx);
  let effectiveProps: Readonly<Record<string, unknown>> =
    touchesTableWidths && 'columnWidths' in props && 'colSizes' in props
      ? { columnWidths: props.columnWidths }
      : props;
  if (
    isElementNode(curNode) &&
    typeof effectiveProps.type === 'string' &&
    effectiveProps.type !== curNode.type
  ) {
    const schema = hostEditor?.state.schema;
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
  const { changed, nextAuthored, nextProps } = buildFormatPropMarks(
    ctx,
    curNode,
    effectiveProps,
    actor,
    fmtId
  );
  if (ctx.withdrawingColumn && touchesTableWidths) {
    for (const mark of nextAuthored) {
      if (
        getMarkChangeId(mark) === ctx.withdrawingColumn &&
        mark.key === 'columnWidths'
      ) {
        mark.change = fmtId;
      }
    }
  }
  if (!changed) return;
  ctx.session.allowInternalInlineAuthored = true;
  ctx.origSetNodeProps(
    path,
    {
      ...nextProps,
      authored: nextAuthored.length > 0 ? nextAuthored : undefined,
    },
    docRoot
  );
};
