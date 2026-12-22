import {
  ElementApi,
  NodeApi,
  type Path,
  type Point,
  type Range,
  TextApi,
} from 'platejs';
import { pointAtOffset } from 'platejs/ai/artifacts';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseBoardNotePlugin, BaseBoardPlugin } from 'platejs/board';
import { CommentsPlugin } from 'platejs/comments/react';
import type { Editor } from 'platejs/react';
import type {
  DocId,
  WorkspaceBranch,
  WorkspaceBranchMergeResult,
} from 'platejs/workspace';

import {
  type SpanMatch,
  type VoiceClauseAction,
  type VoiceTarget,
  type VoiceTranscriptWord,
  buildWordTimings,
  findSpokenSpanInText,
  parseClauseActions,
  parseSpokenFeedback,
  splitTranscriptClauses,
} from '@/registry/lib/spoken-feedback';

export { type VoiceTarget, buildWordTimings, parseSpokenFeedback };

export type VoiceSuggestionStatus =
  | 'accepted'
  | 'pending'
  | 'rejected'
  | 'undone';

export type VoiceLinkedSuggestion = Readonly<{
  changeIds: readonly string[];
  id: string;
  kind: VoiceClauseAction['kind'];
  label: string;
  phraseEndWord: number;
  phraseStartWord: number;
}>;

export type VoiceNoteRecord = Readonly<{
  /** Names the source of any note the visitor did not speak, such as `Sample`. */
  badge: string | null;
  docId: DocId;
  durationMs: number;
  id: string;
  suggestions: readonly VoiceLinkedSuggestion[];
  target: VoiceTarget;
  waveform: readonly number[];
  words: readonly VoiceTranscriptWord[];
}>;

export type VoiceSampleTake = Readonly<{
  durationMs: number;
  id: string;
  label: string;
  /** Where the take lands. A take without one stages a cross-doc branch. */
  target: Readonly<{ docId: DocId; key: string }> | null;
  transcript: string;
}>;

type DocEditor = Pick<Editor, 'plugin' | 'read' | 'update'>;

export const BOARD_NOTE = { gap: 12, height: 76, inset: 24, width: 140 };

const BOARD_NOTE_COLUMNS = 3;
const NUMBER_TOKEN = /[$€£]?\d+(?:[.,]\d+)?%?/g;

const isBoardAction = (action: VoiceClauseAction) =>
  action.kind === 'board-add-note' || action.kind === 'board-rename-frame';

export const targetKeyOf = (t: VoiceTarget) =>
  t.kind === 'block' ? `block:${t.blockId}` : `frame:${t.boardId}:${t.frameId}`;

export const formatVoiceDuration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const activeWordIndexAt = (
  words: readonly VoiceTranscriptWord[],
  timeMs: number
) => {
  if (words.length === 0 || timeMs < 0) return -1;
  const hit = words.find((w) => timeMs >= w.startMs && timeMs <= w.endMs);
  return hit
    ? hit.index
    : timeMs > (words.at(-1)?.endMs ?? 0)
      ? words.length - 1
      : 0;
};

export const generateSpeechWaveform = (transcript: string, barCount = 32) => {
  let seed = 2_166_136_261;
  for (let i = 0; i < transcript.length; i += 1) {
    seed = Math.imul(seed ^ transcript.charCodeAt(i), 16_777_619);
  }
  return Array.from({ length: barCount }, (_, i) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const v =
      (0.22 + 0.72 * (((seed >>> 0) % 1000) / 1000)) *
      (0.45 + 0.55 * Math.sin((i / Math.max(1, barCount - 1)) * Math.PI)) *
      (i > 4 && i < barCount - 4 && i % 9 === 0 ? 0.32 : 1);
    return Number(Math.min(1, Math.max(0.14, v)).toFixed(2));
  });
};

/** Peak microphone level per bar, so a recorded note shows what was heard. */
export const resampleLevels = (levels: readonly number[], barCount = 32) =>
  Array.from({ length: barCount }, (_, i) => {
    const start = Math.floor((i * levels.length) / barCount);
    const end = Math.max(
      start + 1,
      Math.floor(((i + 1) * levels.length) / barCount)
    );
    return Math.max(0.08, ...levels.slice(start, end));
  });

const toPoint = (node: unknown, path: Path, offset: number): Point | null => {
  const pt = pointAtOffset(node, path, offset);
  return pt ? { offset: pt.offset, path: [...pt.path] } : null;
};

const toRange = (
  node: unknown,
  path: Path,
  start: number,
  end: number
): Range | null => {
  const anchor = toPoint(node, path, start);
  const focus = toPoint(node, path, end);
  return anchor && focus ? { anchor, focus } : null;
};

const describeAction = (a: VoiceClauseAction) =>
  a.kind === 'board-add-note'
    ? `Pin note “${a.text}”`
    : a.kind === 'board-rename-frame'
      ? `Rename frame → “${a.nextName}”`
      : a.kind === 'delete'
        ? `Delete “${a.find}”`
        : a.kind === 'flag'
          ? `Flag “${a.find}”`
          : a.kind === 'format'
            ? `${a.mark === 'bold' ? 'Bold' : 'Italicize'} “${a.find}”`
            : a.kind === 'insert'
              ? `Add “${a.text}”`
              : a.kind === 'replace'
                ? `“${a.find}” → “${a.replacement}”`
                : `${a.subject} → ${a.value}`;

// Match the numeric token closest to the spoken subject ("tighten SLA to 99.95%").
const findValueSpan = (
  source: string,
  subject: string,
  value: string
): SpanMatch | null => {
  const wantsPct = value.endsWith('%');
  const currency = /^[$€£]/.exec(value)?.[0] ?? '';
  const subIdx = source.toLowerCase().indexOf(subject.toLowerCase());
  let best: SpanMatch | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const m of source.matchAll(NUMBER_TOKEN)) {
    if (m.index === undefined || m[0].endsWith('%') !== wantsPct) continue;
    if (currency && !m[0].startsWith(currency)) continue;
    const dist = subIdx === -1 ? m.index : Math.abs(m.index - subIdx);
    if (dist < bestDist) {
      bestDist = dist;
      best = { end: m.index + m[0].length, matchedText: m[0], start: m.index };
    }
  }
  return best;
};

const findActionSpan = (
  text: string,
  action: VoiceClauseAction
): SpanMatch | null => {
  if (action.kind === 'set-value') {
    if (!text.toLowerCase().includes(action.subject.toLowerCase())) return null;
    const span = findValueSpan(text, action.subject, action.value);
    return span?.matchedText === action.value ? null : span;
  }
  return 'find' in action ? findSpokenSpanInText(text, action.find) : null;
};

const applyBlockAction = (
  editor: DocEditor,
  blockId: string,
  action: VoiceClauseAction
): string | null => {
  let changeId: string | null = null;
  editor.update((tx) => {
    const entry = tx.nodes.byId(blockId);
    if (!entry || !ElementApi.isElement(entry.node)) return;

    const { node, path } = entry;
    const text = NodeApi.string(node);
    const propose = () =>
      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
    const pointAfter = (offset: number) => {
      const next = tx.nodes.byId(blockId);
      return next && ElementApi.isElement(next.node)
        ? toPoint(next.node, next.path, offset)
        : null;
    };

    if (action.kind === 'insert') {
      const atEnd = action.position === 'end';
      const at = toPoint(node, path, atEnd ? text.length : 0);
      if (!at) return;
      const pre = atEnd && text.length > 0 && !/\s$/.test(text) ? ' ' : '';
      const suf = !atEnd && text.length > 0 && !/^\s/.test(text) ? ' ' : '';
      changeId = propose();
      tx.text.insert(`${pre}${action.text}${suf}`, { at });
      return;
    }

    const span = findActionSpan(text, action);
    if (!span) return;

    let { end, start } = span;
    if (action.kind === 'delete') {
      if (end < text.length && text[end] === ' ') end += 1;
      else if (start > 0 && text[start - 1] === ' ') start -= 1;
    }

    const range = toRange(node, path, start, end);
    if (!range) return;
    changeId = propose();

    if (action.kind === 'format' || action.kind === 'flag') {
      tx.nodes.set(
        action.kind === 'format' && action.mark === 'italic'
          ? { italic: true }
          : { bold: true },
        { at: range, match: TextApi.isText, split: true }
      );
      if (action.kind === 'flag') {
        const at = pointAfter(span.end);
        if (at) tx.text.insert(' (flagged for review)', { at });
      }
      return;
    }

    tx.text.delete({ at: range });
    const rep =
      action.kind === 'replace'
        ? action.replacement
        : action.kind === 'set-value'
          ? action.value
          : null;
    if (rep !== null) {
      const at = pointAfter(start);
      if (at) tx.text.insert(rep, { at });
    }
  });
  return changeId;
};

const applyBoardFrameAction = (
  editor: Editor,
  target: Extract<VoiceTarget, { kind: 'board-frame' }>,
  action: VoiceClauseAction
): string | null => {
  let changeId: string | null = null;
  editor.update((tx) => {
    const entry = tx.nodes.byId(target.boardId);
    const key =
      entry && ElementApi.isElement(entry.node) ? tx.key(entry.path) : null;
    if (!key) return;
    const board = tx.plugin(BaseBoardPlugin);
    const frame = board.shape(target.frameId);
    if (!frame) return;

    if (action.kind === 'board-add-note') {
      const fn = editor.read.nodes.get(frame.key)?.[0];
      const place = ElementApi.isElement(fn)
        ? (fn.place as { x?: number; y?: number } | undefined)
        : undefined;
      const n = board
        .shapes(key)
        .filter((s) => s.kind === 'shape' && s.frame === target.frameId).length;
      // Notes past the last column pile onto it instead of leaving the frame.
      const column = Math.min(n, BOARD_NOTE_COLUMNS - 1);
      const stacked = (n - column) * 6;
      changeId = tx
        .plugin(AuthoredPlugin)
        .propose({ data: { reason: action.reason } });
      tx.plugin(BaseBoardNotePlugin).insert(
        {
          children: [{ children: [{ text: action.text }], type: 'paragraph' }],
          fill: action.fill,
          frame: target.frameId,
          height: BOARD_NOTE.height,
          width: BOARD_NOTE.width,
          x:
            (place?.x ?? 0) +
            BOARD_NOTE.inset +
            column * (BOARD_NOTE.width + BOARD_NOTE.gap) +
            stacked,
          y: (place?.y ?? 0) + BOARD_NOTE.inset + stacked,
        },
        { board: key }
      );
    } else if (action.kind === 'board-rename-frame') {
      changeId = tx
        .plugin(AuthoredPlugin)
        .propose({ data: { reason: action.reason } });
      tx.nodes.set({ name: action.nextName }, { at: frame.key });
    }
  });
  return changeId;
};

export const readVoiceTargets = (editor: Editor): readonly VoiceTarget[] => {
  const targets: VoiceTarget[] = [];
  const board = editor.plugin(BaseBoardPlugin);
  let paragraphs = 0;

  editor.read.value().children.forEach((node, index) => {
    if (!ElementApi.isElement(node) || typeof node.id !== 'string') return;
    if (node.type === 'board' && board.installed) {
      const key = editor.key([index]);
      if (!key) return;
      for (const s of board.read.shapes(key)) {
        if (s.kind !== 'frame') continue;
        const fn = editor.read.nodes.get(s.key)?.[0];
        const name =
          ElementApi.isElement(fn) &&
          typeof fn.name === 'string' &&
          fn.name.trim()
            ? fn.name.trim()
            : 'Board Frame';
        targets.push({
          boardId: node.id,
          frameId: s.id,
          kind: 'board-frame',
          label: `Frame · ${name}`,
          preview: name,
        });
      }
      return;
    }
    const text = NodeApi.string(node).trim();
    if (!text) return;
    const isH = node.type === 'heading';
    if (!isH) paragraphs += 1;
    targets.push({
      blockId: node.id,
      kind: 'block',
      label: isH ? 'Title' : `Paragraph ${paragraphs}`,
      preview: text.slice(0, isH ? 44 : 48),
    });
  });
  return targets;
};

/**
 * Without a target picker, the words decide where a take lands: board commands
 * go to a frame, and text commands go to the first block that has the phrase.
 * Anything else stays with the first paragraph.
 */
export const resolveVoiceTarget = (
  editor: Editor,
  transcript: string
): VoiceTarget | null => {
  const targets = readVoiceTargets(editor);
  const matches = (target: VoiceTarget) => {
    const actions = parseSpokenFeedback(transcript, target);
    if (target.kind === 'board-frame') return actions.some(isBoardAction);
    const node = editor.read.nodes.byId(target.blockId)?.node;
    const text = node ? NodeApi.string(node) : '';
    return actions.some((action) => findActionSpan(text, action) !== null);
  };
  return (
    targets.find(matches) ??
    targets.find((target) => target.label !== 'Title') ??
    targets[0] ??
    null
  );
};

export const proposeVoiceEdits = (
  editor: Editor,
  target: VoiceTarget,
  transcript: string,
  words: readonly VoiceTranscriptWord[],
  noteId: string
): readonly VoiceLinkedSuggestion[] => {
  const suggestions: VoiceLinkedSuggestion[] = [];

  for (const [i, action] of parseSpokenFeedback(
    transcript,
    target,
    words
  ).entries()) {
    const changeId =
      target.kind === 'block'
        ? applyBlockAction(editor, target.blockId, action)
        : applyBoardFrameAction(editor, target, action);
    // Repeating a cut that is already pending proposes nothing new.
    if (changeId && hasPendingVoiceChanges(editor, [changeId])) {
      suggestions.push({
        changeIds: [changeId],
        id: `${noteId}-s-${i}`,
        kind: action.kind,
        label: describeAction(action),
        phraseEndWord: action.phraseEndWord,
        phraseStartWord: action.phraseStartWord,
      });
    }
  }
  return suggestions;
};

export const applyVoiceFeedbackToEditor = async (
  editor: Editor,
  target: VoiceTarget,
  transcript: string,
  words: readonly VoiceTranscriptWord[],
  meta: Readonly<{ noteId: string }>
) => {
  const suggestions = proposeVoiceEdits(
    editor,
    target,
    transcript,
    words,
    meta.noteId
  );

  let threadId: string | null = null;
  const comments = editor.plugin(CommentsPlugin);
  if (comments.installed) {
    const firstId = suggestions[0]?.changeIds[0] ?? null;
    const entry =
      !firstId && target.kind === 'block'
        ? editor.read.nodes.byId(target.blockId)
        : null;
    const text =
      entry && ElementApi.isElement(entry.node)
        ? NodeApi.string(entry.node)
        : '';
    const range =
      entry && text.trim()
        ? toRange(entry.node, entry.path, 0, Math.min(text.length, 48))
        : null;
    const commentTarget = firstId
      ? { id: firstId, type: 'change' as const }
      : range
        ? { range, type: 'range' as const }
        : null;
    if (commentTarget) {
      const res = await comments.api.createThread({
        body: [
          {
            children: [{ text: `Voice note: "${transcript.trim()}"` }],
            type: 'paragraph',
          },
        ],
        data: { kind: 'note', voiceNoteId: meta.noteId },
        excerpt: firstId ? target.preview : text.slice(0, 48),
        history: 'skip',
        target: commentTarget,
      });
      if (res.status === 'applied') threadId = res.value;
    }
  }

  return { suggestions, threadId };
};

const readAuthoredChanges = (
  editor: DocEditor,
  changeIds: readonly string[]
) => {
  const authored = editor.plugin(AuthoredPlugin);
  return authored.installed
    ? changeIds.flatMap((id) => {
        const c = authored.read.change(id);
        return c ? [c] : [];
      })
    : [];
};

export const hasPendingVoiceChanges = (
  editor: Editor,
  changeIds: readonly string[]
) => readAuthoredChanges(editor, changeIds).length > 0;

/** Pending, decided or undone, read from the editor so Undo needs no bookkeeping. */
export const readVoiceSuggestionStatus = (
  editor: Editor,
  { changeIds }: VoiceLinkedSuggestion
): VoiceSuggestionStatus => {
  const outcome = editor.plugin(AuthoredPlugin).read.outcome(changeIds[0]);
  return outcome === 'accepted' ||
    outcome === 'pending' ||
    outcome === 'rejected'
    ? outcome
    : 'undone';
};

export const planCrossDocVoiceEdits = (
  transcript: string,
  files: ReadonlyArray<Readonly<{ id: DocId; name: string }>>,
  words = buildWordTimings(transcript)
) => {
  const byDoc = new Map<DocId, VoiceClauseAction[]>();
  let current: DocId | null = null;
  for (const clause of splitTranscriptClauses(words)) {
    let { text } = clause;
    for (const file of files) {
      const stem = file.name
        .replace(/\.md$/i, '')
        .split(/[-_\s]+/)
        .map((p) => p.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
        .join(String.raw`[-_\s]?`);
      const pat = new RegExp(
        String.raw`(?:\s*\b(?:in|on|inside|for)\s+(?:the\s+)?)?\b${stem}(?:\.md)?\b(?:\s+(?:doc|file))?`,
        'i'
      );
      if (pat.test(text)) {
        current = file.id;
        text = text.replace(pat, '').trim();
        break;
      }
    }
    if (!current) continue;
    byDoc.set(current, [
      ...(byDoc.get(current) ?? []),
      ...parseClauseActions([{ ...clause, text }], 'block'),
    ]);
  }
  return [...byDoc]
    .filter(([, actions]) => actions.length > 0)
    .map(([docId, actions]) => ({ actions, docId }));
};

type VoiceDocPlan = Readonly<{
  actions: readonly VoiceClauseAction[];
  docId: DocId;
}>;

const findActionBlockId = (doc: DocEditor, action: VoiceClauseAction) => {
  for (const node of doc.read.value().children) {
    if (
      ElementApi.isElement(node) &&
      typeof node.id === 'string' &&
      findActionSpan(NodeApi.string(node), action)
    ) {
      return node.id;
    }
  }
  return null;
};

export const canApplyVoicePlan = (doc: DocEditor, { actions }: VoiceDocPlan) =>
  actions.some((action) => findActionBlockId(doc, action) !== null);

export const stageVoiceBranch = (
  branch: WorkspaceBranch,
  plans: readonly VoiceDocPlan[]
) => {
  const staged = plans.map(({ actions, docId }) => {
    const doc = branch.doc(docId);
    const changeIds: string[] = [];
    const labels: string[] = [];
    for (const action of actions) {
      const blockId = findActionBlockId(doc, action);
      const changeId = blockId ? applyBlockAction(doc, blockId, action) : null;
      if (changeId) {
        changeIds.push(changeId);
        labels.push(describeAction(action));
      }
    }
    return { changeIds, docId, labels };
  });
  const { modified } = branch.diff();
  return staged.filter((doc) => modified.has(doc.docId));
};

export const mergeVoiceBranch = (
  branch: WorkspaceBranch,
  docs: ReadonlyArray<Readonly<{ changeIds: readonly string[]; docId: DocId }>>
): WorkspaceBranchMergeResult => {
  for (const { changeIds, docId } of docs) {
    const doc = branch.doc(docId);
    const changes = readAuthoredChanges(doc, changeIds);
    if (changes.length > 0) {
      doc.update.result((tx) =>
        tx.plugin(AuthoredPlugin).decide([{ action: 'accept', changes }])
      );
    }
  }
  return branch.merge();
};
