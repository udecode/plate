import type { Value } from '../..';
import { getInternalDocumentChangeRootKeys } from '../../core/change/document-change';
import { dispatchCommand } from '../../core/command-dispatch';
import {
  evaluateCommandWithState,
  probeCommandNativeEquivalent,
} from '../../core/command-registry';
import {
  getCurrentMarks as getEditorCurrentMarks,
  getCurrentSelectionRoot as getEditorSelectionRoot,
  getRestorableMarks,
  hasActiveTransactionDocumentChange,
  setCurrentMarks as setEditorMarks,
  setSpeculativeTransactionSelection,
  withEditorUpdateRootScope,
} from '../../core/draft-selection';
import { editorCommands } from '../../core/editor-commands';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  hasEditorRuntime,
  setEditorRuntime,
} from '../../core/editor-runtime';
import {
  above,
  after,
  before,
  getLastCommit,
  getNodeKey,
  getPathByNodeKey,
  getSelection,
  getSnapshot,
  hasPath,
  isBlock,
  isInline,
  isVoid,
  leaf,
  next,
  point,
  positions,
  range,
  string,
  void as editorVoid,
} from '../../core/editor-static-api';
import { inheritPluginRegistry as inheritPluginRegistryCore } from '../../core/plugin-registry';
import { toInternalRoot } from '../../core/public-root';
import { getSelectionDOMRange } from '../../core/selection-protocol';
import {
  getLiveNode as getEditorLiveNode,
  getLiveText as getEditorLiveText,
} from '../../core/state-live-queries';
import {
  getEditorRuntimeElementEntries,
  getEditorRuntimeRootKeys,
} from '../../core/state-snapshots';
import { setTargetRuntime as setEditorTargetRuntime } from '../../core/target-runtime';
import {
  applyTransactionSpec,
  continueTransactionSpecOrDiscardPrefix,
} from '../../core/transaction-spec';
import {
  registerEditorSurface,
  setEditorComposing,
  setEditorFocused,
  setEditorReadOnly,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
} from '../../core/view-state';
import { deleteSlice } from '../../editor/delete-slice';
import { insertText } from '../../editor/insert-text';
import { isEditor } from '../../editor/is-editor';
import type { AnyEditor as EditorType } from '../../interfaces/editor';
import { failInvariant } from '../../internal/fail-invariant';
import { projectRangeInSnapshot } from '../../range-projection';
import { move } from '../../transforms-selection/move';
import { getNodeKeyDOMValue } from '../../utils/node-keys';

export type { AnyEditor } from '../../interfaces/editor';

export {
  applyTransactionSpec,
  dispatchCommand,
  evaluateCommandWithState,
  editorCommands,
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
