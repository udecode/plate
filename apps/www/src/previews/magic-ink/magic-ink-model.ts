import {
  definePlugin,
  type Editor,
  ElementApi,
  NodeApi,
  property,
  type Value,
} from 'platejs';
import { pointAtOffset } from 'platejs/ai/artifacts';
import {
  BaseInkPlugin,
  type InkBrush,
  type InkCopy,
  type InkMark,
  type InkTool,
} from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';

export const MAGIC_PET_TYPE = 'magicPet' as const;
export const MAGIC_VOICE_TYPE = 'magicVoice' as const;
export const MAGIC_STORY_SLOT_TYPE = 'magicStorySlot' as const;
export const MAGIC_AUDIO_RACK_TYPE = 'magicAudioRack' as const;

export const MAGIC_PET_ID = 'magic-pet';
export const MAGIC_VOICE_ID = 'magic-voice';
export const MAGIC_STORY_SLOT_ID = 'magic-story-slot';
export const MAGIC_AUDIO_RACK_ID = 'magic-audio-rack';
export const STORY_BLOCK_IDS = [
  'story-title',
  'story-p1',
  'story-p2',
  'story-p3',
] as const;

export const PASSIVE_INK_COLOR = '#27272a';
export const MAGIC_INK_COLOR = '#7c3aed';
export const HANDWRITING_FONT = "'Bradley Hand', 'Caveat', cursive";

export const PASSIVE_INK_BRUSH: InkBrush = {
  color: PASSIVE_INK_COLOR,
  opacity: 1,
  size: 2.6,
};

export const MAGIC_INK_BRUSH: InkBrush = {
  color: MAGIC_INK_COLOR,
  opacity: 1,
  size: 3.2,
};

export const PASSIVE_INK_TOOL: InkTool = {
  brush: PASSIVE_INK_BRUSH,
  type: 'draw',
};

export const MAGIC_INK_TOOL: InkTool = {
  brush: MAGIC_INK_BRUSH,
  type: 'draw',
};

export const MAGIC_ERASER_TOOL: InkTool = {
  size: 18,
  type: 'erase',
};

export type PetShellColor = 'amber' | 'mint' | 'purple' | 'sky';

export type MagicPetData = Readonly<{
  fedCount: number;
  mood: 'happy' | 'idle';
  shellColor: PetShellColor;
}>;

export type MagicVoiceData = Readonly<{
  durationSec: number;
  title: string;
  transcript: string;
}>;

export type MagicAudioTrack = Readonly<{
  bars: readonly number[];
  durationSec: number;
  freqHz: number;
  id: string;
  title: string;
  tone: 'indigo' | 'rose' | 'teal';
}>;

export type MagicAudioRackData = Readonly<{
  state: 'materialized' | 'sketched';
  tracks: readonly MagicAudioTrack[];
}>;

export type MagicAction =
  | Readonly<{
      kind: 'materialize-audio';
      label: string;
      markIds: readonly string[];
    }>
  | Readonly<{
      kind: 'materialize-story';
      label: string;
      markIds: readonly string[];
    }>
  | Readonly<{
      kind: 'recolor-shell';
      label: string;
      markIds: readonly string[];
      targetColor: PetShellColor;
    }>
  | Readonly<{
      count: number;
      fromWord: string;
      key: string;
      kind: 'rewrite-word';
      label: string;
      markIds: readonly string[];
      toWord: string;
    }>;

export type MagicOverrides = Readonly<{
  replacements?: Readonly<Record<string, string>>;
  shellColor?: PetShellColor;
}>;

export type MagicExecutionOutcome = Readonly<{
  appliedCount: number;
  highlightedBlockIds: readonly string[];
  summary: string;
}>;

const SHELL_COLORS = new Set<PetShellColor>(['amber', 'mint', 'purple', 'sky']);

const TRACK_TONES = new Set<MagicAudioTrack['tone']>([
  'indigo',
  'rose',
  'teal',
]);

const DEFAULT_REWRITES: Readonly<Record<string, string>> = {
  compass: 'lantern',
  harbor: 'canyon',
  lighthouse: 'observatory',
  marcus: 'Fred',
  rain: 'snow',
  silver: 'golden',
};

const isPetData = (v: unknown): v is MagicPetData => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    SHELL_COLORS.has(o.shellColor as PetShellColor) &&
    (o.mood === 'idle' || o.mood === 'happy') &&
    typeof o.fedCount === 'number' &&
    Number.isInteger(o.fedCount) &&
    o.fedCount >= 0
  );
};

const isVoiceData = (v: unknown): v is MagicVoiceData => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.durationSec === 'number' &&
    o.durationSec > 0 &&
    typeof o.title === 'string' &&
    typeof o.transcript === 'string'
  );
};

const isTrack = (v: unknown): v is MagicAudioTrack => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.title === 'string' &&
    typeof o.durationSec === 'number' &&
    typeof o.freqHz === 'number' &&
    TRACK_TONES.has(o.tone as MagicAudioTrack['tone']) &&
    Array.isArray(o.bars) &&
    o.bars.every((n) => typeof n === 'number')
  );
};

const isAudioRackData = (v: unknown): v is MagicAudioRackData => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    (o.state === 'sketched' || o.state === 'materialized') &&
    Array.isArray(o.tracks) &&
    o.tracks.every(isTrack)
  );
};

export const BaseMagicPetPlugin = definePlugin(MAGIC_PET_TYPE, {
  schema: {
    element: {
      properties: {
        pet: property.json({
          required: true,
          validate: isPetData,
          validationVersion: 1,
        }),
      },
      void: 'block',
    },
  },
});

export const BaseMagicVoicePlugin = definePlugin(MAGIC_VOICE_TYPE, {
  schema: {
    element: {
      properties: {
        voice: property.json({
          required: true,
          validate: isVoiceData,
          validationVersion: 1,
        }),
      },
      void: 'block',
    },
  },
});

export const BaseMagicStorySlotPlugin = definePlugin(MAGIC_STORY_SLOT_TYPE, {
  schema: {
    element: {
      properties: {
        label: property.string({ required: true }),
      },
      void: 'block',
    },
  },
});

export const BaseMagicAudioRackPlugin = definePlugin(MAGIC_AUDIO_RACK_TYPE, {
  schema: {
    element: {
      properties: {
        rack: property.json({
          required: true,
          validate: isAudioRackData,
          validationVersion: 1,
        }),
      },
      void: 'block',
    },
  },
});

export const INITIAL_AUDIO_TRACKS: readonly MagicAudioTrack[] = [
  {
    bars: [28, 44, 62, 38, 72, 54, 80, 48, 66, 36, 58, 74, 42, 60, 32, 50],
    durationSec: 18,
    freqHz: 220,
    id: 'track-rain',
    title: 'Rain ambience',
    tone: 'teal',
  },
  {
    bars: [34, 58, 46, 76, 84, 64, 52, 70, 88, 60, 44, 68, 78, 54, 40, 56],
    durationSec: 24,
    freqHz: 277.18,
    id: 'track-synth',
    title: 'Harbor synth',
    tone: 'indigo',
  },
  {
    bars: [24, 52, 68, 42, 60, 82, 46, 58, 74, 48, 36, 64, 50, 72, 44, 30],
    durationSec: 31,
    freqHz: 329.63,
    id: 'track-piano',
    title: 'Soft piano',
    tone: 'rose',
  },
];

export const createMaterializedStoryBlocks = (): Value => [
  {
    children: [{ text: 'The Silver Compass' }],
    id: 'story-title',
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Rain hammered the harbor windows while Marcus turned the silver compass over in his palm. Its needle refused to point north.',
      },
    ],
    id: 'story-p1',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Outside, the pier lanterns flickered through the fog. Marcus slipped the silver dial into his coat and stepped down the wet stairs toward the lighthouse.',
      },
    ],
    id: 'story-p2',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'At the top landing, Marcus opened the silver latch and heard a low hum answer from the dark water below.',
      },
    ],
    id: 'story-p3',
    type: 'paragraph',
  },
];

export const createInitialMagicInkValue = (): Value => [
  {
    children: [{ text: '' }],
    id: MAGIC_PET_ID,
    pet: { fedCount: 1, mood: 'idle', shellColor: 'mint' },
    type: MAGIC_PET_TYPE,
  },
  {
    children: [{ text: '' }],
    id: MAGIC_VOICE_ID,
    type: MAGIC_VOICE_TYPE,
    voice: {
      durationSec: 21.21,
      title: 'Voice memo · 0:21',
      transcript:
        'Short story draft: Marcus finds a silver compass in the rain at the harbor lighthouse…',
    },
  },
  {
    children: [{ text: '' }],
    id: MAGIC_STORY_SLOT_ID,
    label: 'short story draft',
    type: MAGIC_STORY_SLOT_TYPE,
  },
  {
    children: [{ text: '' }],
    id: MAGIC_AUDIO_RACK_ID,
    rack: { state: 'sketched', tracks: INITIAL_AUDIO_TRACKS },
    type: MAGIC_AUDIO_RACK_TYPE,
  },
];

export const isMagicMark = (mark: Pick<InkMark, 'brush'>) =>
  mark.brush.color.toLowerCase() === MAGIC_INK_COLOR;

export const defaultReplacementFor = (word: string): string => {
  const lower = word.toLowerCase();
  const preset = DEFAULT_REWRITES[lower];
  if (preset) return matchWordCase(word, preset);
  return '';
};

export const matchWordCase = (source: string, replacement: string): string => {
  if (!source || !replacement) return replacement;
  const first = source.charAt(0);
  if (source === source.toUpperCase() && source !== source.toLowerCase()) {
    return replacement.toUpperCase();
  }
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement.charAt(0).toLowerCase() + replacement.slice(1);
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const wordRegex = (word: string) =>
  new RegExp(`\\b${escapeRegex(word)}\\b`, 'giu');

const extractWordAt = (text: string, start: number, end: number): string => {
  const words = [...text.matchAll(/\p{L}[\p{L}\p{N}'-]*/gu)];
  if (words.length === 0) return '';
  const clampedStart = Math.max(0, Math.min(text.length, start));
  const clampedEnd = Math.max(clampedStart, Math.min(text.length, end));
  const overlapping = words.filter((m) => {
    const s = m.index ?? 0;
    const e = s + m[0].length;
    return e > clampedStart && s < Math.max(clampedEnd, clampedStart + 1);
  });
  if (overlapping.length === 1) return overlapping[0][0];
  if (overlapping.length > 1) {
    const scored = overlapping.map((m) => {
      const s = m.index ?? 0;
      const e = s + m[0].length;
      const ov = Math.min(e, clampedEnd) - Math.max(s, clampedStart);
      const bonus = DEFAULT_REWRITES[m[0].toLowerCase()] ? 4 : 0;
      return { score: ov + bonus, word: m[0] };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.word ?? '';
  }
  const mid = (clampedStart + clampedEnd) / 2;
  let best = '';
  let bestDist = Number.POSITIVE_INFINITY;
  for (const m of words) {
    const s = m.index ?? 0;
    const e = s + m[0].length;
    const d = Math.abs((s + e) / 2 - mid);
    if (d < bestDist) {
      bestDist = d;
      best = m[0];
    }
  }
  return best;
};

const extractCrossedWord = (
  mark: InkMark,
  readCopy: (id: string) => InkCopy | undefined
): string => {
  for (const block of mark.blocks) {
    const copy = readCopy(block.copy);
    if (!copy || !copy.text.trim()) continue;
    if (block.runs.length > 0) {
      const first = block.runs[0];
      const last = block.runs.at(-1) ?? first;
      const word = extractWordAt(copy.text, first.start, last.end);
      if (word) return word;
    }
    const line = copy.lines[0];
    if (line && copy.width > 0 && mark.samples.length > 0) {
      const meanX =
        mark.samples.reduce((sum, [x]) => sum + x, 0) / mark.samples.length -
        block.left;
      const frac = Math.max(0, Math.min(1, meanX / copy.width));
      const idx = Math.round(frac * copy.text.length);
      const word = extractWordAt(copy.text, idx, idx + 1);
      if (word) return word;
    }
  }
  return '';
};

export const countWordOccurrences = (editor: Editor, word: string): number => {
  if (!word.trim()) return 0;
  const re = wordRegex(word);
  let total = 0;
  for (const child of editor.read.children()) {
    if (!ElementApi.isElement(child)) continue;
    if (
      child.type === MAGIC_PET_TYPE ||
      child.type === MAGIC_VOICE_TYPE ||
      child.type === MAGIC_STORY_SLOT_TYPE ||
      child.type === MAGIC_AUDIO_RACK_TYPE
    ) {
      continue;
    }
    const matches = NodeApi.string(child).match(re);
    if (matches) total += matches.length;
  }
  return total;
};

export const readPetState = (editor: Editor): MagicPetData | null => {
  const entry = editor.read.nodes.byId(MAGIC_PET_ID);
  return entry && ElementApi.isElement(entry.node) && isPetData(entry.node.pet)
    ? entry.node.pet
    : null;
};

export const readAudioRackState = (
  editor: Editor
): MagicAudioRackData | null => {
  const entry = editor.read.nodes.byId(MAGIC_AUDIO_RACK_ID);
  return entry &&
    ElementApi.isElement(entry.node) &&
    isAudioRackData(entry.node.rack)
    ? entry.node.rack
    : null;
};

export const hasStorySlot = (editor: Editor) =>
  Boolean(editor.read.nodes.byId(MAGIC_STORY_SLOT_ID));

export const classifyMagicMarks = (
  editor: Editor,
  overrides: MagicOverrides = {}
): MagicAction[] => {
  const ink = editor.plugin(BaseInkPlugin).read;
  const magicMarks = ink.shownMarks().filter(isMagicMark);
  if (magicMarks.length === 0) return [];

  const petState = readPetState(editor);
  const rackState = readAudioRackState(editor);
  const slotOpen = hasStorySlot(editor);

  const storyMarkIds: string[] = [];
  const petMarkIds: string[] = [];
  const audioMarkIds: string[] = [];
  const rewriteMap = new Map<string, { fromWord: string; markIds: string[] }>();

  for (const mark of magicMarks) {
    const blockIds = mark.blocks
      .map((b) => ink.copy(b.copy)?.block)
      .filter((id): id is string => Boolean(id));

    if (
      slotOpen &&
      (blockIds.includes(MAGIC_STORY_SLOT_ID) ||
        blockIds.includes(MAGIC_VOICE_ID))
    ) {
      storyMarkIds.push(mark.id);
      continue;
    }

    if (blockIds.includes(MAGIC_PET_ID)) {
      petMarkIds.push(mark.id);
      continue;
    }

    if (
      rackState?.state === 'sketched' &&
      blockIds.includes(MAGIC_AUDIO_RACK_ID)
    ) {
      audioMarkIds.push(mark.id);
      continue;
    }

    const touchedProse = blockIds.some(
      (id) =>
        id !== MAGIC_PET_ID &&
        id !== MAGIC_VOICE_ID &&
        id !== MAGIC_STORY_SLOT_ID &&
        id !== MAGIC_AUDIO_RACK_ID
    );
    if (touchedProse) {
      const word = extractCrossedWord(mark, ink.copy);
      if (word) {
        const key = word.toLowerCase();
        const prev = rewriteMap.get(key);
        if (prev) prev.markIds.push(mark.id);
        else rewriteMap.set(key, { fromWord: word, markIds: [mark.id] });
      }
    }
  }

  const actions: MagicAction[] = [];

  if (storyMarkIds.length > 0) {
    actions.push({
      kind: 'materialize-story',
      label: 'Voice memo → short story draft',
      markIds: storyMarkIds,
    });
  }

  if (petMarkIds.length > 0) {
    const fallbackColor: PetShellColor =
      petState?.shellColor === 'purple' ? 'amber' : 'purple';
    const targetColor = overrides.shellColor ?? fallbackColor;
    actions.push({
      kind: 'recolor-shell',
      label: `Make shell ${targetColor}`,
      markIds: petMarkIds,
      targetColor,
    });
  }

  for (const [key, entry] of rewriteMap.entries()) {
    const override = overrides.replacements?.[key];
    const toWord =
      override !== undefined ? override : defaultReplacementFor(entry.fromWord);
    const count = countWordOccurrences(editor, entry.fromWord);
    if (count > 0) {
      actions.push({
        count,
        fromWord: entry.fromWord,
        key,
        kind: 'rewrite-word',
        label: toWord
          ? `${entry.fromWord} → ${toWord}`
          : `Rewrite ${entry.fromWord}`,
        markIds: entry.markIds,
        toWord,
      });
    }
  }

  if (audioMarkIds.length > 0) {
    actions.push({
      kind: 'materialize-audio',
      label: 'Background music → 3 audio cards',
      markIds: audioMarkIds,
    });
  }

  return actions;
};

export const executeMagicActions = (
  editor: Editor,
  actions: readonly MagicAction[]
): MagicExecutionOutcome => {
  const runnable = actions.filter(
    (a) => a.kind !== 'rewrite-word' || a.toWord.trim().length > 0
  );
  if (runnable.length === 0) {
    return {
      appliedCount: 0,
      highlightedBlockIds: [],
      summary: 'Draw with violet Magic ink, then press Play.',
    };
  }

  const allMarkIds = [...new Set(runnable.flatMap((a) => a.markIds))];
  const highlightedBlockIds: string[] = [];
  const summaryParts: string[] = [];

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

    for (const action of runnable) {
      if (action.kind === 'materialize-story') {
        const slot = tx.nodes.byId(MAGIC_STORY_SLOT_ID);
        if (!slot) continue;
        const insertIndex = slot.path[0];
        tx.nodes.remove({ at: slot.path });
        const blocks = createMaterializedStoryBlocks();
        for (const [offset, block] of blocks.entries()) {
          tx.nodes.insert(block, { at: [insertIndex + offset] });
        }
        highlightedBlockIds.push(...STORY_BLOCK_IDS);
        summaryParts.push('Materialized short story draft');
        continue;
      }

      if (action.kind === 'recolor-shell') {
        const pet = tx.nodes.byId(MAGIC_PET_ID);
        if (
          !pet ||
          !ElementApi.isElement(pet.node) ||
          !isPetData(pet.node.pet)
        ) {
          continue;
        }
        tx.nodes.set(
          {
            pet: {
              ...pet.node.pet,
              mood: 'happy',
              shellColor: action.targetColor,
            },
          },
          { at: pet.path }
        );
        highlightedBlockIds.push(MAGIC_PET_ID);
        summaryParts.push(`Recolored shell ${action.targetColor}`);
        continue;
      }

      if (action.kind === 'materialize-audio') {
        const rack = tx.nodes.byId(MAGIC_AUDIO_RACK_ID);
        if (
          !rack ||
          !ElementApi.isElement(rack.node) ||
          !isAudioRackData(rack.node.rack)
        ) {
          continue;
        }
        tx.nodes.set(
          { rack: { ...rack.node.rack, state: 'materialized' } },
          { at: rack.path }
        );
        highlightedBlockIds.push(MAGIC_AUDIO_RACK_ID);
        summaryParts.push('Generated 3 audio cards');
        continue;
      }

      if (action.kind === 'rewrite-word') {
        const replacement = action.toWord.trim();
        if (!replacement) continue;
        const re = wordRegex(action.fromWord);
        let replacedTotal = 0;

        for (const child of tx.children()) {
          if (!ElementApi.isElement(child) || typeof child.id !== 'string') {
            continue;
          }
          if (
            child.type === MAGIC_PET_TYPE ||
            child.type === MAGIC_VOICE_TYPE ||
            child.type === MAGIC_STORY_SLOT_TYPE ||
            child.type === MAGIC_AUDIO_RACK_TYPE
          ) {
            continue;
          }
          const blockId = child.id;
          const text = NodeApi.string(child);
          const matches = [...text.matchAll(re)];
          if (matches.length === 0) continue;

          for (const m of [...matches].reverse()) {
            const start = m.index ?? 0;
            const end = start + m[0].length;
            const cur = tx.nodes.byId(blockId);
            if (!cur || !ElementApi.isElement(cur.node)) continue;
            const anchor = pointAtOffset(cur.node, cur.path, start);
            const focus = pointAtOffset(cur.node, cur.path, end);
            if (!anchor || !focus) continue;

            tx.text.delete({
              at: {
                anchor: { offset: anchor.offset, path: [...anchor.path] },
                focus: { offset: focus.offset, path: [...focus.path] },
              },
            });
            const after = tx.nodes.byId(blockId);
            const at =
              after && ElementApi.isElement(after.node)
                ? pointAtOffset(after.node, after.path, start)
                : null;
            if (!at) continue;
            tx.text.insert(matchWordCase(m[0], replacement), {
              at: { offset: at.offset, path: [...at.path] },
            });
            replacedTotal += 1;
          }
          highlightedBlockIds.push(blockId);
        }

        if (replacedTotal > 0) {
          summaryParts.push(
            `Rewrote “${action.fromWord}” → “${replacement}” (${replacedTotal}×)`
          );
        }
      }
    }
  });

  return {
    appliedCount: summaryParts.length,
    highlightedBlockIds: [...new Set(highlightedBlockIds)],
    summary: summaryParts.join(' · ') || 'Applied magic ink.',
  };
};

export const feedMagicPet = (editor: Editor) => {
  const pet = editor.read.nodes.byId(MAGIC_PET_ID);
  if (!pet || !ElementApi.isElement(pet.node) || !isPetData(pet.node.pet)) {
    return;
  }
  const current = pet.node.pet;
  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.set(
      {
        pet: {
          ...current,
          fedCount: current.fedCount + 1,
          mood: 'happy',
        },
      },
      { at: pet.path }
    );
  });
};

export const seedOpeningMagicArrow = (editor: Editor): boolean => {
  const ink = editor.plugin(InkPlugin);
  if (ink.read.marks().length > 0) return true;
  const slot = ink.api.measureAnchor({
    blockId: MAGIC_STORY_SLOT_ID,
    kind: 'block',
  });
  if (!slot || slot.box.width < 120 || slot.box.height < 40) return false;

  const shaft: Array<readonly [number, number, number]> = Array.from(
    { length: 20 },
    (_, i) => {
      const t = i / 19;
      return [
        0.18 + Math.sin(t * Math.PI) * 0.025 + t * 0.05,
        -0.14 + t * 0.56,
        0.58 + 0.1 * Math.sin(t * Math.PI),
      ];
    }
  );
  const head: Array<readonly [number, number, number]> = [
    [0.195, 0.34, 0.52],
    [0.232, 0.43, 0.65],
    [0.268, 0.33, 0.5],
  ];

  ink.api.addAnchoredMark({
    at: Date.now(),
    brush: MAGIC_INK_BRUSH,
    history: 'skip',
    samples: shaft,
    target: { blockId: MAGIC_STORY_SLOT_ID, kind: 'block' },
  });
  ink.api.addAnchoredMark({
    at: Date.now() + 20,
    brush: MAGIC_INK_BRUSH,
    history: 'skip',
    samples: head,
    target: { blockId: MAGIC_STORY_SLOT_ID, kind: 'block' },
  });

  return ink.read.marks().length > 0;
};
