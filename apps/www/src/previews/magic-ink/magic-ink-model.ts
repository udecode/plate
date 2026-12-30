import {
  applyPreserveCase,
  byId,
  deleteRange,
  type Editor,
  elementOf,
  insertText,
  isElementNode,
  isTextNode,
  type NodeJSON,
  removeNode,
  replace,
  span,
  split,
  valueOf,
} from 'platejs';
import {
  inkCopy,
  inkSetDigitized,
  inkShownMarks,
  inkSubmitRound,
} from 'platejs/labs/ink';

import {
  findWholeWordSpans,
  MAGIC_INK_COLOR,
  type MagicAction,
  type StructureTarget,
} from './magic-ink-data';
import {
  readStroke,
  sliceGap,
  strikeWord,
  strokesNear,
} from './magic-ink-strokes';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export {
  createInitialMagicInkValue,
  INITIAL_MAGIC_INK_SEEDS,
  MAGIC_INK_BRUSH,
  PASSIVE_INK_BRUSH,
} from './magic-ink-data';

const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const splitClauses = (raw: string) => {
  const cleaned = raw.trim().replace(/\.$/u, '');
  const label = /^([^:,]{1,24}):/u.exec(cleaned);
  return {
    items: cleaned
      .slice(label?.[0].length ?? 0)
      .trim()
      .split(/\s*(?:;|,\s+and\s+|,)\s*/u)
      .map((item) => item.trim().replace(/^and\s+/iu, ''))
      .filter(Boolean),
    prefix: label?.[1].trim() ?? '',
  };
};

const PRICED_ITEM =
  /^(.+?)\s+([$€£]\d[\d.,/a-zA-Z]*)\s*(?:\(([^)]+)\)|[-–—]\s*(.+)|\s+(.+))?$/u;
const PAIRED_ITEM = /^([^:–—-]+?)\s*(?::|[-–—])\s*(.+)$/u;

export const parseParagraphToTable = (text: string) => {
  const { items, prefix } = splitClauses(text);
  const cellsOf = (pattern: RegExp) => {
    const rows = items.map((item) =>
      (pattern.exec(item) ?? [])
        .slice(1)
        .filter(Boolean)
        .map((cell, i) => (i === 0 ? cell.trim() : capitalize(cell.trim())))
    );
    return items.length >= 2 && rows.every((row) => row.length > 0)
      ? rows
      : null;
  };

  const priced = cellsOf(PRICED_ITEM);
  if (priced) {
    const width = Math.max(...priced.map((row) => row.length));
    return {
      headers: ['Plan', 'Price', 'For'].slice(0, width),
      rows: priced.map((row) => [...row, ''].slice(0, width)),
    };
  }
  const paired = cellsOf(PAIRED_ITEM);
  return {
    headers: [prefix || 'Item', paired ? 'Detail' : 'Notes'],
    rows:
      paired ??
      (items.length > 0 ? items : [text.trim()]).map((item, i) => [
        `${i + 1}`,
        capitalize(item),
      ]),
  };
};

// A mark keeps the text it was drawn on, so shift its offset past later edits.
const liveOffsetOf = (drawnText: string, liveText: string, offset: number) => {
  if (liveText.startsWith(drawnText.slice(0, offset))) return offset;
  return liveText.endsWith(drawnText.slice(offset))
    ? liveText.length - (drawnText.length - offset)
    : null;
};

export const classifyMagicMarks = (
  editor: Editor,
  {
    replacements = {},
    structures = {},
  }: {
    replacements?: Readonly<Record<string, string>>;
    structures?: Readonly<Record<string, StructureTarget>>;
  } = {}
): MagicAction[] => {
  const readCopy = (id: string) => inkCopy(editor, id);
  const textBlock = (id: string | undefined) => {
    const key = id ? byId(editor, id) : null;
    const node = key ? elementOf(editor, key)?.node : null;
    return id && (node?.type === 'paragraph' || node?.type === 'heading')
      ? { id, text: nodeText(node), type: node.type }
      : null;
  };
  const strokes = inkShownMarks(editor)
    .filter((mark) => mark.brush.color === MAGIC_INK_COLOR)
    .map((mark) => {
      const stroke = readStroke(mark, readCopy);
      return { ...stroke, block: textBlock(stroke.blockId) };
    });

  const actions: MagicAction[] = [];
  const gridMarkIds = new Set<string>();
  const reshaped = new Set<string>();
  const deleted = new Set<string>();

  const straight = new Set(
    strokes.filter(
      ({ shape }) => shape === 'horizontal' || shape === 'vertical'
    )
  );
  for (const seed of straight) {
    straight.delete(seed);
    const cluster = [seed];
    for (const stroke of cluster) {
      for (const other of straight) {
        if (!strokesNear(stroke, other, 36)) continue;
        straight.delete(other);
        cluster.push(other);
      }
    }
    const crossing = cluster.filter((a) =>
      cluster.some((b) => a.shape !== b.shape && strokesNear(a, b, 8))
    );
    const block = crossing.find((stroke) => stroke.block)?.block;
    if (!block || reshaped.has(block.id)) continue;

    const markIds = cluster
      .filter(
        (stroke) => crossing.includes(stroke) || stroke.blockId === block.id
      )
      .map(({ mark }) => mark.id);
    for (const id of markIds) gridMarkIds.add(id);
    reshaped.add(block.id);
    actions.push({
      blockId: block.id,
      kind: 'to-table',
      markIds,
      rowCount: parseParagraphToTable(block.text).rows.length,
    });
  }

  const loose = strokes.filter(({ mark }) => !gridMarkIds.has(mark.id));
  const rewrites: Array<
    NonNullable<ReturnType<typeof strikeWord>> & {
      key: string;
      markIds: string[];
    }
  > = [];
  for (const stroke of loose) {
    const { block, mark, shape } = stroke;
    if (shape === 'horizontal' && stroke.w <= 150) {
      const word = strikeWord(stroke, readCopy);
      if (!word) continue;
      const key = word.text.toLowerCase();
      const same = rewrites.find((rewrite) => rewrite.key === key);
      if (same) same.markIds.push(mark.id);
      else rewrites.push({ ...word, key, markIds: [mark.id] });
    }
    if (!block || reshaped.has(block.id)) continue;
    const base = { blockId: block.id, markIds: [mark.id] };
    if (shape === 'loop') {
      reshaped.add(block.id);
      const isList = splitClauses(block.text).items.length >= 2;
      actions.push({
        ...base,
        kind: 'structure-block',
        target:
          structures[mark.id] ??
          structures[block.id] ??
          (isList ? 'bullets' : 'callout'),
      });
    } else if (shape === 'scribble' && !deleted.has(block.id)) {
      deleted.add(block.id);
      actions.push({ ...base, kind: 'delete-block' });
    }
  }

  // Slices wait for every loop and scribble, which take the whole block.
  const splits: Array<{ blockId: string; markIds: string[]; offset: number }> =
    [];
  for (const stroke of loose) {
    const gap = stroke.isSlice ? sliceGap(stroke, readCopy) : null;
    const block = textBlock(gap?.blockId);
    if (
      !gap ||
      block?.type !== 'paragraph' ||
      reshaped.has(block.id) ||
      deleted.has(block.id)
    ) {
      continue;
    }
    const offset = liveOffsetOf(gap.text, block.text, gap.offset);
    if (offset === null) continue;
    const same = splits.find(
      (item) => item.blockId === block.id && item.offset === offset
    );
    if (same) same.markIds.push(stroke.mark.id);
    else splits.push({ blockId: block.id, markIds: [stroke.mark.id], offset });
  }

  return [
    ...actions,
    ...splits.map((item) => ({ ...item, kind: 'split-block' as const })),
    ...rewrites.flatMap(({ text: fromWord, ...rewrite }) => {
      let count = 0;
      for (const entry of editor.doc.nodes(span(0, editor.doc.size()))) {
        const node = entry[2];
        if (isTextNode(node)) {
          count += findWholeWordSpans(node.text, fromWord).length;
        }
      }
      const toWord =
        rewrite.markIds
          .map((id) => replacements[id])
          .find((value) => value !== undefined) ??
        replacements[rewrite.key] ??
        '';
      return count > 0
        ? { ...rewrite, count, fromWord, kind: 'rewrite-word' as const, toWord }
        : [];
    }),
  ];
};

export const sameActions = (
  a: readonly MagicAction[],
  b: readonly MagicAction[]
) => JSON.stringify(a) === JSON.stringify(b);

export const isActionRunnable = (action: MagicAction) =>
  action.kind !== 'rewrite-word' || action.toWord.trim().length > 0;

const compileTable = (blockId: string, text: string) => {
  const { headers, rows } = parseParagraphToTable(text);
  return {
    children: [headers, ...rows].map((cells, i) => ({
      children: cells.map((cell) => ({
        children: [
          {
            children: [i === 0 ? { bold: true, text: cell } : { text: cell }],
            type: 'paragraph',
          },
        ],
        header: i === 0,
        type: 'tableCell',
      })),
      type: 'tableRow',
    })),
    id: `${blockId}-table`,
    type: 'table',
  };
};

const compileCallout = (blockId: string, text: string) => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  icon: '💡',
  id: `${blockId}-callout`,
  type: 'callout',
  variant: 'info',
});

const compileBullets = (blockId: string, text: string) => {
  const { items, prefix } = splitClauses(text);
  const bullets = (items.length > 0 ? items : [text]).map((item, i) => ({
    children: [{ text: capitalize(item) }],
    id: `${blockId}-li-${i + 1}`,
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  }));
  const label = {
    children: [{ bold: true, text: prefix }],
    id: `${blockId}-label`,
    type: 'paragraph',
  };
  return { bullets, nodes: prefix ? [label, ...bullets] : bullets };
};

export const executeMagicActions = (
  editor: Editor,
  actions: readonly MagicAction[]
) => {
  const runnable = actions.filter(isActionRunnable);
  const markIds = [...new Set(runnable.flatMap((action) => action.markIds))];
  const rewrittenWords = new Set<string>();
  const summary: string[] = [];

  editor.update(
    (tx) => {
      const round = inkSubmitRound(tx, markIds, { status: 'pending' });
      inkSetDigitized(tx, markIds, {
        at: Date.now(),
        by: 'ai',
        ...(round ? { roundId: round.id } : {}),
      });

      // Splits run before anything shifts positions, from the last cut up, so each
      // offset still holds and ink on a trailing half follows its words.
      const splits = runnable
        .filter((action) => action.kind === 'split-block')
        .map((action) => {
          const key = byId(tx, action.blockId);
          const blk = key ? elementOf(tx, key) : null;
          return { ...action, at: blk?.at ?? -1 };
        })
        .sort((a, b) => b.at - a.at || b.offset - a.offset);
      let splitSeq = 0;
      for (const { blockId, offset } of splits) {
        const key = byId(tx, blockId);
        const entry = key ? elementOf(tx, key) : null;
        if (!entry) continue;
        const head = nodeText(entry.node).slice(0, offset).trimEnd();
        const fromPos = Math.min(entry.start + head.length, entry.end);
        const toPos = Math.min(entry.start + offset, entry.end);
        if (toPos > fromPos) {
          deleteRange(tx, span(fromPos, toPos, entry.root));
        }
        splitSeq += 1;
        split(
          tx,
          { id: `${blockId}-split-${splitSeq}` },
          span(fromPos, fromPos, entry.root)
        );
        summary.push('Split');
      }

      // Blocks change shape before words do, so a rewrite also reaches new table,
      // list and callout text.
      for (const action of runnable) {
        if (action.kind === 'rewrite-word' || action.kind === 'split-block') {
          continue;
        }
        const key = byId(tx, action.blockId);
        const entry = key ? elementOf(tx, key) : null;
        if (!entry) continue;
        if (action.kind === 'delete-block') {
          if (valueOf(tx).children.length <= 1) continue;
          removeNode(tx, entry.key);
          summary.push('1 cut');
          continue;
        }
        const text = nodeText(entry.node);
        const from = entry.at;
        const to = entry.end + 1;
        if (action.kind === 'to-table') {
          replace(tx, from, to, entry.root, [
            compileTable(action.blockId, text),
          ]);
          summary.push('Table');
        } else if (action.target === 'callout') {
          replace(tx, from, to, entry.root, [
            compileCallout(action.blockId, text),
          ]);
          summary.push('Callout');
        } else {
          const { bullets, nodes } = compileBullets(action.blockId, text);
          replace(tx, from, to, entry.root, nodes);
          summary.push(`${bullets.length} bullets`);
        }
      }

      for (const action of runnable) {
        if (action.kind !== 'rewrite-word') continue;
        const replacement = action.toWord.trim();
        const hits: Array<
          Readonly<{ from: number; root?: string; text: string; to: number }>
        > = [];
        for (const [, at, node] of tx.state.doc.nodes(
          span(0, tx.state.doc.size())
        )) {
          if (!isTextNode(node)) continue;
          for (const [start, end] of findWholeWordSpans(
            node.text,
            action.fromWord
          )) {
            hits.push({
              from: at.pos + start,
              root: at.root,
              text: node.text.slice(start, end),
              to: at.pos + end,
            });
          }
        }
        for (const { from, root, text, to } of hits.toReversed()) {
          deleteRange(tx, span(from, to, root));
          insertText(
            tx,
            applyPreserveCase(text, replacement),
            span(from, from, root)
          );
        }
        if (hits.length === 0) continue;
        rewrittenWords.add(replacement);
        summary.push(`${hits.length}× ${replacement}`);
      }
    },
    { merge: false }
  );

  return {
    appliedCount: summary.length,
    rewrittenWords: [...rewrittenWords],
    summary: summary.join(' · ') || 'Applied magic ink.',
  };
};
