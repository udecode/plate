import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  sameValue,
  type Step,
  type TextNode,
} from '../core';
import {
  applyV4StepsToDocument,
  replayV4ChangesOnDocument,
  type V4ChangeJson,
  type V4Place,
  type V4RecordPropDelta,
  type V4Step,
} from './v4-replay';

export {
  applyV4StepsToDocument,
  replayV4ChangesOnDocument,
  type V4ChangeJson,
  type V4Place,
  type V4PropDelta,
  type V4RecordPropDelta,
  type V4Step,
} from './v4-replay';

export interface DocumentSchemaIdentity {
  readonly fingerprint?: string;
  readonly id: string;
  readonly kind?: 'named';
  readonly unknown?: 'preserve' | 'reject';
  readonly version: number;
}

export interface PersistedDocumentEnvelope {
  readonly document: DocumentValue;
  readonly schema?: DocumentSchemaIdentity & { readonly kind: 'named' };
  readonly selection?: unknown;
}

export interface MigrationStep<T = DocumentValue> {
  readonly fromVersion: number;
  readonly migrate: (doc: T) => T;
  readonly name?: string;
  readonly toVersion: number;
}

export interface DocumentMigrationContext {
  readonly document: DocumentValue;
  readonly from: number;
  readonly legacy: Readonly<Record<string, unknown>>;
  readonly target: Readonly<{
    readonly plugins?: readonly unknown[];
    readonly schema?: DocumentSchemaIdentity;
  }>;
  readonly to: number;
}

export interface DocumentMigrationStepResult {
  readonly document: DocumentValue;
  readonly legacy?: Readonly<Record<string, unknown>>;
  readonly mapRanges?: (context: {
    readonly ranges: readonly unknown[];
  }) => readonly unknown[];
  readonly mapSelection?: (context: {
    readonly mappedSelection: unknown;
    readonly selection: unknown;
  }) => unknown;
}

export type DocumentMigrationFn = (
  context: DocumentMigrationContext
) => DocumentMigrationStepResult;

export type NumberedMigrationStepMap = Readonly<
  Record<number, DocumentMigrationFn>
>;

export interface DocumentMigrationPlan<T = DocumentValue> {
  readonly id?: string;
  readonly latestVersion: number;
  readonly plugins?: readonly unknown[];
  readonly schema?: DocumentSchemaIdentity;
  readonly steps: ReadonlyArray<MigrationStep<T>>;
  readonly stepsByTarget: Readonly<Record<number, DocumentMigrationFn>>;
  readonly version: number;
}

export type LegacyMigrationInput<T = DocumentValue> =
  | ReadonlyArray<MigrationStep<T>>
  | Readonly<{
      readonly migrations?: ReadonlyArray<MigrationStep<T>>;
      readonly plugins?: readonly unknown[];
      readonly schema?: DocumentSchemaIdentity;
      readonly steps?:
        | NumberedMigrationStepMap
        | ReadonlyArray<MigrationStep<T>>;
    }>;

function isNumberedStepMap(value: unknown): value is NumberedMigrationStepMap {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Defines and validates a contiguous document migration chain.
 * Supports both explicit MigrationStep[] arrays and Space/Paper numbered step maps
 * (`{ schema?, plugins?, steps: { 54: migrateV54, 55: identity, ... } }`).
 */
export function defineDocumentMigrations<T = DocumentValue>(
  input: LegacyMigrationInput<T>
): DocumentMigrationPlan<T> {
  const schema =
    !Array.isArray(input) && input && typeof input === 'object'
      ? (input as { schema?: DocumentSchemaIdentity }).schema
      : undefined;
  const plugins =
    !Array.isArray(input) && input && typeof input === 'object'
      ? (input as { plugins?: readonly unknown[] }).plugins
      : undefined;

  if (
    !Array.isArray(input) &&
    input &&
    typeof input === 'object' &&
    isNumberedStepMap((input as { steps?: unknown }).steps)
  ) {
    const rawMap = (input as { steps: Record<string, unknown> }).steps;
    const entries: Array<readonly [number, DocumentMigrationFn]> = [];
    for (const [rawKey, fn] of Object.entries(rawMap)) {
      const targetVer = Number(rawKey);
      if (
        !Number.isSafeInteger(targetVer) ||
        targetVer < 1 ||
        String(targetVer) !== rawKey
      ) {
        throw new Error(
          `Invalid migration step version key "${rawKey}": expected positive integer`
        );
      }
      if (typeof fn !== 'function') {
        throw new Error(
          `Invalid migration step for version ${targetVer}: expected function`
        );
      }
      entries.push([targetVer, fn as DocumentMigrationFn] as const);
    }
    entries.sort(([a], [b]) => a - b);

    for (let i = 0; i < entries.length - 1; i += 1) {
      if (entries[i][0] + 1 !== entries[i + 1][0]) {
        throw new Error(
          `Migration version gap between ${entries[i][0]} and ${entries[i + 1][0]}`
        );
      }
    }

    const stepsByTarget: Record<number, DocumentMigrationFn> = {};
    const steps: Array<MigrationStep<T>> = [];
    let maxTarget = 0;
    for (const [toVersion, fn] of entries) {
      const fromVersion = toVersion - 1;
      stepsByTarget[toVersion] = fn;
      if (toVersion > maxTarget) maxTarget = toVersion;
      steps.push({
        fromVersion,
        migrate: (doc: T) => {
          const docValue = unwrapPersistedDoc(doc);
          const res = fn({
            document: docValue,
            from: fromVersion,
            legacy: {},
            target: { ...(plugins ? { plugins } : {}), schema },
            to: toVersion,
          });
          return res.document as unknown as T;
        },
        toVersion,
      });
    }

    if (
      schema?.version !== undefined &&
      entries.length > 0 &&
      maxTarget !== schema.version
    ) {
      throw new Error(
        `Migration highest step version ${maxTarget} does not match schema version ${schema.version}`
      );
    }

    const latestVersion = schema?.version ?? maxTarget;
    return {
      ...(schema?.id ? { id: schema.id } : {}),
      latestVersion,
      ...(plugins ? { plugins } : {}),
      ...(schema ? { schema } : {}),
      steps,
      stepsByTarget,
      version: latestVersion,
    };
  }

  const rawSteps = Array.isArray(input)
    ? input
    : ((
        input as {
          migrations?: ReadonlyArray<MigrationStep<T>>;
          steps?: ReadonlyArray<MigrationStep<T>>;
        }
      ).steps ??
      (input as { migrations?: ReadonlyArray<MigrationStep<T>> }).migrations ??
      []);

  const sorted = rawSteps.slice().sort((a, b) => a.fromVersion - b.fromVersion);
  const byFrom = new Map<number, MigrationStep<T>>();
  const stepsByTarget: Record<number, DocumentMigrationFn> = {};
  let latestVersion = schema?.version ?? 0;

  for (const step of sorted) {
    if (
      !Number.isSafeInteger(step.fromVersion) ||
      !Number.isSafeInteger(step.toVersion) ||
      step.toVersion <= step.fromVersion
    ) {
      throw new Error(
        `Invalid migration step ${step.fromVersion} -> ${step.toVersion}: toVersion must strictly exceed fromVersion`
      );
    }
    if (byFrom.has(step.fromVersion)) {
      throw new Error(
        `Duplicate migration step for version ${step.fromVersion}`
      );
    }
    byFrom.set(step.fromVersion, step);
    if (step.toVersion > latestVersion) latestVersion = step.toVersion;
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (sorted[i].toVersion !== sorted[i + 1].fromVersion) {
      throw new Error(
        `Migration version gap between ${sorted[i].toVersion} and ${sorted[i + 1].fromVersion}`
      );
    }
  }

  return {
    ...(schema?.id ? { id: schema.id } : {}),
    latestVersion,
    ...(plugins ? { plugins } : {}),
    ...(schema ? { schema } : {}),
    steps: sorted,
    stepsByTarget,
    version: latestVersion,
  };
}

export interface MigrateDocumentOptions<T = DocumentValue> {
  readonly anchors?: Readonly<Record<string, unknown>>;
  readonly migrations: DocumentMigrationPlan<T>;
  readonly ranges?: Readonly<Record<string, unknown>>;
  readonly source?: number | 'current';
}

export interface MigrateDocumentResult<T = DocumentValue> {
  readonly applied: readonly number[];
  readonly doc: T;
  readonly migrated: boolean;
  readonly output: PersistedDocumentEnvelope;
  readonly source: number;
  readonly version: number;
}

const KNOWN_DOC_FIELDS = new Set(['children', 'meta', 'records', 'roots']);

function extractLegacyFields(
  obj: Record<string, unknown>
): Record<string, unknown> {
  const legacy: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (
      !isSafeObjectKey(key) ||
      KNOWN_DOC_FIELDS.has(key) ||
      key === 'document' ||
      key === 'schema' ||
      key === 'schemaVersion' ||
      key === 'selection' ||
      key === 'version'
    ) {
      continue;
    }
    legacy[key] = cloneValue(obj[key]);
  }
  return legacy;
}

function buildNamedSchema(
  schema: DocumentSchemaIdentity | undefined,
  version: number
): (DocumentSchemaIdentity & { readonly kind: 'named' }) | undefined {
  if (!schema) return undefined;
  return {
    ...schema,
    kind: 'named',
    version,
  };
}

/**
 * Runs a document migration plan over a stored document or envelope.
 * Supports both Space/Paper options signature (`migrateDocument(stored, { migrations, source })`)
 * returning `.output` (with `schema.kind: 'named'`) and the positional 3-argument signature.
 */
export function migrateDocument<T = DocumentValue>(
  doc: unknown,
  options: MigrateDocumentOptions<T>
): MigrateDocumentResult<T>;
export function migrateDocument<T = DocumentValue>(
  doc: T,
  currentVersion: number,
  plan: DocumentMigrationPlan<T>
): MigrateDocumentResult<T>;
export function migrateDocument<T = DocumentValue>(
  input: unknown,
  versionOrOptions: number | MigrateDocumentOptions<T>,
  maybePlan?: DocumentMigrationPlan<T>
): MigrateDocumentResult<T> {
  if (typeof versionOrOptions === 'number') {
    const plan = maybePlan;
    if (!plan) {
      throw new Error('migrateDocument requires a migration plan');
    }
    let cur = cloneValue(input as T);
    let version = versionOrOptions;
    let migrated = false;
    const applied: number[] = [];
    const visited = new Set<number>([version]);

    while (true) {
      const step = plan.steps.find((s) => s.fromVersion === version);
      if (!step) break;
      if (visited.has(step.toVersion)) {
        throw new Error(
          `Migration cycle detected at version ${step.toVersion}`
        );
      }
      cur = step.migrate(cur);
      version = step.toVersion;
      visited.add(version);
      applied.push(version);
      migrated = true;
    }

    const docVal = unwrapPersistedDoc(cur);
    const outSchema = buildNamedSchema(plan.schema, version);
    return {
      applied,
      doc: cur,
      migrated,
      output: {
        document: docVal,
        ...(outSchema ? { schema: outSchema } : {}),
      },
      source: versionOrOptions,
      version,
    };
  }

  const options = versionOrOptions;
  const plan = options.migrations;
  const targetVersion = plan.schema?.version ?? plan.latestVersion;
  const inputRec =
    input !== null && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;

  const inputSchema =
    inputRec?.schema &&
    typeof inputRec.schema === 'object' &&
    !Array.isArray(inputRec.schema)
      ? (inputRec.schema as Record<string, unknown>)
      : null;

  if (
    inputSchema &&
    typeof inputSchema.id === 'string' &&
    plan.schema?.id &&
    inputSchema.id !== plan.schema.id
  ) {
    throw new Error(
      `Document schema id mismatch: expected "${plan.schema.id}", got "${inputSchema.id}"`
    );
  }

  let source: number | undefined;
  if (inputSchema && typeof inputSchema.version === 'number') {
    source = inputSchema.version;
  } else if (inputRec && typeof inputRec.schemaVersion === 'number') {
    source = inputRec.schemaVersion;
  } else if (inputRec && typeof inputRec.version === 'number') {
    source = inputRec.version;
  } else if (options.source === 'current') {
    source = targetVersion;
  } else if (typeof options.source === 'number') {
    ({ source } = options);
  }

  if (source === undefined || !Number.isSafeInteger(source) || source < 0) {
    throw new Error(
      'Raw document input requires explicit source version or schemaVersion'
    );
  }
  if (source > targetVersion) {
    throw new Error(
      `Document schema version ${source} is newer than current version ${targetVersion}`
    );
  }

  let curDoc = unwrapPersistedDoc(input);
  let legacy: Record<string, unknown> = inputRec
    ? extractLegacyFields(inputRec)
    : {};
  const hasSelection =
    inputRec !== null && Object.hasOwn(inputRec, 'selection');
  let selection = hasSelection ? cloneValue(inputRec.selection) : undefined;

  let version = source;
  const applied: number[] = [];
  const visited = new Set<number>([version]);

  while (version < targetVersion) {
    const nextTarget = version + 1;
    const mapFn = plan.stepsByTarget[nextTarget];
    if (typeof mapFn === 'function') {
      if (visited.has(nextTarget)) {
        throw new Error(`Migration cycle detected at version ${nextTarget}`);
      }
      const res = mapFn({
        document: curDoc,
        from: version,
        legacy,
        target: {
          ...(plan.plugins ? { plugins: plan.plugins } : {}),
          schema: plan.schema,
        },
        to: nextTarget,
      });
      if (!res || typeof res !== 'object' || !res.document) {
        throw new Error(
          `Document migration step ${nextTarget} must return { document }`
        );
      }
      curDoc = unwrapPersistedDoc(res.document);
      if (res.legacy !== undefined) {
        legacy = cloneValue(res.legacy);
      }
      if (hasSelection && typeof res.mapSelection === 'function') {
        selection = res.mapSelection({
          mappedSelection: selection,
          selection,
        });
      }
      version = nextTarget;
      visited.add(version);
      applied.push(version);
      continue;
    }

    const stepObj = plan.steps.find((s) => s.fromVersion === version);
    if (!stepObj) {
      throw new Error(
        `Missing document migration step ${nextTarget} for ${plan.id ?? 'document'}@${source}->${targetVersion}`
      );
    }
    if (visited.has(stepObj.toVersion)) {
      throw new Error(
        `Migration cycle detected at version ${stepObj.toVersion}`
      );
    }
    curDoc = unwrapPersistedDoc(stepObj.migrate(curDoc as unknown as T));
    version = stepObj.toVersion;
    visited.add(version);
    applied.push(version);
  }

  const outSchema = buildNamedSchema(plan.schema, version);
  const output: PersistedDocumentEnvelope = {
    document: curDoc,
    ...(outSchema ? { schema: outSchema } : {}),
    ...(hasSelection ? { selection } : {}),
  };

  return {
    applied,
    doc: curDoc as unknown as T,
    migrated: applied.length > 0,
    output,
    source,
    version,
  };
}

const V54_TYPE_MAP: Readonly<Record<string, string>> = {
  a: 'link',
  code_block: 'code-block',
  code_line: 'codeLine',
  column_group: 'columnGroup',
  hr: 'horizontalRule',
  img: 'image',
  inline_equation: 'inlineEquation',
  media_embed: 'mediaEmbed',
  ol: 'numbered-list',
  p: 'paragraph',
  td: 'tableCell',
  th: 'tableCell',
  tr: 'tableRow',
  ul: 'bulleted-list',
};

const V53_HEADING_RE = /^h([1-6])$/;
const V53_RETIRED_MARKS = new Set(['ai', 'rawHtml']);

function targetPrefersCamelCodeBlock(plugins?: readonly unknown[]): boolean {
  if (!plugins) return false;
  for (const plugin of plugins) {
    if (!plugin || typeof plugin !== 'object') continue;
    const p = plugin as Record<string, unknown>;
    if (
      p.key === 'codeBlock' ||
      (p.node &&
        typeof p.node === 'object' &&
        (p.node as Record<string, unknown>).type === 'codeBlock')
    ) {
      return true;
    }
  }
  return false;
}

function migrateV54Nodes(
  nodes: readonly Descendant[],
  camelCodeBlock = false
): Descendant[] {
  if (!Array.isArray(nodes)) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  return nodes.map((node) => {
    if (isTextNode(node)) {
      const cloned: Record<string, unknown> = { ...cloneValue(node) };
      for (const mark of V53_RETIRED_MARKS) {
        delete cloned[mark];
      }
      return { ...cloned, text: node.text };
    }
    const rawType = node.type;
    const cloned: Record<string, unknown> = { ...cloneValue(node) };
    let mappedType = rawType;
    const headingMatch = V53_HEADING_RE.exec(rawType);
    if (headingMatch) {
      mappedType = 'heading';
      if (cloned.level === undefined) {
        cloned.level = Number(headingMatch[1]);
      }
    } else if (rawType === 'code_block' && camelCodeBlock) {
      mappedType = 'codeBlock';
    } else if (Object.hasOwn(V54_TYPE_MAP, rawType)) {
      mappedType = V54_TYPE_MAP[rawType];
      if (rawType === 'th' && cloned.header === undefined) {
        cloned.header = true;
      }
    }
    if (mappedType === 'mention') {
      if (
        Object.hasOwn(cloned, 'value') &&
        !Object.hasOwn(cloned, 'label') &&
        typeof cloned.value === 'string'
      ) {
        cloned.label = cloned.value;
        delete cloned.value;
      }
      if (
        Object.hasOwn(cloned, 'key') &&
        !Object.hasOwn(cloned, 'ref') &&
        typeof cloned.key === 'string'
      ) {
        cloned.ref = cloned.key;
        delete cloned.key;
      }
    }
    const nextChildren = isElementNode(node)
      ? migrateV54Nodes(node.children, camelCodeBlock)
      : [{ text: '' }];
    return {
      ...cloned,
      children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
      type: mappedType,
    };
  });
}

function unwrapPersistedDoc(legacyDoc: unknown): DocumentValue {
  if (Array.isArray(legacyDoc)) {
    return { children: cloneValue(legacyDoc as Descendant[]) };
  }
  if (legacyDoc && typeof legacyDoc === 'object') {
    const rec = legacyDoc as Record<string, unknown>;
    if (rec.document && typeof rec.document === 'object') {
      return unwrapPersistedDoc(rec.document);
    }
    const children = Array.isArray(rec.children)
      ? cloneValue(rec.children as Descendant[])
      : Array.isArray(rec.content)
        ? cloneValue(rec.content as Descendant[])
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    return {
      children,
      ...(rec.meta && typeof rec.meta === 'object'
        ? { meta: cloneValue(rec.meta as Readonly<Record<string, unknown>>) }
        : {}),
      ...(rec.records && typeof rec.records === 'object'
        ? {
            records: cloneValue(
              rec.records as Readonly<
                Record<string, Readonly<Record<string, unknown>>>
              >
            ),
          }
        : {}),
      ...(rec.roots && typeof rec.roots === 'object'
        ? {
            roots: cloneValue(
              rec.roots as Readonly<Record<string, readonly Descendant[]>>
            ),
          }
        : {}),
    };
  }
  return { children: [{ children: [{ text: '' }], type: 'paragraph' }] };
}

function extractPendingV4Changes(
  input: unknown
): ReadonlyArray<V4ChangeJson | V4Step> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
  const rec = input as Record<string, unknown>;
  const candidates: unknown[] = [
    rec.pendingChanges,
    rec.changes,
    rec.legacy && typeof rec.legacy === 'object'
      ? (rec.legacy as Record<string, unknown>).pendingChanges
      : undefined,
    rec.legacy && typeof rec.legacy === 'object'
      ? (rec.legacy as Record<string, unknown>).changes
      : undefined,
    rec.document && typeof rec.document === 'object'
      ? (rec.document as Record<string, unknown>).pendingChanges
      : undefined,
  ];
  const out: Array<V4ChangeJson | V4Step> = [];
  for (const cand of candidates) {
    if (Array.isArray(cand)) {
      for (const item of cand) {
        if (item && typeof item === 'object') {
          out.push(item as V4ChangeJson | V4Step);
        }
      }
    }
  }
  return out;
}

function normalizeV54Document(
  doc: DocumentValue,
  includeVNextFormatMeta: boolean,
  camelCodeBlock = false
): DocumentValue {
  const nextRoots: Record<string, readonly Descendant[]> = {};
  let rootCount = 0;
  if (doc.roots) {
    for (const rootName of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootName) || !Object.hasOwn(doc.roots, rootName)) {
        continue;
      }
      nextRoots[rootName] = migrateV54Nodes(
        doc.roots[rootName],
        camelCodeBlock
      );
      rootCount += 1;
    }
  }

  return {
    children: migrateV54Nodes(doc.children, camelCodeBlock),
    ...(includeVNextFormatMeta
      ? {
          meta: {
            ...(doc.meta ? cloneValue(doc.meta) : {}),
            schemaFormat: 'platejs-vnext',
          },
        }
      : doc.meta
        ? { meta: cloneValue(doc.meta) }
        : {}),
    ...(doc.records ? { records: cloneValue(doc.records) } : {}),
    ...(rootCount > 0 ? { roots: nextRoots } : {}),
  };
}

export type MigrateV54Input =
  | DocumentMigrationContext
  | DocumentValue
  | readonly Descendant[]
  | Readonly<{
      readonly changes?: ReadonlyArray<V4ChangeJson | V4Step>;
      readonly document: DocumentValue;
      readonly legacy?: Readonly<Record<string, unknown>>;
      readonly pendingChanges?: ReadonlyArray<V4ChangeJson | V4Step>;
      readonly schema?: unknown;
    }>;

/**
 * Real Plate v54 migration step compatible with both direct calls (`migrateV54(stored)`)
 * and Space/Paper numbered migration maps (`{ 54: migrateV54, 55: identity, ... }`).
 * Replays all real v4 ops accurately by node ID / V4Place before normalizing v54 node types.
 */
export function migrateV54(
  input: MigrateV54Input
): DocumentMigrationStepResult {
  const baseDoc = unwrapPersistedDoc(input);
  const pendingChanges = extractPendingV4Changes(input);
  const replayedDoc =
    pendingChanges.length > 0
      ? replayV4ChangesOnDocument(baseDoc, pendingChanges)
      : baseDoc;
  const targetPlugins =
    input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    'target' in input &&
    input.target &&
    typeof input.target === 'object'
      ? (input.target as { plugins?: readonly unknown[] }).plugins
      : undefined;
  const camelCodeBlock = targetPrefersCamelCodeBlock(targetPlugins);
  const migratedDoc = normalizeV54Document(replayedDoc, false, camelCodeBlock);

  if (
    input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    'legacy' in input &&
    input.legacy &&
    typeof input.legacy === 'object'
  ) {
    const nextLegacy = { ...(input.legacy as Record<string, unknown>) };
    delete nextLegacy.pendingChanges;
    delete nextLegacy.changes;
    return { document: migratedDoc, legacy: nextLegacy };
  }

  return { document: migratedDoc };
}

/**
 * Migrates a legacy v54 stored document (raw nodes, DocumentValue, or PersistedDocument)
 * cleanly into Zero-Bridge platejs vNext canonical DocumentValue format.
 */
export function migrateV54ToVNext(legacyDoc: MigrateV54Input): DocumentValue {
  const { document } = migrateV54(legacyDoc);
  return normalizeV54Document(document, true);
}

// Legacy v53 comment mark extractor matching Space's platejs/migrations contract
export interface LegacyCommentRange {
  readonly anchor: { readonly offset: number; readonly path: Path };
  readonly focus: { readonly offset: number; readonly path: Path };
}

export type LegacyCommentReportRow =
  | Readonly<{ code: 'anonymous-comment'; path: Path }>
  | Readonly<{ code: 'draft-only'; path: Path }>
  | Readonly<{
      code: 'invalid-range';
      id: string;
      path: Path;
      reason:
        | 'caption-text'
        | 'empty-text'
        | 'non-boolean-mark'
        | 'non-text-node';
    }>
  | Readonly<{ code: 'missing-thread'; id: string }>
  | Readonly<{ code: 'orphan-id'; id: string; path: Path }>
  | Readonly<{
      code: 'split-group';
      id: string;
      ranges: readonly LegacyCommentRange[];
    }>;

export interface ExtractLegacyCommentRangesOptions {
  readonly threadIds?: readonly string[] | ReadonlySet<string>;
}

export interface ExtractLegacyCommentRangesResult {
  readonly document: readonly Descendant[];
  readonly ranges: Readonly<Record<string, LegacyCommentRange>>;
  readonly report: readonly LegacyCommentReportRow[];
}

const COMMENT_PREFIX = 'comment_';
const DRAFT_KEY = 'comment_draft';
const TRANSIENT_KEY = 'commentTransient';
const V53_VOID_TYPES = new Set([
  'audio',
  'code_drawing',
  'date',
  'emoji_input',
  'equation',
  'excalidraw',
  'file',
  'footnoteInput',
  'footnoteReference',
  'hr',
  'img',
  'inline_equation',
  'media_embed',
  'mention',
  'mention_input',
  'placeholder',
  'slash_input',
  'tag',
  'toc',
  'video',
]);

function isLegacyCommentProperty(key: string): boolean {
  return (
    key === 'comment' || key === TRANSIENT_KEY || key.startsWith(COMMENT_PREFIX)
  );
}

/**
 * Extracts legacy v53 comment marks (`comment`, `comment_<id>`, `comment_draft`) from a document,
 * returning sanitized nodes, per-thread ranges, and a diagnostic report.
 */
export function extractLegacyCommentRanges(
  document: readonly Descendant[],
  options: ExtractLegacyCommentRangesOptions = {}
): ExtractLegacyCommentRangesResult {
  const report: LegacyCommentReportRow[] = [];
  const firstSeenIds: string[] = [];
  const seenIds = new Set<string>();
  const segments: Array<{
    readonly id: string;
    readonly path: Path;
    readonly textLength: number;
    readonly visibleAfter: number;
    readonly visibleBefore: number;
  }> = [];
  let visibleTextCount = 0;

  const recordId = (id: string) => {
    if (seenIds.has(id)) return;
    seenIds.add(id);
    firstSeenIds.push(id);
  };

  const sanitizeNode = (
    node: Descendant,
    path: Path,
    insideVoid: boolean,
    inCaption = false
  ): Descendant => {
    const rec = node as unknown as Readonly<Record<string, unknown>>;
    const idEntries = Object.entries(rec).filter(
      ([k]) => k.startsWith(COMMENT_PREFIX) && k !== DRAFT_KEY
    );
    const validIds: string[] = [];
    for (const [k, v] of idEntries) {
      const id = k.slice(COMMENT_PREFIX.length);
      if (v !== true) {
        if (v !== false && v !== undefined) {
          report.push({
            code: 'invalid-range',
            id,
            path,
            reason: 'non-boolean-mark',
          });
        }
        continue;
      }
      recordId(id);
      validIds.push(id);
    }

    const text = typeof rec.text === 'string' ? rec.text : null;
    const hasBaseMark = rec.comment === true;
    const hasDraftMark = rec[DRAFT_KEY] === true;

    if (text !== null) {
      const visibleBefore = visibleTextCount;
      if (!insideVoid && !inCaption && text.length > 0) visibleTextCount += 1;
      if (hasBaseMark && validIds.length === 0) {
        report.push({
          code: hasDraftMark ? 'draft-only' : 'anonymous-comment',
          path,
        });
      }
      for (const id of validIds) {
        if (!hasBaseMark) report.push({ code: 'orphan-id', id, path });
        if (inCaption || text.length === 0) {
          report.push({
            code: 'invalid-range',
            id,
            path,
            reason: inCaption ? 'caption-text' : 'empty-text',
          });
          continue;
        }
        segments.push({
          id,
          path,
          textLength: text.length,
          visibleAfter: visibleTextCount,
          visibleBefore,
        });
      }
    } else {
      for (const id of validIds) {
        report.push({
          code: 'invalid-range',
          id,
          path,
          reason: 'non-text-node',
        });
      }
    }

    const sanitized: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (!isLegacyCommentProperty(k)) sanitized[k] = v;
    }

    if (Array.isArray(rec.caption)) {
      sanitized.caption = (rec.caption as readonly Descendant[]).map((c, idx) =>
        sanitizeNode(c, [...path, idx], true, true)
      );
    }
    if (isElementNode(node)) {
      const childVoid = insideVoid || V53_VOID_TYPES.has(node.type);
      sanitized.children = node.children.map((c, idx) =>
        sanitizeNode(c, [...path, idx], childVoid, inCaption)
      );
    }
    return sanitized as unknown as Descendant;
  };

  const sanitizedDoc = document.map((node, idx) =>
    sanitizeNode(node, [idx], false)
  );

  const threadIdSet = options.threadIds
    ? new Set(options.threadIds)
    : undefined;
  const ranges: Record<string, LegacyCommentRange> = {};

  for (const id of firstSeenIds) {
    if (threadIdSet && !threadIdSet.has(id)) {
      report.push({ code: 'missing-thread', id });
    }
    const idSegs = segments.filter((s) => s.id === id);
    if (idSegs.length === 0) continue;

    const groups: LegacyCommentRange[] = [];
    let curStart = idSegs[0];
    let curEnd = idSegs[0];
    for (let i = 1; i < idSegs.length; i += 1) {
      const seg = idSegs[i];
      if (seg.visibleBefore !== curEnd.visibleAfter) {
        groups.push({
          anchor: { offset: 0, path: curStart.path },
          focus: { offset: curEnd.textLength, path: curEnd.path },
        });
        curStart = seg;
      }
      curEnd = seg;
    }
    groups.push({
      anchor: { offset: 0, path: curStart.path },
      focus: { offset: curEnd.textLength, path: curEnd.path },
    });

    if (groups.length > 1) {
      report.push({ code: 'split-group', id, ranges: groups });
    }
    ranges[id] = groups[0];
  }

  return {
    document: sanitizedDoc,
    ranges,
    report,
  };
}

export interface LegacySyncLogOp {
  readonly action?: 'drop' | 'patch' | 'put';
  readonly add?: Readonly<Record<string, readonly unknown[]>>;
  readonly at?: number;
  readonly delta?: V4RecordPropDelta;
  readonly id?: string;
  readonly index?: number;
  readonly insert?: string | readonly Descendant[];
  readonly inserted?: string | readonly Descendant[];
  readonly kind?: string;
  readonly length?: number;
  readonly marks?: Readonly<Record<string, unknown>>;
  readonly newId?: string;
  readonly newProperties?: Record<string, unknown>;
  readonly next?: unknown;
  readonly node?: Descendant;
  readonly offset?: number;
  readonly op?: string;
  readonly parent?: string;
  readonly path?: readonly number[];
  readonly prev?: unknown;
  readonly properties?: Record<string, unknown>;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly record?: Readonly<Record<string, unknown>>;
  readonly recordSet?: string;
  readonly remove?: Readonly<Record<string, readonly unknown[]>>;
  readonly removed?: string | readonly Descendant[];
  readonly root?: string;
  readonly set?: Readonly<Record<string, unknown>>;
  readonly source?: string;
  readonly target?: string;
  readonly text?: string;
  readonly to?: V4Place;
  readonly unset?: readonly string[];
  readonly writeId?: string;
}

function findNodePathById(
  doc: DocumentValue,
  id: string
): {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
} | null {
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root?: string
  ): {
    readonly node: ElementNode;
    readonly path: Path;
    readonly root?: string;
  } | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (!isElementNode(n)) continue;
      const p = [...prefix, i];
      if (n.id === id) return { node: n, path: p, root };
      const found = walk(n.children, p, root);
      if (found) return found;
    }
    return null;
  };
  const inMain = walk(doc.children, []);
  if (inMain) return inMain;
  if (doc.roots) {
    for (const [rootName, nodes] of Object.entries(doc.roots)) {
      if (!Object.hasOwn(doc.roots, rootName)) continue;
      const found = walk(nodes, [], rootName);
      if (found) return found;
    }
  }
  return null;
}

function textMarksOf(node: TextNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(node)) {
    if (k === 'text') continue;
    out[k] = node[k];
  }
  return out;
}

function resolveTextLeafInElement(
  el: ElementNode,
  elPath: Path,
  flatOffset: number
): {
  readonly leaf: TextNode;
  readonly leafOffset: number;
  readonly leafPath: Path;
  readonly leafText: string;
} | null {
  let cursor = 0;
  for (let i = 0; i < el.children.length; i += 1) {
    const child = el.children[i];
    if (isTextNode(child)) {
      if (flatOffset <= cursor + child.text.length) {
        return {
          leaf: child,
          leafOffset: flatOffset - cursor,
          leafPath: [...elPath, i],
          leafText: child.text,
        };
      }
      cursor += child.text.length;
    } else {
      cursor += 1;
    }
  }
  return null;
}

function replaceElementChildrenStep(
  beforeEl: ElementNode,
  afterEl: ElementNode,
  path: Path,
  root?: string
): Step {
  return {
    index: 0,
    insert: cloneValue(afterEl.children),
    kind: 'spliceChildren',
    path,
    removed: cloneValue(beforeEl.children),
    ...(root !== undefined ? { root } : {}),
  };
}

function rootChildrenOf(
  doc: DocumentValue,
  root: string | undefined
): readonly Descendant[] {
  if (root === undefined || root === 'main') return doc.children;
  if (doc.roots && Object.hasOwn(doc.roots, root)) {
    return doc.roots[root];
  }
  throw new Error(`Missing root "${root}"`);
}

function nodeAtDocPath(
  doc: DocumentValue,
  path: Path,
  root: string | undefined
): Descendant | null {
  if (path.length === 0) return null;
  let cur: Descendant | undefined = rootChildrenOf(doc, root)[path[0]];
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isElementNode(cur)) return null;
    cur = cur.children[path[i]];
  }
  return cur ?? null;
}

/**
 * Migrates legacy v54 sync-log step records (both kernel steps and all 14 real v4 ops)
 * into canonical vNext Steps. When real v4 ID-addressed ops are present, pass `baseDoc`
 * so node IDs and V4Places resolve accurately without guessing [0,0] or silently dropping ops.
 */
export function migrateSyncLogV54ToVNext(
  legacyOps: readonly LegacySyncLogOp[],
  baseDoc?: DocumentValue
): Step[] {
  const out: Step[] = [];
  let curDoc = baseDoc ? cloneValue(baseDoc) : undefined;

  const requireBaseDoc = (tag: string): DocumentValue => {
    if (!curDoc) {
      throw new Error(
        `v4 ${tag} op requires baseDoc to resolve target node IDs accurately`
      );
    }
    return curDoc;
  };

  for (const op of legacyOps) {
    const tag = op.kind ?? op.op ?? '';
    const insPayload = op.inserted ?? op.insert;

    if (tag === 'text-splice' || tag === 'spliceText') {
      if (!op.path) throw new Error(`Legacy ${tag} op missing required path`);
      out.push({
        insert: typeof insPayload === 'string' ? insPayload : '',
        kind: 'spliceText',
        offset: op.offset ?? 0,
        path: op.path.slice(),
        removed: typeof op.removed === 'string' ? op.removed : '',
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (tag === 'insert_text') {
      if (op.target && curDoc) {
        const beforeLoc = findNodePathById(curDoc, op.target);
        if (!beforeLoc) {
          throw new Error(`Missing v4 insert_text target "${op.target}"`);
        }
        const nextDoc = applyV4StepsToDocument(curDoc, [
          op as unknown as V4Step,
        ]);
        const afterLoc = findNodePathById(nextDoc, op.target);
        const resolved = resolveTextLeafInElement(
          beforeLoc.node,
          beforeLoc.path,
          op.offset ?? 0
        );
        const targetMarks = op.marks ?? {};
        if (
          resolved &&
          sameValue(textMarksOf(resolved.leaf), targetMarks) &&
          afterLoc &&
          afterLoc.node.children.length === beforeLoc.node.children.length
        ) {
          out.push({
            insert: typeof op.text === 'string' ? op.text : '',
            kind: 'spliceText',
            offset: resolved.leafOffset,
            path: resolved.leafPath,
            removed: '',
            ...(beforeLoc.root !== undefined ? { root: beforeLoc.root } : {}),
          });
        } else if (afterLoc) {
          out.push(
            replaceElementChildrenStep(
              beforeLoc.node,
              afterLoc.node,
              beforeLoc.path,
              beforeLoc.root
            )
          );
        }
        curDoc = nextDoc;
      } else if (op.path) {
        out.push({
          insert: typeof op.text === 'string' ? op.text : '',
          kind: 'spliceText',
          offset: op.offset ?? 0,
          path: op.path.slice(),
          removed: '',
          ...(op.root !== undefined ? { root: op.root } : {}),
        });
      } else {
        throw new Error(
          'v4 insert_text op requires baseDoc to resolve target id or explicit path'
        );
      }
    } else if (tag === 'delete_text' || tag === 'remove_text') {
      if (op.target && curDoc) {
        const beforeLoc = findNodePathById(curDoc, op.target);
        if (!beforeLoc) {
          throw new Error(`Missing v4 ${tag} target "${op.target}"`);
        }
        const delLen =
          typeof op.length === 'number'
            ? op.length
            : typeof op.text === 'string'
              ? op.text.length
              : 0;
        const v4Del: V4Step = {
          length: delLen,
          offset: op.offset ?? 0,
          op: 'delete_text',
          target: op.target,
        };
        const nextDoc = applyV4StepsToDocument(curDoc, [v4Del]);
        const afterLoc = findNodePathById(nextDoc, op.target);
        const resolved = resolveTextLeafInElement(
          beforeLoc.node,
          beforeLoc.path,
          op.offset ?? 0
        );
        // Use single spliceText ONLY when the entire deletion fits cleanly inside one leaf without merging/dropping leaves.
        if (
          resolved &&
          resolved.leafOffset + delLen <= resolved.leafText.length &&
          afterLoc &&
          afterLoc.node.children.length === beforeLoc.node.children.length &&
          sameValue(
            afterLoc.node.children.map((c, idx) =>
              idx === resolved.leafPath.at(-1)
                ? {
                    ...resolved.leaf,
                    text:
                      resolved.leafText.slice(0, resolved.leafOffset) +
                      resolved.leafText.slice(resolved.leafOffset + delLen),
                  }
                : c
            ),
            afterLoc.node.children
          )
        ) {
          out.push({
            insert: '',
            kind: 'spliceText',
            offset: resolved.leafOffset,
            path: resolved.leafPath,
            removed: resolved.leafText.slice(
              resolved.leafOffset,
              resolved.leafOffset + delLen
            ),
            ...(beforeLoc.root !== undefined ? { root: beforeLoc.root } : {}),
          });
        } else if (afterLoc) {
          out.push(
            replaceElementChildrenStep(
              beforeLoc.node,
              afterLoc.node,
              beforeLoc.path,
              beforeLoc.root
            )
          );
        }
        curDoc = nextDoc;
      } else if (op.path) {
        out.push({
          insert: '',
          kind: 'spliceText',
          offset: op.offset ?? 0,
          path: op.path.slice(),
          removed: typeof op.text === 'string' ? op.text : '',
          ...(op.root !== undefined ? { root: op.root } : {}),
        });
      } else {
        throw new Error(
          `v4 ${tag} op requires baseDoc to resolve target id or explicit path`
        );
      }
    } else if (tag === 'format_text') {
      const doc = requireBaseDoc('format_text');
      if (!op.target) throw new Error('v4 format_text op missing target');
      const beforeLoc = findNodePathById(doc, op.target);
      if (!beforeLoc) {
        throw new Error(`Missing v4 format_text target "${op.target}"`);
      }
      const nextDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
      const afterLoc = findNodePathById(nextDoc, op.target);
      if (
        afterLoc &&
        !sameValue(beforeLoc.node.children, afterLoc.node.children)
      ) {
        out.push(
          replaceElementChildrenStep(
            beforeLoc.node,
            afterLoc.node,
            beforeLoc.path,
            beforeLoc.root
          )
        );
      }
      curDoc = nextDoc;
    } else if (tag === 'child-splice' || tag === 'spliceChildren') {
      out.push({
        index: op.index ?? 0,
        insert: Array.isArray(insPayload) ? migrateV54Nodes(insPayload) : [],
        kind: 'spliceChildren',
        path: op.path ? op.path.slice() : [],
        removed: Array.isArray(op.removed) ? migrateV54Nodes(op.removed) : [],
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (tag === 'insert_node' && op.node) {
      if (op.to && 'root' in op.to) {
        out.push({
          index: op.to.index,
          insert: migrateV54Nodes([op.node]),
          kind: 'spliceChildren',
          path: [],
          removed: [],
          ...(op.to.root !== 'main' ? { root: op.to.root } : {}),
        });
        if (curDoc) {
          curDoc = applyV4StepsToDocument(curDoc, [op as unknown as V4Step]);
        }
      } else if (op.to && 'id' in op.to && 'index' in op.to) {
        const doc = requireBaseDoc('insert_node');
        const parentLoc = findNodePathById(doc, op.to.id);
        if (!parentLoc) {
          throw new Error(`Missing v4 insert_node destination "${op.to.id}"`);
        }
        out.push({
          index: op.to.index,
          insert: migrateV54Nodes([op.node]),
          kind: 'spliceChildren',
          path: parentLoc.path,
          removed: [],
          ...(parentLoc.root !== undefined ? { root: parentLoc.root } : {}),
        });
        curDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
      } else if (op.to && 'id' in op.to && 'offset' in op.to) {
        const doc = requireBaseDoc('insert_node');
        const parentLoc = findNodePathById(doc, op.to.id);
        if (!parentLoc) {
          throw new Error(`Missing v4 insert_node destination "${op.to.id}"`);
        }
        const nextDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
        const afterLoc = findNodePathById(nextDoc, op.to.id);
        if (afterLoc) {
          out.push(
            replaceElementChildrenStep(
              parentLoc.node,
              afterLoc.node,
              parentLoc.path,
              parentLoc.root
            )
          );
        }
        curDoc = nextDoc;
      } else if (op.path) {
        const idx = op.path.at(-1) ?? 0;
        out.push({
          index: idx,
          insert: migrateV54Nodes([op.node]),
          kind: 'spliceChildren',
          path: op.path.slice(0, -1),
          removed: [],
          ...(op.root !== undefined ? { root: op.root } : {}),
        });
      } else {
        throw new Error(
          'v4 insert_node op requires V4Place (with baseDoc for id targets) or explicit path'
        );
      }
    } else if (tag === 'remove_node') {
      if (op.id && curDoc) {
        const loc = findNodePathById(curDoc, op.id);
        if (!loc) throw new Error(`Missing v4 remove_node target "${op.id}"`);
        const nextDoc = applyV4StepsToDocument(curDoc, [
          op as unknown as V4Step,
        ]);
        const parentPath = loc.path.slice(0, -1);
        if (parentPath.length === 0) {
          out.push({
            index: loc.path[0],
            insert: [],
            kind: 'spliceChildren',
            path: [],
            removed: [cloneValue(loc.node)],
            ...(loc.root !== undefined ? { root: loc.root } : {}),
          });
        } else {
          const beforeParent = nodeAtDocPath(curDoc, parentPath, loc.root);
          const afterParent = nodeAtDocPath(nextDoc, parentPath, loc.root);
          if (
            beforeParent &&
            afterParent &&
            isElementNode(beforeParent) &&
            isElementNode(afterParent)
          ) {
            out.push(
              replaceElementChildrenStep(
                beforeParent,
                afterParent,
                parentPath,
                loc.root
              )
            );
          }
        }
        curDoc = nextDoc;
      } else if (op.path && op.node) {
        const idx = op.path.at(-1) ?? 0;
        out.push({
          index: idx,
          insert: [],
          kind: 'spliceChildren',
          path: op.path.slice(0, -1),
          removed: migrateV54Nodes([op.node]),
          ...(op.root !== undefined ? { root: op.root } : {}),
        });
      } else {
        throw new Error(
          'v4 remove_node op requires baseDoc to resolve target id or explicit path + node'
        );
      }
    } else if (tag === 'move_node') {
      const doc = requireBaseDoc('move_node');
      if (!op.id || !op.to) {
        throw new Error('v4 move_node op requires id and to');
      }
      const beforeLoc = findNodePathById(doc, op.id);
      if (!beforeLoc) throw new Error(`Missing v4 move_node target "${op.id}"`);
      const nextDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
      const afterLoc = findNodePathById(nextDoc, op.id);
      if (!afterLoc) throw new Error(`Lost moved v4 node "${op.id}"`);
      if ('offset' in op.to) {
        // Inline move mutates text streams in source and/or destination parent.
        const srcParentPath = beforeLoc.path.slice(0, -1);
        const dstParentPath = afterLoc.path.slice(0, -1);
        const beforeSrc =
          srcParentPath.length > 0
            ? nodeAtDocPath(doc, srcParentPath, beforeLoc.root)
            : null;
        const afterSrc =
          srcParentPath.length > 0
            ? nodeAtDocPath(nextDoc, srcParentPath, beforeLoc.root)
            : null;
        if (
          beforeSrc &&
          afterSrc &&
          isElementNode(beforeSrc) &&
          isElementNode(afterSrc) &&
          !sameValue(beforeSrc.children, afterSrc.children)
        ) {
          out.push(
            replaceElementChildrenStep(
              beforeSrc,
              afterSrc,
              srcParentPath,
              beforeLoc.root
            )
          );
        }
        if (
          !(
            beforeLoc.root === afterLoc.root &&
            srcParentPath.length === dstParentPath.length &&
            srcParentPath.every((v, i) => v === dstParentPath[i])
          )
        ) {
          const beforeDst =
            dstParentPath.length > 0
              ? nodeAtDocPath(doc, dstParentPath, afterLoc.root)
              : null;
          const afterDst =
            dstParentPath.length > 0
              ? nodeAtDocPath(nextDoc, dstParentPath, afterLoc.root)
              : null;
          if (
            beforeDst &&
            afterDst &&
            isElementNode(beforeDst) &&
            isElementNode(afterDst)
          ) {
            out.push(
              replaceElementChildrenStep(
                beforeDst,
                afterDst,
                dstParentPath,
                afterLoc.root
              )
            );
          }
        }
      } else {
        out.push({
          from: beforeLoc.path,
          ...(beforeLoc.root !== undefined ? { fromRoot: beforeLoc.root } : {}),
          kind: 'moveNode',
          to: afterLoc.path,
          ...(afterLoc.root !== undefined ? { toRoot: afterLoc.root } : {}),
        });
      }
      curDoc = nextDoc;
    } else if (tag === 'split_node') {
      const doc = requireBaseDoc('split_node');
      if (!op.id || !op.newId) {
        throw new Error('v4 split_node op requires id and newId');
      }
      const beforeLoc = findNodePathById(doc, op.id);
      if (!beforeLoc) {
        throw new Error(`Missing v4 split_node target "${op.id}"`);
      }
      const nextDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
      const afterLeft = findNodePathById(nextDoc, op.id);
      const afterRight = findNodePathById(nextDoc, op.newId);
      if (afterLeft && afterRight) {
        const parentPath = beforeLoc.path.slice(0, -1);
        const beforeParent =
          parentPath.length > 0
            ? nodeAtDocPath(doc, parentPath, beforeLoc.root)
            : null;
        const afterParent =
          parentPath.length > 0
            ? nodeAtDocPath(nextDoc, parentPath, beforeLoc.root)
            : null;
        if (
          beforeParent &&
          afterParent &&
          isElementNode(beforeParent) &&
          isElementNode(afterParent)
        ) {
          out.push(
            replaceElementChildrenStep(
              beforeParent,
              afterParent,
              parentPath,
              beforeLoc.root
            )
          );
        } else {
          out.push({
            index: beforeLoc.path[0],
            insert: [cloneValue(afterLeft.node), cloneValue(afterRight.node)],
            kind: 'spliceChildren',
            path: [],
            removed: [cloneValue(beforeLoc.node)],
            ...(beforeLoc.root !== undefined ? { root: beforeLoc.root } : {}),
          });
        }
      }
      curDoc = nextDoc;
    } else if (tag === 'join_nodes') {
      const doc = requireBaseDoc('join_nodes');
      if (!op.target || !op.source) {
        throw new Error('v4 join_nodes op requires target and source');
      }
      const targetLoc = findNodePathById(doc, op.target);
      const sourceLoc = findNodePathById(doc, op.source);
      if (!targetLoc || !sourceLoc) {
        throw new Error(
          `Missing v4 join_nodes target "${op.target}" or source "${op.source}"`
        );
      }
      const nextDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
      const afterTarget = findNodePathById(nextDoc, op.target);
      if (afterTarget) {
        const parentPath = targetLoc.path.slice(0, -1);
        const beforeParent =
          parentPath.length > 0
            ? nodeAtDocPath(doc, parentPath, targetLoc.root)
            : null;
        const afterParent =
          parentPath.length > 0
            ? nodeAtDocPath(nextDoc, parentPath, targetLoc.root)
            : null;
        if (
          beforeParent &&
          afterParent &&
          isElementNode(beforeParent) &&
          isElementNode(afterParent)
        ) {
          out.push(
            replaceElementChildrenStep(
              beforeParent,
              afterParent,
              parentPath,
              targetLoc.root
            )
          );
        } else {
          out.push({
            index: targetLoc.path[0],
            insert: [cloneValue(afterTarget.node)],
            kind: 'spliceChildren',
            path: [],
            removed: [cloneValue(targetLoc.node), cloneValue(sourceLoc.node)],
            ...(targetLoc.root !== undefined ? { root: targetLoc.root } : {}),
          });
        }
      }
      curDoc = nextDoc;
    } else if (tag === 'wrap_inline') {
      const doc = requireBaseDoc('wrap_inline');
      if (!op.target) throw new Error('v4 wrap_inline op missing target');
      const beforeLoc = findNodePathById(doc, op.target);
      if (!beforeLoc) {
        throw new Error(`Missing v4 wrap_inline target "${op.target}"`);
      }
      const nextDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
      const afterLoc = findNodePathById(nextDoc, op.target);
      if (afterLoc) {
        out.push(
          replaceElementChildrenStep(
            beforeLoc.node,
            afterLoc.node,
            beforeLoc.path,
            beforeLoc.root
          )
        );
      }
      curDoc = nextDoc;
    } else if (tag === 'unwrap_inline') {
      const doc = requireBaseDoc('unwrap_inline');
      if (!op.parent) throw new Error('v4 unwrap_inline op missing parent');
      const beforeLoc = findNodePathById(doc, op.parent);
      if (!beforeLoc) {
        throw new Error(`Missing v4 unwrap_inline parent "${op.parent}"`);
      }
      const nextDoc = applyV4StepsToDocument(doc, [op as unknown as V4Step]);
      const afterLoc = findNodePathById(nextDoc, op.parent);
      if (afterLoc) {
        out.push(
          replaceElementChildrenStep(
            beforeLoc.node,
            afterLoc.node,
            beforeLoc.path,
            beforeLoc.root
          )
        );
      }
      curDoc = nextDoc;
    } else if (
      tag === 'node-props' ||
      tag === 'setProps' ||
      tag === 'set_node' ||
      tag === 'set_props'
    ) {
      if (op.id && curDoc) {
        const beforeLoc = findNodePathById(curDoc, op.id);
        if (!beforeLoc) {
          throw new Error(`Missing v4 set_props target "${op.id}"`);
        }
        const nextDoc = applyV4StepsToDocument(curDoc, [
          op as unknown as V4Step,
        ]);
        const afterLoc = findNodePathById(nextDoc, op.id);
        if (afterLoc) {
          const allKeys = new Set([
            ...Object.keys(beforeLoc.node),
            ...Object.keys(afterLoc.node),
          ]);
          const prevProps: Record<string, unknown> = {};
          const nextProps: Record<string, unknown> = {};
          for (const k of allKeys) {
            if (k === 'children') continue;
            const bHas = Object.hasOwn(beforeLoc.node, k);
            const aHas = Object.hasOwn(afterLoc.node, k);
            if (
              !sameValue(beforeLoc.node[k], afterLoc.node[k]) ||
              bHas !== aHas
            ) {
              if (bHas) prevProps[k] = cloneValue(beforeLoc.node[k]);
              nextProps[k] = aHas ? cloneValue(afterLoc.node[k]) : undefined;
            }
          }
          out.push({
            kind: 'setProps',
            next: nextProps,
            path: beforeLoc.path,
            prev: prevProps,
            ...(beforeLoc.root !== undefined ? { root: beforeLoc.root } : {}),
          });
        }
        curDoc = nextDoc;
      } else if (op.path) {
        out.push({
          kind: 'setProps',
          next: cloneValue(
            (op.next as Record<string, unknown>) ??
              op.newProperties ??
              op.set ??
              {}
          ),
          path: op.path.slice(),
          prev: cloneValue(
            (op.prev as Record<string, unknown>) ?? op.properties ?? {}
          ),
          ...(op.root !== undefined ? { root: op.root } : {}),
        });
      } else {
        throw new Error(
          `v4 ${tag} op requires baseDoc to resolve target id or explicit path`
        );
      }
    } else if (tag === 'patch_record' && op.recordSet && op.id) {
      const prevRec =
        curDoc?.records &&
        Object.hasOwn(curDoc.records, op.recordSet) &&
        Object.hasOwn(curDoc.records[op.recordSet], op.id)
          ? curDoc.records[op.recordSet][op.id]
          : undefined;
      if (curDoc) {
        curDoc = applyV4StepsToDocument(curDoc, [op as unknown as V4Step]);
      }
      const nextRec = curDoc
        ? curDoc.records &&
          Object.hasOwn(curDoc.records, op.recordSet) &&
          Object.hasOwn(curDoc.records[op.recordSet], op.id)
          ? cloneValue(curDoc.records[op.recordSet][op.id])
          : undefined
        : op.action === 'put'
          ? cloneValue(op.record)
          : undefined;
      out.push({
        collection: op.recordSet,
        id: op.id,
        kind: 'recordOp',
        next: nextRec,
        prev: prevRec !== undefined ? cloneValue(prevRec) : undefined,
      });
    } else if (tag === 'create_root' && op.root) {
      out.push({ kind: 'rootOp', next: [], op: 'create', root: op.root });
      if (curDoc) {
        curDoc = applyV4StepsToDocument(curDoc, [op as unknown as V4Step]);
      }
    } else if (tag === 'delete_root' && op.root) {
      const prevRoot =
        curDoc?.roots && Object.hasOwn(curDoc.roots, op.root)
          ? curDoc.roots[op.root]
          : undefined;
      out.push({
        kind: 'rootOp',
        op: 'delete',
        ...(prevRoot ? { prev: cloneValue(prevRoot) } : {}),
        root: op.root,
      });
      if (curDoc) {
        curDoc = applyV4StepsToDocument(curDoc, [op as unknown as V4Step]);
      }
    } else {
      throw new Error(`Unsupported legacy sync log op "${tag}"`);
    }
  }
  return out;
}
