import {
  definePlugin,
  type ElementNode,
  type NodeJSON,
  schemaContribution,
} from 'platejs';
import type { InkStroke } from 'platejs/labs/ink';

export type MarginNote = (typeof INITIAL_MARGIN_NOTES)[number];
export type PocketLayout = keyof typeof POCKETS;
export type ProgramKind = keyof typeof PROGRAM_HIGHLIGHTERS;
export type TypographyPreset = keyof typeof TYPOGRAPHY_PRESETS;

export type SpaceInkPocketElementNode = {
  children: readonly NodeJSON[];
  height: number;
  id: string;
  layout: PocketLayout;
  pocketId: string;
  strokes: readonly InkStroke[];
  type: typeof SPACEINK_POCKET_TYPE;
  width: number;
};

export type ProgramCardBody = Readonly<
  { id: string } & (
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

const SPACEINK_POCKET_TYPE = 'spaceinkPocket';
const SANS = 'var(--font-sans), sans-serif';
const SERIF = "'Iowan Old Style',Georgia,serif";

export const HANDWRITING_FONT = "'Bradley Hand', 'Caveat', cursive";
export const PEN_BRUSH = { color: '#c2410c', opacity: 1, size: 2.4 };

export const PROGRAM_HIGHLIGHTERS = {
  citation: { color: '#16a34a', opacity: 0.3, size: 16 },
  claim: { color: '#ea580c', opacity: 0.32, size: 16 },
} as const;

// `nudge` drops handwritten notes onto the prose baseline.
export const TYPOGRAPHY_PRESETS = {
  compact: { col: 450, font: `15px/1.68 ${SANS}`, nudge: 5 },
  editorial: { col: 520, font: `17.5px/1.82 ${SERIF}`, nudge: 3 },
  reader: { col: 700, font: `21px/1.9 ${SERIF}`, nudge: 2 },
} as const;

export const POCKETS = {
  wrapped: { label: 'Wrapped sketch', max: [276, 240], size: [176, 112] },
  'between-lines': { label: 'Between lines', max: [460, 220], size: [460, 80] },
  'between-words': { label: 'Between words', max: [240, 96], size: [112, 36] },
} as const;

/** Words that tie a highlight anywhere in the essay to a paragraph's cards. */
export const TOPICS = {
  'spaceink-p1':
    /jackson|marginalia|five centuries|renaissance|margins were never|broke that bargain|sidebar/i,
  'spaceink-p2': /romat|uist|spaceink|pocket|living paper|reflow|whitespace/i,
};

/** Known sources and claims, each with the prose `text` it highlights. */
export const PROGRAM_CARDS: ReadonlyArray<
  ProgramCardBody & { blockId: keyof typeof TOPICS; text: string }
> = [
  {
    authors: 'H. J. Jackson · Yale Univ. Press, 2001',
    blockId: 'spaceink-p1',
    id: 'jackson-2001',
    kind: 'citation',
    summary:
      'Readers treated margins as a live workspace for indexing and debating claims.',
    text: '(Jackson, 2001).',
    title: 'Marginalia: Readers Writing in Books',
  },
  {
    authors: 'H. Romat, N. Henry Riche, K. Hinckley et al. · UIST 2019',
    blockId: 'spaceink-p2',
    id: 'romat-2019',
    kind: 'citation',
    summary:
      'Inline whitespace pockets let readers sketch in context while prose stays editable.',
    text: '(Romat et al., UIST 2019),',
    title: 'SpaceInk: Making Space for In-Context Annotations',
  },
  {
    blockId: 'spaceink-p1',
    holdsUp: 'Books (1500-1850) reserved 35-45% margin area for glosses.',
    id: 'claim-margins',
    kind: 'claim',
    qualify:
      'Digital tools like Hypothes.is anchor notes inside detached sidebars.',
    sourceId: 'jackson-2001',
    sourceLabel: 'Jackson (2001)',
    text: 'book margins were never empty space',
    verdict: 'SUPPORTED · HIGH',
  },
  {
    blockId: 'spaceink-p2',
    holdsUp:
      'Romat et al. (UIST 2019) reflow text to open inline space between lines.',
    id: 'claim-pockets',
    kind: 'claim',
    qualify:
      'Tall pockets push later lines down, so clean reading moves them to a rail.',
    sourceId: 'romat-2019',
    sourceLabel: 'Romat et al. (2019)',
    text: 'When a page opens soft pockets directly between lines',
    verdict: 'SUPPORTED · HIGH',
  },
];

export const INITIAL_MARGIN_NOTES = [
  {
    anchorBlockId: 'spaceink-p1',
    color: 'color-mix(in oklab, #c2410c, white var(--note-lift))',
    excerpt: 'margins were never empty space',
    id: 'note-short-nb',
    minMarginWidth: 56,
    shortLabel: true,
    text: 'Key',
  },
  {
    anchorBlockId: 'spaceink-p2',
    color: 'color-mix(in oklab, #1d4ed8, white var(--note-lift))',
    excerpt: 'living paper',
    id: 'note-gloss',
    minMarginWidth: 172,
    shortLabel: false,
    text: 'Prose parts around ink instead of hiding notes in a sidebar.',
  },
  {
    anchorBlockId: 'spaceink-p3',
    color: 'color-mix(in oklab, #7c3aed, white var(--note-lift))',
    excerpt: 'refuses to move',
    id: 'note-short-q',
    minMarginWidth: 56,
    shortLabel: true,
    text: '?',
  },
  {
    anchorBlockId: 'spaceink-p4',
    color: 'color-mix(in oklab, #047857, white var(--note-lift))',
    excerpt: 'read straight through',
    id: 'note-adapt',
    minMarginWidth: 176,
    shortLabel: false,
    text: 'Clean reading parks sketches and notes in the rail without losing your place.',
  },
] as const;

export const BaseSpaceInkPocketPlugin = definePlugin({
  key: SPACEINK_POCKET_TYPE,
  build: () => [
    schemaContribution(
      { element: { inline: true, void: true } },
      SPACEINK_POCKET_TYPE
    ),
  ],
});

/** Strokes are written as `color:x,y x,y;color:x,y x,y`. */
export const createPocket = (
  id: string,
  layout: PocketLayout,
  strokes = ''
): SpaceInkPocketElementNode => ({
  children: [{ text: '' }],
  height: POCKETS[layout].size[1],
  id,
  layout,
  pocketId: id,
  strokes: Array.from(strokes.matchAll(/(#\w+):([^;]+)/g), (stroke, i) => ({
    color: stroke[1],
    id: `s-${i}`,
    points: Array.from(stroke[2].matchAll(/(\d+),(\d+)/g), ([, x, y]) => ({
      x: Number(x),
      y: Number(y),
    })),
    width: 2.3,
  })),
  type: SPACEINK_POCKET_TYPE,
  width: POCKETS[layout].size[0],
});

const paragraph = (
  id: string,
  ...parts: ReadonlyArray<SpaceInkPocketElementNode | string>
): ElementNode => ({
  children: parts.map((c) =>
    typeof c === 'string' ? { text: c } : (c as unknown as NodeJSON)
  ),
  id,
  type: 'paragraph',
});

export const createInitialSpaceInkValue = (): readonly NodeJSON[] => [
  {
    children: [{ text: 'On Tools That Make Room for Thought' }],
    id: 'spaceink-title',
    level: 2,
    type: 'heading',
  },
  paragraph(
    'spaceink-meta',
    'Field essay · Reader margins & fluid inline notes · Draft 2'
  ),
  paragraph(
    'spaceink-p1',
    'For five centuries, book margins were never empty space (Jackson, 2001). Renaissance scholars treated the white border as a live second voice: questioning claims and sketching diagrams beside prose.',
    createPocket(
      'pocket-wrapped',
      'wrapped',
      '#1d4ed8:16,20 68,19 69,70 15,71 16,20;#1d4ed8:25,34 59,34;#1d4ed8:25,46 55,46;#1d4ed8:25,58 47,58;#c2410c:76,44 91,43 106,44;#c2410c:99,37 106,44 98,50;#047857:118,34 136,31 154,35;#047857:118,47 139,45 156,48;#047857:118,60 134,58 148,61'
    ),
    ' Digital text broke that bargain. Whenever you write beside a sentence on screen, the paragraph stays rigid and forces thought into a detached sidebar.'
  ),
  paragraph(
    'spaceink-p2',
    'When a page opens soft pockets directly between lines (Romat et al., UIST 2019), the reading surface behaves like living paper.',
    createPocket(
      'pocket-lines',
      'between-lines',
      '#1d4ed8:24,14 128,14;#1d4ed8:24,46 128,46;#c2410c:76,19 76,41;#c2410c:70,24 76,18 82,24;#c2410c:70,36 76,42 82,36;#c2410c:144,30 162,29 178,30;#c2410c:172,24 178,30 172,36;#047857:194,15 316,14 316,46 193,47 194,15;#047857:208,31 226,23 244,35 262,25 280,34 300,28'
    ),
    'Type anywhere here and watch the pocket and lines reflow together. Draw near any pocket edge and whitespace expands to meet your pen.'
  ),
  paragraph(
    'spaceink-p3',
    'A quick note sits',
    createPocket(
      'pocket-words',
      'between-words',
      '#7c3aed:24,26 25,11 39,25 40,10;#7c3aed:52,10 51,26;#7c3aed:52,11 63,11 65,15 61,18 52,18 65,19 67,23 62,26 51,26;#7c3aed:79,10 78,20;#7c3aed:78,25 79,26'
    ),
    'right between words without breaking the sentence. A page that refuses to move turns annotation into filing; one that parts cleanly turns reading into dialogue.'
  ),
  paragraph(
    'spaceink-p4',
    'Ready to read straight through? One tap slides every inline pocket into the margin rail until you call them back.'
  ),
];
