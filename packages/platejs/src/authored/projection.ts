export {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
  projectAuthoredNodes,
  projectDocumentAuthored,
} from './projection-document';
export { movedElementIds } from './projection-inline';
export {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  type AuthoredProjectionDiagnostic,
  buildLeafProposedSegments,
  readSuggestionsFromRecords,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from './projection-suggestions';
