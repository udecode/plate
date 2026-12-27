export * from './api';
export { setEditorViewComposing } from '../core/scope';
export { createAuthoredCapability } from './capability/create-capability';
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
export { authored, AuthoredPlugin } from './plugin';
export {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  type AuthoredProjectionDiagnostic,
  projectAuthoredDocument,
  projectAuthoredNodes,
  type SuggestionRecord,
} from './projection';
export * from './types';
export { AuthoredCollabPlugin } from './collab';
