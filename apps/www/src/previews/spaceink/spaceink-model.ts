import {
  definePlugin,
  type Editor,
  ElementApi,
  type ElementNode,
  type Path,
  type Value,
} from 'platejs';

export type PocketLayout = 'between-lines' | 'between-words' | 'wrapped';
export type MarginStage = 'allocated-row' | 'bare-margin' | 'crossing-pill';
export type TypographyPreset = 'compact' | 'editorial' | 'reader';
export type PocketPoint = readonly [x: number, y: number];
export type PocketStroke = Readonly<{
  color: string;
  id: string;
  points: readonly PocketPoint[];
  width: number;
}>;
export interface SpaceInkPocketElementNode extends ElementNode {
  height: number;
  label: string;
  layout: PocketLayout;
  pocketId: string;
  strokes: readonly PocketStroke[];
  type: 'spaceinkPocket';
  width: number;
}
export type MarginNote = Readonly<{
  anchorBlockId: string;
  color: string;
  id: string;
  minMarginWidth: number;
  naturalWidth: number;
  shortLabel: boolean;
  text: string;
}>;

export const HANDWRITING_FONT =
  "'Caveat', 'Bradley Hand', 'Segoe Print', cursive";
export const CAVEAT_HREF =
  'https://fonts.googleapis.com/css2?family=Caveat:wght@500;600&display=swap';
export const SPACEINK_POCKET_TYPE = 'spaceinkPocket' as const;

export const TYPOGRAPHY_PRESETS = {
  compact: {
    col: 450,
    font: "'Inter', system-ui, sans-serif",
    label: 'Compact',
    lh: 1.68,
    px: 15,
  },
  editorial: {
    col: 520,
    font: "'Iowan Old Style', Georgia, serif",
    label: 'Editorial',
    lh: 1.82,
    px: 17.5,
  },
  reader: {
    col: 700,
    font: "'Iowan Old Style', Georgia, serif",
    label: 'Reader',
    lh: 1.9,
    px: 21,
  },
} as const;

export const SPACEINK_SWATCHES = [
  ['#c2410c', 'Terracotta'],
  ['#1d4ed8', 'Cobalt'],
  ['#047857', 'Pine'],
  ['#7c3aed', 'Plum'],
] as const;

export const POCKET_BOUNDS: Record<
  PocketLayout,
  readonly [number, number, number, number]
> = {
  'between-lines': [460, 74, 680, 220],
  'between-words': [112, 36, 240, 96],
  wrapped: [174, 108, 276, 240],
};

export const BaseSpaceInkPocketPlugin = definePlugin(SPACEINK_POCKET_TYPE, {
  schema: { element: { void: 'inline' } },
});

export function computeMarginStage(
  note: Pick<MarginNote, 'minMarginWidth' | 'shortLabel'>,
  availableMarginPx: number
): MarginStage {
  if (note.shortLabel) {
    return availableMarginPx >= 56 ? 'bare-margin' : 'crossing-pill';
  }
  if (availableMarginPx >= note.minMarginWidth) return 'bare-margin';
  return availableMarginPx >= 104 ? 'crossing-pill' : 'allocated-row';
}

export function computePocketAutoGrow(
  pocket: Pick<SpaceInkPocketElementNode, 'height' | 'layout' | 'width'>,
  strokes: readonly PocketStroke[]
) {
  const bounds = POCKET_BOUNDS[pocket.layout];
  let maxX = 0;
  let maxY = 0;
  for (const s of strokes) {
    for (const [x, y] of s.points) {
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return {
    height: Math.min(bounds[3], Math.max(pocket.height, Math.ceil(maxY + 26))),
    width:
      pocket.layout === 'between-lines'
        ? pocket.width
        : Math.min(bounds[2], Math.max(pocket.width, Math.ceil(maxX + 30))),
  };
}

export function strokePointsToPath(points: readonly PocketPoint[]): string {
  const first = points[0];
  if (!first) return '';
  if (points.length === 1) {
    const [x, y] = first;
    return `M ${x.toFixed(1)} ${y.toFixed(1)} L ${(x + 0.6).toFixed(1)} ${(y + 0.6).toFixed(1)}`;
  }
  let d = `M ${first[0].toFixed(1)} ${first[1].toFixed(1)}`;
  for (let i = 1; i < points.length; i += 1) {
    const [px, py] = points[i - 1];
    const [cx, cy] = points[i];
    d += ` Q ${px.toFixed(1)} ${py.toFixed(1)} ${((px + cx) / 2).toFixed(1)} ${((py + cy) / 2).toFixed(1)}`;
  }
  const [lx, ly] = points.at(-1) ?? first;
  return `${d} L ${lx.toFixed(1)} ${ly.toFixed(1)}`;
}

export function startHorizontalDrag(
  e: React.PointerEvent<HTMLElement>,
  startVal: number,
  min: number,
  max: number,
  onChange: (next: number) => void,
  onActive: (active: boolean) => void
) {
  e.preventDefault();
  e.stopPropagation();
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  const startX = e.clientX;
  onActive(true);
  const onMove = (ev: PointerEvent) =>
    onChange(
      Math.round(Math.min(max, Math.max(min, startVal + ev.clientX - startX)))
    );
  const onEnd = () => {
    onActive(false);
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onEnd);
    target.removeEventListener('pointercancel', onEnd);
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onEnd);
  target.addEventListener('pointercancel', onEnd);
}

const pocketNode = (
  pocketId: string,
  layout: PocketLayout,
  label: string,
  width: number,
  height: number,
  spec = ''
): SpaceInkPocketElementNode => ({
  children: [{ text: '' }],
  height,
  label,
  layout,
  pocketId,
  strokes: spec
    ? spec.split(';').map((item, idx) => {
        const [color, raw] = item.split(':');
        return {
          color,
          id: `seed-${idx}`,
          points: raw.split(' ').map((p) => {
            const [x, y] = p.split(',').map(Number);
            return [x, y] as const;
          }),
          width: 2.3,
        };
      })
    : [],
  type: SPACEINK_POCKET_TYPE,
  width,
});

export function createInitialSpaceInkValue(): Value {
  const p = (id: string, children: ElementNode['children']): ElementNode => ({
    children,
    id,
    type: 'paragraph',
  });
  return [
    {
      children: [{ text: 'On Tools That Make Room for Thought' }],
      id: 'spaceink-title',
      level: 2,
      type: 'heading',
    },
    p('spaceink-meta', [
      { text: 'Field essay · Reader margins & fluid inline notes · Draft 2' },
    ]),
    p('spaceink-p1', [
      {
        text: 'For five centuries, book margins were never empty space. Renaissance scholars treated the white border around a printed page as a live second voice: a place to question claims, sketch diagrams, and thread arguments across chapters. ',
      },
      pocketNode(
        'pocket-wrapped',
        'wrapped',
        'Wrapped sketch',
        176,
        112,
        '#1d4ed8:18,28 62,26 64,58 17,60 18,28;#c2410c:70,42 104,42 96,35 104,42 96,49;#1d4ed8:112,26 152,26 112,42 148,42 112,58 154,58;#047857:24,82 56,76 94,86 140,78'
      ),
      {
        text: 'Digital text broke that bargain. Whenever you try to write beside a sentence on screen, the paragraph stays rigid and forces your thought into a cramped sidebar or a modal box detached from the prose.',
      },
    ]),
    p('spaceink-p2', [
      {
        text: 'When a page can open soft pockets directly between lines, the reading surface begins to behave like living paper.',
      },
      pocketNode(
        'pocket-lines',
        'between-lines',
        'Between lines',
        460,
        76,
        '#c2410c:22,42 42,24 62,40 84,24 104,40 126,26 146,38;#c2410c:164,34 214,34 206,27 214,34 206,41;#047857:232,26 264,24 294,34 266,46 232,40 232,26'
      ),
      {
        text: ' Type anywhere in this paragraph and watch both the pocket and surrounding lines reflow without losing your place. Draw near the right or bottom edge of any pocket and the whitespace expands to meet your pen.',
      },
    ]),
    p('spaceink-p3', [
      {
        text: 'Even a quick word-level interruption can sit right between words',
      },
      pocketNode(
        'pocket-words',
        'between-words',
        'Between words',
        112,
        36,
        '#7c3aed:14,20 28,12 42,22 58,13 74,21 92,16'
      ),
      {
        text: 'without breaking the sentence apart. A page that refuses to move turns annotation into filing; a page that parts cleanly turns reading into dialogue.',
      },
    ]),
    p('spaceink-p4', [
      {
        text: 'And when you are ready to read straight through, one tap slides every inline pocket out into the margin rail, restoring calm breathing room until you call them back.',
      },
    ]),
  ];
}

export const INITIAL_MARGIN_NOTES: readonly MarginNote[] = (
  [
    ['note-short-nb', 'spaceink-p1', '#c2410c', 56, 54, true, 'Key'],
    [
      'note-gloss',
      'spaceink-p2',
      '#1d4ed8',
      172,
      168,
      false,
      'Medieval glosses wrapped the main text on all four sides.',
    ],
    ['note-short-q', 'spaceink-p3', '#7c3aed', 56, 32, true, '?'],
    [
      'note-adapt',
      'spaceink-p4',
      '#047857',
      176,
      174,
      false,
      'Longer notes step inline as margins narrow while short cues stay marginal.',
    ],
  ] as const
).map(
  ([
    id,
    anchorBlockId,
    color,
    minMarginWidth,
    naturalWidth,
    shortLabel,
    text,
  ]) => ({
    anchorBlockId,
    color,
    id,
    minMarginWidth,
    naturalWidth,
    shortLabel,
    text,
  })
);

const rootChildren = (
  value: Value | Readonly<{ children: readonly unknown[] }>
): readonly unknown[] =>
  Array.isArray(value) ? value : 'children' in value ? value.children : [];

const walkPockets = (
  nodes: readonly unknown[],
  prefix: Path,
  visit: (node: SpaceInkPocketElementNode, path: Path) => boolean | void
): boolean => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!ElementApi.isElement(node)) continue;
    const path = [...prefix, i];
    if (node.type === SPACEINK_POCKET_TYPE) {
      if (visit(node as unknown as SpaceInkPocketElementNode, path) === true) {
        return true;
      }
    } else if (walkPockets(node.children, path, visit)) return true;
  }
  return false;
};

export function collectSpaceInkPockets(
  value: Value | Readonly<{ children: readonly unknown[] }>
) {
  const pockets: SpaceInkPocketElementNode[] = [];
  walkPockets(rootChildren(value), [], (n) => {
    pockets.push(n);
  });
  return pockets;
}

const findPocketPath = (editor: Editor, pocketId: string): Path | null => {
  let match: Path | null = null;
  walkPockets(rootChildren(editor.read.value()), [], (node, path) => {
    if (node.pocketId === pocketId) match = path;
    return match !== null;
  });
  return match;
};

export const updateSpaceInkPocket = (
  editor: Editor,
  pocketId: string,
  patch: Partial<
    Pick<
      SpaceInkPocketElementNode,
      'height' | 'label' | 'layout' | 'strokes' | 'width'
    >
  >
) => {
  const path = findPocketPath(editor, pocketId);
  if (!path) return false;
  editor.update((tx) => tx.nodes.set(patch, { at: path }));
  return true;
};

export const removeSpaceInkPocket = (editor: Editor, pocketId: string) => {
  const path = findPocketPath(editor, pocketId);
  if (!path) return false;
  editor.update((tx) => tx.nodes.remove({ at: path }));
  return true;
};

let nextPocketSeq = 1;

export function insertSpaceInkPocket(editor: Editor, layout: PocketLayout) {
  const [defaultW, defaultH] = POCKET_BOUNDS[layout];
  const pocketId = `pocket-user-${nextPocketSeq}`;
  nextPocketSeq += 1;
  const label =
    layout === 'wrapped'
      ? 'Wrapped note'
      : layout === 'between-lines'
        ? 'Between lines'
        : 'Between words';
  const node = pocketNode(pocketId, layout, label, defaultW, defaultH);
  const selection = editor.read.selection();
  const blocks = rootChildren(editor.read.value());
  editor.update((tx) => {
    if (selection) {
      tx.nodes.insert(node);
      return;
    }
    const idx = Math.max(0, blocks.length - 1);
    const blk = blocks[idx];
    tx.nodes.insert(node, {
      at: [idx, ElementApi.isElement(blk) ? blk.children.length : 0],
    });
  });
  return pocketId;
}
