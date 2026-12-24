export { PlateHistoryPlugin as HistoryPlugin } from '../../history/plate-linear';
export {
  createEditor,
  type EditorWithPlugins,
  getEditorReadOnlyState,
  getEditorRuntimeOwner,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from './editor';
export * from './plugins';
