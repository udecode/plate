import type {
  EditorDocumentValue,
  EditorUpdatePolicy,
  EditorUpdateTag,
  EditorUpdateTagInput,
} from '../interfaces/editor';
import type { DocumentChange } from './change/document-change';
import type { ViewPresentation } from './view-presentation';

/** @internal */
export type AdmittedRepair = Readonly<{
  base: EditorDocumentValue;
  repair: DocumentChange;
}>;

const HISTORY_TAGS = [
  'history-isolate',
  'history-push',
  'history-merge',
  'history-skip',
] as const satisfies readonly EditorUpdateTag[];

/**
 * Internal tag for local `history: 'skip'` draft completions whose mutations
 * stay inside nodes an undo step deletes, so undoing the draft removes its
 * completed content whole instead of salvaging it into a sibling block.
 */
export const HISTORY_ABSORB_DELETED_TAG = 'history-absorb-deleted';

/**
 * Tag for `history-skip` commits written by an external or cross-document
 * writer (workspace branch merges, workspace undo replays, transclusion
 * replicas, and peer-tab synced-root updates) so per-editor causal history
 * maps them with `otherWriter: true` without enabling collaboration-only hooks.
 */
export const HISTORY_FOREIGN_WRITER_TAG = 'history-foreign-writer';

const FOREIGN_HISTORY_WRITER_ORIGINS = new Set<string>([
  'workspace-branch',
  'workspace-redo',
  'workspace-revert',
  'workspace-transclusion',
  'workspace-undo',
]);

export const isForeignHistoryWriterCommit = (
  commit: Readonly<{ origin?: string; tags: readonly string[] }>
): boolean =>
  commit.tags.includes('collaboration') ||
  commit.tags.includes(HISTORY_FOREIGN_WRITER_TAG) ||
  (commit.origin !== undefined &&
    FOREIGN_HISTORY_WRITER_ORIGINS.has(commit.origin));

const HISTORY_TAG_SET = new Set<EditorUpdateTag>(HISTORY_TAGS);

const AUTO_HISTORY_BREAK_UPDATES = new WeakSet<object>();
const ISOLATED_HISTORY_UPDATES = new WeakSet<object>();

export const markUpdateBreaksAutomaticHistory = (
  updateId: object | null
): void => {
  if (updateId) AUTO_HISTORY_BREAK_UPDATES.add(updateId);
};

export const updateBreaksAutomaticHistory = (
  updateId: object | null
): boolean => updateId !== null && AUTO_HISTORY_BREAK_UPDATES.has(updateId);

export const markUpdateIsolatesHistory = (updateId: object | null): void => {
  if (updateId) ISOLATED_HISTORY_UPDATES.add(updateId);
};

export const updateIsolatesHistory = (updateId: object | null): boolean =>
  updateId !== null && ISOLATED_HISTORY_UPDATES.has(updateId);

const historyPolicyTags = {
  isolate: 'history-isolate',
  merge: 'history-merge',
  'new-batch': 'history-push',
  skip: 'history-skip',
} as const satisfies Record<
  NonNullable<EditorUpdatePolicy['history']>,
  EditorUpdateTag
>;

export type CompiledEditorUpdatePolicy = Readonly<{
  author?: string;
  origin?: string;
  tags: readonly EditorUpdateTag[];
}>;

export type SpeculativeUpdate = { committed: boolean; refusal?: unknown };

export type UpdateOutcome = {
  committed: boolean;
  refusal?: unknown;
  refused?: boolean;
};

export type InternalEditorUpdateOptions = {
  author?: string;
  ignoreGuardRefusals?: boolean;
  onAdmission?: (admission: AdmittedRepair | null) => void;
  onRefusal?: (refusal: unknown) => void;
  origin?: string;
  outcome?: UpdateOutcome;
  placement?: ViewPresentation;
  skipCorrections?: boolean;
  speculative?: SpeculativeUpdate;
  tags?: readonly EditorUpdateTag[];
};

const normalizeUpdateTags = (tags?: EditorUpdateTagInput): EditorUpdateTag[] =>
  tags ? (typeof tags === 'string' ? [tags] : [...tags]) : [];

export const applyEditorUpdateTag = (
  tags: Set<EditorUpdateTag>,
  tag: EditorUpdateTag
) => {
  if (HISTORY_TAG_SET.has(tag)) {
    for (const historyTag of HISTORY_TAGS) {
      tags.delete(historyTag);
    }
  }

  tags.add(tag);
};

export const applyEditorUpdateTags = (
  target: Set<EditorUpdateTag>,
  tags: readonly EditorUpdateTag[]
) => {
  for (const tag of tags) {
    applyEditorUpdateTag(target, tag);
  }
};

export const reduceEditorUpdateTags = (
  tags: readonly EditorUpdateTag[]
): readonly EditorUpdateTag[] => {
  const reduced = new Set<EditorUpdateTag>();
  applyEditorUpdateTags(reduced, tags);

  return Object.freeze([...reduced]);
};

export const compileEditorUpdatePolicy = (
  policy: EditorUpdatePolicy = {}
): CompiledEditorUpdatePolicy => {
  const tags = normalizeUpdateTags(policy.tags);

  if (policy.history) {
    const historyTag = historyPolicyTags[policy.history];

    if (!historyTag) {
      throw new Error(`Unknown editor update history mode: ${policy.history}`);
    }

    tags.push(historyTag);
  }

  return Object.freeze({
    ...(policy.author !== undefined ? { author: policy.author } : {}),
    ...(policy.origin !== undefined ? { origin: policy.origin } : {}),
    tags: reduceEditorUpdateTags(tags),
  });
};

export const EMPTY_EDITOR_UPDATE_POLICY = compileEditorUpdatePolicy();

export const REMOTE_UPDATE = Object.freeze({
  tags: Object.freeze([
    'collaboration',
    'history-skip',
    'skip-dom-selection',
    'skip-selection-focus',
    'skip-scroll-into-view',
  ]),
} satisfies EditorUpdatePolicy);

export const REMOTE_SNAPSHOT_UPDATE = Object.freeze({
  tags: Object.freeze([
    'collaboration',
    'collaboration-snapshot',
    'history-skip',
    'skip-dom-selection',
    'skip-selection-focus',
    'skip-scroll-into-view',
  ]),
} satisfies EditorUpdatePolicy);
