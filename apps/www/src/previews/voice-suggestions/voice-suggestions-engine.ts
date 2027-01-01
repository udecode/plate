import {
  type Block,
  byId,
  deleteRange,
  type ElementNode,
  elementOf,
  hasPlugin,
  insertText,
  isElementNode,
  type NodeJSON,
  nodeOf,
  type Point,
  point,
  setMark,
  setProps,
  type Span,
  span,
  valueOf,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredAccept,
  authoredChange,
  authoredChanges,
  authoredOutcome,
  authoredPropose,
  projectAuthoredDocument,
} from 'platejs/authored';
import { commentsCreateThread } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  BoardPlugin,
  boardNoteInsert,
  boardShapes,
  boardShape,
} from 'platejs/labs/board';
import type { DocId } from 'platejs/labs/workspace';
import type { Editor } from 'platejs/react';

import type {
  DocumentBranch,
  DocumentBranchMergeResult,
} from '@/registry/lib/document-branch';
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

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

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

type DocEditor = Editor;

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

const toPoint = (block: Block, offset: number): Point =>
  point(Math.min(block.start + Math.max(0, offset), block.end), block.root);

const toRange = (block: Block, start: number, end: number): Span =>
  span(toPoint(block, start).pos, toPoint(block, end).pos, block.root);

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
    const matchSpan = findValueSpan(text, action.subject, action.value);
    return matchSpan?.matchedText === action.value ? null : matchSpan;
  }
  return 'find' in action ? findSpokenSpanInText(text, action.find) : null;
};

const applyBlockAction = (
  editor: DocEditor,
  blockId: string,
  action: VoiceClauseAction
): string | null => {
  const key = byId(editor, blockId);
  const entry = key ? elementOf(editor, key) : null;
  if (!entry) return null;

  const hasPending =
    hasPlugin(editor, AuthoredPlugin) && authoredChanges(editor).length > 0;
  const projectedNode = hasPending
    ? projectAuthoredDocument(editor, 'accepted').children.find(
        (node): node is ElementNode =>
          isElementNode(node) && node.id === blockId
      )
    : undefined;
  const text = nodeText(projectedNode ?? entry.node);
  const lens = hasPending ? ({ kind: 'proposed' } as const) : undefined;
  if (action.kind === 'insert') {
    const atEnd = action.position === 'end';
    const pre = atEnd && text.length > 0 && !/\s$/.test(text) ? ' ' : '';
    const suf = !atEnd && text.length > 0 && !/^\s/.test(text) ? ' ' : '';
    const proposed = authoredPropose(
      editor,
      (tx) => {
        const liveKey = byId(tx, blockId);
        const liveEntry = liveKey ? elementOf(tx, liveKey) : null;
        if (!liveEntry) return;
        const at = toPoint(
          liveEntry,
          atEnd ? nodeText(liveEntry.node).length : 0
        );
        insertText(
          tx,
          `${pre}${action.text}${suf}`,
          span(at.pos, at.pos, at.root)
        );
      },
      { data: { reason: action.reason }, ...(lens ? { on: lens } : {}) }
    );
    return proposed.status === 'committed' ? proposed.id : null;
  }

  const matched = findActionSpan(text, action);
  if (!matched) return null;

  let { end, start } = matched;
  if (action.kind === 'delete') {
    if (end < text.length && text[end] === ' ') end += 1;
    else if (start > 0 && text[start - 1] === ' ') start -= 1;
  }

  const proposed = authoredPropose(
    editor,
    (tx) => {
      const liveKey = byId(tx, blockId);
      const liveEntry = liveKey ? elementOf(tx, liveKey) : null;
      if (!liveEntry) return;
      const range = toRange(liveEntry, start, end);
      if (action.kind === 'format' || action.kind === 'flag') {
        const markName =
          action.kind === 'format' && action.mark === 'italic'
            ? 'italic'
            : 'bold';
        setMark(tx, markName, true, range);
        if (action.kind === 'flag') {
          const endPos = Math.min(liveEntry.start + matched.end, liveEntry.end);
          insertText(
            tx,
            ' (flagged for review)',
            span(endPos, endPos, liveEntry.root)
          );
        }
        return;
      }

      deleteRange(tx, range);
      const rep =
        action.kind === 'replace'
          ? action.replacement
          : action.kind === 'set-value'
            ? action.value
            : null;
      if (rep !== null) {
        insertText(
          tx,
          rep,
          span(range.anchor.pos, range.anchor.pos, range.anchor.root)
        );
      }
    },
    { data: { reason: action.reason }, ...(lens ? { on: lens } : {}) }
  );
  return proposed.status === 'committed' ? proposed.id : null;
};

const applyBoardFrameAction = (
  editor: Editor,
  target: Extract<VoiceTarget, { kind: 'board-frame' }>,
  action: VoiceClauseAction
): string | null => {
  const key = byId(editor, target.boardId);
  if (!key) return null;
  const frame = boardShape(editor, target.frameId);
  if (!frame) return null;

  if (action.kind === 'board-add-note') {
    const fn = nodeOf(editor, frame.key);
    const place = isElementNode(fn)
      ? (fn.place as { x?: number; y?: number } | undefined)
      : undefined;
    const n = boardShapes(editor, key).filter(
      (s) => s.kind === 'shape' && s.frame === target.frameId
    ).length;
    // Notes past the last column pile onto it instead of leaving the frame.
    const column = Math.min(n, BOARD_NOTE_COLUMNS - 1);
    const stacked = (n - column) * 6;
    const proposed = authoredPropose(
      editor,
      (tx) => {
        boardNoteInsert(
          tx,
          {
            children: [
              { children: [{ text: action.text }], type: 'paragraph' },
            ],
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
      },
      { data: { reason: action.reason } }
    );
    return proposed.status === 'committed' ? proposed.id : null;
  }
  if (action.kind === 'board-rename-frame') {
    const proposed = authoredPropose(
      editor,
      (tx) => {
        setProps(tx, frame.key, { name: action.nextName });
      },
      { data: { reason: action.reason } }
    );
    return proposed.status === 'committed' ? proposed.id : null;
  }
  return null;
};

export const readVoiceTargets = (editor: Editor): readonly VoiceTarget[] => {
  const targets: VoiceTarget[] = [];
  let paragraphs = 0;

  valueOf(editor).children.forEach((node) => {
    if (!isElementNode(node) || typeof node.id !== 'string') return;
    if (node.type === 'board' && hasPlugin(editor, BoardPlugin)) {
      const key = byId(editor, node.id);
      if (!key) return;
      for (const s of boardShapes(editor, key)) {
        if (s.kind !== 'frame') continue;
        const fn = nodeOf(editor, s.key);
        const name =
          isElementNode(fn) && typeof fn.name === 'string' && fn.name.trim()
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
    const text = nodeText(node).trim();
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
    const key = byId(editor, target.blockId);
    const node = key ? nodeOf(editor, key) : null;
    const text = node ? nodeText(node) : '';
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
  if (hasPlugin(editor, CommentsPlugin)) {
    const firstId = suggestions[0]?.changeIds[0] ?? null;
    const key =
      !firstId && target.kind === 'block' ? byId(editor, target.blockId) : null;
    const entry = key ? elementOf(editor, key) : null;
    const text = entry ? nodeText(entry.node) : '';
    const range =
      entry && text.trim()
        ? toRange(entry, 0, Math.min(text.length, 48))
        : null;
    const commentTarget = firstId
      ? { id: firstId, type: 'change' as const }
      : range
        ? { range, type: 'range' as const }
        : null;
    if (commentTarget) {
      const res = await commentsCreateThread(editor, {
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
) =>
  hasPlugin(editor, AuthoredPlugin)
    ? changeIds.flatMap((id) => {
        const c = authoredChange(editor, id);
        return c && c.state === 'pending' ? [c] : [];
      })
    : [];

export const hasPendingVoiceChanges = (
  editor: Editor,
  changeIds: readonly string[]
) => readAuthoredChanges(editor, changeIds).length > 0;

/** Pending, decided or undone, read from the editor so Undo needs no bookkeeping. */
export const readVoiceSuggestionStatus = (
  editor: Editor,
  { changeIds }: VoiceLinkedSuggestion
): VoiceSuggestionStatus => {
  const outcome = authoredOutcome(editor, changeIds[0]);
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
  for (const node of valueOf(doc).children) {
    if (
      isElementNode(node) &&
      typeof node.id === 'string' &&
      findActionSpan(nodeText(node), action)
    ) {
      return node.id;
    }
  }
  return null;
};

export const canApplyVoicePlan = (doc: DocEditor, { actions }: VoiceDocPlan) =>
  actions.some((action) => findActionBlockId(doc, action) !== null);

export const stageVoiceBranch = (
  branch: DocumentBranch,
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
        if (hasPlugin(doc, AuthoredPlugin)) {
          authoredAccept(doc, [changeId]);
        }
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
  branch: DocumentBranch,
  docs: ReadonlyArray<Readonly<{ changeIds: readonly string[]; docId: DocId }>>
): DocumentBranchMergeResult => {
  for (const { changeIds, docId } of docs) {
    const doc = branch.doc(docId);
    const changes = readAuthoredChanges(doc, changeIds);
    if (changes.length > 0) {
      authoredAccept(doc, changes);
    }
  }
  return branch.merge();
};
