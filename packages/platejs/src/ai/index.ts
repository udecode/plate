/** @platejs-curated-entrypoint */

export {
  type AIDiffResult,
  type AIDiffSegment,
  type ComputeAIDraftDiffOptions,
  computeAIDraftDiff,
} from './lib/aiDraftDiff';
export * from './lib/artifactTurnController';
export {
  type DemoBlockRef,
  type DemoCommand,
  type DemoComment,
  type DemoInlineContext,
  type DemoInlineIntent,
  type DemoInlinePlan,
  type DemoLanguage,
  type DemoTone,
  type DemoWorkspaceAnswerInput,
  type DemoWorkspaceAnswerPlan,
  type DemoWorkspaceBlock,
  type DemoWorkspaceEdit,
  type DemoWorkspaceEditsPlan,
  type DemoWorkspaceSlidesInput,
  detectDemoCommand,
  extractDemoPlainText,
  findDemoSnippet,
  planDemoInlineResponse,
  planDemoWorkspaceAnswer,
  planDemoWorkspaceEdits,
  planDemoWorkspaceSlides,
  summarizeDemoText,
} from './lib/demoResponder';
export * from './lib/editorAgent';
export * from './lib/lockedContext';
export * from './lib/registerEditorTools';
