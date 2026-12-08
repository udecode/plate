export { executeDiagnosticBatchOnEditor } from './actions';
export {
  defaultDiagnosticAttributes,
  flattenBlockDiagnosticDecorations,
  type FlattenableDiagnosticSpan,
} from './decorations';
export { resolveDiagnosticTarget } from './resolve';
export { getDiagnosticStoreExtras } from './store';
export {
  SEVERITY_RANK,
  type Diagnostic,
  type DiagnosticActionOutcome,
  type DiagnosticActionRequest,
  type DiagnosticActionWriteGuard,
  type DiagnosticAnalyzer,
  type DiagnosticProducer,
  type DiagnosticStore,
} from './types';
