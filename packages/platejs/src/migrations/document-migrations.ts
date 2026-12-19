import {
  type AnyPlugin,
  cloneValue,
  computeSchemaFingerprint,
  createKit,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Point,
  type Selection,
} from '../core';
import { migrateV54 } from './migrate-v54';

/** Named schema identifier and version configuration for document migrations. */
export interface DocumentSchemaConfig {
  readonly fingerprint?: string;
  readonly id: string;
  readonly kind?: 'named';
  readonly root?: unknown;
  readonly version: number;
}

/** Schema validation and normalization adapter consumed during document migrations. */
export interface DocumentMigrationSchema {
  readonly assertDocument: (doc: DocumentValue) => DocumentValue;
  readonly element: (type: string) => Readonly<{ type: string }> | undefined;
  readonly fitDocument: (doc: DocumentValue) => DocumentValue;
  readonly identity: () => Readonly<{
    readonly fingerprint: string;
    readonly id: string;
    readonly kind: 'named';
    readonly version: number;
  }>;
  readonly isInline: (type: string) => boolean;
  readonly property: (name: string) => boolean;
}

/** Target schema and optional plugins that a document migrates toward. */
export interface DocumentMigrationTarget {
  readonly plugins?: readonly unknown[];
  readonly schema: DocumentMigrationSchema;
}

/** Arbitrary legacy metadata bag carried across document migration steps. */
export type DocumentMigrationLegacy = Readonly<Record<string, unknown>>;

/** Document anchor and focus range mapped across migration steps. */
export interface DocumentMigrationRange {
  readonly anchor: Point;
  readonly focus: Point;
}

/** Named map of document ranges tracked through a migration. */
export type DocumentMigrationRanges = Readonly<
  Record<string, DocumentMigrationRange>
>;

/** Result map of migrated anchor ranges, with null for dropped anchors. */
export type MigratedDocumentAnchors = Readonly<
  Record<string, DocumentMigrationRange | null>
>;

/** Context passed into a single versioned document migration function. */
export interface DocumentMigrationContext<
  TFromDoc = DocumentValue,
  TFromVersion extends number = number,
  TToVersion extends number = number,
  TLegacy extends DocumentMigrationLegacy = DocumentMigrationLegacy,
> {
  readonly document: TFromDoc;
  readonly from: TFromVersion;
  readonly legacy: TLegacy;
  readonly target: DocumentMigrationTarget;
  readonly to: TToVersion;
}

/** Output returned by a migration step including the migrated document and mappers. */
export interface DocumentMigrationStepResult<
  TToDoc = DocumentValue,
  TLegacy extends DocumentMigrationLegacy = DocumentMigrationLegacy,
> {
  readonly document: TToDoc;
  readonly legacy?: TLegacy;
  readonly mapRanges?: (context: {
    readonly ranges: readonly DocumentMigrationRange[];
  }) => ReadonlyArray<DocumentMigrationRange | null>;
  readonly mapSelection?: (context: {
    readonly mappedSelection: Selection | null;
    readonly selection: Selection;
  }) => Selection | null;
}

/** Function upgrading a document from one schema version to the next. */
export type DocumentMigration<
  TFromDoc = DocumentValue,
  TToDoc = DocumentValue,
  TFromVersion extends number = number,
  TToVersion extends number = number,
  TLegacy extends DocumentMigrationLegacy = DocumentMigrationLegacy,
> = {
  bivarianceHack(
    context: DocumentMigrationContext<
      TFromDoc,
      TFromVersion,
      TToVersion,
      TLegacy
    >
  ): DocumentMigrationStepResult<TToDoc, TLegacy>;
}['bivarianceHack'];

/** Declarative version-to-version document migration step definition. */
export interface DocumentMigrationStep {
  readonly fromVersion: number;
  readonly migrate: (doc: DocumentValue) => DocumentValue;
  readonly toVersion: number;
}

/** Compiled migration plan targeting a named document schema and version. */
export type DocumentMigrations = Readonly<{
  readonly fingerprint: string;
  readonly id: string;
  readonly plugins?: readonly unknown[];
  readonly schema?: DocumentSchemaConfig;
  readonly steps: readonly DocumentMigrationStep[];
  readonly target: DocumentMigrationTarget;
  readonly version: number;
  readonly versionMap?: Readonly<Record<number, DocumentMigration>>;
}>;

/** Result of running document migrations, including output schema and mapped anchors. */
export interface DocumentMigrationResult {
  readonly anchors?: MigratedDocumentAnchors;
  readonly applied: readonly number[];
  readonly doc: DocumentValue;
  readonly migrated: boolean;
  readonly output: Readonly<{
    readonly document: DocumentValue;
    readonly schema: Readonly<{
      readonly fingerprint: string;
      readonly id: string;
      readonly kind: 'named';
      readonly version: number;
    }>;
    readonly selection?: Selection | null;
  }>;
  readonly source: number;
  readonly version: number;
}

const KNOWN_INLINE_TYPES = new Set([
  'a',
  'date',
  'footnoteReference',
  'inlineEquation',
  'inline_equation',
  'link',
  'mention',
]);

const DOCUMENT_CORE_KEYS = new Set(['children', 'meta', 'records', 'roots']);

function stableHashHex(input: string): string {
  // Deterministic 64-bit FNV-1a pair formatted as 32-hex fingerprint (synchronous & Hermes-safe)
  let h1 = 0x81_1c_9d_c5;
  let h2 = 0x9e_37_79_b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01_00_01_93) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85_eb_ca_6b) >>> 0;
  }
  const h3 = Math.imul(h1 ^ (h2 >>> 13), 0xc2_b2_ae_35) >>> 0;
  const h4 = Math.imul(h2 ^ (h1 >>> 15), 0x27_d4_eb_2d) >>> 0;
  return [h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0')).join('');
}

function collectPluginElementTypes(
  plugins: readonly unknown[] | undefined
): string[] {
  const seenKeys = new Set<string>();
  const elementTypes: string[] = [];

  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const handle =
      rec.handle && typeof rec.handle === 'object'
        ? (rec.handle as Record<string, unknown>)
        : rec;
    const spec =
      handle.spec && typeof handle.spec === 'object'
        ? (handle.spec as Record<string, unknown>)
        : handle;
    const key = typeof spec.key === 'string' ? spec.key : '';
    if (key.length > 0) {
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
    }
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) visit(dep);
    }
    const rawSchema =
      spec.schema && typeof spec.schema === 'object'
        ? (spec.schema as Record<string, unknown>)
        : null;
    const rawElement =
      rawSchema && rawSchema.element && typeof rawSchema.element === 'object'
        ? (rawSchema.element as Record<string, unknown>)
        : null;
    const rawNode =
      spec.node && typeof spec.node === 'object'
        ? (spec.node as Record<string, unknown>)
        : null;
    if (!rawNode && !rawElement) return;
    const elType =
      typeof rawElement?.type === 'string' && rawElement.type.length > 0
        ? rawElement.type
        : typeof rawNode?.type === 'string' && rawNode.type.length > 0
          ? rawNode.type
          : key;
    if (elType.length > 0) {
      elementTypes.push(elType);
    }
  };

  visit(plugins);
  return elementTypes;
}

/** Computes a deterministic `fnv1a64:` schema fingerprint matching `createKit` and `createEditor`. */
export function fingerprintDocumentSchema(
  schema: {
    readonly id: string;
    readonly root?: unknown;
    readonly version: number;
  },
  plugins?: readonly unknown[]
): string {
  if (plugins && plugins.length > 0) {
    try {
      const kit = createKit(plugins as readonly AnyPlugin[], {
        schema,
      });
      return kit.schema.identity().fingerprint ?? '';
    } catch {
      // fall back to lightweight element-type collector when non-plugin inputs are passed
    }
  }
  return computeSchemaFingerprint(collectPluginElementTypes(plugins), schema);
}

function assertValidDocumentValue(
  value: unknown,
  label = 'document'
): DocumentValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected document object`);
  }
  const rec = value as Record<string, unknown>;
  if (!Array.isArray(rec.children)) {
    throw new Error(`Invalid ${label}: missing "children" array`);
  }
  for (let i = 0; i < rec.children.length; i += 1) {
    const child = rec.children[i];
    if (
      !child ||
      typeof child !== 'object' ||
      (!isElementNode(child as Descendant) && !isTextNode(child as Descendant))
    ) {
      throw new Error(`Invalid ${label}: malformed child node at index ${i}`);
    }
  }
  return value as DocumentValue;
}

function buildMigrationTarget(
  schemaCfg: {
    readonly fingerprint: string;
    readonly id: string;
    readonly version: number;
  },
  plugins?: readonly unknown[]
): DocumentMigrationTarget {
  const elementTypes = new Set<string>(['paragraph']);
  const inlineTypes = new Set<string>(KNOWN_INLINE_TYPES);
  if (plugins && plugins.length > 0) {
    try {
      const kit = createKit(plugins as readonly AnyPlugin[], {
        schema: schemaCfg,
      });
      const vocab = kit.schema.getVocabulary() as {
        readonly elements?: readonly string[];
      };
      for (const elType of vocab?.elements ?? []) {
        elementTypes.add(elType);
        if (kit.schema.isInline(elType)) inlineTypes.add(elType);
      }
    } catch {
      // fall back to direct inspection below
    }
  }
  for (const p of plugins ?? []) {
    if (!p || typeof p !== 'object') continue;
    const rec = p as Record<string, unknown>;
    if (typeof rec.key === 'string' && rec.key.length > 0) {
      elementTypes.add(rec.key);
    }
    if (rec.node && typeof rec.node === 'object') {
      const nodeRec = rec.node as Record<string, unknown>;
      if (typeof nodeRec.type === 'string' && nodeRec.type.length > 0) {
        elementTypes.add(nodeRec.type);
        if (nodeRec.inline === true) inlineTypes.add(nodeRec.type);
      }
    }
  }

  const schema: DocumentMigrationSchema = {
    assertDocument: (doc) => assertValidDocumentValue(doc),
    element: (type) => (elementTypes.has(type) ? { type } : undefined),
    fitDocument: (doc) => cloneValue(assertValidDocumentValue(doc)),
    identity: () => ({
      fingerprint: schemaCfg.fingerprint,
      id: schemaCfg.id,
      kind: 'named',
      version: schemaCfg.version,
    }),
    isInline: (type) => inlineTypes.has(type),
    property: (name) =>
      isSafeObjectKey(name) && name !== 'children' && name !== 'text',
  };

  return {
    ...(plugins ? { plugins } : {}),
    schema,
  };
}

/**
 * Compiles a document migration plan from either Space/Paper numbered step maps
 * (`{ schema, plugins, steps: { 54: migrateV54, ... } }`) or linear step arrays.
 */
export function defineDocumentMigrations(
  input:
    | readonly DocumentMigrationStep[]
    | {
        readonly fingerprint?: string;
        readonly plugins?: readonly unknown[];
        readonly schema?: DocumentSchemaConfig;
        readonly steps: Readonly<Record<number, DocumentMigration>>;
      }
): DocumentMigrations {
  if (Array.isArray(input)) {
    const sorted = input.slice().sort((a, b) => a.fromVersion - b.fromVersion);
    const maxVersion = sorted.length > 0 ? sorted.at(-1).toVersion : 1;
    const fingerprint = fingerprintDocumentSchema({
      id: 'default',
      version: maxVersion,
    });
    const target = buildMigrationTarget({
      fingerprint,
      id: 'default',
      version: maxVersion,
    });
    return {
      fingerprint,
      id: 'default',
      steps: sorted,
      target,
      version: maxVersion,
    };
  }

  const config = input as {
    readonly fingerprint?: string;
    readonly plugins?: readonly unknown[];
    readonly schema?: DocumentSchemaConfig;
    readonly steps: Readonly<Record<number, DocumentMigration>>;
  };
  if (config.schema !== undefined) {
    if (
      typeof config.schema.id !== 'string' ||
      config.schema.id.trim().length === 0
    ) {
      throw new Error(
        'Invalid schema in defineDocumentMigrations: schema.id must be a non-empty string'
      );
    }
    if (
      typeof config.schema.version !== 'number' ||
      !Number.isSafeInteger(config.schema.version) ||
      config.schema.version < 1
    ) {
      throw new Error(
        `Invalid schema version ${String(config.schema.version)} in defineDocumentMigrations`
      );
    }
  }
  const numericKeys = Object.keys(config.steps)
    .map(Number)
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => a - b);

  for (let i = 1; i < numericKeys.length; i += 1) {
    if (numericKeys[i] !== numericKeys[i - 1] + 1) {
      throw new Error(
        `Version gap in defineDocumentMigrations: expected step ${numericKeys[i - 1] + 1}, got ${numericKeys[i]}`
      );
    }
  }

  const maxStep = numericKeys.at(-1) ?? 0;
  // Legacy documentMigrations.ts:625 rejects step versions higher than schema.version,
  // while permitting schema.version >= maxStep (e.g., future no-op schema bumps).
  if (
    config.schema?.version !== undefined &&
    numericKeys.length > 0 &&
    maxStep > config.schema.version
  ) {
    throw new Error(
      `Migration step version ${maxStep} exceeds schema version ${config.schema.version}`
    );
  }

  const schemaId = config.schema?.id ?? 'default';
  const version = config.schema?.version ?? (maxStep || 1);
  const fingerprint =
    config.fingerprint ??
    config.schema?.fingerprint ??
    fingerprintDocumentSchema(
      { id: schemaId, root: config.schema?.root, version },
      config.plugins
    );
  const target = buildMigrationTarget(
    { fingerprint, id: schemaId, version },
    config.plugins
  );

  const linearSteps: DocumentMigrationStep[] = numericKeys.map((to) => {
    const fn = config.steps[to];
    return {
      fromVersion: to - 1,
      migrate: (doc) =>
        fn({
          document: doc,
          from: to - 1,
          legacy: {},
          target,
          to,
        }).document,
      toVersion: to,
    };
  });

  return {
    fingerprint,
    id: schemaId,
    ...(config.plugins ? { plugins: config.plugins } : {}),
    ...(config.schema
      ? {
          schema: {
            fingerprint,
            id: config.schema.id,
            kind: 'named',
            ...(config.schema.root !== undefined
              ? { root: config.schema.root }
              : {}),
            version: config.schema.version,
          },
        }
      : {}),
    steps: linearSteps,
    target,
    version,
    versionMap: config.steps,
  };
}

function splitDocumentAndLegacy(raw: Record<string, unknown>): {
  readonly document: DocumentValue;
  readonly legacy: Record<string, unknown>;
} {
  assertValidDocumentValue(raw, 'stored document');
  const legacy: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (DOCUMENT_CORE_KEYS.has(key)) continue;
    if (!isSafeObjectKey(key)) {
      throw new Error(`Unsafe top-level field "${key}" in stored document`);
    }
    legacy[key] = cloneValue(raw[key]);
  }
  const doc: DocumentValue = {
    children: cloneValue(raw.children as readonly Descendant[]),
    ...(raw.meta !== undefined
      ? { meta: cloneValue(raw.meta as Readonly<Record<string, unknown>>) }
      : {}),
    ...(raw.records !== undefined
      ? {
          records: cloneValue(
            raw.records as NonNullable<DocumentValue['records']>
          ),
        }
      : {}),
    ...(raw.roots !== undefined
      ? {
          roots: cloneValue(
            raw.roots as Readonly<Record<string, readonly Descendant[]>>
          ),
        }
      : {}),
  };
  return { document: doc, legacy };
}

/** Options specifying the migration plan, source version, and ranges to remap. */
export interface MigrateDocumentOptions {
  readonly anchors?: DocumentMigrationRanges;
  readonly migrations: DocumentMigrations;
  readonly ranges?: DocumentMigrationRanges;
  readonly source?: 'current' | number;
}

/**
 * Migrates a stored document or envelope forward through a compiled migration plan.
 * Fails closed on null/corrupt documents, schema mismatches, newer versions, and unlifted legacy fields.
 */
export function migrateDocument(
  storedOrDoc: unknown,
  optionsOrVersion: MigrateDocumentOptions | number,
  legacyPlan?: DocumentMigrations
): DocumentMigrationResult {
  // Positional 3-arg overload: migrateDocument(doc, fromVersion, plan)
  if (typeof optionsOrVersion === 'number') {
    if (!legacyPlan) {
      throw new Error(
        'migrateDocument(doc, version, plan) requires a migration plan'
      );
    }
    return migrateDocument(storedOrDoc, {
      migrations: legacyPlan,
      source: optionsOrVersion,
    });
  }

  const options = optionsOrVersion;
  if (!options || !options.migrations) {
    throw new Error('migrateDocument requires { migrations }');
  }
  if (options.anchors !== undefined && options.ranges !== undefined) {
    throw new Error(
      'migrateDocument cannot accept both "anchors" and "ranges"; pass only one'
    );
  }
  if (!storedOrDoc || typeof storedOrDoc !== 'object') {
    throw new Error('Invalid stored document: expected non-null object');
  }

  const plan = options.migrations;
  const rawInput: Record<string, unknown> = Array.isArray(storedOrDoc)
    ? { children: storedOrDoc }
    : (storedOrDoc as Record<string, unknown>);

  let docObj: Record<string, unknown>;
  let sourceVersion: number | undefined;
  let storedSchemaId: string | undefined;
  let isPersistedEnvelope = false;
  let curSelection: Selection | null | undefined;

  if (
    Object.hasOwn(rawInput, 'document') &&
    rawInput.document !== undefined &&
    !Array.isArray(rawInput.children)
  ) {
    isPersistedEnvelope = true;
    if (
      !rawInput.document ||
      typeof rawInput.document !== 'object' ||
      Array.isArray(rawInput.document)
    ) {
      throw new Error('Invalid stored envelope: "document" must be an object');
    }
    docObj = rawInput.document as Record<string, unknown>;
    if (rawInput.selection !== undefined) {
      curSelection = cloneValue(rawInput.selection as Selection | null);
    }
    if (rawInput.schema !== undefined) {
      if (!rawInput.schema || typeof rawInput.schema !== 'object') {
        throw new Error('Invalid stored envelope: "schema" must be an object');
      }
      const s = rawInput.schema as Record<string, unknown>;
      if (s.id !== undefined) {
        if (typeof s.id !== 'string' || s.id.trim().length === 0) {
          throw new Error(
            'Invalid stored envelope: "schema.id" must be a non-empty string'
          );
        }
        storedSchemaId = s.id;
      } else if (plan.schema) {
        throw new Error(
          'Invalid stored envelope: anonymous schema missing "id" cannot match named target schema'
        );
      }
      if (typeof s.version === 'number') sourceVersion = s.version;
    } else if (typeof rawInput.schemaVersion === 'number') {
      sourceVersion = rawInput.schemaVersion;
    } else if (typeof rawInput.version === 'number') {
      sourceVersion = rawInput.version;
    }
  } else {
    docObj = rawInput;
    if (typeof rawInput.version === 'number') {
      sourceVersion = rawInput.version;
    }
  }

  if (
    plan.schema &&
    storedSchemaId !== undefined &&
    storedSchemaId !== plan.schema.id
  ) {
    throw new Error(
      `Schema id mismatch: stored "${storedSchemaId}" does not match plan "${plan.schema.id}"`
    );
  }

  if (sourceVersion === undefined) {
    if (options.source === 'current') {
      sourceVersion = plan.version;
    } else if (typeof options.source === 'number') {
      sourceVersion = options.source;
    }
  } else if (!isPersistedEnvelope && options.source !== undefined) {
    sourceVersion =
      options.source === 'current' ? plan.version : options.source;
  }

  if (sourceVersion === undefined) {
    throw new Error(
      'Unable to determine source document version: raw document requires explicit source intent (pass an envelope with schema.version or specify { source })'
    );
  }
  if (!Number.isSafeInteger(sourceVersion) || sourceVersion < 0) {
    throw new Error(`Invalid source version "${String(sourceVersion)}"`);
  }
  if (sourceVersion > plan.version) {
    throw new Error(
      `Stored document version ${sourceVersion} is newer than target schema version ${plan.version}`
    );
  }

  const { document: initialDoc, legacy: rawInitialLegacy } =
    splitDocumentAndLegacy(docObj);
  let curLegacy: DocumentMigrationLegacy = rawInitialLegacy;
  if (
    docObj === rawInput &&
    Object.hasOwn(rawInitialLegacy, 'version') &&
    typeof rawInput.version === 'number'
  ) {
    const copy: Record<string, unknown> = { ...rawInitialLegacy };
    delete copy.version;
    curLegacy = copy;
  }

  let curDoc: DocumentValue = initialDoc;
  let curVersion = sourceVersion;
  const applied: number[] = [];

  const inputRanges = options.ranges ?? options.anchors;
  const rangeKeys = inputRanges ? Object.keys(inputRanges) : [];
  const curRanges: Array<DocumentMigrationRange | null> = inputRanges
    ? rangeKeys.map((k) => cloneValue(inputRanges[k]))
    : [];

  if (plan.versionMap) {
    const stepNums = Object.keys(plan.versionMap)
      .map(Number)
      .filter((n) => Number.isSafeInteger(n));
    const maxStep = stepNums.length > 0 ? Math.max(...stepNums) : 0;
    while (curVersion < plan.version) {
      const nextVer = curVersion + 1;
      const stepFn = plan.versionMap[nextVer];
      if (!stepFn) {
        if (curVersion >= maxStep) {
          curVersion = plan.version;
          break;
        }
        throw new Error(
          `Missing migration step for version ${curVersion} -> ${nextVer}`
        );
      }
      const res = stepFn({
        document: curDoc,
        from: curVersion,
        legacy: curLegacy,
        target: plan.target,
        to: nextVer,
      });
      curDoc = assertValidDocumentValue(res.document, `step ${nextVer} output`);
      for (const k of Object.keys(
        curDoc as unknown as Record<string, unknown>
      )) {
        if (!DOCUMENT_CORE_KEYS.has(k)) {
          throw new Error(
            `Migration step ${nextVer} returned unsupported top-level document field "${k}"`
          );
        }
      }
      if (res.legacy !== undefined) {
        curLegacy = cloneValue(res.legacy);
      }
      if (inputRanges && rangeKeys.length > 0 && res.mapRanges) {
        const active: DocumentMigrationRange[] = [];
        const activeIndices: number[] = [];
        for (let i = 0; i < curRanges.length; i += 1) {
          const r = curRanges[i];
          if (r) {
            active.push(r);
            activeIndices.push(i);
          }
        }
        const mapped = res.mapRanges({ ranges: active });
        for (let i = 0; i < activeIndices.length; i += 1) {
          curRanges[activeIndices[i]] = mapped[i] ?? null;
        }
      }
      if (res.mapSelection && curSelection) {
        curSelection = res.mapSelection({
          mappedSelection: curSelection,
          selection: curSelection,
        });
      }
      applied.push(nextVer);
      curVersion = nextVer;
    }
  } else {
    for (const step of plan.steps) {
      if (step.fromVersion === curVersion) {
        curDoc = assertValidDocumentValue(
          step.migrate(curDoc),
          `step ${step.toVersion} output`
        );
        applied.push(step.toVersion);
        curVersion = step.toVersion;
      }
    }
  }

  // Fail closed if unlifted legacy top-level fields remain after all migration steps.
  const remainingLegacy = Object.keys(curLegacy);
  if (remainingLegacy.length > 0) {
    throw new Error(
      `Unlifted legacy document field(s) remain after migration: ${remainingLegacy.join(', ')}`
    );
  }

  const outputSchema = plan.schema
    ? {
        fingerprint: plan.fingerprint,
        id: plan.schema.id,
        kind: 'named' as const,
        version: curVersion,
      }
    : undefined;

  let migratedAnchors: MigratedDocumentAnchors | undefined;
  if (inputRanges) {
    const outAnchors: Record<string, DocumentMigrationRange | null> =
      Object.create(null) as Record<string, DocumentMigrationRange | null>;
    for (let i = 0; i < rangeKeys.length; i += 1) {
      Object.defineProperty(outAnchors, rangeKeys[i], {
        configurable: true,
        enumerable: true,
        value: curRanges[i],
        writable: true,
      });
    }
    migratedAnchors = outAnchors;
  }

  // Ensure element ids exist and honor explicit root.min padding when steps were applied.
  if (applied.length > 0) {
    let nextId = 1;
    const ensureElementIds = (nodes: readonly Descendant[]): Descendant[] =>
      nodes.map((node) => {
        if (!isElementNode(node)) return node;
        const rawId = (node as Record<string, unknown>).id;
        let id: string;
        if (
          typeof rawId === 'string' &&
          rawId.length > 0 &&
          !/^fill\.\d+$/.test(rawId)
        ) {
          id = rawId;
        } else {
          const seq = nextId;
          nextId += 1;
          id = `n_${stableHashHex(`${plan.id}:${curVersion}:${seq}`).slice(0, 12)}`;
        }
        return {
          ...node,
          children: ensureElementIds(node.children),
          id,
        };
      });
    const nextChildren = ensureElementIds(curDoc.children);
    const rootRule = plan.schema?.root as
      | { readonly min?: number; readonly types?: readonly string[] }
      | undefined;
    const minBlocks =
      typeof rootRule?.min === 'number' && rootRule.min > 0 ? rootRule.min : 0;
    const fillType =
      Array.isArray(rootRule?.types) && typeof rootRule.types[0] === 'string'
        ? rootRule.types[0]
        : 'paragraph';
    while (nextChildren.length < minBlocks) {
      const seq = nextId;
      nextId += 1;
      nextChildren.push({
        children: [{ text: '' }],
        id: `n_${stableHashHex(`${plan.id}:${curVersion}:pad:${seq}`).slice(0, 12)}`,
        type: fillType,
      });
    }
    curDoc = {
      ...curDoc,
      children: nextChildren,
    };
  }

  return {
    ...(migratedAnchors ? { anchors: migratedAnchors } : {}),
    applied,
    doc: curDoc,
    migrated: applied.length > 0,
    output: {
      document: curDoc,
      schema: outputSchema ?? plan.target.schema.identity(),
      ...(curSelection !== undefined ? { selection: curSelection } : {}),
    },
    source: sourceVersion,
    version: curVersion,
  };
}

/** Convenience helper upgrading a raw v53/v54 DocumentValue directly into vNext format. */
export function migrateV54ToVNext(doc: DocumentValue): DocumentValue {
  const { document } = migrateV54({ document: doc });
  return {
    ...document,
    meta: {
      ...document.meta,
      schemaFormat: 'platejs-vnext',
    },
  };
}
