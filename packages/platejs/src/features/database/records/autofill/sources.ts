import type { DataSourceCellValue } from './cells';

/** Structured payload carrying `padLength`, `prefix`, `separator`, `startAt` for the edge-safe engine. */
export type AutoIdColumnConfig = Readonly<{
  padLength?: number;
  prefix: string;
  separator?: string;
  startAt?: number;
}>;

/** Structured payload carrying `nextNumber` for the edge-safe engine. */
export type AutoIdSequenceState = Readonly<{
  nextNumber: number;
}>;

/** Structured payload carrying `id`, `nextState`, `number` for the edge-safe engine. */
export type AutoIdAllocationResult = Readonly<{
  id: string;
  nextState: AutoIdSequenceState;
  number: number;
}>;

/** Allowed autofill mode values ('classify' | 'custom' | 'extract' | 'summarize' | 'translate') in the edge-safe engine. */
export type AutofillMode =
  | 'classify'
  | 'custom'
  | 'extract'
  | 'summarize'
  | 'translate';

/** Allowed autofill output type values ('boolean' | 'number' | 'select' | 'tags' | 'text') in the edge-safe engine. */
export type AutofillOutputType =
  | 'boolean'
  | 'number'
  | 'select'
  | 'tags'
  | 'text';

/** Structured payload carrying `autoUpdate`, `id`, `maxOutputChars`, `maxOutputTokens`, `mode`, and more for the edge-safe engine. */
export type AutofillColumnSpec = Readonly<{
  autoUpdate?: boolean;
  id: string;
  maxOutputChars?: number;
  maxOutputTokens?: number;
  mode: AutofillMode;
  model?: string;
  name: string;
  options?: readonly string[];
  outputType: AutofillOutputType;
  prompt?: string;
  sourceFields: readonly string[];
  targetLanguage?: string;
}>;

/** Structured payload carrying `configRevision`, `error`, `inputHash`, `model`, `updatedAt` for the edge-safe engine. */
export type AutofillCellMeta = Readonly<{
  configRevision?: string;
  error?: string;
  inputHash: string;
  model?: string;
  updatedAt?: string;
}>;

/** Allowed autofill row state values ('empty' | 'error' | 'fresh' | 'stale') in the edge-safe engine. */
export type AutofillRowState = 'empty' | 'error' | 'fresh' | 'stale';

/** Allowed data source column kind values ('ai-autofill' | 'auto-id' | 'boolean' | 'date' | 'formula' (11 variants)) in the edge-safe engine. */
export type DataSourceColumnKind =
  | 'ai-autofill'
  | 'auto-id'
  | 'boolean'
  | 'date'
  | 'formula'
  | 'number'
  | 'place'
  | 'select'
  | 'tags'
  | 'text'
  | 'url';

/** Structured payload carrying `autoId`, `autofill`, `formula`, `id`, `kind`, and more for the edge-safe engine. */
export type DataSourceColumnDef = Readonly<{
  autoId?: AutoIdColumnConfig;
  autofill?: AutofillColumnSpec;
  formula?: string;
  id: string;
  kind: DataSourceColumnKind;
  name: string;
  options?: readonly string[];
}>;

/** Structured payload carrying `autofillMeta`, `cells`, `cloudSafe`, `id`, `locked`, and more for the edge-safe engine. */
export type DataSourceRow = Readonly<{
  autofillMeta?: Readonly<Record<string, AutofillCellMeta>>;
  cells: Readonly<Record<string, DataSourceCellValue>>;
  cloudSafe?: boolean;
  id: string;
  locked?: boolean;
  private?: boolean;
}>;

/** Structured payload carrying `cloudSafe`, `columns`, `id`, `name`, `private`, and more for the edge-safe engine. */
export type DataSourceDefinition = Readonly<{
  cloudSafe?: boolean;
  columns: readonly DataSourceColumnDef[];
  id: string;
  name: string;
  private?: boolean;
  rows: readonly DataSourceRow[];
  sequenceStates?: Readonly<Record<string, AutoIdSequenceState>>;
}>;
