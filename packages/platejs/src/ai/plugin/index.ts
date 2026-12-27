export {
  AI_BLOCK_TYPE,
  type AiBlockConfig,
  type AiBlockElement,
  BaseAiBlockPlugin,
  flattenNestedAiBlocks,
  insertAiBlock,
  mintAiBlockId,
  sanitizeAiBlockProps,
  setAiBlockConfig,
} from './BaseAiBlockPlugin';

export * from './aiBlockRuntime';
export * from './BaseLiveBlockPlugin';

export {
  type CitationEditMode,
  type CitationSourceBlock,
  type CitationSourceEntry,
  type CitationSources,
  citationSnippet,
  createCitationSources,
  type FinalizeCitationsOptions,
  type GroundedCitation,
  markdownToPlainText,
  normalizeMatchText,
  type SanitizeEditorEditsOptions,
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
  type HasEditableAISelectionRefs,
  hasEditableAISelection,
  LOCKED_BLOCK_PLACEHOLDER_TAG,
  readAISelectionExcerpt,
  resolveAIVisibleView,
  type SerializeAIEditContextOptions,
  type SerializeAISelectionMarkdownOptions,
  type SerializedAIEditContext,
  serializeAIEditContext,
  serializeAISelectionMarkdown,
  serializeAIVisibleMarkdown,
} from './contracts/selection-context';

export * from './editorAgent';
export * from './registerEditorTools';
