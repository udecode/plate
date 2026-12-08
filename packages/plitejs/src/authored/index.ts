export { AuthoredPlaceError, authored, type AuthoredPlugin } from './authored';
export { authoredRecords } from './facts/records';
export type { AuthoredComparisonImportResult } from './comparison';
export {
  projectAuthoredDocument,
  type AuthoredFormatProjection,
} from './format';
export type {
  AuthoredMark,
  GaveWrite,
  MovedMember,
  SplitGave,
} from './tree/marks';
export { isAuthoredRefusal, type AuthoredRefusal } from './refusal';
export type {
  AuthoredBlockResolutionOption,
  AuthoredChange,
  AuthoredChangeDetails,
  AuthoredChangeGroup,
  AuthoredChangeMember,
  AuthoredChangesDelta,
  AuthoredChangeKind,
  AuthoredChangePart,
  AuthoredConflict,
  AuthoredConflictKind,
  AuthoredConflictPolicy,
  AuthoredDecision,
  AuthoredDocumentProjection,
  AuthoredDroppedChange,
  AuthoredGroupDetails,
  AuthoredGroupPart,
  AuthoredGroupQuery,
  AuthoredOptions,
  AuthoredOutcome,
  AuthoredPage,
  AuthoredProjectionDiagnostic,
  AuthoredProjectionRefusal,
  AuthoredQuery,
  AuthoredResult,
  AuthoredReview,
  AuthoredRewindTarget,
  AuthoredView,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from './types';
