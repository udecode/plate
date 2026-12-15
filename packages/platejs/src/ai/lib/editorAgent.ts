import type { Editor } from '../../core';
import { createEditorAgentRuntime } from './editorAgentRuntime.internal';
import {
  createSyncServerAgentInternal,
  type SyncServerAgentHost,
  type SyncServerAgentOptions,
} from './editorAgentSync.internal';
import type {
  EditorAgent,
  EditorAgentOptions,
  EditorBlockToolSchema,
  EditorToolDefinition,
  GetEditorToolsOptions,
  LocalEditorAgent,
  ParseEditorEditsResult,
} from './editorAgentTypes.internal';
import {
  buildEditorToolDefinitions,
  parseEditorEditsInternal,
} from './editorToolSchema.internal';

export type { AIVisibilityLens } from './aiPolicy.internal';
export type {
  AIContextRecord,
  AIContextRecordExtractContext,
  AIContextRecordProvider,
  AIContextRecordRef,
  ResolveAIContextRecordsOptions,
} from './aiRecords.internal';
export { resolveAIContextRecords } from './aiRecords.internal';
export type {
  SyncServerAgentGrant,
  SyncServerAgentHost,
  SyncServerAgentOptions,
  SyncServerAgentPresenceInput,
  SyncServerAgentPresenceOptions,
  SyncServerAgentPresencePoint,
  SyncServerAgentPresenceSelection,
  SyncServerAgentReceipt,
  SyncServerAgentRunResult,
  SyncServerAgentTurnOptions,
} from './editorAgentSync.internal';
export type {
  EditorAgent,
  EditorAgentAccess,
  EditorAgentExecuteOptions,
  EditorAgentOptions,
  EditorAgentPresence,
  EditorAgentPresenceState,
  EditorAgentTraceEvent,
  EditorBlockToolAdapter,
  EditorBlockToolReadContext,
  EditorBlockToolSchema,
  EditorBlockToolWriteContext,
  EditorCommentAction,
  EditorCommentEntry,
  EditorCommentsListResult,
  EditorCommentThreadItem,
  EditorCommitBranchOptions,
  EditorEditBlockInput,
  EditorEditDelivery,
  EditorEditItem,
  EditorEditMode,
  EditorFindResult,
  EditorIdempotencyEntry,
  EditorIdempotencyStore,
  EditorInkPassage,
  EditorInkPassageImage,
  EditorReadBlock,
  EditorReadInkResult,
  EditorReadResult,
  EditorReadSelection,
  EditorSuggestionsListResult,
  EditorToolAnnotation,
  EditorToolCall,
  EditorToolDefinition,
  EditorToolErrorCode,
  EditorToolErrorResult,
  EditorToolResult,
  EditorWriteReceipt,
  GetEditorToolsOptions,
  LocalEditorAgent,
  ParseEditorEditsResult,
} from './editorAgentTypes.internal';

/**
 * Build the framework-agnostic JSON Schema catalog of document tools for an
 * editor agent or browser tool host.
 */
export const getEditorTools = (
  options: GetEditorToolsOptions = {}
): readonly EditorToolDefinition[] => buildEditorToolDefinitions(options);

/**
 * Parse and validate untrusted JSON or model output into canonical, frozen
 * `EditorEditItem[]` matching the `editor_edit` tool contract.
 */
export const parseEditorEdits = (
  input: unknown,
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>
): ParseEditorEditsResult => parseEditorEditsInternal(input, blocks);

/**
 * Create a serialized, visibility-confined headless document agent for one
 * Plate editor instance.
 */
export const createEditorAgent = (
  editor: Editor,
  options: EditorAgentOptions
): LocalEditorAgent => createEditorAgentRuntime(editor, options).agent;

/**
 * Create a serialized, room-backed server document agent that runs each tool
 * call inside `server.run(room, grant, fn)` with a fixed non-deciding grant
 * and optional ephemeral server presence.
 */
export const createSyncServerAgent = (
  server: SyncServerAgentHost,
  options: SyncServerAgentOptions
): EditorAgent => createSyncServerAgentInternal(server, options);
