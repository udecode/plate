import { ElementApi, NodeApi, type Range } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  BaseBoardFramePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
} from 'platejs/board';
import { CommentsPlugin } from 'platejs/comments/react';
import type { Editor } from 'platejs/react';

import {
  type VoiceBoardNoteFill,
  type VoiceClauseAction,
  type VoiceTarget,
  type VoiceTranscriptWord,
  buildWordTimings,
  findSpokenSpanInText,
  parseSpokenFeedback,
} from '@/registry/lib/spoken-feedback';

import {
  activeWordIndexAt,
  createSynthesizedVoiceBlob,
  formatVoiceDuration,
  generateSpeechWaveform,
  resampleWaveform,
} from './voice-suggestions-audio';
import {
  type VoiceDocEditor,
  applyBlockVoiceAction,
  collectElementTextRuns,
  describeActionLabel,
  expandDeleteWithSpace,
  resolveOffsetToPoint,
} from './voice-suggestions-block-actions';
import {
  type VoiceBranchDoc,
  type VoiceDocPlan,
  type VoiceVaultFile,
  mergeVoiceBranch,
  planCrossDocVoiceEdits,
  stageVoiceBranch,
} from './voice-suggestions-branch';

export {
  type VoiceBoardNoteFill,
  type VoiceBranchDoc,
  type VoiceClauseAction,
  type VoiceDocPlan,
  type VoiceTarget,
  type VoiceTranscriptWord,
  type VoiceVaultFile,
  activeWordIndexAt,
  buildWordTimings,
  createSynthesizedVoiceBlob,
  findSpokenSpanInText,
  formatVoiceDuration,
  generateSpeechWaveform,
  mergeVoiceBranch,
  parseSpokenFeedback,
  planCrossDocVoiceEdits,
  resampleWaveform,
  stageVoiceBranch,
};

/** Live review state of a tracked suggestion linked to a voice note. */
export type VoiceSuggestionStatus = 'accepted' | 'pending' | 'rejected';

/** Tracked Plate suggestion created from a spoken clause. */
export type VoiceLinkedSuggestion = Readonly<{
  changeIds: readonly string[];
  groupId: string | null;
  id: string;
  kind: VoiceClauseAction['kind'];
  label: string;
  phraseEndWord: number;
  phraseStartWord: number;
  status: VoiceSuggestionStatus;
}>;

/** Pinned voice note with playable audio, synced word timings, and suggestions. */
export type VoiceNoteRecord = Readonly<{
  audioUrl: string | null;
  authorId: string;
  createdAt: string;
  durationMs: number;
  id: string;
  suggestions: readonly VoiceLinkedSuggestion[];
  target: VoiceTarget;
  threadId: string | null;
  transcript: string;
  waveform: readonly number[];
  words: readonly VoiceTranscriptWord[];
}>;

/** Pre-authored realistic voice take for zero-mic playback and filming. */
export type VoiceDemoTake = Readonly<{
  durationMs: number;
  id: string;
  label: string;
  summary: string;
  target: VoiceTarget;
  transcript: string;
}>;

/** Pre-authored spoken take that addresses several vault documents at once. */
export type VoiceCrossDocTake = Readonly<{
  durationMs: number;
  id: string;
  label: string;
  transcript: string;
}>;

/** Result returned after lowering a recorded voice note into Plate suggestions. */
export type ApplyVoiceFeedbackResult = Readonly<{
  suggestions: readonly VoiceLinkedSuggestion[];
  threadId: string | null;
}>;

const BOARD_NOTE_WIDTH = 162;
const BOARD_NOTE_HEIGHT = 76;
const BOARD_NOTE_GAP = 14;

const readChangeIds = (editor: VoiceDocEditor): Set<string> => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return new Set();

  return new Set(
    authored.read.changes({ limit: 200 }).items.map((change) => change.id)
  );
};

const collectNewChanges = (
  editor: VoiceDocEditor,
  beforeIds: ReadonlySet<string>
): Readonly<{ changeIds: readonly string[]; groupId: string | null }> => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return { changeIds: [], groupId: null };

  const created = authored.read
    .changes({ limit: 200 })
    .items.filter((change) => !beforeIds.has(change.id));
  const changeIds = created.map((change) => change.id);
  const groupId =
    changeIds.length > 0
      ? (authored.read.groupOf(changeIds[0])?.id ?? null)
      : null;

  return { changeIds, groupId };
};

/** Inspect the document for every block and embedded board frame that can hold a voice pin. */
export const readVoiceTargets = (editor: Editor): readonly VoiceTarget[] => {
  const targets: VoiceTarget[] = [];
  const doc = editor.read.value();
  const boardPlugin = editor.plugin(BaseBoardPlugin);
  let paragraphCount = 0;

  doc.children.forEach((node, index) => {
    if (!ElementApi.isElement(node)) return;

    const id = typeof node.id === 'string' ? node.id : null;

    if (node.type === 'board' && id && boardPlugin.installed) {
      const boardKey = editor.key([index]);

      if (!boardKey) return;

      const shapes = boardPlugin.read.shapes(boardKey);

      for (const shape of shapes) {
        if (shape.kind !== 'frame') continue;

        const frameNode = editor.read.nodes.get(shape.key)?.[0];
        const frameName =
          ElementApi.isElement(frameNode) &&
          typeof frameNode.name === 'string' &&
          frameNode.name.trim()
            ? frameNode.name.trim()
            : 'Board Frame';

        targets.push({
          boardId: id,
          frameId: shape.id,
          kind: 'board-frame',
          label: `Frame · ${frameName}`,
          preview: frameName,
        });
      }

      return;
    }

    if (!id) return;

    const text = NodeApi.string(node).trim();

    if (!text) return;

    if (node.type === 'heading') {
      targets.push({
        blockId: id,
        kind: 'block',
        label: 'Title',
        preview: text.slice(0, 44),
      });
      return;
    }

    paragraphCount += 1;
    targets.push({
      blockId: id,
      kind: 'block',
      label: `Paragraph ${paragraphCount}`,
      preview: text.slice(0, 48),
    });
  });

  return targets;
};

const applyBoardFrameVoiceAction = (
  editor: Editor,
  target: Extract<VoiceTarget, { kind: 'board-frame' }>,
  action: VoiceClauseAction
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const boardEntry = tx.nodes.byId(target.boardId);

    if (!boardEntry || !ElementApi.isElement(boardEntry.node)) return;

    const boardKey = tx.key(boardEntry.path);

    if (!boardKey) return;

    const board = tx.plugin(BaseBoardPlugin);
    const frameShape = board.shape(target.frameId);

    if (!frameShape) return;

    if (action.kind === 'board-add-note') {
      const frameNode = editor.read.nodes.get(frameShape.key)?.[0];
      const frameOriginX =
        ElementApi.isElement(frameNode) &&
        typeof frameNode.place === 'object' &&
        frameNode.place !== null &&
        'x' in frameNode.place &&
        typeof frameNode.place.x === 'number'
          ? frameNode.place.x
          : 24;
      const frameOriginY =
        ElementApi.isElement(frameNode) &&
        typeof frameNode.place === 'object' &&
        frameNode.place !== null &&
        'y' in frameNode.place &&
        typeof frameNode.place.y === 'number'
          ? frameNode.place.y
          : 24;

      const existingInFrame = board
        .shapes(boardKey)
        .filter(
          (shape) => shape.kind === 'shape' && shape.frame === target.frameId
        );
      const col = existingInFrame.length % 3;
      const row = Math.floor(existingInFrame.length / 3);
      const x = frameOriginX + 16 + col * (BOARD_NOTE_WIDTH + BOARD_NOTE_GAP);
      const y = frameOriginY + 32 + row * (BOARD_NOTE_HEIGHT + BOARD_NOTE_GAP);

      tx.plugin(AuthoredPlugin).propose({
        data: { reason: action.reason },
      });
      tx.plugin(BaseBoardNotePlugin).insert(
        {
          children: [{ children: [{ text: action.text }], type: 'paragraph' }],
          fill: action.fill,
          frame: target.frameId,
          height: BOARD_NOTE_HEIGHT,
          width: BOARD_NOTE_WIDTH,
          x,
          y,
        },
        { board: boardKey }
      );
      applied = true;
      return;
    }

    if (action.kind === 'board-rename-frame') {
      tx.plugin(AuthoredPlugin).propose({
        data: { reason: action.reason },
      });
      tx.nodes.set(
        { name: action.nextName },
        {
          at: frameShape.key,
          match: (node: unknown) =>
            ElementApi.isElement(node) &&
            node.type === editor.plugin(BaseBoardFramePlugin).schema.type,
        }
      );
      applied = true;
      return;
    }

    if (action.kind === 'replace' || action.kind === 'delete') {
      const boardRoot =
        typeof boardEntry.node.childRoots === 'object' &&
        boardEntry.node.childRoots !== null &&
        'shapes' in boardEntry.node.childRoots &&
        typeof boardEntry.node.childRoots.shapes === 'string'
          ? boardEntry.node.childRoots.shapes
          : undefined;

      if (!boardRoot) return;

      const memberNotes = board
        .shapes(boardKey)
        .filter(
          (shape) =>
            shape.kind === 'shape' &&
            shape.node.type === 'boardNote' &&
            shape.frame === target.frameId
        );

      for (const noteShape of memberNotes) {
        const noteEntry = editor.read.nodes.get(noteShape.key);

        if (!noteEntry || !ElementApi.isElement(noteEntry[0])) continue;

        const runs = collectElementTextRuns(noteEntry[0], noteEntry[1]);
        const noteText = runs.map((run) => run.text).join('');
        const span = findSpokenSpanInText(noteText, action.find);

        if (!span) continue;

        const bounds =
          action.kind === 'delete'
            ? expandDeleteWithSpace(noteText, span)
            : { end: span.end, start: span.start };
        const start = resolveOffsetToPoint(
          runs,
          bounds.start,
          'start',
          boardRoot
        );
        const end = resolveOffsetToPoint(runs, bounds.end, 'end', boardRoot);

        if (!start || !end) continue;

        tx.plugin(AuthoredPlugin).propose({
          data: { reason: action.reason },
        });
        tx.text.delete({ at: { anchor: start, focus: end } });

        if (action.kind === 'replace') {
          const latestNote = tx.nodes.get(noteShape.key);

          if (latestNote && ElementApi.isElement(latestNote[0])) {
            const nextRuns = collectElementTextRuns(
              latestNote[0],
              latestNote[1]
            );
            const insertAt = resolveOffsetToPoint(
              nextRuns,
              bounds.start,
              'start',
              boardRoot
            );

            if (insertAt) {
              tx.text.insert(action.replacement, { at: insertAt });
            }
          }
        }

        applied = true;
        break;
      }
    }
  });

  return applied;
};

const resolveBlockExcerptRange = (
  editor: Editor,
  blockId: string
): Range | null => {
  const entry = editor.read.nodes.byId(blockId);

  if (!entry || !ElementApi.isElement(entry.node)) return null;

  const runs = collectElementTextRuns(entry.node, entry.path);
  const fullText = runs.map((run) => run.text).join('');

  if (!fullText.trim()) return null;

  const sliceEnd = Math.min(fullText.length, 48);
  const start = resolveOffsetToPoint(runs, 0, 'start');
  const end = resolveOffsetToPoint(runs, sliceEnd, 'end');

  if (!start || !end) return null;

  return { anchor: start, focus: end };
};

/**
 * Apply parsed spoken feedback against the pinned block or board frame as real
 * `AuthoredPlugin` tracked suggestions and link a `CommentsPlugin` thread.
 */
export const applyVoiceFeedbackToEditor = async (
  editor: Editor,
  target: VoiceTarget,
  transcript: string,
  words: readonly VoiceTranscriptWord[],
  meta: Readonly<{
    durationMs: number;
    noteId: string;
    waveform: readonly number[];
  }>
): Promise<ApplyVoiceFeedbackResult> => {
  const actions = parseSpokenFeedback(transcript, target, words);
  const linked: VoiceLinkedSuggestion[] = [];

  for (let actionIndex = 0; actionIndex < actions.length; actionIndex += 1) {
    const action = actions[actionIndex];
    const beforeIds = readChangeIds(editor);
    const applied =
      target.kind === 'block'
        ? applyBlockVoiceAction(editor, target.blockId, action)
        : applyBoardFrameVoiceAction(editor, target, action);

    if (!applied) continue;

    const { changeIds, groupId } = collectNewChanges(editor, beforeIds);

    if (changeIds.length === 0) continue;

    linked.push({
      changeIds,
      groupId,
      id: `${meta.noteId}-s-${actionIndex}`,
      kind: action.kind,
      label: describeActionLabel(action),
      phraseEndWord: action.phraseEndWord,
      phraseStartWord: action.phraseStartWord,
      status: 'pending',
    });
  }

  let threadId: string | null = null;
  const commentsPortal = editor.plugin(CommentsPlugin);

  if (commentsPortal.installed) {
    const firstChangeId = linked[0]?.changeIds[0] ?? null;
    const threadData = {
      durationMs: meta.durationMs,
      kind: 'note',
      targetKind: target.kind,
      targetLabel: target.label,
      voiceNoteId: meta.noteId,
      waveform: [...meta.waveform],
    };

    if (firstChangeId) {
      const created = await commentsPortal.api.createThread({
        body: [
          {
            children: [{ text: `Voice note: "${transcript.trim()}"` }],
            type: 'paragraph',
          },
        ],
        data: threadData,
        excerpt: target.preview,
        history: 'skip',
        target: { id: firstChangeId, type: 'change' },
      });

      if (created.status === 'applied') {
        threadId = created.value;
      }
    } else if (target.kind === 'block') {
      const range = resolveBlockExcerptRange(editor, target.blockId);

      if (range) {
        const created = await commentsPortal.api.createThread({
          body: [
            {
              children: [{ text: `Voice note: "${transcript.trim()}"` }],
              type: 'paragraph',
            },
          ],
          data: threadData,
          excerpt: editor.read.text.string(range),
          history: 'skip',
          target: { range, type: 'range' },
        });

        if (created.status === 'applied') {
          threadId = created.value;
        }
      }
    }
  }

  return { suggestions: linked, threadId };
};

/** Accept or reject the tracked `AuthoredPlugin` changes linked to a voice suggestion. */
export const decideVoiceSuggestion = (
  editor: Editor,
  changeIds: readonly string[],
  action: 'accept' | 'reject'
): boolean => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  const pendingChanges = changeIds.flatMap((id) => {
    const change = authored.read.change(id);

    return change ? [change] : [];
  });

  if (pendingChanges.length === 0) return false;

  const outcome = editor.update.result((tx) =>
    tx.plugin(AuthoredPlugin).decide([{ action, changes: pendingChanges }])
  );

  return (
    outcome.status !== 'refused' &&
    (outcome.value?.status === 'applied' ||
      outcome.value?.status === 'unchanged')
  );
};

/** Check whether any linked `AuthoredPlugin` changes for a voice suggestion are still pending. */
export const hasPendingVoiceChanges = (
  editor: Editor,
  changeIds: readonly string[]
): boolean => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  return changeIds.some((id) => authored.read.change(id) !== null);
};
