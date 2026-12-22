export { PlateHistoryPlugin as HistoryPlugin } from '../../history/plate-linear';
export {
  createEditor,
  type EditorWithPlugins,
  getEditorReadOnlyState,
  getEditorRuntimeOwner,
  getEditorViewingState,
  normalizePluginSpecInput,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from './editor';
export * from './plugins';
