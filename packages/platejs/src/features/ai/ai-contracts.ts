export { registerEditorTools } from './registerEditorTools';

export {
  type CitationEditMode,
  type CitationSourceBlock,
  type CitationSourceEntry,
  type CitationSources,
  citationSnippet,
  clipCitationSnippet,
  createCitationSources,
  type FinalizeCitationsOptions,
  type GroundedCitation,
  markdownToPlainText,
  normalizeMatchText,
  type SanitizeEditorEditsOptions,
  stripCitationMarkers,
  textMentionsTitleOrId,
  textReflectsBlocks,
} from './citations';

export {
  type AIDiffResult,
  type AIDiffSegment,
  type AIToolActivity,
  type AIToolActivityStatus,
  type AIToolActivityTurnOutcome,
  type ComputeAIDraftDiffOptions,
  computeAIDraftDiff,
  decideChange,
  extractAIPlainText,
  type FinalizeAIToolActivitiesOptions,
  finalizeAIToolActivities,
  finalizeAIToolActivity,
  type SettledAIToolActivity,
  upsertAIToolActivity,
  type WriteArtifactProposalOptions,
  writeProposal,
} from './contracts/draft-and-proposals';

export {
  type AILockedBlockRef,
  type AISelectedBlocksResult,
  type HasEditableAISelectionRefs,
  hasEditableAISelection,
  LOCKED_BLOCK_PLACEHOLDER_TAG,
  resolveAISelectedBlocks,
  type SerializeAIEditContextOptions,
  type SerializeAISelectionMarkdownOptions,
  type SerializedAIEditContext,
  serializeAIEditContext,
  serializeAISelectionMarkdown,
} from './contracts/selection-context';

export {
  annotatePendingAuthoredBlocks,
  type EditorAgentTarget,
  type EditorInkPassageMark,
  type ReadWorkspaceAiEditorSnapshotOptions,
  readWorkspaceAiEditableBlocks,
  readWorkspaceAiEditorSnapshot,
  readWorkspaceAiRecordRefs,
  type RegisterEditorToolsOptions,
  type WebMCPProducerContext,
  type WorkspaceAiEditorSnapshot,
  type WorkspaceAiSnapshotBlock,
} from './contracts/workspace-projection';
