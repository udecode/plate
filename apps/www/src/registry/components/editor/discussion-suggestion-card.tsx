'use client';

import { cn } from 'cn';
import { CheckIcon, XIcon } from 'lucide-react';
import {
  type ElementNode,
  ends,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  PLUGINS,
  span,
  widthOf,
} from 'platejs';
import type { AuthoredChange, AuthoredPart } from 'platejs/authored';
import {
  AuthoredPlugin,
  authoredChange,
  authoredEditor,
  authoredSetView,
} from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import {
  commentsActiveIds,
  commentsCreateThread,
  commentsSetActive,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { scrollEditorIntoView } from 'platejs/dom';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  CommentCardHeader,
  CommentComposer,
  CommentThreadCard,
  formatCommentDate,
} from '@/registry/components/editor/comment';
import {
  DISCUSSION_DOCUMENT_DEPENDENCIES,
  DISCUSSION_PAGE_SIZE,
} from '@/registry/components/editor/discussion-store';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  getAuthorAvatarStyle,
  getUserInitials,
  isAIAuthorId,
  useUser,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import {
  areRelatedSuggestionsOwnedByEditor,
  decideSuggestionGroup,
  firstSuggestionGroupRange,
  formatConflictAuthorsLabel,
  formatSuggestionOutcomeMessage,
  readGroupConflictAuthors,
  sameStringArray,
  type SuggestionDecisionAction,
  type SuggestionDecisionOutcome,
} from '@/registry/lib/suggestion-review';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

type RuntimeEditor = ReturnType<typeof useEditor>;

const nonEmptyString = (value: unknown) =>
  typeof value === 'string' && value ? value : null;

// Voids hold their readable text in a property, not in their empty children.
const voidText = (node: ElementNode) => {
  switch (node.type) {
    case PLUGINS.date: {
      return nonEmptyString(node.value);
    }
    case PLUGINS.equation:
    case PLUGINS.inlineEquation: {
      return nonEmptyString(node.latex);
    }
    case PLUGINS.mention: {
      const name = nonEmptyString(node.label) ?? nonEmptyString(node.ref);

      return name ? `@${name}` : null;
    }
    default: {
      return null;
    }
  }
};

const readContentText = (node: NodeJSON): string => {
  if (isTextNode(node)) return node.text;

  return voidText(node) ?? node.children.map(readContentText).join('');
};

const sliceText = (nodes: readonly NodeJSON[]) =>
  nodes
    .map((node, index) =>
      index > 0 && isElementNode(node) && isElementNode(nodes[index - 1])
        ? `\n${readContentText(node)}`
        : readContentText(node)
    )
    .join('');

const textPreview = (text: string) => {
  const preview = text.trim();

  return preview.length > 80 ? `${preview.slice(0, 77)}…` : preview;
};

const MARK_LABELS: Readonly<Record<string, string>> = {
  bold: 'bold',
  code: 'code',
  italic: 'italic',
  strikethrough: 'strikethrough',
  subscript: 'subscript',
  superscript: 'superscript',
  underline: 'underline',
};

const formatPropertyLabel = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^./, (ch) => ch.toUpperCase());

const isTableCellType = (type: string) =>
  type === 'tableCell' ||
  type === 'tableHeaderCell' ||
  type === 'td' ||
  type === 'th';

const isTableRowType = (type: string) => type === 'tableRow' || type === 'tr';

const isTableType = (type: string) => type === 'table';

const collectTextMarks = (
  nodes: readonly NodeJSON[],
  out = new Set<string>()
) => {
  for (const node of nodes) {
    if (isTextNode(node)) {
      for (const [key, value] of Object.entries(node)) {
        if (
          key !== 'text' &&
          value !== undefined &&
          value !== null &&
          value !== false
        ) {
          out.add(key);
        }
      }
    } else if (isElementNode(node)) {
      collectTextMarks(node.children, out);
    }
  }
  return out;
};

const formatChangeDetails = (
  editor: RuntimeEditor,
  part: AuthoredPart
): Readonly<
  | { kind: 'columnWidths'; line: string; tableKey: string | null }
  | { kind: 'marks'; marks: readonly string[] }
  | { kind: 'other'; line: string }
> => {
  if (part.node !== null) {
    const beforeNode = editor.state.doc.node(part.node)?.value;
    const afterNode = part.content.value.children[0];
    if (
      beforeNode &&
      afterNode &&
      isElementNode(beforeNode) &&
      isElementNode(afterNode)
    ) {
      const beforeWidths = beforeNode.columnWidths;
      const afterWidths = afterNode.columnWidths;
      if (
        JSON.stringify(beforeWidths ?? null) !==
        JSON.stringify(afterWidths ?? null)
      ) {
        return {
          kind: 'columnWidths',
          line: `${formatPropertyLabel('columnWidths')}: ${JSON.stringify(beforeWidths ?? [])} → ${JSON.stringify(afterWidths ?? [])}`,
          tableKey: part.node,
        };
      }
    }
  }

  const baseRange = ends(part.base);
  const beforeSlice =
    baseRange.to > baseRange.from
      ? editor.state.doc.slice(
          span(baseRange.from, baseRange.to, baseRange.root)
        ).value.children
      : [];
  const beforeMarks = collectTextMarks(beforeSlice);
  const afterMarks = collectTextMarks(part.content.value.children);
  const changedMarks = [...new Set([...beforeMarks, ...afterMarks])]
    .filter((key) => beforeMarks.has(key) !== afterMarks.has(key))
    .sort();
  if (changedMarks.length > 0) {
    return {
      kind: 'marks',
      marks: changedMarks.map((key) => MARK_LABELS[key] ?? key),
    };
  }

  const preview = textPreview(sliceText(part.content.value.children));
  return {
    kind: 'other',
    line: preview ? `Format “${preview}”` : 'Change formatting',
  };
};

interface TableCellCoords {
  readonly colSpan: number;
  readonly colStart: number;
  readonly rowIndex: number;
  readonly rowSpan: number;
  readonly tableKey: string;
}

const buildTableGridIndex = (
  editor: RuntimeEditor,
  root: string | undefined
): Readonly<{
  byCellPos: ReadonlyMap<number, TableCellCoords>;
  byTableKey: ReadonlyMap<
    string,
    Readonly<{ rowCount: number; tableAt: number; tableEnd: number }>
  >;
}> => {
  const byCellPos = new Map<number, TableCellCoords>();
  const byTableKey = new Map<
    string,
    Readonly<{ rowCount: number; tableAt: number; tableEnd: number }>
  >();
  const size = editor.state.doc.size(root);
  if (size <= 0) return { byCellPos, byTableKey };

  for (const [tableKey, tableAtPoint, node] of editor.state.doc.nodes(
    span(0, size, root)
  )) {
    if (!isElementNode(node) || !isTableType(node.type)) continue;
    const rows = node.children.filter(
      (child): child is ElementNode =>
        isElementNode(child) && isTableRowType(child.type)
    );
    const tableAt = tableAtPoint.pos;
    const tableEnd = tableAt + widthOf(editor.state, node);
    byTableKey.set(tableKey, {
      rowCount: rows.length,
      tableAt,
      tableEnd,
    });
    const occupied: boolean[][] = [];
    let rowCursor = tableAt + 1;
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      occupied[r] ??= [];
      let col = 0;
      let cellCursor = rowCursor + 1;
      for (const child of row.children) {
        const w = widthOf(editor.state, child);
        if (isElementNode(child) && isTableCellType(child.type)) {
          while (occupied[r][col]) col += 1;
          const colSpan =
            typeof child.colSpan === 'number' && child.colSpan > 1
              ? child.colSpan
              : 1;
          const rowSpan =
            typeof child.rowSpan === 'number' && child.rowSpan > 1
              ? child.rowSpan
              : 1;
          for (let dr = 0; dr < rowSpan; dr += 1) {
            occupied[r + dr] ??= [];
            for (let dc = 0; dc < colSpan; dc += 1) {
              occupied[r + dr][col + dc] = true;
            }
          }
          byCellPos.set(cellCursor, {
            colSpan,
            colStart: col,
            rowIndex: r,
            rowSpan,
            tableKey,
          });
          col += colSpan;
        }
        cellCursor += w;
      }
      rowCursor += widthOf(editor.state, row);
    }
  }
  return { byCellPos, byTableKey };
};

const partsTouch = (
  editor: RuntimeEditor,
  del: AuthoredPart,
  ins: AuthoredPart
): boolean => {
  const d = ends(del.base);
  const i = ends(ins.base);
  if (d.root !== i.root) return false;
  if (i.from >= d.from && i.from <= d.to) return true;
  if (i.from > d.to && i.from <= d.to + 2) {
    const gap = editor.state.doc.slice(span(d.to, i.from, d.root)).value
      .children;
    if (sliceText(gap).length === 0) return true;
  }
  if (d.from > i.from && d.from <= i.from + 2) {
    const gap = editor.state.doc.slice(span(i.from, d.from, d.root)).value
      .children;
    if (sliceText(gap).length === 0) return true;
  }
  return false;
};

const describeSinglePart = (
  editor: RuntimeEditor,
  part: AuthoredPart
): string => {
  const { children } = part.content.value;
  if (
    children.length === 1 &&
    isElementNode(children[0]) &&
    isTableType(children[0].type)
  ) {
    if (part.kind === 'delete') return 'Delete table';
    if (part.kind === 'insert') return 'Add table';
  }
  const preview = textPreview(sliceText(children));
  switch (part.kind) {
    case 'delete': {
      return preview ? `Delete “${preview}”` : 'Delete content';
    }
    case 'insert': {
      return preview ? `Add “${preview}”` : 'Add content';
    }
    case 'format': {
      const details = formatChangeDetails(editor, part);
      return details.kind === 'marks'
        ? `Format: ${details.marks.join(', ')}`
        : details.line;
    }
    case 'move': {
      return preview ? `Move “${preview}”` : 'Move content';
    }
    default: {
      return preview ? `Edit “${preview}”` : 'Edit content';
    }
  }
};

const describeSuggestion = (
  rawEditor: RuntimeEditor,
  change: AuthoredChange | null,
  limit: number
) => {
  const editor = hasPlugin(rawEditor, AuthoredPlugin)
    ? authoredEditor(rawEditor, 'original')
    : rawEditor;
  const allParts = [...(change?.parts ?? [])].sort((a, b) => {
    const ae = ends(a.base);
    const be = ends(b.base);
    const ra = ae.root ?? '';
    const rb = be.root ?? '';
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (ae.from !== be.from) return ae.from - be.from;
    return a.kind === 'delete' && b.kind !== 'delete'
      ? -1
      : b.kind === 'delete' && a.kind !== 'delete'
        ? 1
        : 0;
  });
  if (allParts.length === 0) return ['Edit content'];
  const visibleParts = allParts.slice(0, limit);
  const allRoots = new Set(
    allParts.map((part) => ends(part.base).root ?? 'main')
  );
  const singleRoot = allRoots.size === 1;

  // Detect full-column deletes/inserts and whole-row deletes/inserts on tables.
  const consumed = new Set<number>();
  const prefixLines: string[] = [];

  if (singleRoot) {
    const { root } = ends(visibleParts[0].base);
    const grid = buildTableGridIndex(editor, root);

    // Group whole-cell deletions by table and grid column.
    const deletedColsByTable = new Map<
      string,
      Map<number, { indices: number[]; rows: Set<number> }>
    >();
    const insertedCellsByTable = new Map<
      string,
      Array<{ colIndex: number; index: number; rowIndex: number }>
    >();

    for (let idx = 0; idx < visibleParts.length; idx += 1) {
      const part = visibleParts[idx];
      const { children } = part.content.value;
      if (
        part.kind === 'delete' &&
        children.length > 0 &&
        children.every((c) => isElementNode(c) && isTableCellType(c.type))
      ) {
        const d = ends(part.base);
        let cur = d.from;
        for (const cellNode of children) {
          const coords = grid.byCellPos.get(cur);
          if (coords && coords.colSpan === 1 && coords.rowSpan === 1) {
            let tableMap = deletedColsByTable.get(coords.tableKey);
            if (!tableMap) {
              tableMap = new Map();
              deletedColsByTable.set(coords.tableKey, tableMap);
            }
            let entry = tableMap.get(coords.colStart);
            if (!entry) {
              entry = { indices: [], rows: new Set() };
              tableMap.set(coords.colStart, entry);
            }
            if (!entry.indices.includes(idx)) entry.indices.push(idx);
            entry.rows.add(coords.rowIndex);
          }
          cur += widthOf(editor.state, cellNode);
        }
      } else if (
        part.kind === 'insert' &&
        children.length > 0 &&
        children.every((c) => isElementNode(c) && isTableCellType(c.type))
      ) {
        const pos = ends(part.base).from;
        for (const [tableKey, info] of grid.byTableKey) {
          if (pos > info.tableAt && pos < info.tableEnd) {
            let rowIdx = 0;
            for (const [cellPos, coords] of grid.byCellPos) {
              if (coords.tableKey === tableKey && cellPos <= pos) {
                rowIdx = Math.max(rowIdx, coords.rowIndex);
              }
            }
            const list = insertedCellsByTable.get(tableKey) ?? [];
            list.push({
              colIndex: children.length,
              index: idx,
              rowIndex: rowIdx,
            });
            insertedCellsByTable.set(tableKey, list);
            break;
          }
        }
      }
    }

    for (const [tableKey, colMap] of deletedColsByTable) {
      const info = grid.byTableKey.get(tableKey);
      if (!info || info.rowCount === 0) continue;
      let fullColCount = 0;
      for (const [, entry] of colMap) {
        if (entry.rows.size === info.rowCount) {
          fullColCount += 1;
          for (const i of entry.indices) consumed.add(i);
        }
      }
      if (fullColCount > 0) {
        // Absorb matching columnWidths format on this table.
        for (let idx = 0; idx < visibleParts.length; idx += 1) {
          const part = visibleParts[idx];
          if (part.kind !== 'format') continue;
          const details = formatChangeDetails(editor, part);
          if (
            details.kind === 'columnWidths' &&
            details.tableKey === tableKey
          ) {
            consumed.add(idx);
          }
        }
        prefixLines.push(
          fullColCount === 1
            ? 'Delete column'
            : `Delete ${fullColCount} columns`
        );
      }
    }

    for (const [tableKey, list] of insertedCellsByTable) {
      const info = grid.byTableKey.get(tableKey);
      if (!info || info.rowCount === 0) continue;
      const rowsTouched = new Set(list.map((item) => item.rowIndex));
      if (rowsTouched.size === info.rowCount) {
        const colCount = list[0]?.colIndex ?? 1;
        for (const item of list) consumed.add(item.index);
        for (let idx = 0; idx < visibleParts.length; idx += 1) {
          const part = visibleParts[idx];
          if (part.kind !== 'format') continue;
          const details = formatChangeDetails(editor, part);
          if (
            details.kind === 'columnWidths' &&
            details.tableKey === tableKey
          ) {
            consumed.add(idx);
          }
        }
        prefixLines.push(
          colCount === 1 ? 'Add column' : `Add ${colCount} columns`
        );
      }
    }
  }

  const lines: string[] = [...prefixLines];
  const hasWidthFormat = visibleParts.some(
    (part, idx) =>
      !consumed.has(idx) &&
      part.kind === 'format' &&
      formatChangeDetails(editor, part).kind === 'columnWidths'
  );

  // Pre-scan for whole-row insertions/deletions.
  const isEmptyWrapperToken = (part: AuthoredPart): boolean =>
    part.kind === 'delete' &&
    part.node === null &&
    sliceText(part.content.value.children).length === 0;

  for (let i = 0; i < visibleParts.length; i += 1) {
    if (consumed.has(i)) continue;
    const part = visibleParts[i];
    if (isEmptyWrapperToken(part)) {
      consumed.add(i);
      continue;
    }
    const { children } = part.content.value;

    // Whole row(s) inserted or deleted (unless row delete is paired with columnWidths resize).
    if (
      (part.kind === 'insert' || (part.kind === 'delete' && !hasWidthFormat)) &&
      children.length > 0 &&
      children.every((c) => isElementNode(c) && isTableRowType(c.type))
    ) {
      consumed.add(i);
      const count = children.length;
      if (part.kind === 'insert') {
        lines.push(count === 1 ? 'Add row' : `Add ${count} rows`);
      } else {
        lines.push(count === 1 ? 'Delete row' : `Delete ${count} rows`);
      }
      continue;
    }

    // Merge touching format parts with identical marks.
    if (part.kind === 'format') {
      const details = formatChangeDetails(editor, part);
      if (details.kind === 'marks') {
        consumed.add(i);
        const markKey = details.marks.join(',');
        for (let j = i + 1; j < visibleParts.length; j += 1) {
          if (consumed.has(j)) continue;
          const next = visibleParts[j];
          if (next.kind !== 'format') continue;
          const nextDetails = formatChangeDetails(editor, next);
          if (
            nextDetails.kind === 'marks' &&
            nextDetails.marks.join(',') === markKey
          ) {
            consumed.add(j);
          }
        }
        lines.push(`Format: ${details.marks.join(', ')}`);
        continue;
      }
      consumed.add(i);
      lines.push(details.line);
      continue;
    }

    // Pair touching delete + insert into a Replace line.
    if (part.kind === 'delete') {
      const isWholeTableDelete =
        children.length === 1 &&
        isElementNode(children[0]) &&
        isTableType(children[0].type);
      let pairedIdx = -1;
      for (let j = i + 1; j < visibleParts.length; j += 1) {
        if (consumed.has(j)) continue;
        const candidate = visibleParts[j];
        if (
          candidate.kind === 'insert' &&
          partsTouch(editor, part, candidate)
        ) {
          if (
            isWholeTableDelete &&
            textPreview(sliceText(candidate.content.value.children)).length ===
              0
          ) {
            consumed.add(j);
            continue;
          }
          pairedIdx = j;
          break;
        }
      }
      if (pairedIdx !== -1) {
        consumed.add(i);
        consumed.add(pairedIdx);
        const delText = textPreview(sliceText(part.content.value.children));
        const insText = textPreview(
          sliceText(visibleParts[pairedIdx].content.value.children)
        );
        if (delText && insText) {
          lines.push(`Replace “${delText}” with “${insText}”`);
        } else if (insText) {
          lines.push(`Replace content with “${insText}”`);
        } else if (delText) {
          lines.push(`Delete “${delText}”`);
        } else {
          lines.push('Replace content');
        }
        continue;
      }
    } else if (part.kind === 'insert') {
      let pairedIdx = -1;
      for (let j = i + 1; j < visibleParts.length; j += 1) {
        if (consumed.has(j)) continue;
        const candidate = visibleParts[j];
        if (
          candidate.kind === 'delete' &&
          !isEmptyWrapperToken(candidate) &&
          partsTouch(editor, candidate, part)
        ) {
          pairedIdx = j;
          break;
        }
      }
      if (pairedIdx !== -1) {
        consumed.add(i);
        consumed.add(pairedIdx);
        const delText = textPreview(
          sliceText(visibleParts[pairedIdx].content.value.children)
        );
        const insText = textPreview(sliceText(part.content.value.children));
        if (delText && insText) {
          lines.push(`Replace “${delText}” with “${insText}”`);
        } else if (insText) {
          lines.push(`Replace content with “${insText}”`);
        } else if (delText) {
          lines.push(`Delete “${delText}”`);
        } else {
          lines.push('Replace content');
        }
        continue;
      }

      // Merge contiguous inline insertions across an inline element boundary.
      const mergedTexts: string[] = [];
      const firstText = sliceText(part.content.value.children);
      if (firstText.length > 0) {
        consumed.add(i);
        mergedTexts.push(firstText);
        let tail = part;
        for (let j = i + 1; j < visibleParts.length; j += 1) {
          if (consumed.has(j)) continue;
          const next = visibleParts[j];
          if (next.kind !== 'insert') continue;
          const nextText = sliceText(next.content.value.children);
          if (nextText.length === 0) continue;
          const te = ends(tail.base);
          const ne = ends(next.base);
          if (te.root !== ne.root || ne.from < te.to || ne.from > te.to + 2) {
            continue;
          }
          if (ne.from > te.to) {
            const gap = editor.state.doc.slice(span(te.to, ne.from, te.root))
              .value.children;
            if (sliceText(gap).length > 0) continue;
          }
          consumed.add(j);
          mergedTexts.push(nextText);
          tail = next;
        }
        const preview = textPreview(mergedTexts.join(''));
        lines.push(preview ? `Add “${preview}”` : 'Add content');
        continue;
      }
    }

    consumed.add(i);
    lines.push(describeSinglePart(editor, part));
  }

  return lines.length > 0 ? lines : ['Edit content'];
};

const suggestionReasons = (change: AuthoredChange | null) => {
  const reason =
    typeof change?.data?.reason === 'string' ? change.data.reason.trim() : '';

  return reason ? [reason] : [];
};

const sameLines = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length &&
  left.every((line, index) => line === right[index]);

const sameSuggestionText = (
  left: Readonly<{ descriptions: readonly string[]; reasons: string[] }>,
  right: Readonly<{ descriptions: readonly string[]; reasons: string[] }>
) =>
  sameLines(left.descriptions, right.descriptions) &&
  sameLines(left.reasons, right.reasons);

export function SuggestionDiscussionCard({
  createdAt,
  group,
  onDecisionApplied,
  onInteractionChange,
  threadIds,
}: {
  createdAt: Date;
  group: AuthoredChange;
  onDecisionApplied: () => void;
  onInteractionChange?: (blocked: boolean) => void;
  threadIds: readonly string[];
}) {
  const interactionsRef = React.useRef<Set<string>>(new Set());
  const unmountedRef = React.useRef(false);
  const [composerVersion, setComposerVersion] = React.useState(0);
  const [composerDirty, setComposerDirty] = React.useState(false);
  const interactionChangeRef = React.useRef(onInteractionChange);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
  React.useEffect(() => {
    unmountedRef.current = false;
    const interactions = interactionsRef.current;
    return () => {
      unmountedRef.current = true;
      interactions.clear();
      interactionChangeRef.current?.(false);
    };
  }, []);
  const setChildInteraction = React.useCallback(
    (key: string, blocked: boolean) => {
      if (unmountedRef.current) return;
      const next = interactionsRef.current;
      const had = next.has(key);
      if (blocked === had) return;
      if (blocked) next.add(key);
      else next.delete(key);
      interactionChangeRef.current?.(next.size > 0);
    },
    []
  );
  const editor = useEditor();
  const readOnly = useEditorSelector((current) => current.readOnly, {
    dependsOn: 'configuration',
  });
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const syncOpening =
    syncApi !== null &&
    (syncStatus.connection === 'joining' ||
      syncStatus.connection === 'loading');
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;
  const isOwnGroup =
    editor.userId !== undefined && group.author === editor.userId;
  const canAccept = !readOnly && !syncOpening && !syncDecideDenied;
  const canReject =
    !readOnly && !syncOpening && (!syncDecideDenied || isOwnGroup);
  const user = useUser(group.author);
  const groupKey = `${group.id}:${group.edits.length}`;
  const [outcomeState, setOutcomeState] = React.useState<{
    groupKey: string;
    result: SuggestionDecisionOutcome;
  } | null>(null);
  const outcome =
    outcomeState?.groupKey === groupKey ? outcomeState.result : null;
  const [shownState, setShownState] = React.useState({
    count: DISCUSSION_PAGE_SIZE,
    groupId: group.id,
  });
  const shown =
    shownState.groupId === group.id ? shownState.count : DISCUSSION_PAGE_SIZE;
  const readText = React.useCallback(
    (current: RuntimeEditor) => {
      const live = authoredChange(current, group.id) ?? group;

      return {
        descriptions: describeSuggestion(current, live, shown),
        reasons: suggestionReasons(live),
      };
    },
    [group, shown]
  );
  const { descriptions, reasons } = useEditorSelector(readText, {
    equalityFn: sameSuggestionText,
    dependsOn: 'document',
  });
  const setOutcome = (result: SuggestionDecisionOutcome) =>
    setOutcomeState({ groupKey, result });

  const decide = (
    action: SuggestionDecisionAction,
    related: readonly string[] = []
  ) => {
    const result = decideSuggestionGroup({
      action,
      editor,
      group,
      related,
      syncDecideDenied,
    });

    if (result.status === 'applied' || result.status === 'unchanged') {
      onDecisionApplied();
      return;
    }

    setOutcome(result);
  };
  const userDirectory = useUserDirectory();
  const conflictAuthors = useEditorSelector(
    (current) => readGroupConflictAuthors(current, group.id),
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameStringArray,
    }
  );
  const conflictLabel = formatConflictAuthorsLabel(
    conflictAuthors,
    (id) => userDirectory.getUser(id)?.name
  );
  const relatedIds = outcome?.status === 'blocked' ? outcome.with : [];
  const allRelatedOwned = useEditorSelector(
    (current) =>
      !syncDecideDenied ||
      areRelatedSuggestionsOwnedByEditor(current, relatedIds),
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const canRejectRelated = canReject && (!syncDecideDenied || allRelatedOwned);
  const outcomeMessage = formatSuggestionOutcomeMessage(outcome, {
    relatedDenied: syncDecideDenied && !canRejectRelated,
  });

  const avatarStyle = getAuthorAvatarStyle(group.author, editor.userId);

  return (
    <article className="relative" data-suggestion-review={group.id}>
      <CommentCardHeader
        as="header"
        authorAs="span"
        authorName={user?.name ?? group.author}
        avatar={
          isAIAuthorId(group.author) && !user?.avatarUrl ? (
            <PlateAiIcon
              blink
              className="size-5 shrink-0 text-foreground"
              state="idle"
            />
          ) : (
            <Avatar className="size-5 shrink-0">
              <AvatarImage alt={user?.name} src={user?.avatarUrl} />
              <AvatarFallback
                className="text-xs font-medium"
                style={avatarStyle}
              >
                {getUserInitials(user?.name).slice(0, 1)}
              </AvatarFallback>
            </Avatar>
          )
        }
        timestamp={formatCommentDate(createdAt)}
      />

      <div className="relative mt-1 mb-1 flex flex-col gap-1.5 ps-7 text-sm">
        {threadIds.length > 0 && (
          <div className="absolute start-[9px] top-0 h-full w-0.5 shrink-0 bg-muted" />
        )}
        {descriptions.map((description, index) => (
          <p className="text-foreground" key={`${index}:${description}`}>
            {description}
          </p>
        ))}
        {conflictLabel && (
          <p
            className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:border-amber-400/30 dark:text-amber-300"
            data-slot="suggestion-conflict"
            role="status"
          >
            {conflictLabel}. Accepting replaces competing edits.
          </p>
        )}
        {reasons.length > 0 && (
          <div
            className="flex flex-col gap-1 rounded-s-none rounded-e-md border-s-2 border-amber-500/50 bg-muted/50 px-3 py-2 text-foreground dark:border-amber-400/50"
            data-slot="suggestion-reason"
          >
            {reasons.map((reason) => (
              <p className="leading-snug wrap-break-word" key={reason}>
                {reason}
              </p>
            ))}
          </div>
        )}
        {group.parts.length > shown && (
          <Button
            className="self-start"
            onClick={() =>
              setShownState({
                count: shown + DISCUSSION_PAGE_SIZE,
                groupId: group.id,
              })
            }
            size="sm"
            variant="ghost"
          >
            Show {Math.min(DISCUSSION_PAGE_SIZE, group.parts.length - shown)}{' '}
            more changes
          </Button>
        )}
        {outcomeMessage && (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p>{outcomeMessage}</p>
            {outcome?.status === 'blocked' && relatedIds.length > 0 && (
              <div className="flex flex-wrap gap-2.5 md:gap-2 pointer-coarse:gap-2.5">
                <Button
                  className="h-10 px-3.5 text-sm md:h-7 md:px-2.5 md:text-xs pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
                  data-ink-passthrough=""
                  disabled={!canAccept}
                  onClick={() => decide('accept', relatedIds)}
                  size="sm"
                  variant="outline"
                >
                  Accept related
                </Button>
                <Button
                  className="h-10 px-3.5 text-sm md:h-7 md:px-2.5 md:text-xs pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
                  data-ink-passthrough=""
                  disabled={!canRejectRelated}
                  onClick={() => decide('reject', relatedIds)}
                  size="sm"
                  variant="outline"
                >
                  Reject related
                </Button>
              </div>
            )}
          </div>
        )}
        <div className="editor-suggestion-actions flex flex-wrap items-center gap-2.5 pt-1.5 md:gap-1.5 md:pt-1 pointer-coarse:gap-2.5 pointer-coarse:pt-1.5">
          <Button
            aria-label="Accept suggestion"
            className="extend-touch-target h-10 px-3.5 text-sm font-medium hover:border-emerald-500/35 hover:bg-emerald-500/10 hover:text-emerald-700 md:h-6 md:px-2 md:text-xs dark:hover:border-emerald-400/35 dark:hover:bg-emerald-500/15 dark:hover:text-emerald-300 pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
            data-ink-passthrough=""
            disabled={!canAccept}
            onClick={() => decide('accept')}
            size="xs"
            title="Accept suggestion"
            type="button"
            variant="outline"
          >
            <CheckIcon className="size-3.5" />
            <span>Accept</span>
          </Button>
          <Button
            aria-label="Reject suggestion"
            className="extend-touch-target h-10 px-3.5 text-sm font-medium hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive md:h-6 md:px-2 md:text-xs dark:hover:border-destructive/35 dark:hover:bg-destructive/15 pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
            data-ink-passthrough=""
            disabled={!canReject}
            onClick={() => decide('reject')}
            size="xs"
            title="Reject suggestion"
            type="button"
            variant="outline"
          >
            <XIcon className="size-3.5" />
            <span>Reject</span>
          </Button>
        </div>
      </div>

      {threadIds.length > 0 && (
        <div className="mt-2.5 flex flex-col gap-2.5">
          {threadIds.map((id) => (
            <CommentThreadCard
              id={id}
              key={id}
              onInteractionChange={(blocked) =>
                setChildInteraction(`thread:${id}`, blocked)
              }
              showReply={false}
              showResolve={false}
            />
          ))}
        </div>
      )}

      <CommentComposer
        ariaLabel="Comment on suggestion"
        autoFocus={composerVersion > 0}
        className="mt-2 border-t border-border/60 pt-2"
        key={composerVersion}
        onCancel={
          composerDirty
            ? () => {
                setComposerDirty(false);
                setChildInteraction('composer', false);
                setComposerVersion((version) => version + 1);
              }
            : undefined
        }
        onInteractionChange={(blocked) => {
          setComposerDirty(blocked);
          setChildInteraction('composer', blocked);
        }}
        onSubmit={(body) =>
          commentsCreateThread(editor, {
            body,
            excerpt: descriptions[0] ?? 'Suggestion',
            target: {
              id: group.id,
              ...(group.edits.length > 0
                ? {
                    members: [
                      {
                        id: group.id,
                        incarnations: [...group.edits],
                      },
                    ],
                  }
                : undefined),
              type: 'change',
            },
          })
        }
        placeholder="Write a reply..."
        variant="inline"
      />
    </article>
  );
}

export function DiscussionPanelSuggestion({
  className,
  createdAt,
  group,
  threadIds,
}: {
  className?: string;
  createdAt: Date;
  group: AuthoredChange;
  threadIds: readonly string[];
}) {
  const editor = useEditor();
  const activeChange = useActiveAuthored();
  const activeId = activeChange?.id ?? null;
  const setActiveId = React.useCallback(
    (nextId: string | null) => {
      authoredSetView(editor, { activeId: nextId });
    },
    [editor]
  );
  const resolvedActiveGroupId = useEditorSelector(
    (current) =>
      activeId ? (authoredChange(current, activeId)?.id ?? activeId) : null,
    { dependsOn: ['document', 'configuration'] }
  );
  const active = activeId === group.id || resolvedActiveGroupId === group.id;
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!active) return;

    containerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const handleActivate = () => {
    setActiveId(group.id);
    if (
      hasPlugin(editor, CommentsPlugin) &&
      commentsActiveIds(editor).length > 0
    ) {
      commentsSetActive(editor, []);
    }
    const range = firstSuggestionGroupRange(editor, group.id);
    if (range) {
      void scrollEditorIntoView(editor, range.anchor);
    }
  };

  return (
    <div className={cn('px-2 py-1.5', className)} ref={containerRef}>
      <div
        className={cn(
          'rounded-lg px-2.5 py-2.5 transition-colors hover:bg-accent/40',
          active &&
            'bg-accent/55 ring-1 ring-foreground/25 ring-inset hover:bg-accent/55 dark:ring-foreground/30'
        )}
        data-active={active ? 'true' : undefined}
        onFocusCapture={handleActivate}
        onPointerDownCapture={handleActivate}
      >
        <SuggestionDiscussionCard
          createdAt={createdAt}
          group={group}
          onDecisionApplied={() => {
            if (active) setActiveId(null);
          }}
          threadIds={threadIds}
        />
      </div>
    </div>
  );
}
