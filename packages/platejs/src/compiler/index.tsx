export {
  diffEditorSchemaContracts,
  readEditorSchemaContract,
  type EditorSchemaContract,
  type EditorSchemaContractChange,
  type EditorSchemaContractChangeKind,
  type EditorSchemaContractContentProgram,
  type EditorSchemaContractContentRoot,
  type EditorSchemaContractDiff,
  type EditorSchemaContractElement,
  type EditorSchemaContractRoot,
} from 'plitejs/compiler';

export { compileEditor, type EditorCompilation } from './compileEditor';
export { isNominalPluginDescriptor } from '../internal/utils/mergePlugins';
export type { EditorPropertyTypes } from '../lib/editor/pluginRuntimeTypes';
