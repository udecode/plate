export { sha256HexSync } from '../../internal/edge-crypto';
export {
  type BasesBoardGroup,
  type BasesCalendarConfig,
  type BasesChartConfig,
  type BasesChartType,
  type BasesEvalOptions,
  type BasesEvaluatedRow,
  type BasesFilterNode,
  type BasesGalleryConfig,
  type BasesGroupBy,
  type BasesParseResult,
  type BasesPivotConfig,
  type BasesPropertyMeta,
  type BasesQueryResult,
  type BasesQuerySpec,
  type BasesSortRule,
  type BasesTimelineConfig,
  type BasesViewSpec,
  type BasesViewType,
  type FrontmatterBlockInput,
  type FrontmatterRecordInput,
  type RecordFieldValue,
  type TimelineDependencyType,
  type TimelineZoomScale,
  type WorkspaceRecord,
  type WorkspaceRecordResult,
} from './records/bases-types';
export {
  decimal,
  formatFormulaScalar,
  formatRoundedDecimal,
  formatScaledDecimal,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  normalizeCanonicalScalar,
  parseDecimalToScaled,
  scalarToScaled,
  type DecimalValue,
  type FormulaAstNode,
  type FormulaDependency,
  type FormulaErrorCode,
  type FormulaErrorValue,
  type FormulaEvalContext,
  type FormulaEvalResult,
  type FormulaLimits,
  type FormulaParseResult,
  type FormulaScalar,
  type LedgerSummaryKind,
  type WorkspaceFileMeta,
} from './records/scalars';
export {
  isValidLedgerTableNode,
  slugifyColumnHeader,
  type LedgerCellResult,
  type LedgerColumnSummary,
  type LedgerEvaluateOptions,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
} from './records/grid';
export {
  extractFormulaDependencies,
  formatCellRef,
  normalizeCellRef,
  parseCellRefCoords,
  parseFormula,
} from './records/parser';
export { evaluateFormula, evaluateFormulaAst } from './records/evaluate';
export {
  evaluateLedgerTable,
  exportLedgerCsv,
  exportRecordsRowsCsv,
  sanitizeSpreadsheetCell,
} from './records/ledger';
export {
  extractFilterDependencies,
  extractViewDependencies,
  isValidBasesQuerySpec,
  parseBasesQuerySpec,
  validateFilterDependencies,
} from './records/bases-schema';
export { parseFrontmatterRecord } from './records/frontmatter';
export {
  isValidRelationalWorkspaceInput,
  resolveBacklinkColumnId,
  type RelationalBacklinkMeta,
  type RelationalColumnDef,
  type RelationalColumnRef,
  type RelationalDependencyGraph,
  type RelationalEvaluateOptions,
  type RelationalEvaluatedRow,
  type RelationalEvaluation,
  type RelationalFormulaColumnDef,
  type RelationalLookupColumnDef,
  type RelationalNamedRange,
  type RelationalOrphanLink,
  type RelationalRelationColumnDef,
  type RelationalRollupColumnDef,
  type RelationalRow,
  type RelationalScalarColumnDef,
  type RelationalTableEvaluation,
  type RelationalTableInput,
  type RelationalTableSchema,
  type RelationalWorkspaceInput,
  type RollupAggKind,
} from './records/relations';
export {
  extractDocumentWorkbook,
  isValidWorkbookInput,
  type DocumentWorkbookExtraction,
  type WorkbookEvaluateOptions,
  type WorkbookEvaluation,
  type WorkbookInput,
  type WorkbookNamedRange,
  type WorkbookSheetInput,
} from './records/workbook-schema';
export { extractRelationalDependencies } from './records/dependencies';
export { evaluateRelationalWorkspace } from './records/relational-evaluation';
export { evaluateWorkbook } from './records/workbook';
export {
  addCalendarDays,
  diffCalendarDays,
  formatIsoDate,
  getMonthGridDays,
  getWeekGridDays,
  parseIsoDate,
} from './records/dates';
export {
  projectCalendarView,
  type CalendarDayCell,
  type CalendarProjection,
  type CalendarSpanEvent,
  type CalendarWeekRow,
} from './records/calendar';
export {
  projectChartView,
  renderChartSvg,
  type ChartBucket,
  type ChartProjection,
  type ChartSvgOptions,
} from './records/chart';
export { evaluateBasesQuery } from '../bases';
export {
  projectGalleryView,
  sanitizeGalleryUrl,
  type GalleryCardItem,
  type GalleryProjection,
} from './records/gallery';
export {
  ledgerEvaluationToRecords,
  type LedgerRecordsProjection,
} from './records/projection';
export { type PivotCell } from './records/aggregation';
export { escapeSvgText } from './records/svg';
export {
  projectPivotView,
  type PivotProjection,
  type PivotRow,
} from './records/pivot';
export {
  cascadeTimelineShift,
  projectTimelineView,
  type TimelineCascadeResult,
  type TimelineCascadeShift,
  type TimelineDependency,
  type TimelineDependencyViolation,
  type TimelineItem,
  type TimelineProjection,
} from './records/timeline';
export {
  parseAirtableSource,
  type AirtableBaseExportLike,
  type AirtableFieldSpecLike,
  type AirtableRecordLike,
  type AirtableTableExportLike,
  type ParseAirtableOptions,
} from './tableio/airtable';
export {
  applyTableMerge,
  computeTableMergePlanDigest,
  planTableMerge,
  type ApplyTableMergeOptions,
  type TableMergeApplyResult,
  type TableMergeCellChange,
  type TableMergeDiffPlan,
  type TableMergeDiffSummary,
  type TableMergeDuplicateKeyPolicy,
  type TableMergeEmptyCellPolicy,
  type TableMergeMode,
  type TableMergePlanDigests,
  type TableMergePlanOptions,
  type TableMergeRowAction,
  type TableMergeRowDiff,
} from './tableio/merge';
export {
  DEFAULT_TABLEIO_LIMITS,
  resolveTableIoLimits,
  type ResolvedTableIoLimits,
  type TableIoColumnFormatHint,
  type TableIoColumnMapping,
  type TableIoDetectedFormula,
  type TableIoErrorCode,
  type TableIoFormat,
  type TableIoInferredColumn,
  type TableIoLimits,
  type TableIoParseResult,
  type TableIoParsedTable,
} from './tableio/tables';
export {
  inferTableColumns,
  suggestColumnMappings,
  type InferTableColumnsOptions,
} from './tableio/inference';
export {
  isValidTableIoColumnId,
  makeValidTableIoColumnId,
} from './tableio/columns';
export { parseCsvSource, type ParseCsvOptions } from './tableio/csv';
export { parseXlsxSource, type ParseXlsxOptions } from './tableio/xlsx-import';
export {
  scanSafeXml,
  type SafeXmlHandlers,
  type SafeXmlScanResult,
} from './tableio/archive';
export {
  buildTableIoZipArchive,
  readSafeZipArchive,
  type SafeZipEntry,
  type SafeZipReadResult,
  type ZipArchiveEntryInput,
} from './tableio/archive';
export {
  exportEvaluatedXlsxWorkbook,
  exportStyledXlsxWorkbook,
  type StyledXlsxColumnFormat,
  type StyledXlsxExportOptions,
  type StyledXlsxExportResult,
  type StyledXlsxSheetStats,
} from './tableio/xlsx-export';
export {
  hasDangerousExcelLead,
  isSafeExcelFormula,
  sanitizeExcelCellText,
} from './tableio/excel-formulas';
export {
  type PortalAccessRule,
  type PortalActor,
  type PortalApprovalActionSpec,
  type PortalConditionRoot,
  type PortalConditionValidateOptions,
  type PortalConditionValidation,
  type PortalDefinition,
  type PortalIntakeEvaluation,
  type PortalIntakeFieldSpec,
  type PortalIntakeFieldState,
  type PortalKind,
  type PortalMutationDecision,
  type PortalMutationInput,
  type PortalMutationRefusalCode,
  type PortalPermissionFlag,
  type PortalProjectOptions,
  type PortalProjectedColumn,
  type PortalProjectedRow,
  type PortalProjectionResult,
  type PortalRowOwnerMatchKey,
  type PortalRuleScope,
  type PortalViewAsDiagnostics,
  type PortalViewAsSimulation,
  type PortalWorkspaceValidation,
} from './portal/model';
export { validatePortalConditionAst } from './portal/conditions';
export {
  isPortalRowOwnerBypass,
  matchesPortalRowOwner,
  normalizePortalOwnerIdentity,
} from './portal/permissions';
export {
  isValidPortalDefinition,
  validatePortalForWorkspace,
} from './portal/validation';
export { evaluateIntakeFormState } from './portal/intake';
export { evaluatePortalMutation } from './portal/mutations';
export { projectPortalView, simulatePortalViewAs } from './portal/projection';
export {
  allocateAutoId,
  backfillAutoIds,
  formatAutoId,
  parseAutoIdNumber,
} from './autofill/auto-id';
export {
  type AutoIdAllocationResult,
  type AutoIdColumnConfig,
  type AutoIdSequenceState,
  type AutofillCellMeta,
  type AutofillColumnSpec,
  type AutofillMode,
  type AutofillOutputType,
  type AutofillRowState,
  type DataSourceColumnDef,
  type DataSourceColumnKind,
  type DataSourceDefinition,
  type DataSourceRow,
} from './autofill/sources';
export {
  DEFAULT_AUTOFILL_MAX_TOKENS,
  DEFAULT_AUTOFILL_OUTPUT_CHARS,
  MAX_AUTOFILL_CONCURRENCY,
  MAX_AUTOFILL_OUTPUT_CHARS,
  MAX_AUTOFILL_ROWS_PER_RUN,
  buildAutofillPrompt,
  classifyAutofillRowState,
  coerceAutofillOutput,
  computeAutofillConfigRevision,
  computeAutofillInputHash,
  detectAutofillColumnCycles,
  planAutofillColumn,
  runAutofillColumn,
  sanitizeHttpUrl,
  type AutofillColumnPlan,
  type AutofillFailure,
  type AutofillPatch,
  type AutofillPlanRow,
  type AutofillProvider,
  type AutofillProviderRequest,
  type AutofillProviderResponse,
  type AutofillRunOptions,
  type AutofillRunResult,
  type AutofillUsageSummary,
} from './autofill/autofill';
export {
  evaluateConditionalColor,
  extractConditionalColorDependencies,
  matchesCondition,
  type ConditionalColorOperator,
  type ConditionalColorResult,
  type ConditionalColorRule,
  type ConditionalColorToken,
} from './autofill/colors';
export {
  MAX_DASHBOARD_WIDGETS,
  extractLinkedViewDependencies,
  projectDashboardView,
  projectFeedView,
  resolveLinkedView,
  type DashboardBarBucket,
  type DashboardMetricAgg,
  type DashboardViewConfig,
  type DashboardViewProjection,
  type DashboardWidgetKind,
  type DashboardWidgetProjection,
  type DashboardWidgetSpec,
  type FeedItemProjection,
  type FeedViewConfig,
  type LinkedViewBoardGroup,
  type LinkedViewDependencies,
  type LinkedViewFilterRule,
  type LinkedViewResolution,
  type LinkedViewSortRule,
  type LinkedViewSpec,
  type LinkedViewTabSpec,
  type LinkedViewType,
  type ProjectedLinkedRow,
} from './autofill/views';
export {
  decodeUnionRowKey,
  encodeUnionRowKey,
  formatCellDisplay,
  isBlockedFieldKey,
  isDecimalLikeValue,
  isPlaceValue,
  toNumericValue,
  type DataSourceCellValue,
  type DataSourceScalarValue,
  type DecimalLikeValue,
  type PlaceValue,
} from './autofill/cells';
export {
  MAX_MAP_HEIGHT,
  MAX_MAP_WIDTH,
  parsePlaceValue,
  projectMapView,
  quantizePlaceValue,
  renderMapSvg,
  type MapClusterProjection,
  type MapPinProjection,
  type MapViewConfig,
  type MapViewProjection,
} from './autofill/map';
export {
  createLocalPreviewAutofillProvider,
  createOpenAiCompatibleAutofillProvider,
} from './autofill/providers';
