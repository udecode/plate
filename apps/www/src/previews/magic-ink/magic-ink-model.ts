import {
  type Decoration,
  definePlugin,
  type Editor,
  ElementApi,
  property,
  TextApi,
  type Value,
} from 'platejs';
import { applyPreserveCase, findTextMatches } from 'platejs/find';
import {
  BaseInkPlugin,
  type InkBrush,
  type InkCopy,
  type InkMark,
} from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';

export const MAGIC_PET_ID = 'magic-pet';
export const MAGIC_VOICE_ID = 'magic-voice';
export const MAGIC_STORY_SLOT_ID = 'magic-story-slot';
export const MAGIC_AUDIO_RACK_ID = 'magic-audio-rack';
export const SHELL_COLORS = ['amber', 'mint', 'purple', 'sky'] as const;
export type PetShellColor = (typeof SHELL_COLORS)[number];
export type AudioRackState = 'materialized' | 'sketched';

export const MAGIC_INK_COLOR = '#7c3aed';
export const HANDWRITING_FONT = "'Bradley Hand', 'Caveat', cursive";
export const PASSIVE_INK_BRUSH: InkBrush = {
  color: '#27272a',
  opacity: 1,
  size: 2.6,
};
export const MAGIC_INK_BRUSH: InkBrush = {
  color: MAGIC_INK_COLOR,
  opacity: 1,
  size: 3.2,
};

const voiceWave = (seed: number, len: number) =>
  Array.from({ length: len }, (_, i) => {
    const t = i / Math.max(1, len - 1);
    const phrase = 0.45 + 0.55 * Math.abs(Math.sin(t * Math.PI * 3.2 + seed));
    const detail = 0.3 + 0.7 * Math.abs(Math.sin(seed * 2.1 + i * 1.73));
    return Math.round(16 + 84 * phrase * detail);
  });

export const VOICE_MEMO = {
  bars: voiceWave(0.6, 54),
  color: '#7c3aed',
  durationSec: 21,
  freqHz: 246.94,
  id: 'voice-memo',
  title: 'Voice memo',
  transcript:
    'Short story draft: Marcus finds a silver compass in the rain at the harbor lighthouse.',
};

export const AUDIO_TRACKS = (
  [
    ['track-rain', 'Rain ambience', 18, 220, '#0d9488', 1.2],
    ['track-synth', 'Harbor synth', 24, 277.18, '#7c3aed', 2.4],
    ['track-piano', 'Soft piano', 31, 329.63, '#e11d48', 3.6],
  ] as const
).map(([id, title, durationSec, freqHz, color, seed]) => ({
  bars: voiceWave(seed, 24),
  color,
  durationSec,
  freqHz,
  id,
  title,
}));

export type AudioTrackSpec = Readonly<{
  bars: readonly number[];
  color: string;
  durationSec: number;
  freqHz: number;
  id: string;
  title: string;
}>;

export type MagicAction = Readonly<{
  label: string;
  markIds: readonly string[];
}> &
  (
    | { readonly kind: 'materialize-audio' | 'materialize-story' }
    | { readonly kind: 'recolor-shell'; readonly targetColor: PetShellColor }
    | {
        readonly count: number;
        readonly fromWord: string;
        readonly key: string;
        readonly kind: 'rewrite-word';
        readonly toWord: string;
      }
  );

const DEFAULT_REWRITES: Record<string, string> = {
  compass: 'lantern',
  harbor: 'canyon',
  lighthouse: 'observatory',
  marcus: 'Fred',
  rain: 'snow',
  silver: 'golden',
};

const escapeRegExp = (s: string) =>
  s.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export const BaseMagicHighlightPlugin = definePlugin('magicHighlight', {
  decorate: {
    observe: ({ refresh, store }) =>
      store.subscribe(() => refresh({ nodeKeys: 'all' })),
    read: ({ entry: [node, path], store }) => {
      if (!TextApi.isText(node) || !node.text) return [];
      const pending = store.get('pendingWords');
      const applied = store.get('appliedWords');
      if (pending.length === 0 && applied.length === 0) return [];

      const decorations: Decoration[] = [];
      const add = (
        words: readonly string[],
        kind: 'applied' | 'pending',
        className: string
      ) => {
        if (words.length === 0) return;
        const re = new RegExp(
          `\\b(?:${words.map(escapeRegExp).join('|')})\\b`,
          'giu'
        );
        for (const m of node.text.matchAll(re)) {
          const start = m.index ?? 0;
          const end = start + m[0].length;
          decorations.push({
            attributes: { className, 'data-magic-match': kind },
            key: `magic-${kind}:${path.join(',')}:${start}-${end}`,
            range: {
              anchor: { offset: start, path },
              focus: { offset: end, path },
            },
          });
        }
      };

      add(
        pending,
        'pending',
        'rounded-[3px] bg-violet-100/90 text-violet-900 underline decoration-violet-500/80 decoration-2 underline-offset-2 dark:bg-violet-950/60 dark:text-violet-200'
      );
      add(
        applied,
        'applied',
        'rounded-[3px] bg-violet-500/15 px-0.5 text-violet-950 dark:bg-violet-500/25 dark:text-violet-100'
      );
      return decorations;
    },
    static: false,
  },
  initialState: (): {
    appliedWords: readonly string[];
    pendingWords: readonly string[];
  } => ({ appliedWords: [], pendingWords: [] }),
});

export const BaseMagicBlockPlugin = definePlugin('magicBlock', {
  schema: {
    element: {
      properties: {
        fedCount: property.number(),
        kind: property.enum(
          ['pet', 'voice', 'story-slot', 'audio-rack'] as const,
          { required: true }
        ),
        label: property.string(),
        mood: property.enum(['happy', 'idle'] as const),
        shellColor: property.enum(SHELL_COLORS),
        state: property.enum(['materialized', 'sketched'] as const),
      },
      void: 'block',
    },
  },
});

const STORY_PARAS = [
  'Rain hammered the harbor windows while Marcus turned the silver compass over in his palm. Its needle refused to point north.',
  'Outside, the pier lanterns flickered through the fog. Marcus slipped the silver dial into his coat and stepped down the wet stairs toward the lighthouse.',
  'At the top landing, Marcus opened the silver latch and heard a low hum answer from the dark water below.',
] as const;

export const createMaterializedStoryBlocks = (): Value => [
  {
    children: [{ text: 'The Silver Compass' }],
    id: 'story-title',
    level: 3,
    type: 'heading',
  },
  ...STORY_PARAS.map((text, i) => ({
    children: [{ text }],
    id: `story-p${i + 1}`,
    type: 'paragraph',
  })),
];

export const createInitialMagicInkValue = (): Value => [
  {
    children: [{ text: '' }],
    id: MAGIC_VOICE_ID,
    kind: 'voice',
    type: 'magicBlock',
  },
  {
    children: [{ text: '' }],
    id: MAGIC_STORY_SLOT_ID,
    kind: 'story-slot',
    label: 'short story draft',
    type: 'magicBlock',
  },
  {
    children: [{ text: '' }],
    id: MAGIC_AUDIO_RACK_ID,
    kind: 'audio-rack',
    state: 'sketched',
    type: 'magicBlock',
  },
  {
    children: [{ text: '' }],
    fedCount: 1,
    id: MAGIC_PET_ID,
    kind: 'pet',
    mood: 'idle',
    shellColor: 'mint',
    type: 'magicBlock',
  },
];

const readProp = <T>(editor: Editor, id: string, prop: string): T | null => {
  const n = editor.read.nodes.byId(id)?.node;
  return n && ElementApi.isElement(n) && prop in n
    ? ((n as Record<string, unknown>)[prop] as T)
    : null;
};

export const readPetShellColor = (editor: Editor) =>
  readProp<PetShellColor>(editor, MAGIC_PET_ID, 'shellColor');
export const readAudioRackState = (editor: Editor) =>
  readProp<AudioRackState>(editor, MAGIC_AUDIO_RACK_ID, 'state');
export const hasStorySlot = (editor: Editor) =>
  Boolean(editor.read.nodes.byId(MAGIC_STORY_SLOT_ID));

const wordAt = (text: string, start: number, end: number) => {
  const a = Math.max(0, Math.min(text.length, start));
  const b = Math.max(a, Math.min(text.length, end));
  let best = '';
  let rank = -1e9;
  for (const m of text.matchAll(/\p{L}[\p{L}\p{N}'-]*/gu)) {
    const s = m.index ?? 0;
    const e = s + m[0].length;
    const ov = Math.min(e, Math.max(b, a + 1)) - Math.max(s, a);
    const r =
      ov > 0
        ? 1000 + ov + (DEFAULT_REWRITES[m[0].toLowerCase()] ? 4 : 0)
        : -Math.abs((s + e) / 2 - (a + b) / 2);
    if (r > rank) {
      rank = r;
      best = m[0];
    }
  }
  return best;
};

const crossedWord = (
  mark: InkMark,
  readCopy: (id: string) => InkCopy | undefined
) => {
  for (const blk of mark.blocks) {
    const copy = readCopy(blk.copy);
    if (!copy?.text.trim()) continue;
    const run = blk.runs[0];
    if (run) {
      return wordAt(copy.text, run.start, (blk.runs.at(-1) ?? run).end);
    }
    if (copy.lines[0] && copy.width > 0 && mark.samples.length > 0) {
      const mx =
        mark.samples.reduce((s, [x]) => s + x, 0) / mark.samples.length -
        blk.left;
      const i = Math.round(
        Math.max(0, Math.min(1, mx / copy.width)) * copy.text.length
      );
      return wordAt(copy.text, i, i + 1);
    }
  }
  return '';
};

export const classifyMagicMarks = (
  editor: Editor,
  overrides: {
    replacements?: Readonly<Record<string, string>>;
    shellColor?: PetShellColor;
  } = {}
): MagicAction[] => {
  const ink = editor.plugin(BaseInkPlugin).read;
  const marks = ink
    .shownMarks()
    .filter((m) => m.brush.color.toLowerCase() === MAGIC_INK_COLOR);
  if (marks.length === 0) return [];

  const slotOpen = hasStorySlot(editor);
  const rackSketched = readAudioRackState(editor) === 'sketched';
  const buckets = new Map<'audio' | 'pet' | 'story', string[]>();
  const addBucket = (k: 'audio' | 'pet' | 'story', id: string) => {
    const arr = buckets.get(k);
    if (arr) arr.push(id);
    else buckets.set(k, [id]);
  };
  const rewrites = new Map<string, { fromWord: string; markIds: string[] }>();

  for (const mark of marks) {
    const blks = mark.blocks
      .map((b) => ink.copy(b.copy)?.block)
      .filter((id): id is string => Boolean(id));
    if (
      slotOpen &&
      (blks.includes(MAGIC_STORY_SLOT_ID) || blks.includes(MAGIC_VOICE_ID))
    ) {
      addBucket('story', mark.id);
    } else if (blks.includes(MAGIC_PET_ID)) {
      addBucket('pet', mark.id);
    } else if (rackSketched && blks.includes(MAGIC_AUDIO_RACK_ID)) {
      addBucket('audio', mark.id);
    } else if (blks.some((id) => !id.startsWith('magic-'))) {
      const w = crossedWord(mark, ink.copy);
      if (!w) continue;
      const key = w.toLowerCase();
      const prev = rewrites.get(key);
      if (prev) prev.markIds.push(mark.id);
      else rewrites.set(key, { fromWord: w, markIds: [mark.id] });
    }
  }

  const actions: MagicAction[] = [];
  const storyIds = buckets.get('story');
  if (storyIds) {
    actions.push({
      kind: 'materialize-story',
      label: 'Voice memo → short story draft',
      markIds: storyIds,
    });
  }
  const petIds = buckets.get('pet');
  if (petIds) {
    const targetColor =
      overrides.shellColor ??
      (readPetShellColor(editor) === 'purple' ? 'amber' : 'purple');
    actions.push({
      kind: 'recolor-shell',
      label: `Make shell ${targetColor}`,
      markIds: petIds,
      targetColor,
    });
  }
  const children = editor.read.children();
  for (const [key, { fromWord, markIds }] of rewrites) {
    const preset = DEFAULT_REWRITES[key];
    const toWord =
      overrides.replacements?.[key] ??
      (preset ? applyPreserveCase(fromWord, preset) : '');
    const count = findTextMatches(children, fromWord, {
      wholeWord: true,
    }).length;
    if (count > 0) {
      actions.push({
        count,
        fromWord,
        key,
        kind: 'rewrite-word',
        label: toWord ? `${fromWord} → ${toWord}` : `Rewrite ${fromWord}`,
        markIds,
        toWord,
      });
    }
  }
  const audioIds = buckets.get('audio');
  if (audioIds) {
    actions.push({
      kind: 'materialize-audio',
      label: 'Background music → 3 audio cards',
      markIds: audioIds,
    });
  }
  return actions;
};

export const executeMagicActions = (
  editor: Editor,
  actions: readonly MagicAction[]
) => {
  const runnable = actions.filter(
    (a) => a.kind !== 'rewrite-word' || a.toWord.trim().length > 0
  );
  if (runnable.length === 0) {
    return {
      appliedCount: 0,
      highlightedBlockIds: [] as string[],
      rewrittenWords: [] as string[],
      summary: 'Draw with violet Magic ink, then click Run.',
    };
  }
  const allMarkIds = [...new Set(runnable.flatMap((a) => a.markIds))];
  const highlighted: string[] = [];
  const rewrittenWords: string[] = [];
  const summary: string[] = [];

  editor.update((tx) => {
    tx.history.newBatch();
    if (allMarkIds.length > 0) {
      const ink = tx.plugin(BaseInkPlugin);
      const round = ink.submitRound(allMarkIds, { status: 'pending' });
      ink.setDigitized(allMarkIds, {
        at: Date.now(),
        by: 'ai',
        ...(round ? { roundId: round.id } : {}),
      });
    }
    const patch = (id: string, props: Record<string, unknown>, msg: string) => {
      const entry = tx.nodes.byId(id);
      if (!entry) return;
      tx.nodes.set(props, { at: entry.path });
      highlighted.push(id);
      summary.push(msg);
    };
    for (const action of runnable) {
      if (action.kind === 'materialize-story') {
        const slot = tx.nodes.byId(MAGIC_STORY_SLOT_ID);
        if (!slot) continue;
        tx.nodes.remove({ at: slot.path });
        for (const [i, blk] of createMaterializedStoryBlocks().entries()) {
          tx.nodes.insert(blk, { at: [slot.path[0] + i] });
          if (typeof blk.id === 'string') highlighted.push(blk.id);
        }
        summary.push('Materialized short story draft');
      } else if (action.kind === 'recolor-shell') {
        patch(
          MAGIC_PET_ID,
          { mood: 'happy', shellColor: action.targetColor },
          `Recolored shell ${action.targetColor}`
        );
      } else if (action.kind === 'materialize-audio') {
        patch(
          MAGIC_AUDIO_RACK_ID,
          { state: 'materialized' },
          'Generated 3 audio cards'
        );
      } else if (action.kind === 'rewrite-word') {
        const rep = action.toWord.trim();
        const hits = findTextMatches(tx.children(), action.fromWord, {
          wholeWord: true,
        });
        for (const m of [...hits].reverse()) {
          tx.text.delete({ at: { anchor: m.anchor, focus: m.focus } });
          tx.text.insert(applyPreserveCase(m.text, rep), { at: m.anchor });
          const blk = tx.children()[m.anchor.path[0]];
          if (ElementApi.isElement(blk) && typeof blk.id === 'string') {
            highlighted.push(blk.id);
          }
        }
        if (hits.length > 0) {
          rewrittenWords.push(rep);
          summary.push(
            `Rewrote “${action.fromWord}” → “${rep}” (${hits.length}×)`
          );
        }
      }
    }
  });

  return {
    appliedCount: summary.length,
    highlightedBlockIds: [...new Set(highlighted)],
    rewrittenWords: [...new Set(rewrittenWords)],
    summary: summary.join(' · ') || 'Applied magic ink.',
  };
};

export const feedMagicPet = (editor: Editor) => {
  const pet = editor.read.nodes.byId(MAGIC_PET_ID);
  if (!pet) return;
  const fedCount =
    (readProp<number>(editor, MAGIC_PET_ID, 'fedCount') ?? 0) + 1;
  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.set({ fedCount, mood: 'happy' }, { at: pet.path });
  });
};

const ARROW_STROKES = [
  [
    [0.33, -0.04, 0.58],
    [0.345, 0.06, 0.65],
    [0.358, 0.16, 0.67],
    [0.365, 0.25, 0.58],
  ],
  [
    [0.33, 0.18, 0.52],
    [0.365, 0.26, 0.65],
    [0.4, 0.18, 0.5],
  ],
] as const;

export const sketchMagicCrossOut = (
  editor: Editor,
  word = 'Marcus'
): boolean => {
  const ink = editor.plugin(InkPlugin);
  const id = ink.api.addAnchoredMark({
    brush: MAGIC_INK_BRUSH,
    samples: [
      [0.02, 0.56, 0.62],
      [0.34, 0.48, 0.68],
      [0.68, 0.54, 0.66],
      [0.98, 0.46, 0.54],
    ],
    target: { blockId: 'story-p1', kind: 'text', text: word },
  });
  return Boolean(id);
};

export const sketchMagicAudioInk = (editor: Editor): boolean => {
  const ink = editor.plugin(InkPlugin);
  const id = ink.api.addAnchoredMark({
    brush: MAGIC_INK_BRUSH,
    samples: [
      [0.12, 0.72, 0.58],
      [0.34, 0.64, 0.66],
      [0.62, 0.74, 0.65],
      [0.88, 0.65, 0.56],
    ],
    target: { blockId: MAGIC_AUDIO_RACK_ID, kind: 'block' },
  });
  return Boolean(id);
};

export const sketchMagicPetInk = (editor: Editor): boolean => {
  const ink = editor.plugin(InkPlugin);
  const id = ink.api.addAnchoredMark({
    brush: MAGIC_INK_BRUSH,
    samples: [
      [0.22, 0.36, 0.56],
      [0.42, 0.64, 0.66],
      [0.58, 0.34, 0.65],
      [0.74, 0.62, 0.55],
    ],
    target: { blockId: MAGIC_PET_ID, kind: 'block' },
  });
  return Boolean(id);
};

export const seedOpeningMagicArrow = (editor: Editor): boolean => {
  const ink = editor.plugin(InkPlugin);
  if (ink.read.marks().length > 0) return true;
  const slot = ink.api.measureAnchor({
    blockId: MAGIC_STORY_SLOT_ID,
    kind: 'block',
  });
  if (!slot || slot.box.width < 120 || slot.box.height < 40) return false;
  const now = Date.now();
  for (const [i, samples] of ARROW_STROKES.entries()) {
    ink.api.addAnchoredMark({
      at: now + i * 20,
      brush: MAGIC_INK_BRUSH,
      history: 'skip',
      samples,
      target: { blockId: MAGIC_STORY_SLOT_ID, kind: 'block' },
    });
  }
  return ink.read.marks().length > 0;
};
