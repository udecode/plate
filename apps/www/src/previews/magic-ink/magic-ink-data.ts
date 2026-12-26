import {
  type Decoration,
  decorationFacet,
  definePlugin,
  type Descendant,
  isTextNode,
  type Path,
  pluginStoreFacet,
  provide,
  type StateStore,
  type Value,
} from 'platejs';
import { findTextMatches } from 'platejs/find';
import type { InkBrush } from 'platejs/ink';

export const MAGIC_INK_COLOR = '#7c3aed';
export const PASSIVE_INK_BRUSH: InkBrush = {
  color: '#27272a',
  opacity: 1,
  size: 2.5,
};
export const MAGIC_INK_BRUSH: InkBrush = {
  color: MAGIC_INK_COLOR,
  opacity: 1,
  size: 3,
};

export const PRESS_CLASS =
  'cursor-pointer outline-none transition-[scale,color,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:ring-2 focus-visible:ring-ring enabled:active:scale-[0.97] motion-reduce:transition-none';

export type StructureTarget = 'bullets' | 'callout';

export type MagicAction = Readonly<{
  blockId: string;
  markIds: readonly string[];
}> &
  Readonly<
    | {
        count: number;
        end: number;
        fromWord: string;
        key: string;
        kind: 'rewrite-word';
        start: number;
        toWord: string;
      }
    | { kind: 'delete-block' }
    | { kind: 'split-block'; offset: number }
    | { kind: 'structure-block'; target: StructureTarget }
    | { kind: 'to-table'; rowCount: number }
  >;

const paragraph = (id: string, text: string) => ({
  children: [{ text }],
  id,
  type: 'paragraph',
});

export const createInitialMagicInkValue = (): Value => [
  {
    children: [{ text: 'Acme v2 Launch Spec' }],
    id: 'spec-title',
    level: 2,
    type: 'heading',
  },
  paragraph(
    'spec-intro',
    'Acme ships May 12 with real-time sync, offline drafts, and native ink annotations.'
  ),
  paragraph(
    'spec-pricing',
    'Pricing: Starter $0 (solo), Pro $29 (editors), Team $79 (teams).'
  ),
  paragraph(
    'spec-filler',
    'Draft note: double check legacy v1 waitlist banner before publishing.'
  ),
  paragraph(
    'spec-rollout',
    'Rollout: ship Acme changelog Tuesday, notify workspace owners Wednesday, open signups Thursday.'
  ),
];

type SeedSample = readonly [u: number, v: number, pressure: number];
type SeedStroke<Target> = Readonly<{
  brush: InkBrush;
  samples: readonly SeedSample[];
  target: Readonly<Target & { blockId: string }>;
}>;

export type SeedStrokeSpec =
  | SeedStroke<{ kind: 'block' }>
  | SeedStroke<{ kind: 'text'; text: string }>;

const line = (
  [x0, y0]: readonly [number, number],
  [x1, y1]: readonly [number, number],
  bow = 0
) =>
  Array.from({ length: 9 }, (_, i): SeedSample => {
    const t = i / 8;
    const arc = Math.sin(t * Math.PI);
    return [
      x0 + (x1 - x0) * t,
      y0 + (y1 - y0) * t + bow * arc,
      0.56 + 0.08 * arc,
    ];
  });

// The uneven exponents keep corners circular on a wide, short block. The last
// sample runs past the first, so the loop closes without a gap.
const loop = () => [
  ...Array.from({ length: 97 }, (_, i): SeedSample => {
    const angle = Math.PI / 2 + (i / 96) * Math.PI * 2;
    const [x, y] = [Math.cos(angle), Math.sin(angle)];
    return [
      0.5 + 0.525 * Math.sign(x) * Math.abs(x) ** 0.05,
      0.5 + 0.58 * Math.sign(y) * Math.abs(y) ** 0.6,
      0.58,
    ];
  }),
  [0.5, 1.08, 0.58] as const,
];

const magicStroke = (
  blockId: string,
  samples: readonly SeedSample[]
): SeedStrokeSpec => ({
  brush: MAGIC_INK_BRUSH,
  samples,
  target: { blockId, kind: 'block' },
});

export const INITIAL_MAGIC_INK_SEEDS: readonly SeedStrokeSpec[] = [
  {
    brush: PASSIVE_INK_BRUSH,
    samples: line([0, 0.96], [1, 0.94], 0.04),
    target: { blockId: 'spec-intro', kind: 'text', text: 'May 12' },
  },
  magicStroke('spec-pricing', line([0.06, 0.18], [0.32, 0.16], -0.015)),
  magicStroke('spec-pricing', line([0.05, 0.86], [0.31, 0.83], 0.015)),
  magicStroke('spec-pricing', line([0.15, 0.02], [0.135, 0.98])),
  magicStroke('spec-pricing', line([0.25, 0.02], [0.235, 0.98])),
  magicStroke('spec-filler', [
    [0.03, 0.26, 0.55],
    [0.28, 0.24, 0.62],
    [0.54, 0.3, 0.6],
    [0.3, 0.44, 0.58],
    [0.06, 0.52, 0.62],
    [0.34, 0.56, 0.6],
    [0.6, 0.64, 0.62],
    [0.36, 0.76, 0.58],
    [0.12, 0.84, 0.55],
  ]),
  magicStroke('spec-rollout', loop()),
];

type HighlightState = Record<'applied' | 'pending', readonly string[]>;

const HIGHLIGHT_CLASSES = {
  applied:
    'rounded-[3px] bg-violet-500/15 px-0.5 text-violet-950 dark:bg-violet-500/25 dark:text-violet-100',
  pending:
    'rounded-[3px] bg-violet-100/90 text-violet-900 underline decoration-violet-500/80 decoration-2 underline-offset-2 dark:bg-violet-950/60 dark:text-violet-200',
};

export const BaseMagicHighlightPlugin = definePlugin({
  key: 'magicHighlight',
  build: () => [
    provide(pluginStoreFacet, {
      initialState: (): HighlightState => ({ applied: [], pending: [] }),
      key: 'magicHighlight',
    }),
    provide(decorationFacet, {
      decorate: {
        observe: ({
          refresh,
          store,
        }: {
          refresh: (options: { nodeKeys: 'all' }) => void;
          store: StateStore<HighlightState>;
        }) => store.subscribe(() => refresh({ nodeKeys: 'all' })),
        read: ({
          entry: [node, path],
          store,
        }: {
          entry: readonly [Descendant, Path];
          store: StateStore<HighlightState>;
        }): Decoration[] =>
          isTextNode(node)
            ? (['pending', 'applied'] as const).flatMap((kind) =>
                store.get(kind).flatMap((word) =>
                  findTextMatches([node], word, { wholeWord: true }).map(
                    ({ anchor, focus }) => ({
                      attributes: {
                        className: HIGHLIGHT_CLASSES[kind],
                        'data-magic-match': kind,
                      },
                      key: `magic-${kind}:${path.join(',')}:${anchor.offset}-${focus.offset}`,
                      range: {
                        anchor: { offset: anchor.offset, path },
                        focus: { offset: focus.offset, path },
                      },
                    })
                  )
                )
              )
            : [],
        static: false,
      },
      pluginKey: 'magicHighlight',
    }),
  ],
});
