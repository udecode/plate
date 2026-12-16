import {
  cloneValue,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  escapeHtmlAttr,
  isElementNode,
  type Path,
  pluginNodeType,
} from '../../core';

export const FIELD_KINDS = [
  'checkbox',
  'choice',
  'date',
  'initials',
  'multiple',
  'number',
  'signature',
  'text',
] as const;

export type FieldKind = (typeof FIELD_KINDS)[number];

export type FieldValue = boolean | number | readonly string[] | string;

export type FieldOption = Readonly<{
  label: string;
  value: string;
}>;

export type FieldTest =
  | 'above'
  | 'below'
  | 'blank'
  | 'equals'
  | 'filled'
  | 'includes'
  | 'not-equals'
  | 'not-includes';

export const FIELD_TESTS: Readonly<Record<FieldKind, readonly FieldTest[]>> =
  Object.freeze({
    checkbox: ['equals', 'not-equals'],
    choice: ['filled', 'blank', 'equals', 'not-equals'],
    date: ['filled', 'blank', 'equals', 'not-equals', 'above', 'below'],
    initials: ['filled', 'blank'],
    multiple: ['filled', 'blank', 'includes', 'not-includes'],
    number: ['filled', 'blank', 'equals', 'not-equals', 'above', 'below'],
    signature: ['filled', 'blank'],
    text: ['filled', 'blank', 'equals', 'not-equals'],
  });

export type FieldConditionTest = Readonly<{
  ref: string;
  test: FieldTest;
  value?: boolean | number | string;
}>;

export type FieldCondition =
  | FieldConditionTest
  | Readonly<{ all: readonly FieldConditionTest[] }>
  | Readonly<{ any: readonly FieldConditionTest[] }>;

export type FieldProblem =
  | 'answer-conflict'
  | 'condition-loop'
  | 'invalid-value'
  | 'missing-target'
  | 'name-conflict'
  | 'unsupported-test';

export interface FieldElement extends ElementNode {
  readonly condition?: FieldCondition;
  readonly fieldId: string;
  readonly kind: FieldKind;
  readonly label: string;
  readonly max?: number;
  readonly min?: number;
  readonly name?: string;
  readonly options?: readonly FieldOption[];
  readonly required?: boolean;
  readonly role: string;
  readonly type: 'field';
  readonly value?: FieldValue;
  readonly wordInstruction?: string;
}

export type FieldSettings = Readonly<{
  condition?: FieldCondition;
  kind: FieldKind;
  label: string;
  max?: number;
  min?: number;
  name?: string;
  options?: readonly FieldOption[];
  required?: boolean;
  role: string;
  value?: FieldValue;
  wordInstruction?: string;
}>;

export type FieldPatch = Partial<FieldSettings>;

export type FieldShape = Readonly<{
  kind: FieldKind;
  max?: number;
  min?: number;
  options?: readonly FieldOption[];
  value?: FieldValue;
}>;

export type FieldRead = Readonly<{
  applies: boolean | null;
  fieldId: string;
  node: FieldElement;
  problems: readonly FieldProblem[];
}>;

export type FieldAccess = Readonly<{
  locked: boolean;
  waitsForReview: boolean;
}>;

export type FieldSubmission = Readonly<{
  role: string;
  values: Readonly<Record<string, FieldValue>>;
}>;

export type FieldRefusal =
  | Readonly<{
      code: 'answer-conflict';
      fieldIds: readonly string[];
      name: string;
      role: string;
    }>
  | Readonly<{ code: 'duplicate-role'; role: string }>
  | Readonly<{
      code: 'invalid-template';
      fieldId?: string;
      name?: string;
      path: Path;
      problem: FieldProblem | 'answered' | 'duplicate-id' | 'malformed';
      root?: string;
    }>
  | Readonly<{ code: 'invalid-submission'; index: number }>
  | Readonly<{
      code: 'invalid-value';
      fieldId: string;
      name?: string;
      role: string;
    }>
  | Readonly<{
      code: 'missing-required';
      fieldId: string;
      name?: string;
      role: string;
    }>
  | Readonly<{ code: 'skipped'; fieldId: string; name?: string; role: string }>
  | Readonly<{ code: 'unknown-field'; fieldId: string; role: string }>
  | Readonly<{ code: 'unknown-role'; role: string }>
  | Readonly<{
      code: 'waiting';
      fieldId: string;
      name?: string;
      role: string;
      waitsOn: string;
    }>
  | Readonly<{
      code: 'wrong-role';
      fieldId: string;
      name?: string;
      role: string;
    }>;

export type FieldApplyResult<D extends DocumentValue | readonly Descendant[]> =
  | Readonly<{ document: D; ok: true; pending: readonly string[] }>
  | Readonly<{
      ok: false;
      refusals: readonly [FieldRefusal, ...FieldRefusal[]];
    }>;

export type FieldAnswer =
  | Readonly<{ kind: 'checkbox'; value?: boolean }>
  | Readonly<{
      kind: 'choice' | 'date' | 'initials' | 'signature' | 'text';
      value?: string;
    }>
  | Readonly<{ kind: 'multiple'; value?: readonly string[] }>
  | Readonly<{ kind: 'number'; value?: number }>
  | Readonly<{ kind: FieldKind; problem: 'answer-conflict' }>
  | Readonly<{ problem: 'name-conflict' }>;

export type FieldManifestEntry = Readonly<{
  condition?: FieldCondition;
  fieldId: string;
  kind: FieldKind;
  label: string;
  name?: string;
  optionValues?: readonly string[];
  required?: boolean;
  role: string;
}>;

export type FieldPreservationViolation =
  | Readonly<{
      code: 'added-field';
      fieldId: string;
      kind: FieldKind;
      label: string;
      role: string;
    }>
  | Readonly<{
      after: FieldCondition | undefined;
      before: FieldCondition | undefined;
      code: 'condition-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: FieldKind;
      before: FieldKind;
      code: 'kind-changed';
      fieldId: string;
    }>
  | Readonly<{
      code: 'missing-field';
      fieldId: string;
      kind: FieldKind;
      label: string;
      role: string;
    }>
  | Readonly<{
      after: string | undefined;
      before: string | undefined;
      code: 'name-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: readonly string[];
      before: readonly string[];
      code: 'option-values-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: boolean;
      before: boolean;
      code: 'required-changed';
      fieldId: string;
    }>
  | Readonly<{
      after: string;
      before: string;
      code: 'role-changed';
      fieldId: string;
    }>;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isFieldKind = (value: unknown): value is FieldKind =>
  typeof value === 'string' &&
  (FIELD_KINDS as readonly string[]).includes(value);

const isValidIsoDate = (value: string): boolean => {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
};

export function fitsField(field: FieldShape, value: unknown): boolean {
  switch (field.kind) {
    case 'checkbox': {
      return typeof value === 'boolean';
    }
    case 'choice': {
      return (
        typeof value === 'string' &&
        (field.options ?? []).some((opt) => opt.value === value)
      );
    }
    case 'date': {
      return typeof value === 'string' && isValidIsoDate(value);
    }
    case 'initials':
    case 'signature':
    case 'text': {
      return typeof value === 'string';
    }
    case 'number': {
      return typeof value === 'number' && Number.isFinite(value);
    }
    case 'multiple': {
      if (!Array.isArray(value)) return false;
      const optionValues = new Set((field.options ?? []).map((o) => o.value));
      const seen = new Set<string>();
      for (const entry of value) {
        if (
          typeof entry !== 'string' ||
          !optionValues.has(entry) ||
          seen.has(entry)
        ) {
          return false;
        }
        seen.add(entry);
      }
      if (field.max !== undefined && value.length > field.max) return false;
      return true;
    }
    default: {
      return false;
    }
  }
}

export function fillsField(field: FieldShape, value: unknown): boolean {
  if (!fitsField(field, value)) return false;
  switch (field.kind) {
    case 'checkbox': {
      return value === true;
    }
    case 'choice':
    case 'date':
    case 'initials':
    case 'signature':
    case 'text': {
      return typeof value === 'string' && value.trim().length > 0;
    }
    case 'number': {
      return typeof value === 'number' && Number.isFinite(value);
    }
    case 'multiple': {
      if (!Array.isArray(value)) return false;
      const min = field.min ?? 1;
      return value.length >= min;
    }
    default: {
      return false;
    }
  }
}

function getDocumentRoots(
  source: DocumentValue | readonly Descendant[]
): ReadonlyArray<readonly Descendant[]> {
  if (Array.isArray(source)) return [source];
  const doc = source as DocumentValue;
  const lists: Array<readonly Descendant[]> = [doc.children];
  if (doc.roots) {
    for (const rootNodes of Object.values(doc.roots)) {
      if (Array.isArray(rootNodes)) lists.push(rootNodes);
    }
  }
  return lists;
}

function collectFields(
  source: DocumentValue | readonly Descendant[],
  fieldType = 'field'
): FieldElement[] {
  const out: FieldElement[] = [];
  const walk = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      if (
        node.type === fieldType &&
        typeof node.fieldId === 'string' &&
        isFieldKind(node.kind) &&
        typeof node.label === 'string' &&
        typeof node.role === 'string'
      ) {
        out.push(node as FieldElement);
      }
      walk(node.children);
    }
  };
  for (const list of getDocumentRoots(source)) {
    walk(list);
  }
  return out;
}

export function readFields(
  document: DocumentValue | readonly Descendant[],
  options?: Readonly<{ type?: string }>
): readonly FieldRead[] {
  const fieldType = options?.type ?? 'field';
  return collectFields(document, fieldType).map((node) => ({
    applies: true,
    fieldId: node.fieldId,
    node,
    problems: [],
  }));
}

export function readFieldAnswers(
  document: DocumentValue | readonly Descendant[],
  options?: Readonly<{ type?: string }>
): Readonly<Record<string, Readonly<Record<string, FieldAnswer>>>> {
  const fieldType = options?.type ?? 'field';
  const byRole: Record<string, Record<string, FieldAnswer>> = Object.create(
    null
  );
  for (const field of collectFields(document, fieldType)) {
    if (!field.name) continue;
    let roleMap = byRole[field.role];
    if (!roleMap) {
      roleMap = Object.create(null) as Record<string, FieldAnswer>;
      byRole[field.role] = roleMap;
    }
    const valid = field.value !== undefined && fitsField(field, field.value);
    roleMap[field.name] = (
      valid ? { kind: field.kind, value: field.value } : { kind: field.kind }
    ) as FieldAnswer;
  }
  return byRole;
}

export function fieldSubmission(
  template: DocumentValue | readonly Descendant[],
  role: string,
  values: Readonly<Record<string, FieldValue | null | undefined>>,
  options?: Readonly<{ type?: string }>
): FieldSubmission {
  const fieldType = options?.type ?? 'field';
  const mapped: Record<string, FieldValue> = Object.create(null);
  for (const field of collectFields(template, fieldType)) {
    if (
      field.role !== role ||
      field.name === undefined ||
      !Object.hasOwn(values, field.name)
    ) {
      continue;
    }
    const val = values[field.name];
    if (val !== null && val !== undefined) {
      mapped[field.fieldId] = Array.isArray(val) ? [...val] : val;
    }
  }
  return { role, values: mapped };
}

function replaceFieldValuesInNodes(
  nodes: readonly Descendant[],
  valuesById: ReadonlyMap<string, FieldValue>,
  fieldType: string
): Descendant[] {
  return nodes.map((node) => {
    if (!isElementNode(node)) return cloneValue(node);
    const nextChildren = replaceFieldValuesInNodes(
      node.children,
      valuesById,
      fieldType
    );
    if (
      node.type === fieldType &&
      typeof node.fieldId === 'string' &&
      valuesById.has(node.fieldId)
    ) {
      return {
        ...node,
        children: nextChildren,
        value: valuesById.get(node.fieldId),
      };
    }
    return { ...node, children: nextChildren };
  });
}

function buildUpdatedDocument<D extends DocumentValue | readonly Descendant[]>(
  template: D,
  valuesById: ReadonlyMap<string, FieldValue>,
  fieldType: string
): D {
  if (Array.isArray(template)) {
    return replaceFieldValuesInNodes(
      template,
      valuesById,
      fieldType
    ) as unknown as D;
  }
  const doc = template as DocumentValue;
  const nextRoots = doc.roots
    ? Object.fromEntries(
        Object.entries(doc.roots).map(([k, v]) => [
          k,
          replaceFieldValuesInNodes(v, valuesById, fieldType),
        ])
      )
    : undefined;
  return {
    ...doc,
    children: replaceFieldValuesInNodes(doc.children, valuesById, fieldType),
    ...(nextRoots ? { roots: nextRoots } : {}),
  } as unknown as D;
}

export function applyFieldValues<
  D extends DocumentValue | readonly Descendant[],
>(
  template: D,
  submissions: readonly FieldSubmission[],
  options?: Readonly<{ type?: string }>
): FieldApplyResult<D> {
  const fieldType = options?.type ?? 'field';
  const fields = collectFields(template, fieldType);
  const byId = new Map(fields.map((f) => [f.fieldId, f]));
  const roles = new Set(fields.map((f) => f.role));
  const settled = new Set<string>();
  const refusals: FieldRefusal[] = [];
  const appliedValues = new Map<string, FieldValue>();

  for (const submission of submissions) {
    if (!roles.has(submission.role)) {
      refusals.push({ code: 'unknown-role', role: submission.role });
      continue;
    }
    if (settled.has(submission.role)) {
      refusals.push({ code: 'duplicate-role', role: submission.role });
      continue;
    }
    settled.add(submission.role);
    for (const [fieldId, val] of Object.entries(submission.values)) {
      const field = byId.get(fieldId);
      if (!field) {
        refusals.push({
          code: 'unknown-field',
          fieldId,
          role: submission.role,
        });
        continue;
      }
      if (field.role !== submission.role) {
        refusals.push({
          code: 'wrong-role',
          fieldId,
          ...(field.name ? { name: field.name } : {}),
          role: submission.role,
        });
        continue;
      }
      if (!fitsField(field, val)) {
        refusals.push({
          code: 'invalid-value',
          fieldId,
          ...(field.name ? { name: field.name } : {}),
          role: submission.role,
        });
        continue;
      }
      appliedValues.set(fieldId, val);
    }
    for (const field of fields) {
      if (field.role !== submission.role || !field.required) continue;
      const val = appliedValues.get(field.fieldId) ?? field.value;
      if (!fillsField(field, val)) {
        refusals.push({
          code: 'missing-required',
          fieldId: field.fieldId,
          ...(field.name ? { name: field.name } : {}),
          role: submission.role,
        });
      }
    }
  }

  if (refusals.length > 0) {
    const [first, ...rest] = refusals;
    return { ok: false, refusals: [first, ...rest] };
  }

  const pending = [...roles].filter(
    (role) =>
      !settled.has(role) && fields.some((f) => f.role === role && f.required)
  );
  return {
    document: buildUpdatedDocument(template, appliedValues, fieldType),
    ok: true,
    pending,
  };
}

export function startFieldValues<
  D extends DocumentValue | readonly Descendant[],
>(
  template: D,
  submissions: readonly FieldSubmission[],
  start: FieldSubmission,
  options?: Readonly<{ type?: string }>
): FieldApplyResult<D> {
  const replayed = applyFieldValues(template, submissions, options);
  if (!replayed.ok) return replayed;
  const fieldType = options?.type ?? 'field';
  const fields = collectFields(replayed.document, fieldType);
  const byId = new Map(fields.map((f) => [f.fieldId, f]));
  const appliedValues = new Map<string, FieldValue>();
  const refusals: FieldRefusal[] = [];

  for (const [fieldId, val] of Object.entries(start.values)) {
    const field = byId.get(fieldId);
    if (!field) {
      refusals.push({ code: 'unknown-field', fieldId, role: start.role });
      continue;
    }
    if (field.role !== start.role) {
      refusals.push({
        code: 'wrong-role',
        fieldId,
        ...(field.name ? { name: field.name } : {}),
        role: start.role,
      });
      continue;
    }
    if (!fitsField(field, val)) {
      refusals.push({
        code: 'invalid-value',
        fieldId,
        ...(field.name ? { name: field.name } : {}),
        role: start.role,
      });
      continue;
    }
    appliedValues.set(fieldId, val);
  }

  if (refusals.length > 0) {
    const [first, ...rest] = refusals;
    return { ok: false, refusals: [first, ...rest] };
  }

  return {
    document: buildUpdatedDocument(replayed.document, appliedValues, fieldType),
    ok: true,
    pending: replayed.pending,
  };
}

export function extractFieldManifest(
  document: DocumentValue | readonly Descendant[],
  options?: Readonly<{ type?: string }>
): readonly FieldManifestEntry[] {
  const fields = readFields(document, options);
  const seen = new Set<string>();
  const out: FieldManifestEntry[] = [];
  for (const { fieldId, node } of fields) {
    if (seen.has(fieldId)) continue;
    seen.add(fieldId);
    out.push({
      ...(node.condition !== undefined ? { condition: node.condition } : {}),
      fieldId,
      kind: node.kind,
      label: node.label,
      ...(node.name !== undefined ? { name: node.name } : {}),
      ...(node.options !== undefined
        ? { optionValues: node.options.map((o) => o.value) }
        : {}),
      ...(node.required !== undefined ? { required: node.required } : {}),
      role: node.role,
    });
  }
  return out;
}

export function assertPreservedFieldIds(
  before: DocumentValue | readonly Descendant[],
  after: DocumentValue | readonly Descendant[],
  options?: Readonly<{
    allowAdded?: boolean;
    allowRemovedFieldIds?: readonly string[];
    type?: string;
  }>
):
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; violations: readonly FieldPreservationViolation[] }> {
  const typeOpt =
    options?.type === undefined ? undefined : { type: options.type };
  const beforeEntries = extractFieldManifest(before, typeOpt);
  const afterEntries = extractFieldManifest(after, typeOpt);
  const allowAdded = options?.allowAdded ?? true;
  const allowRemoved = new Set(options?.allowRemovedFieldIds);
  const beforeById = new Map(beforeEntries.map((e) => [e.fieldId, e]));
  const afterById = new Map(afterEntries.map((e) => [e.fieldId, e]));
  const violations: FieldPreservationViolation[] = [];

  for (const b of beforeEntries) {
    const a = afterById.get(b.fieldId);
    if (!a) {
      if (!allowRemoved.has(b.fieldId)) {
        violations.push({
          code: 'missing-field',
          fieldId: b.fieldId,
          kind: b.kind,
          label: b.label,
          role: b.role,
        });
      }
      continue;
    }
    if (a.kind !== b.kind) {
      violations.push({
        after: a.kind,
        before: b.kind,
        code: 'kind-changed',
        fieldId: b.fieldId,
      });
    }
    if (a.role !== b.role) {
      violations.push({
        after: a.role,
        before: b.role,
        code: 'role-changed',
        fieldId: b.fieldId,
      });
    }
    if ((a.required ?? false) !== (b.required ?? false)) {
      violations.push({
        after: a.required ?? false,
        before: b.required ?? false,
        code: 'required-changed',
        fieldId: b.fieldId,
      });
    }
    if (a.name !== b.name) {
      violations.push({
        after: a.name,
        before: b.name,
        code: 'name-changed',
        fieldId: b.fieldId,
      });
    }
  }
  if (!allowAdded) {
    for (const a of afterEntries) {
      if (!beforeById.has(a.fieldId)) {
        violations.push({
          code: 'added-field',
          fieldId: a.fieldId,
          kind: a.kind,
          label: a.label,
          role: a.role,
        });
      }
    }
  }
  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

export interface FieldPluginOptions {
  readonly component?: unknown;
  readonly initialState?: Readonly<{ fillRole?: string | null }>;
  readonly [key: string]: unknown;
}

const defaultFieldOptions: FieldPluginOptions = {};

export const BaseFieldPlugin = definePlugin({
  __nodeType: pluginNodeType<FieldElement>(),
  api: ({ editor }) => ({
    conditionTargets: (fieldId: string): readonly string[] =>
      readFields(editor.read.value())
        .map((entry) => entry.fieldId)
        .filter((id) => id !== fieldId),
    field: (fieldId: string): FieldRead | null =>
      readFields(editor.read.value()).find(
        (entry) => entry.fieldId === fieldId
      ) ?? null,
    fields: (): readonly FieldRead[] => readFields(editor.read.value()),
    submission: (role: string): FieldSubmission => {
      const values: Record<string, FieldValue> = Object.create(null);
      for (const { fieldId, node } of readFields(editor.read.value())) {
        if (node.role === role && node.value !== undefined) {
          values[fieldId] = Array.isArray(node.value)
            ? [...node.value]
            : node.value;
        }
      }
      return { role, values };
    },
  }),
  commands: ({ editor }) => ({
    insert: (
      settings: FieldSettings & Readonly<{ fieldId?: string }>,
      _options?: Readonly<{ select?: boolean; [key: string]: unknown }>
    ): boolean => {
      const node: FieldElement = {
        ...settings,
        children: [{ text: '' }],
        fieldId: settings.fieldId ?? `field-${Date.now()}`,
        type: 'field',
      };
      const committed = editor.tx((tx) => {
        tx.insertNodes([], editor.read.blockCount(), [
          { children: [node], type: 'paragraph' },
        ]);
      });
      return committed !== null;
    },
    update: (fieldId: string, patch: FieldPatch): boolean => {
      const walkFind = (
        nodes: readonly Descendant[],
        prefix: Path
      ): Path | null => {
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          if (!isElementNode(n)) continue;
          const p = [...prefix, i];
          if (n.type === 'field' && n.fieldId === fieldId) return p;
          const found = walkFind(n.children, p);
          if (found) return found;
        }
        return null;
      };
      const path = walkFind(editor.read.children(), []);
      if (!path) return false;
      const committed = editor.tx((tx) => {
        tx.setNodeProps(path, patch);
      });
      return committed !== null;
    },
  }),
  dom: {
    element: (el) => ({
      attrs: {
        'data-field-id': typeof el.fieldId === 'string' ? el.fieldId : '',
        'data-field-kind': typeof el.kind === 'string' ? el.kind : 'text',
        'data-field-name': typeof el.name === 'string' ? el.name : '',
      },
      tag: 'span',
      void: true,
    }),
  },
  key: 'field',
  node: { inline: true, type: 'field', void: true },
  options: defaultFieldOptions,
  renderStatic: (node) => {
    const f = node as FieldElement;
    return `<span data-field-name="${escapeHtmlAttr(f.name ?? '')}" data-field-kind="${escapeHtmlAttr(f.kind ?? 'text')}"></span>`;
  },
  stateFields: () => ({
    fillRole: null as string | null,
  }),
});
