import {
  definePlugin,
  type DocumentValue,
  type Editor,
  ElementApi,
  type ElementNode,
  NodeApi,
  TextApi,
  type Value,
} from 'platejs';
import type { InkBrush, InkCopy, InkMark, InkStroke } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';

export type PocketLayout = 'between-lines' | 'between-words' | 'wrapped';
export type MarginStage = 'allocated-row' | 'bare-margin' | 'crossing-pill';
export type TypographyPreset = keyof typeof TYPOGRAPHY_PRESETS;
export type MarginNote = (typeof INITIAL_MARGIN_NOTES)[number];

export interface SpaceInkPocketElementNode extends ElementNode {
  height: number;
  id: string;
  label: string;
  layout: PocketLayout;
  pocketId: string;
  strokes: readonly InkStroke[];
  type: 'spaceinkPocket';
  width: number;
}

export type SpaceInkProgramCard = Readonly<
  { blockId: string; id: string; markIds: readonly string[] } & (
    | { authors: string; kind: 'citation'; summary: string; title: string }
    | {
        holdsUp: string;
        kind: 'claim';
        qualify: string;
        sourceId: string;
        sourceLabel: string;
        verdict: string;
      }
  )
>;

export const HANDWRITING_FONT = "'Bradley Hand', 'Caveat', cursive";
export const SPACEINK_POCKET_TYPE = 'spaceinkPocket' as const;
export const PEN_COLOR = '#c2410c';

export const PROGRAM_HIGHLIGHTERS = {
  citation: { color: '#16a34a', label: 'Cite', opacity: 0.3, size: 16 },
  claim: { color: '#ea580c', label: 'Verify', opacity: 0.32, size: 16 },
} as const;

export const TYPOGRAPHY_PRESETS = {
  compact: [450, "'Inter',sans-serif", 'Compact', 1.68, 15],
  editorial: [520, "'Iowan Old Style',Georgia,serif", 'Editorial', 1.82, 17.5],
  reader: [700, "'Iowan Old Style',Georgia,serif", 'Reader', 1.9, 21],
} as const;

const BOUNDS = {
  'between-lines': [460, 74, 680, 220, 'Between lines'],
  'between-words': [112, 36, 240, 96, 'Between words'],
  wrapped: [174, 108, 276, 240, 'Wrapped note'],
} as const;

const CITES = {
  'jackson-2001': [
    'spaceink-p1',
    '(Jackson, 2001)',
    'Marginalia: Readers Writing in Books',
    'H. J. Jackson · Yale Univ. Press, 2001',
    'Readers treated margins as a live workspace for indexing and debating claims.',
  ],
  'romat-2019': [
    'spaceink-p2',
    '(Romat et al., UIST 2019)',
    'SpaceInk: Making Space for In-Context Annotations',
    'H. Romat, N. Henry Riche, K. Hinckley et al. · UIST 2019',
    'Inline whitespace pockets let readers sketch in context while prose stays editable.',
  ],
} as const;

const CLAIMS = {
  p1: [
    'claim-margins',
    'SUPPORTED · HIGH',
    'Books (1500-1850) reserved 35-45% margin area for glosses.',
    'Digital tools like Hypothes.is anchor notes inside detached sidebars.',
    'jackson-2001',
    'Jackson (2001)',
  ],
  p2: [
    'claim-pockets',
    'SUPPORTED · HIGH',
    'UIST 2019 studies found inline pockets cut gaze-switching vs sidebars.',
    'Narrow columns and phones still need inline rows or a margin rail.',
    'romat-2019',
    'Romat et al. (2019)',
  ],
} as const;

const note = (
  id: string,
  anchorBlockId: string,
  color: string,
  minMarginWidth: number,
  shortLabel: boolean,
  text: string
) => ({ anchorBlockId, color, id, minMarginWidth, shortLabel, text });

export const INITIAL_MARGIN_NOTES = [
  note('note-short-nb', 'spaceink-p1', '#c2410c', 56, true, 'Key'),
  note(
    'note-gloss',
    'spaceink-p2',
    '#1d4ed8',
    172,
    false,
    'Medieval glosses wrapped the main text on all four sides.'
  ),
  note('note-short-q', 'spaceink-p3', '#7c3aed', 56, true, '?'),
  note(
    'note-adapt',
    'spaceink-p4',
    '#047857',
    176,
    false,
    'Longer notes step inline as margins narrow while short cues stay marginal.'
  ),
] as const;

export const BaseSpaceInkPocketPlugin = definePlugin(SPACEINK_POCKET_TYPE, {
  schema: { element: { void: 'inline' } },
});

export const isSpaceInkPocket = (
  node: unknown
): node is SpaceInkPocketElementNode =>
  ElementApi.isElement(node) && node.type === SPACEINK_POCKET_TYPE;

export const computeMarginStage = (
  n: Pick<MarginNote, 'minMarginWidth' | 'shortLabel'>,
  px: number
): MarginStage =>
  n.shortLabel
    ? px >= 56
      ? 'bare-margin'
      : 'crossing-pill'
    : px >= n.minMarginWidth
      ? 'bare-margin'
      : px >= 104
        ? 'crossing-pill'
        : 'allocated-row';

export function computePocketAutoGrow(
  pocket: Pick<SpaceInkPocketElementNode, 'height' | 'layout' | 'width'>,
  strokes: readonly InkStroke[]
) {
  const b = BOUNDS[pocket.layout];
  let maxX = 0;
  let maxY = 0;
  for (const s of strokes) {
    for (const { x, y } of s.points) {
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return {
    height: Math.min(b[3], Math.max(pocket.height, Math.ceil(maxY + 26))),
    width:
      pocket.layout === 'between-lines'
        ? pocket.width
        : Math.min(b[2], Math.max(pocket.width, Math.ceil(maxX + 30))),
  };
}

const wave = (len: number, y: number, amp: number, p: number) =>
  Array.from({ length: len }, (_, i) => {
    const t = i / (len - 1);
    return [0.01 + t * 0.98, y + Math.sin(t * 5) * amp, p] as const;
  });

const pk = (
  id: string,
  layout: PocketLayout,
  label: string,
  width: number,
  height: number,
  spec = ''
): SpaceInkPocketElementNode => ({
  children: [{ text: '' }],
  height,
  id,
  label,
  layout,
  pocketId: id,
  strokes: spec
    ? spec.split(';').map((s, i) => {
        const [color, raw] = s.split(':');
        const points = raw.split(' ').map((q) => {
          const [x, y] = q.split(',');
          return { x: Number(x), y: Number(y) };
        });
        return { color, id: `s-${i}`, points, width: 2.3 };
      })
    : [],
  type: SPACEINK_POCKET_TYPE,
  width,
});

const para = (
  id: string,
  ...parts: ReadonlyArray<SpaceInkPocketElementNode | string>
): ElementNode => ({
  children: parts.map((c) => (typeof c === 'string' ? { text: c } : c)),
  id,
  type: 'paragraph',
});

export const createInitialSpaceInkValue = (): Value => [
  {
    children: [{ text: 'On Tools That Make Room for Thought' }],
    id: 'spaceink-title',
    level: 2,
    type: 'heading',
  },
  para(
    'spaceink-meta',
    'Field essay · Reader margins & fluid inline notes · Draft 2'
  ),
  para(
    'spaceink-p1',
    'For five centuries, book margins were never empty space (Jackson, 2001). Renaissance scholars treated the white border as a live second voice: questioning claims and sketching diagrams beside prose. ',
    pk(
      'pocket-wrapped',
      'wrapped',
      'Wrapped sketch',
      176,
      112,
      '#1d4ed8:18,28 62,26 64,58 17,60 18,28;#c2410c:70,42 104,42 96,35 104,42 96,49;#047857:24,82 76,76 140,80'
    ),
    'Digital text broke that bargain. Whenever you write beside a sentence on screen, the paragraph stays rigid and forces thought into a detached sidebar.'
  ),
  para(
    'spaceink-p2',
    'When a page opens soft pockets directly between lines (Romat et al., UIST 2019), the reading surface behaves like living paper.',
    pk(
      'pocket-lines',
      'between-lines',
      'Between lines',
      460,
      76,
      '#c2410c:22,42 52,24 84,40 124,26 156,38;#047857:210,26 264,24 294,38 232,44 210,26'
    ),
    ' Type anywhere here and watch the pocket and lines reflow together. Draw near any pocket edge and whitespace expands to meet your pen.'
  ),
  para(
    'spaceink-p3',
    'Even a quick word-level interruption sits right between words',
    pk(
      'pocket-words',
      'between-words',
      'Between words',
      112,
      36,
      '#7c3aed:14,20 34,12 58,22 92,16'
    ),
    'without breaking the sentence. A page that refuses to move turns annotation into filing; one that parts cleanly turns reading into dialogue.'
  ),
  para(
    'spaceink-p4',
    'Ready to read straight through? One tap slides every inline pocket into the margin rail until you call them back.'
  ),
];

export const classifyProgramHighlight = (
  brush: Pick<InkBrush, 'color' | 'opacity'>
): 'citation' | 'claim' | null => {
  if (brush.opacity >= 1) return null;
  const c = brush.color.toLowerCase();
  if (c === PROGRAM_HIGHLIGHTERS.citation.color) return 'citation';
  return c === PROGRAM_HIGHLIGHTERS.claim.color ? 'claim' : null;
};

const RE_P1 =
  /jackson|marginalia|five centuries|renaissance|margins were never|broke that bargain|sidebar/i;
const RE_P2 = /romat|uist|spaceink|pocket|living paper|reflow|whitespace/i;

export function resolveSpaceInkProgramCards(
  marks: readonly InkMark[],
  readCopy: (id: string) => InkCopy | undefined
): SpaceInkProgramCard[] {
  const map = new Map<string, SpaceInkProgramCard>();
  for (const mark of marks) {
    const kind = classifyProgramHighlight(mark.brush);
    const block = mark.blocks[0];
    const copy = block ? readCopy(block.copy) : undefined;
    if (!kind || !block || !copy) continue;
    const text =
      block.runs
        .map((r) => copy.text.slice(r.start, r.end))
        .join(' ')
        .trim() || copy.text;
    const slot =
      RE_P1.test(text) || copy.block === 'spaceink-p1'
        ? 'p1'
        : RE_P2.test(text) || copy.block === 'spaceink-p2'
          ? 'p2'
          : null;
    let card: SpaceInkProgramCard;
    if (kind === 'citation') {
      const id =
        slot === 'p1'
          ? 'jackson-2001'
          : slot === 'p2'
            ? 'romat-2019'
            : `ref-${copy.block}`;
      const c = slot ? CITES[id as keyof typeof CITES] : null;
      card = {
        authors: c?.[3] ?? 'Inline reference · InkPlugin',
        blockId: copy.block,
        id,
        kind,
        markIds: [mark.id],
        summary: c?.[4] ?? 'Anchored to this live Plate block across reflow.',
        title: c?.[2] ?? (text.slice(0, 68) || 'Highlighted passage'),
      };
    } else {
      const k = slot ? CLAIMS[slot] : null;
      card = {
        blockId: copy.block,
        holdsUp:
          k?.[2] ?? 'Anchoring marks keeps reading and critique aligned.',
        id: k?.[0] ?? `claim-${copy.block}`,
        kind,
        markIds: [mark.id],
        qualify: k?.[3] ?? 'Freehand marks benefit from a rail when skimming.',
        sourceId: k?.[4] ?? 'romat-2019',
        sourceLabel: k?.[5] ?? 'Romat et al. (2019)',
        verdict: k?.[1] ?? 'NUANCED · MEDIUM',
      };
    }
    const key = `${copy.block}:${kind}:${card.id}`;
    const prev = map.get(key);
    map.set(
      key,
      prev ? { ...prev, markIds: [...prev.markIds, mark.id] } : card
    );
  }
  return [...map.values()];
}

const lineRangesOf = (ed: Editor, blockId: string, text: string) => {
  const block = ed.read.nodes.byId(blockId)?.node;
  const lines = ed
    .plugin(InkPlugin)
    .api.measureAnchor({ blockId, kind: 'text', text })?.lineBoxes;
  if (!lines || !ElementApi.isElement(block)) return [];
  // Ink offsets count an inline pocket as one character.
  const flat = block.children
    .map((c) => (TextApi.isText(c) ? c.text : '\uFFFC'))
    .join('');
  const from = flat.indexOf(text);
  if (from === -1) return [];
  return lines.flatMap((line) => {
    const start = Math.max(from, line.startOffset);
    const words = flat
      .slice(start, Math.min(from + text.length, line.endOffset))
      .trimEnd();
    return words ? [{ end: start + words.length, start }] : [];
  });
};

// One stroke per visual line: samples map onto the target's bounding box, which
// for a wrapped phrase also covers the words around it.
const addMark = (
  ed: Editor,
  blockId: string,
  text: string,
  brush: InkBrush,
  samples: ReturnType<typeof wave>,
  history?: 'skip'
) => {
  for (const [i, range] of lineRangesOf(ed, blockId, text).entries()) {
    ed.plugin(InkPlugin).api.addAnchoredMark({
      brush,
      history: history ?? (i > 0 ? 'merge' : undefined),
      samples,
      target: { blockId, kind: 'range', ...range },
    });
  }
};

const SEED_MARKS = [
  [
    'spaceink-p1',
    'margins were never empty space',
    { color: PEN_COLOR, opacity: 1, size: 2 },
    [24, 0.94, 0.04, 0.58],
  ],
  [
    'spaceink-p3',
    'A page that refuses to move',
    { color: '#f59e0b', opacity: 0.32, size: 14 },
    [18, 0.52, 0.02, 0.5],
  ],
] as const;

export const seedSpaceInkMarks = (ed: Editor): boolean => {
  const ink = ed.plugin(InkPlugin);
  if (ink.read.marks().length > 0) return true;
  const [b0, t0] = SEED_MARKS[0];
  if (
    !ink.api.measureAnchor({ blockId: b0, kind: 'text', text: t0 })
      ?.segmentBoxes.length
  ) {
    return false;
  }
  for (const [blockId, text, brush, [len, y, amp, p]] of SEED_MARKS) {
    addMark(ed, blockId, text, brush, wave(len, y, amp, p), 'skip');
  }
  return true;
};

export const highlightCitationSource = (ed: Editor, sourceId: string) => {
  if (!(sourceId in CITES)) return;
  const [blockId, text] = CITES[sourceId as keyof typeof CITES];
  const { color, opacity, size } = PROGRAM_HIGHLIGHTERS.citation;
  addMark(
    ed,
    blockId,
    text,
    { color, opacity, size },
    wave(18, 0.52, 0.02, 0.5)
  );
};

export const collectSpaceInkPockets = (value: Value | DocumentValue) => {
  const out: SpaceInkPocketElementNode[] = [];
  for (const [el] of NodeApi.nodes(value)) {
    if (isSpaceInkPocket(el)) out.push(el);
  }
  return out;
};

export const updateSpaceInkPocket = (
  ed: Editor,
  pocketId: string,
  patch: Partial<SpaceInkPocketElementNode>
) => {
  const at = ed.read.nodes.byId(pocketId)?.path;
  if (!at) return false;
  ed.update((tx) => tx.nodes.set(patch, { at }));
  return true;
};

export const removeSpaceInkPocket = (ed: Editor, pocketId: string) => {
  const at = ed.read.nodes.byId(pocketId)?.path;
  if (!at) return false;
  ed.update((tx) => tx.nodes.remove({ at }));
  return true;
};

let nextPocketSeq = 1;

export function insertSpaceInkPocket(ed: Editor, layout: PocketLayout) {
  const b = BOUNDS[layout];
  const id = `pocket-user-${nextPocketSeq}`;
  nextPocketSeq += 1;
  const node = pk(id, layout, b[4], b[0], b[1]);
  const sel = ed.read.selection();
  const blocks = ed.read.children();
  ed.update((tx) => {
    if (sel) {
      tx.nodes.insert(node);
    } else {
      const idx = Math.max(0, blocks.length - 1);
      const blk = blocks[idx];
      tx.nodes.insert(node, {
        at: [idx, ElementApi.isElement(blk) ? blk.children.length : 0],
      });
    }
  });
  return id;
}
