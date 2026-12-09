import type { EditorDocumentValue, RootKey } from '../interfaces/editor';
import type { Element, ReadElement } from '../interfaces/element';
import type { EditorJsonValue } from '../interfaces/json';
import type {
  EditorLens,
  EditorLensBlocksSpec,
  EditorLensElementsSpec,
  EditorLensHoistRange,
  EditorLensHoistSpec,
  EditorLensRecordsSpec,
  EditorLensRootsSpec,
  EditorLensSpec,
  EditorLensTextMask,
  EditorLensTextSpec,
  EditorRecordSetLens,
  EditorRecordSetLensSpec,
  LensBlockContext,
  LensBlockWriteContext,
  LensElementContext,
  LensReadContext,
  LensRecordFieldAccess,
  LensRecordWriteContext,
} from '../interfaces/lens';
import type { Path } from '../interfaces/path';
import type { RecordSetHandle } from '../interfaces/schema';
import { isRecord } from './change/json';
import { isRecordSetHandle, resolveRecordSetName } from './record-schema';
import type { SensitivityLabel, SensitivityLattice } from './sensitivity';

/** Normalized internal representation of one per-record-set lens rule. */
export type InternalRecordSetLens = Readonly<{
  admitWrite?: (context: LensRecordWriteContext) => boolean;
  allowCreate?: boolean;
  allowDelete?: boolean;
  fields?: ReadonlyMap<string, LensRecordFieldAccess>;
  name: string;
  prepareCreate?: (
    record: Readonly<Record<string, EditorJsonValue>>,
    id: string,
    ctx: LensReadContext
  ) => Readonly<Record<string, EditorJsonValue>>;
  readOnly: boolean;
  scopeTags?: ReadonlySet<string>;
  where?: (
    record: Readonly<Record<string, EditorJsonValue>>,
    id: string,
    ctx: LensReadContext
  ) => boolean;
}>;

/** Internal sensitivity enforcement metadata attached to a lens stage by `createSensitivityLens`. */
export type InternalLensSensitivity = Readonly<{
  allowDeclassify: boolean;
  clearance: SensitivityLabel;
  labelProperty: string;
  lattice: SensitivityLattice;
}>;

/** Normalized internal representation of `defineLens({ blocks: { hoist } })`. */
type InternalLensHoist = Readonly<{
  id: string;
  mode: 'auto' | 'container' | 'section';
  protectAnchor: boolean;
  range?: (
    siblings: readonly ReadElement[],
    anchorIndex: number,
    ctx: LensReadContext & Readonly<{ parentPath: Path }>
  ) => EditorLensHoistRange | null;
}>;

/** Normalized internal representation of one single `defineLens` stage. */
export type InternalLensStage = Readonly<{
  blocks?: Readonly<{
    admitWrite?: (context: LensBlockWriteContext) => boolean;
    canInsert?: (block: Element, ctx: LensReadContext) => boolean;
    canRemove?: (block: ReadElement, ctx: LensBlockContext) => boolean;
    hoist?: InternalLensHoist;
    prepareInsert?: (block: Element, ctx: LensReadContext) => Element;
    readOnly: boolean;
    select?: (
      children: readonly ReadElement[],
      ctx: LensReadContext
    ) => readonly number[];
    where?: (block: ReadElement, ctx: LensBlockContext) => boolean;
    writable?: (block: ReadElement, ctx: LensBlockContext) => boolean;
  }>;
  elements?: Readonly<{
    where: (element: ReadElement, ctx: LensElementContext) => boolean;
  }>;
  name: string | undefined;
  prepare?: (
    doc: EditorDocumentValue,
    ctx: LensReadContext<undefined>
  ) => unknown;
  readOnly: boolean;
  records?: Readonly<{
    defaultAccess: 'deny' | 'passthrough' | 'read-only';
    sets: ReadonlyMap<string, InternalRecordSetLens>;
  }>;
  roots?: Readonly<{
    allow: (root: RootKey, ctx: LensReadContext) => boolean;
    allowCreate: boolean;
    allowDelete: boolean;
  }>;
  scopeTags?: ReadonlySet<string>;
  sensitivity?: InternalLensSensitivity;
  stateFields: 'deny' | 'passthrough' | 'read-only';
  text?: Readonly<{
    mask: (
      text: string,
      element: ReadElement,
      ctx: LensReadContext
    ) => readonly EditorLensTextMask[];
  }>;
}>;

/** Internal lens handle payload holding ordered stages from outer to inner. */
export type InternalEditorLens = Readonly<{
  name: string | undefined;
  readOnly: boolean;
  stages: readonly InternalLensStage[];
}>;

const LENS_INTERNALS = new WeakMap<EditorLens, InternalEditorLens>();
const RECORD_LENS_INTERNALS = new WeakMap<
  EditorRecordSetLens,
  InternalRecordSetLens
>();

const LENS_SPEC_KEYS = new Set([
  'blocks',
  'elements',
  'name',
  'prepare',
  'readOnly',
  'records',
  'roots',
  'scopeTags',
  'stateFields',
  'text',
]);
const ELEMENTS_SPEC_KEYS = new Set(['where']);
const TEXT_SPEC_KEYS = new Set(['mask']);
const BLOCKS_SPEC_KEYS = new Set([
  'admitWrite',
  'canInsert',
  'canRemove',
  'hoist',
  'prepareInsert',
  'readOnly',
  'select',
  'where',
  'writable',
]);
const HOIST_SPEC_KEYS = new Set(['id', 'mode', 'protectAnchor', 'range']);
const ROOTS_SPEC_KEYS = new Set(['allow', 'allowCreate', 'allowDelete']);
const RECORDS_SPEC_KEYS = new Set(['defaultAccess', 'sets']);
const RECORD_SET_LENS_KEYS = new Set([
  'admitWrite',
  'allowCreate',
  'allowDelete',
  'fields',
  'prepareCreate',
  'readOnly',
  'scopeTags',
  'where',
]);

const assertClosedKeys = (
  value: object,
  allowed: ReadonlySet<string>,
  label: string
) => {
  for (
    let current: object | null = value;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    for (const key of Object.getOwnPropertyNames(current)) {
      if (current !== value && Object.hasOwn(Object.prototype, key)) continue;
      if (!allowed.has(key)) {
        throw new TypeError(`Unknown ${label} option "${key}".`);
      }
    }
  }
};

const validateScopeTags = (
  tags: readonly string[] | undefined,
  label: string
): ReadonlySet<string> | undefined => {
  if (tags === undefined) return undefined;
  if (!Array.isArray(tags)) {
    throw new TypeError(
      `${label}.scopeTags must be an array of non-empty strings.`
    );
  }

  const normalized = new Set<string>();

  for (const tag of tags) {
    if (typeof tag !== 'string' || tag.length === 0) {
      throw new TypeError(`${label}.scopeTags must contain non-empty strings.`);
    }
    normalized.add(tag);
  }

  return normalized;
};

const validateFunctionOption = (value: unknown, label: string): void => {
  if (value !== undefined && typeof value !== 'function') {
    throw new TypeError(`${label} must be a function.`);
  }
};

const validateBooleanOption = (value: unknown, label: string): void => {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new TypeError(`${label} must be a boolean.`);
  }
};

/** Define a typed per-record-set lens rule with zero caller generics. */
export const defineRecordLens = <THandle extends RecordSetHandle | string>(
  set: THandle,
  spec: EditorRecordSetLensSpec<NoInfer<THandle>>
): EditorRecordSetLens => {
  if (typeof set !== 'string' && !isRecordSetHandle(set)) {
    throw new TypeError(
      'defineRecordLens(set, spec) requires a record set handle or non-empty set name.'
    );
  }

  const name = resolveRecordSetName(set);

  if (name.length === 0) {
    throw new TypeError(
      'defineRecordLens set name must be a non-empty string.'
    );
  }
  if (!isRecord(spec)) {
    throw new TypeError(
      `defineRecordLens("${name}", spec) requires an object spec.`
    );
  }

  assertClosedKeys(spec, RECORD_SET_LENS_KEYS, `defineRecordLens("${name}")`);
  validateFunctionOption(
    spec.admitWrite,
    `defineRecordLens("${name}").admitWrite`
  );
  validateBooleanOption(
    spec.allowCreate,
    `defineRecordLens("${name}").allowCreate`
  );
  validateBooleanOption(
    spec.allowDelete,
    `defineRecordLens("${name}").allowDelete`
  );
  validateFunctionOption(
    spec.prepareCreate,
    `defineRecordLens("${name}").prepareCreate`
  );
  validateBooleanOption(spec.readOnly, `defineRecordLens("${name}").readOnly`);
  validateFunctionOption(spec.where, `defineRecordLens("${name}").where`);

  let fields: Map<string, LensRecordFieldAccess> | undefined;

  if (spec.fields !== undefined) {
    if (!isRecord(spec.fields)) {
      throw new TypeError(
        `defineRecordLens("${name}").fields must be a map of field keys to "read" or "write".`
      );
    }
    fields = new Map();
    for (const [key, access] of Object.entries(spec.fields)) {
      if (access === undefined) continue;
      if (access !== 'read' && access !== 'write') {
        throw new TypeError(
          `defineRecordLens("${name}").fields["${key}"] must be "read" or "write".`
        );
      }
      fields.set(key, access);
    }
  }

  const scopeTags = validateScopeTags(
    spec.scopeTags,
    `defineRecordLens("${name}")`
  );
  const internal: InternalRecordSetLens = Object.freeze({
    ...(spec.admitWrite
      ? {
          admitWrite: spec.admitWrite as InternalRecordSetLens['admitWrite'],
        }
      : {}),
    ...(spec.allowCreate !== undefined
      ? { allowCreate: spec.allowCreate }
      : {}),
    ...(spec.allowDelete !== undefined
      ? { allowDelete: spec.allowDelete }
      : {}),
    ...(fields ? { fields } : {}),
    name,
    ...(spec.prepareCreate
      ? {
          prepareCreate:
            spec.prepareCreate as unknown as InternalRecordSetLens['prepareCreate'],
        }
      : {}),
    readOnly: spec.readOnly === true,
    ...(scopeTags ? { scopeTags } : {}),
    ...(spec.where
      ? { where: spec.where as InternalRecordSetLens['where'] }
      : {}),
  });

  const handle: EditorRecordSetLens = Object.freeze({
    name,
    '~recordLens.handle': true as const,
  });

  RECORD_LENS_INTERNALS.set(handle, internal);

  return handle;
};

const normalizeHoistSpec = (
  hoist: string | EditorLensHoistSpec | undefined
): InternalLensHoist | undefined => {
  if (hoist === undefined) return undefined;
  if (typeof hoist === 'string') {
    if (hoist.length === 0) {
      throw new TypeError(
        'defineLens.blocks.hoist must be a non-empty element id string or hoist spec.'
      );
    }

    return Object.freeze({
      id: hoist,
      mode: 'container' as const,
      protectAnchor: false,
    });
  }
  if (!isRecord(hoist)) {
    throw new TypeError(
      'defineLens.blocks.hoist must be a non-empty element id string or hoist spec.'
    );
  }

  assertClosedKeys(hoist, HOIST_SPEC_KEYS, 'defineLens.blocks.hoist');
  const rawId = hoist.id;

  if (typeof rawId !== 'string' || rawId.length === 0) {
    throw new TypeError(
      'defineLens.blocks.hoist.id must be a non-empty element id string.'
    );
  }

  const rawMode = hoist.mode ?? 'auto';

  if (rawMode !== 'auto' && rawMode !== 'container' && rawMode !== 'section') {
    throw new TypeError(
      `defineLens.blocks.hoist.mode must be "auto", "container", or "section" (got ${String(rawMode)}).`
    );
  }

  const rawProtect = 'protectAnchor' in hoist ? hoist.protectAnchor : undefined;

  validateBooleanOption(rawProtect, 'defineLens.blocks.hoist.protectAnchor');
  const rawRange = 'range' in hoist ? hoist.range : undefined;

  validateFunctionOption(rawRange, 'defineLens.blocks.hoist.range');

  if (rawMode === 'container' && rawRange !== undefined) {
    throw new TypeError(
      'defineLens.blocks.hoist with mode "container" cannot specify "range".'
    );
  }
  if (rawMode === 'section' && rawRange === undefined) {
    throw new TypeError(
      'defineLens.blocks.hoist with mode "section" requires a "range" resolver.'
    );
  }

  return Object.freeze({
    id: rawId,
    mode: rawMode,
    protectAnchor: rawProtect ?? rawMode !== 'container',
    ...(rawRange ? { range: rawRange } : {}),
  });
};

const normalizeBlocksSpec = (
  blocks: EditorLensBlocksSpec | undefined
): InternalLensStage['blocks'] => {
  if (blocks === undefined) return undefined;
  if (!isRecord(blocks)) {
    throw new TypeError('defineLens({ blocks }) must be an object.');
  }

  assertClosedKeys(blocks, BLOCKS_SPEC_KEYS, 'defineLens.blocks');
  validateFunctionOption(blocks.admitWrite, 'defineLens.blocks.admitWrite');
  validateFunctionOption(blocks.canInsert, 'defineLens.blocks.canInsert');
  validateFunctionOption(blocks.canRemove, 'defineLens.blocks.canRemove');
  validateFunctionOption(
    blocks.prepareInsert,
    'defineLens.blocks.prepareInsert'
  );
  validateBooleanOption(blocks.readOnly, 'defineLens.blocks.readOnly');
  validateFunctionOption(blocks.select, 'defineLens.blocks.select');
  validateFunctionOption(blocks.where, 'defineLens.blocks.where');
  validateFunctionOption(blocks.writable, 'defineLens.blocks.writable');

  if (blocks.select !== undefined && blocks.where !== undefined) {
    throw new TypeError(
      'defineLens.blocks cannot specify both "select" and "where".'
    );
  }

  const hoist = normalizeHoistSpec(blocks.hoist);

  return Object.freeze({
    ...(blocks.admitWrite ? { admitWrite: blocks.admitWrite } : {}),
    ...(blocks.canInsert ? { canInsert: blocks.canInsert } : {}),
    ...(blocks.canRemove ? { canRemove: blocks.canRemove } : {}),
    ...(hoist ? { hoist } : {}),
    ...(blocks.prepareInsert ? { prepareInsert: blocks.prepareInsert } : {}),
    readOnly: blocks.readOnly === true,
    ...(blocks.select ? { select: blocks.select } : {}),
    ...(blocks.where ? { where: blocks.where } : {}),
    ...(blocks.writable ? { writable: blocks.writable } : {}),
  });
};

const normalizeElementsSpec = <TPrepared>(
  elements: EditorLensElementsSpec<TPrepared> | undefined
): InternalLensStage['elements'] => {
  if (elements === undefined) return undefined;
  if (!isRecord(elements)) {
    throw new TypeError('defineLens({ elements }) must be an object.');
  }

  assertClosedKeys(elements, ELEMENTS_SPEC_KEYS, 'defineLens.elements');
  if (typeof elements.where !== 'function') {
    throw new TypeError('defineLens.elements.where must be a function.');
  }

  return Object.freeze({
    where: elements.where as (
      element: ReadElement,
      ctx: LensElementContext
    ) => boolean,
  });
};

const normalizeRootsSpec = <TPrepared>(
  roots: EditorLensRootsSpec<TPrepared> | undefined
): InternalLensStage['roots'] => {
  if (roots === undefined) return undefined;
  if (!isRecord(roots)) {
    throw new TypeError('defineLens({ roots }) must be an object.');
  }

  assertClosedKeys(roots, ROOTS_SPEC_KEYS, 'defineLens.roots');
  validateBooleanOption(roots.allowCreate, 'defineLens.roots.allowCreate');
  validateBooleanOption(roots.allowDelete, 'defineLens.roots.allowDelete');

  let allow: (root: RootKey, ctx: LensReadContext) => boolean;

  if (typeof roots.allow === 'function') {
    allow = roots.allow as (root: RootKey, ctx: LensReadContext) => boolean;
  } else if (Array.isArray(roots.allow)) {
    const allowed = new Set<string>();

    for (const root of roots.allow) {
      if (typeof root !== 'string' || root.length === 0) {
        throw new TypeError(
          'defineLens.roots.allow array entries must be non-empty root keys.'
        );
      }
      allowed.add(root);
    }
    allow = (root) => allowed.has(root);
  } else {
    throw new TypeError(
      'defineLens.roots.allow must be an array of root keys or a predicate function.'
    );
  }

  return Object.freeze({
    allow,
    allowCreate: roots.allowCreate === true,
    allowDelete: roots.allowDelete === true,
  });
};

const normalizeRecordsSpec = (
  records: EditorLensRecordsSpec | undefined
): InternalLensStage['records'] => {
  if (records === undefined) return undefined;
  if (!isRecord(records)) {
    throw new TypeError('defineLens({ records }) must be an object.');
  }

  assertClosedKeys(records, RECORDS_SPEC_KEYS, 'defineLens.records');

  const defaultAccess = records.defaultAccess ?? 'deny';

  if (
    defaultAccess !== 'deny' &&
    defaultAccess !== 'passthrough' &&
    defaultAccess !== 'read-only'
  ) {
    throw new TypeError(
      `Unsupported defineLens.records.defaultAccess "${String(defaultAccess)}".`
    );
  }

  const sets = new Map<string, InternalRecordSetLens>();

  if (records.sets !== undefined) {
    if (!Array.isArray(records.sets)) {
      throw new TypeError('defineLens.records.sets must be an array.');
    }
    for (const rule of records.sets) {
      const internal = RECORD_LENS_INTERNALS.get(rule);

      if (!internal) {
        throw new TypeError(
          'defineLens.records.sets entries must be created with defineRecordLens().'
        );
      }
      if (sets.has(internal.name)) {
        throw new TypeError(
          `Duplicate record lens for set "${internal.name}" in defineLens.records.sets.`
        );
      }
      sets.set(internal.name, internal);
    }
  }

  return Object.freeze({
    defaultAccess,
    sets,
  });
};

const normalizeTextSpec = <TPrepared>(
  text: EditorLensTextSpec<TPrepared> | undefined
): InternalLensStage['text'] => {
  if (text === undefined) return undefined;
  if (!isRecord(text)) {
    throw new TypeError('defineLens({ text }) must be an object.');
  }

  assertClosedKeys(text, TEXT_SPEC_KEYS, 'defineLens.text');
  if (typeof text.mask !== 'function') {
    throw new TypeError('defineLens.text.mask must be a function.');
  }

  return Object.freeze({
    mask: text.mask as (
      text: string,
      element: ReadElement,
      ctx: LensReadContext
    ) => readonly EditorLensTextMask[],
  });
};

/** Define a frozen, composable bidirectional editor view lens. */
export const defineLens = <TPrepared = undefined>(
  spec: EditorLensSpec<TPrepared>
): EditorLens => {
  if (!isRecord(spec)) {
    throw new TypeError('defineLens(spec) requires an object spec.');
  }

  assertClosedKeys(spec, LENS_SPEC_KEYS, 'defineLens');
  if (spec.name !== undefined && typeof spec.name !== 'string') {
    throw new TypeError('defineLens.name must be a string.');
  }
  validateFunctionOption(spec.prepare, 'defineLens.prepare');
  validateBooleanOption(spec.readOnly, 'defineLens.readOnly');

  const blocks = normalizeBlocksSpec(
    spec.blocks as EditorLensBlocksSpec | undefined
  );
  const elements = normalizeElementsSpec(spec.elements);
  const roots = normalizeRootsSpec(spec.roots);
  const records = normalizeRecordsSpec(spec.records);
  const scopeTags = validateScopeTags(spec.scopeTags, 'defineLens');
  const text = normalizeTextSpec(spec.text);

  const stateFields =
    spec.stateFields ??
    (records !== undefined || scopeTags !== undefined ? 'deny' : 'passthrough');

  if (
    stateFields !== 'deny' &&
    stateFields !== 'passthrough' &&
    stateFields !== 'read-only'
  ) {
    throw new TypeError(
      `Unsupported defineLens.stateFields "${String(stateFields)}".`
    );
  }

  const stage: InternalLensStage = Object.freeze({
    ...(blocks ? { blocks } : {}),
    ...(elements ? { elements } : {}),
    name: spec.name,
    ...(spec.prepare ? { prepare: spec.prepare } : {}),
    readOnly: spec.readOnly === true,
    ...(records ? { records } : {}),
    ...(roots ? { roots } : {}),
    ...(scopeTags ? { scopeTags } : {}),
    stateFields,
    ...(text ? { text } : {}),
  });

  const handle: EditorLens = Object.freeze({
    name: spec.name,
    '~lens.handle': true as const,
  });

  LENS_INTERNALS.set(
    handle,
    Object.freeze({
      name: spec.name,
      readOnly: stage.readOnly,
      stages: Object.freeze([stage]),
    })
  );

  return handle;
};

/** Runtime type guard for `EditorLens` handles created with `defineLens` or `composeLenses`. */
export const isEditorLens = (value: unknown): value is EditorLens =>
  typeof value === 'object' &&
  value !== null &&
  LENS_INTERNALS.has(value as EditorLens);

/** Read normalized internal stages for a verified `EditorLens` handle. */
export const getInternalEditorLens = (lens: EditorLens): InternalEditorLens => {
  const internal = LENS_INTERNALS.get(lens);

  if (!internal) {
    throw new TypeError(
      'Invalid lens handle. Create lenses with defineLens() or composeLenses().'
    );
  }

  return internal;
};

/**
 * Compose two or more lenses monotonically from outer to inner: `inner` sees
 * only what `outer` exposes, and every write must satisfy both `inner` and `outer`.
 */
export const composeLenses = (
  outer: EditorLens,
  inner: EditorLens,
  ...rest: readonly EditorLens[]
): EditorLens => {
  const inputs = [outer, inner, ...rest];
  const stages: InternalLensStage[] = [];
  const names: string[] = [];
  let readOnly = false;

  for (const lens of inputs) {
    const internal = getInternalEditorLens(lens);

    if (internal.readOnly) readOnly = true;
    if (internal.name) names.push(internal.name);
    stages.push(...internal.stages);
  }

  const name = names.length > 0 ? names.join('>') : undefined;
  const handle: EditorLens = Object.freeze({
    name,
    '~lens.handle': true as const,
  });

  LENS_INTERNALS.set(
    handle,
    Object.freeze({
      name,
      readOnly,
      stages: Object.freeze(stages),
    })
  );

  return handle;
};

/** Attach internal sensitivity metadata to a single-stage `EditorLens` handle. */
export const attachLensSensitivity = (
  lens: EditorLens,
  sensitivity: InternalLensSensitivity
): EditorLens => {
  const internal = getInternalEditorLens(lens);
  const stages = Object.freeze(
    internal.stages.map((stage) =>
      Object.freeze({
        ...stage,
        sensitivity,
      })
    )
  );
  const handle: EditorLens = Object.freeze({
    name: internal.name,
    '~lens.handle': true as const,
  });

  LENS_INTERNALS.set(
    handle,
    Object.freeze({
      name: internal.name,
      readOnly: internal.readOnly,
      stages,
    })
  );

  return handle;
};
