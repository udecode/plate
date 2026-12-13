export {
  type DemoBlockRef,
  type DemoComment,
  type DemoInlineContext,
  type DemoInlineIntent,
  type DemoInlinePlan,
  planDemoInlineResponse,
} from './generate.internal';
export {
  type DemoCommand,
  type DemoLanguage,
  type DemoTone,
  detectDemoCommand,
  extractDemoPlainText,
  summarizeDemoText,
} from './inline.internal';
export {
  type DemoWorkspaceAnswerInput,
  type DemoWorkspaceAnswerPlan,
  type DemoWorkspaceBlock,
  type DemoWorkspaceEdit,
  type DemoWorkspaceEditsPlan,
  type DemoWorkspaceSlidesInput,
  findDemoSnippet,
  planDemoWorkspaceAnswer,
  planDemoWorkspaceEdits,
  planDemoWorkspaceSlides,
} from './workspace.internal';
