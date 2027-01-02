import {
  byId,
  type DocumentJSON,
  type Editor,
  type ElementNode,
  insertSlice,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  nodeOf,
  removeNode,
  select,
  selectionOf,
  setProps,
  sliceOf,
  valueOf,
} from 'platejs';
import {
  type InkBrush,
  type InkCopy,
  type InkMark,
  type InkStroke,
  inkMarks,
  inkRemove,
} from 'platejs/ink';

import {
  inkAddAnchoredMark,
  inkMeasureAnchor,
} from '@/registry/lib/ink-anchored-mark';

import * as D from './spaceink-data';

export * from './spaceink-data';

export type SpaceInkProgramCard = D.ProgramCardBody &
  Readonly<{ blockId: string; markIds: readonly string[] }>;

export const isSpaceInkPocket = (
  node: unknown
): node is D.SpaceInkPocketElementNode =>
  isElementNode(node) && node.type === D.BaseSpaceInkPocketPlugin.key;

/** Narrowest margin that still holds a long note, as a pill. */
export const PILL_LANE = 120;

export const computeMarginStage = (note: D.MarginNote, px: number) => {
  if (px >= note.minMarginWidth) return 'bare-margin';
  return note.shortLabel || px >= PILL_LANE ? 'crossing-pill' : 'allocated-row';
};

export const inkExtent = (strokes: readonly InkStroke[]) => {
  const points = strokes.flatMap((stroke) => stroke.points);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    bottom: Math.max(...ys),
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
  };
};

export function computePocketAutoGrow(
  pocket: Pick<D.SpaceInkPocketElementNode, 'height' | 'layout' | 'width'>,
  strokes: readonly InkStroke[]
) {
  const { bottom, right } = inkExtent(strokes);
  const grow = (size: number, max: number, edge: number) =>
    Math.min(max, Math.max(size, Math.ceil(edge)));
  const [maxWidth, maxHeight] = D.POCKETS[pocket.layout].max;
  return {
    height: grow(pocket.height, maxHeight, bottom + 26),
    width: grow(pocket.width, maxWidth, right + 30),
  };
}

/** The program a mark or tool runs, read from its translucent brush color. */
export const programKindOf = (
  source: Readonly<{ brush?: InkBrush; type?: string }> | null
): D.ProgramKind | null => {
  const { color, opacity } = source?.brush ?? D.PEN_BRUSH;
  const { citation, claim } = D.PROGRAM_HIGHLIGHTERS;
  const ink = opacity < 1 && color.toLowerCase();
  if (ink === citation.color) return 'citation';
  return ink === claim.color ? 'claim' : null;
};

const programCardBody = (
  kind: D.ProgramKind,
  blockId: string,
  text: string
): D.ProgramCardBody => {
  const known = D.PROGRAM_CARDS.find(
    (c) =>
      c.kind === kind &&
      (c.blockId === blockId || D.TOPICS[c.blockId].test(text))
  );
  if (known) return known;
  return kind === 'citation'
    ? {
        authors: 'Inline reference · InkPlugin',
        id: `ref-${blockId}`,
        kind,
        summary: 'Anchored to this live Plate block across reflow.',
        title: text.slice(0, 68) || 'Highlighted passage',
      }
    : {
        holdsUp: 'Anchoring marks keeps reading and critique aligned.',
        id: `claim-${blockId}`,
        kind,
        qualify: 'Freehand marks benefit from a rail when skimming.',
        sourceId: 'romat-2019',
        sourceLabel: 'Romat et al. (2019)',
        verdict: 'NUANCED · MEDIUM',
      };
};

export const programCardKey = (c: SpaceInkProgramCard) =>
  `${c.blockId}:${c.kind}:${c.id}`;

export function resolveSpaceInkProgramCards(
  marks: readonly InkMark[],
  readCopy: (id: string) => InkCopy | undefined
): SpaceInkProgramCard[] {
  const cards = marks.flatMap((mark) => {
    const kind = programKindOf(mark);
    const block = mark.blocks[0];
    const copy = block && readCopy(block.copy);
    if (!kind || !copy) return [];
    const text = block.runs
      .map((run) => copy.text.slice(run.start, run.end))
      .join(' ')
      .trim();
    const body = programCardBody(kind, copy.block, text || copy.text);
    return [{ ...body, blockId: copy.block, markIds: [mark.id] }];
  });
  return [...Map.groupBy(cards, programCardKey).values()].map((group) => ({
    ...group[0],
    markIds: group.flatMap((card) => card.markIds),
  }));
}

type TextTarget = Readonly<{ blockId: string; text: string }>;

const measureText = (ed: Editor, { blockId, text }: TextTarget) =>
  inkMeasureAnchor(ed, { blockId, kind: 'text', occurrence: 0, text });

/** Outlines `target` in page coordinates, one box per visual line. */
export const outlineText = (ed: Editor, target: TextTarget) =>
  measureText(ed, target)?.segmentBoxes ?? [];

const lineRangesOf = (ed: Editor, { blockId, text }: TextTarget) => {
  const key = byId(ed, blockId);
  const block = key ? nodeOf(ed, key) : null;
  const anchor = measureText(ed, { blockId, text });
  if (!anchor?.lineBoxes || !isElementNode(block)) return [];
  // Ink offsets count an inline pocket as one character.
  const flat = block.children
    .map((c) => (isTextNode(c) ? c.text : '\uFFFC'))
    .join('');
  const from = flat.indexOf(text);
  if (from === -1) return [];
  return anchor.lineBoxes.flatMap((line) => {
    const start = Math.max(from, line.startOffset);
    const end = Math.min(from + text.length, line.endOffset);
    const words = flat.slice(start, end).trimEnd();
    return words ? [{ end: start + words.length, start }] : [];
  });
};

const wave = (len: number, y: number, amp: number, pressure: number) =>
  Array.from({ length: len }, (_, i) => {
    const t = i / (len - 1);
    return [t, y + Math.sin(t * 5) * amp, pressure] as const;
  });

// One stroke per visual line: samples map onto the target's bounding box, which
// for a wrapped phrase also covers the words around it.
const addMark = (
  ed: Editor,
  target: TextTarget,
  brush: InkBrush,
  samples = wave(18, 0.52, 0.02, 0.5),
  history?: 'skip'
) =>
  lineRangesOf(ed, target).flatMap((range, i) => {
    const id = inkAddAnchoredMark(ed, {
      brush,
      history: history ?? (i > 0 ? 'merge' : undefined),
      samples,
      target: { blockId: target.blockId, kind: 'range', ...range },
    });
    return id ? [id] : [];
  });

const seededMarkIds = new WeakMap<Editor, readonly string[]>();

/** Paints the seeded ink, or repaints it for new wrapping. False until the essay has layout. */
export const paintSeedMarks = (ed: Editor): boolean => {
  const live = new Set(inkMarks(ed).map((mark) => mark.id));
  const seeded = seededMarkIds.get(ed);
  const stale = seeded?.filter((id) => live.has(id)) ?? [];
  if (seeded ? stale.length === 0 : live.size > 0) return true;
  const p1 = { blockId: 'spaceink-p1', text: 'margins were never empty space' };
  const p3 = { blockId: 'spaceink-p3', text: 'A page that refuses to move' };
  const pen = { ...D.PEN_BRUSH, size: 2 };
  const amber = { color: '#f59e0b', opacity: 0.32, size: 14 };
  if (lineRangesOf(ed, p1).length === 0) return false;
  ed.update((tx) => inkRemove(tx, stale), { save: false });
  seededMarkIds.set(ed, [
    ...addMark(ed, p1, pen, wave(24, 0.94, 0.04, 0.58), 'skip'),
    ...addMark(ed, p3, amber, undefined, 'skip'),
  ]);
  return true;
};

export const highlightProgramTarget = (ed: Editor, id: string) => {
  const card = D.PROGRAM_CARDS.find((c) => c.id === id);
  if (card) addMark(ed, card, D.PROGRAM_HIGHLIGHTERS[card.kind]);
};

const walkNodes = (
  nodes: readonly NodeJSON[],
  out: NodeJSON[] = []
): NodeJSON[] => {
  for (const node of nodes) {
    out.push(node);
    if (isElementNode(node)) walkNodes(node.children, out);
  }
  return out;
};

export const collectSpaceInkPockets = (
  value: DocumentJSON
): readonly D.SpaceInkPocketElementNode[] =>
  walkNodes(value.children).filter(
    isSpaceInkPocket
  ) as unknown as readonly D.SpaceInkPocketElementNode[];

export const updateSpaceInkPocket = (
  ed: Editor,
  pocketId: string,
  patch: Partial<D.SpaceInkPocketElementNode>
) => {
  const key = byId(ed, pocketId);
  if (key) {
    ed.update((tx) =>
      setProps(tx, key, patch as unknown as Readonly<Record<string, Json>>)
    );
  }
  return Boolean(key);
};

export const removeSpaceInkPocket = (ed: Editor, pocketId: string) => {
  const key = byId(ed, pocketId);
  if (key) ed.update((tx) => removeNode(tx, key));
  return Boolean(key);
};

const proseBlocks = (ed: Editor) =>
  valueOf(ed).children.filter(
    (block): block is ElementNode & { id: string } =>
      isElementNode(block) &&
      block.type === 'paragraph' &&
      typeof block.id === 'string' &&
      block.id !== 'spaceink-meta'
  );

export const proseBlockNearest = (ed: Editor, clientY: number) => {
  const gapTo = ({ id }: { id: string }) => {
    const target = { blockId: id, kind: 'block' } as const;
    const box = inkMeasureAnchor(ed, target)?.geometry.viewportRect;
    if (!box) return Number.MAX_VALUE;
    return Math.max(0, box.top - clientY, clientY - box.top - box.height);
  };
  return proseBlocks(ed).sort((a, b) => gapTo(a) - gapTo(b))[0]?.id;
};

// A full-width pocket skips paragraphs that already float one. The break lands
// after a sentence, past its space so the next line has no indent.
const partingPoint = (ed: Editor, layout: D.PocketLayout, blockId: string) => {
  const blocks = proseBlocks(ed);
  const start = blocks.findIndex((b) => b.id === blockId);
  const isOpen = (b: ElementNode) =>
    layout !== 'between-lines' ||
    !b.children.some((c) => isSpaceInkPocket(c) && c.layout === 'wrapped');
  const block = blocks.slice(Math.max(0, start)).find(isOpen) ?? blocks[0];
  if (!block) return undefined;
  const index = block.children.findLastIndex((c) => isTextNode(c));
  const leaf = block.children[index];
  if (!isTextNode(leaf)) return undefined;
  const stop = leaf.text.search(/[.?!] \S/);
  return {
    offset: stop === -1 ? leaf.text.length : stop + 2,
    path: [valueOf(ed).children.indexOf(block), index],
  };
};

export function insertSpaceInkPocket(
  ed: Editor,
  layout: D.PocketLayout,
  coldBlockId = 'spaceink-p1'
) {
  const id = `pocket-user-${Date.now()}`;
  const cold = selectionOf(ed) === null;
  const at = cold ? partingPoint(ed, layout, coldBlockId) : undefined;
  ed.update((tx) => {
    const pt = at ? tx.state.doc.point(at.path, at.offset) : null;
    insertSlice(
      tx,
      sliceOf([D.createPocket(id, layout) as unknown as NodeJSON]),
      pt ? { anchor: pt, focus: pt } : undefined
    );
    if (cold) select(tx, null);
  });
  return id;
}
