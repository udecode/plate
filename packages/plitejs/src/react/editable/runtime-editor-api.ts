import type { Value } from '../..';
import { getInternalDocumentChangeRootKeys } from '../../core/change/document-change';
import {
  dispatchCommand,
  evaluateCommandWithState,
  probeCommandNativeEquivalent,
} from '../../core/command-registry';
import { editorCommands } from '../../core/editor-commands';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  hasEditorRuntime,
  setEditorRuntime,
} from '../../core/editor-runtime';
import { inheritPluginRegistry as inheritPluginRegistryCore } from '../../core/plugin-registry';
import { toInternalRoot } from '../../core/public-root';
import {
  applyTransactionSpec,
  continueTransactionSpecOrDiscardPrefix,
  flushSharedEditorFocusedState,
  getCurrentMarks as getEditorCurrentMarks,
  getCurrentSelectionRoot as getEditorSelectionRoot,
  getEditorRuntimeElementEntries,
  getEditorRuntimeRootKeys,
  getLiveNode as getEditorLiveNode,
  getLiveText as getEditorLiveText,
  getRestorableMarks,
  hasActiveTransactionDocumentChange,
  registerEditorSurface,
  setCurrentMarks as setEditorMarks,
  setEditorComposing,
  setEditorFocused,
  setEditorReadOnly,
  setSpeculativeTransactionSelection,
  setTargetRuntime as setEditorTargetRuntime,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
  withEditorUpdateRootScope,
} from '../../core/public-state';
import { getSelectionDOMRange } from '../../core/selection-protocol';
import {
  above,
  after,
  before,
  deleteSlice,
  getLastCommit,
  getNodeKey,
  getPathByNodeKey,
  getSelection,
  getSnapshot,
  hasPath,
  isBlock,
  isEditor,
  isInline,
  isVoid,
  insertText,
  leaf,
  move,
  next,
  point,
  positions,
  range,
  string,
  type AnyEditor as EditorType,
  void as editorVoid,
} from '../../interfaces/editor';
import { failInvariant } from '../../internal/fail-invariant';
import { projectRangeInSnapshot } from '../../range-projection';
import { getNodeKeyDOMValue } from '../../utils/node-keys';

export type { AnyEditor } from '../../interfaces/editor';

export {
  applyTransactionSpec,
  dispatchCommand,
  evaluateCommandWithState,
  editorCommands,
  flushSharedEditorFocusedState,
  getEditorCurrentMarks,
  getRestorableMarks,
  getEditorLiveNode,
  getEditorLiveText,
  hasActiveTransactionDocumentChange,
  getEditorRuntimeElementEntries,
  getEditorRuntimeRootKeys,
  getInternalDocumentChangeRootKeys,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getNodeKeyDOMValue,
  getEditorSelectionRoot,
  failInvariant,
  hasEditorRuntime,
  projectRangeInSnapshot,
  probeCommandNativeEquivalent,
  continueTransactionSpecOrDiscardPrefix,
  setEditorMarks,
  setEditorComposing,
  setEditorFocused,
  registerEditorSurface,
  setEditorReadOnly,
  setEditorRuntime,
  setEditorTargetRuntime,
  setSpeculativeTransactionSelection,
  withEditorUpdateRootScope,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
  toInternalRoot,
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
  deleteSlice,
  getLastCommit,
  getPathByNodeKey,
  getNodeKey,
  getSelection,
  getSelectionDOMRange,
  getSnapshot,
  hasPath,
  isBlock,
  isEditor,
  isInline,
  isVoid,
  insertText,
  leaf,
  move,
  next,
  point,
  positions,
  range,
  string,
  editorVoid as void,
};

export type Editor<V extends Value = any> = EditorType<V>;
