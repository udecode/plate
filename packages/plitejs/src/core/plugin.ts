export {
  reportEditorLifecycleError,
  setEditorLifecycleErrorSink,
} from './lifecycle-error';
export {
  brandPluginDescriptor,
  compilePluginInput,
  defineEditorSchema,
  definePlugin,
  getInstalledPlugin,
  isPlugin,
  PluginPublicationError,
  registerAuthoredPlugin,
  resolveInstalledPlugin,
} from './plugin-definition';
export { containsCompleteEditorSchema } from './plugin-graph';
export {
  destroyEditor,
  isEditorClosingOrDestroyed,
  markEditorBranch,
  markEditorDormant,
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
