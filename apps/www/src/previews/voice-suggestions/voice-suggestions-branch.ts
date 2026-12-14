import { ElementApi, NodeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import type { Editor } from 'platejs/react';
import type { DocId } from 'platejs/workspace';
import type {
  WorkspaceBranch,
  WorkspaceBranchMergeResult,
} from 'platejs/workspace/history';

import {
  type VoiceClauseAction,
  type VoiceTranscriptWord,
  buildWordTimings,
  findSpokenSpanInText,
  parseClauseActions,
  splitTranscriptClauses,
} from '@/registry/lib/spoken-feedback';

import {
  type VoiceDocEditor,
  applyBlockVoiceAction,
  describeActionLabel,
  findValueSpan,
} from './voice-suggestions-block-actions';

/** Vault document a spoken instruction can address by file name. */
export type VoiceVaultFile = Readonly<{ id: DocId; name: string }>;

/** Spoken actions routed to one vault document. */
export type VoiceDocPlan = Readonly<{
  actions: readonly VoiceClauseAction[];
  docId: DocId;
}>;

/** Tracked edits staged in one document of a voice branch. */
export type VoiceBranchDoc = Readonly<{
  docId: DocId;
  labels: readonly string[];
}>;

const escapeRegExp = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// Matches "in launch-spec", "on the q4 pricing doc" or a bare "launch-spec.md".
const docMentionPattern = (name: string) => {
  const stem = name
    .replace(/\.md$/i, '')
    .split(/[-_\s]+/)
    .map(escapeRegExp)
    .join(String.raw`[-_\s]?`);

  return new RegExp(
    String.raw`(?:\s*\b(?:in|on|inside|for)\s+(?:the\s+)?)?\b${stem}(?:\.md)?\b(?:\s+(?:doc|file))?`,
    'i'
  );
};

/**
 * Route each spoken clause to the vault document it names. A clause without a
 * file name stays on the last named document, so "...in launch-spec and cut
 * X" keeps both clauses on `launch-spec.md`.
 */
export const planCrossDocVoiceEdits = (
  transcript: string,
  files: readonly VoiceVaultFile[],
  words: readonly VoiceTranscriptWord[] = buildWordTimings(transcript)
): readonly VoiceDocPlan[] => {
  const byDoc = new Map<DocId, VoiceClauseAction[]>();
  let current: DocId | null = null;

  for (const clause of splitTranscriptClauses(words)) {
    let { text } = clause;

    for (const file of files) {
      const pattern = docMentionPattern(file.name);

      if (pattern.test(text)) {
        current = file.id;
        text = text.replace(pattern, '').trim();
        break;
      }
    }

    if (!current) continue;

    const actions = parseClauseActions([{ ...clause, text }], 'block');
    byDoc.set(current, [...(byDoc.get(current) ?? []), ...actions]);
  }

  return [...byDoc]
    .filter(([, actions]) => actions.length > 0)
    .map(([docId, actions]) => ({ actions, docId }));
};

const findActionBlockId = (
  editor: VoiceDocEditor,
  action: VoiceClauseAction
): string | null => {
  for (const node of editor.read.value().children) {
    if (!ElementApi.isElement(node) || typeof node.id !== 'string') continue;

    const text = NodeApi.string(node);
    const found =
      action.kind === 'set-value'
        ? text.toLowerCase().includes(action.subject.toLowerCase()) &&
          findValueSpan(text, action.subject, action.value) !== null
        : 'find' in action && findSpokenSpanInText(text, action.find) !== null;

    if (found) return node.id;
  }

  return null;
};

/**
 * Stage every planned action as tracked proposals inside `branch.doc(id)`.
 * Live documents stay untouched until `mergeVoiceBranch`. Returns only the
 * documents that `branch.diff()` reports as modified.
 */
export const stageVoiceBranch = (
  branch: WorkspaceBranch<Editor>,
  plans: readonly VoiceDocPlan[]
): readonly VoiceBranchDoc[] => {
  const staged = plans.map(({ actions, docId }) => {
    const doc = branch.doc(docId);
    const labels = actions.flatMap((action) => {
      const blockId = findActionBlockId(doc, action);

      return blockId && applyBlockVoiceAction(doc, blockId, action)
        ? [describeActionLabel(action)]
        : [];
    });

    return { docId, labels };
  });
  const { modified } = branch.diff();

  return staged.filter((doc) => modified.has(doc.docId));
};

/**
 * Accept the staged proposals inside each branch doc, then commit the whole
 * cohort into the live workspace with one atomic `branch.merge()`.
 */
export const mergeVoiceBranch = (
  branch: WorkspaceBranch<Editor>,
  docIds: readonly DocId[]
): WorkspaceBranchMergeResult => {
  for (const docId of docIds) {
    const doc = branch.doc(docId);
    const changes = doc
      .plugin(AuthoredPlugin)
      .read.changes({ limit: 200 }).items;

    if (changes.length > 0) {
      doc.update.result((tx) =>
        tx.plugin(AuthoredPlugin).decide([{ action: 'accept', changes }])
      );
    }
  }

  return branch.merge();
};
