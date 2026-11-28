import type { Value } from '../..';
import { getInternalDocumentChangeRootKeys } from '../../core/change/document-change';
import {
  dispatchCommand,
  evaluateCommand,
  evaluateCommandWithState,
  hasCommandHandler,
  probeCommandNativeEquivalent,
} from '../../core/command-registry';
import { editorCommands } from '../../core/editor-commands';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  hasEditorRuntime,
  setEditorRuntime,
} from '../../core/editor-runtime';
import { definePlugin } from '../../core/plugin';
import {
  getPluginContributions,
  inheritPluginRegistry as inheritPluginRegistryCore,
} from '../../core/plugin-registry';
import { toInternalRoot } from '../../core/public-root';
import {
  applyTransactionSpec,
  continueTransactionSpec,
  createTransactionSpec,
  getCurrentMarks as getEditorCurrentMarks,
  getCurrentSelectionRoot as getEditorSelectionRoot,
  getEditorMaxLength,
  getEditorRuntimeElementEntries,
  getRestorableMarks,
  getEditorRuntimeRootKeys,
  hasEditorRuntimeRoot,
  getEditorStateView,
  getLiveNode as getEditorLiveNode,
  getLiveText as getEditorLiveText,
  hasActiveTransactionDocumentChange,
  hasEditorSurface,
  readEditorViewStateFacts,
  registerEditorSurface,
  runTrustedUpdate,
  continueTransactionSpecOrDiscardPrefix,
  setCurrentMarks as setEditorMarks,
  setEditorComposing,
  setEditorFocused,
  setEditorMaxLength,
  setEditorReadOnly,
  setSpeculativeTransactionSelection,
  setTargetRuntime as setEditorTargetRuntime,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
  viewStateFactsChanged,
  withEditorUpdateRootScope,
  type EditorViewStateFacts,
  type SharedViewStateSubscription,
} from '../../core/public-state';
import { getSelectionDOMRange } from '../../core/selection-protocol';
import { areEditorJsonValuesEqual } from '../../core/value-codec';
import {
  above,
  after,
  before,
  deleteFragment,
  getLastCommit,
  getNodeKey,
  getPathByNodeKey,
  getPluginRegistry,
  getSelection,
  getSnapshot,
  hasPath,
  isBlock,
  isEditor,
  isElementReadOnly,
  isInline,
  isStart,
  isVoid,
  insertText,
  leaf,
  move,
  next,
  point,
  positions,
  projectRange,
  range,
  string,
  type AnyEditor as EditorType,
  void as editorVoid,
} from '../../interfaces/editor';
import { failInvariant } from '../../internal/fail-invariant';
import { projectRangeInSnapshot } from '../../range-projection';
import { getNodeKeyDOMValue } from '../../utils/node-keys';

export type { AnyEditor } from '../../interfaces/editor';
export type { EditorViewStateFacts, SharedViewStateSubscription };

export {
  applyTransactionSpec,
  areEditorJsonValuesEqual,
  dispatchCommand,
  evaluateCommand,
  evaluateCommandWithState,
  editorCommands,
  getEditorCurrentMarks,
  getRestorableMarks,
  getPluginContributions,
  getPluginRegistry,
  getEditorLiveNode,
  getEditorLiveText,
  hasActiveTransactionDocumentChange,
  getEditorRuntimeElementEntries,
  getEditorRuntimeRootKeys,
  hasEditorRuntimeRoot,
  getEditorStateView,
  getInternalDocumentChangeRootKeys,
  getEditorMaxLength,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getNodeKeyDOMValue,
  getEditorSelectionRoot,
  failInvariant,
  hasCommandHandler,
  hasEditorRuntime,
  projectRangeInSnapshot,
  probeCommandNativeEquivalent,
  readEditorViewStateFacts,
  runTrustedUpdate,
  continueTransactionSpec,
  createTransactionSpec,
  continueTransactionSpecOrDiscardPrefix,
  setEditorMarks,
  setEditorComposing,
  setEditorFocused,
  setEditorMaxLength,
  hasEditorSurface,
  registerEditorSurface,
  setEditorReadOnly,
  setEditorRuntime,
  setEditorTargetRuntime,
  setSpeculativeTransactionSelection,
  withEditorUpdateRootScope,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
  toInternalRoot,
  viewStateFactsChanged,
};

export const inheritPluginRegistry = (
  editor: EditorType,
  source: EditorType
) => {
  inheritPluginRegistryCore(editor, source);
};

export {
  above,
  after,
  before,
  deleteFragment,
  definePlugin,
  getLastCommit,
  getPathByNodeKey,
  getNodeKey,
  getSelection,
  getSelectionDOMRange,
  getSnapshot,
  hasPath,
  isBlock,
  isEditor,
  isElementReadOnly,
  isInline,
  isStart,
  isVoid,
  insertText,
  leaf,
  move,
  next,
  point,
  positions,
  projectRange,
  range,
  string,
  editorVoid as void,
};

export type Editor<V extends Value = any> = EditorType<V>;
