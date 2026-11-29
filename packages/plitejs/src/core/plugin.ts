export {
  reportEditorLifecycleError,
  setEditorLifecycleErrorSink,
} from './lifecycle-error';
export {
  brandPluginDescriptor,
  carryPluginFactoryType,
  compilePlugin,
  compilePluginInput,
  defineEditorSchema,
  definePlugin,
  getCompiledEditorConfiguration,
  getInstalledPlugin,
  getInstalledPluginApi,
  isPlugin,
  PluginPublicationError,
  resolveInstalledPlugin,
} from './plugin-definition';
export { containsCompleteEditorSchema } from './plugin-graph';
export {
  destroyEditor,
  isEditorClosingOrDestroyed,
  markEditorDormant,
  queueAfterPluginAcquisition,
  releaseEditor,
  startEditor,
} from './plugin-lifecycle';
export { definePluginPoint } from './plugin-point';
export {
  createEditorViewPluginApis,
  createPluginUpdatePortal,
  getCandidateEditorApiValue,
  getCandidatePluginApi,
  setPluginPortalFactory,
  withPluginPortalCandidates,
} from './plugin-portals';
export {
  extendEditor,
  prepareInitialPluginPublication,
  preparePluginPublication,
  prepareScopedPluginPublication,
  type PreparedEditorSchemaCompilation,
  type PreparedPluginPublication,
} from './plugin-publication';
