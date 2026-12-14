export { reportEditorLifecycleError } from './lifecycle-error';
export {
  brandPluginDescriptor,
  compilePluginInput,
  getInstalledPlugin,
  isPlugin,
  PluginPublicationError,
  resolveInstalledPlugin,
} from './plugin-definition';
export { containsCompleteEditorSchema } from './plugin-graph';
export {
  destroyEditor,
  isEditorClosingOrDestroyed,
  releaseEditor,
  startEditor,
} from './plugin-lifecycle';
export { definePluginPoint } from './plugin-point';
export {
  createEditorViewPluginApis,
  setPluginPortalFactory,
} from './plugin-portals';
export { extendEditor } from './plugin-publication';
