export { setEditorViewComposing } from '../view/editor-view';
export { createAuthoredCapability } from './capability/create-capability';
export { AuthoredCollabPlugin } from './collab-bridge';
export {
  AUTHORED_CAPABILITY_ID,
  AUTHORED_COLOR_COUNT,
  type AuthoredApi,
  type AuthoredOptions,
  AuthoredPlaceError,
  type AuthoredProposeOptions,
  type AuthoredRewindResult,
  type AuthoredState,
  isAuthoredRefusal,
  suggestionColorOf,
} from './contracts';
export { AuthoredRewindPlugin } from './decide/rewind-plugin';
export { AuthoredDiffProposePlugin } from './diff-propose/diff-propose-plugin';
export { authored, AuthoredPlugin } from './plugin';
export {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  type AuthoredProjectionDiagnostic,
  projectAuthoredDocument,
  projectAuthoredNodes,
  type SuggestionRecord,
} from './projection';
export { AuthoredProjectionPlugin } from './projection-plugin';
export { AuthoredRemapPlugin } from './remap-plugin';
export * from './types';
