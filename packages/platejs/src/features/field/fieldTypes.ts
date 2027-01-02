import type { DocumentJSON, ElementNode, NodeJSON } from '../../core';

type Path = readonly number[];

/** Supported field input kinds available for inline form fields. */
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

/** What a field collects, which fixes the shape of its value. */
export type FieldKind = (typeof FIELD_KINDS)[number];

/**
 * A value a field stores: a string, a finite number, a boolean or an array of
 * option values.
 */
export type FieldValue = boolean | number | readonly string[] | string;

/** One answer a `choice` or `multiple` field offers. The field stores `value`. */
export type FieldOption = Readonly<{
  label: string;
  value: string;
}>;

/** How a condition judges the value of the field it names. */
export type FieldTest =
  | 'above'
  | 'below'
  | 'blank'
  | 'equals'
  | 'filled'
  | 'includes'
  | 'not-equals'
  | 'not-includes';

/**
 * One test on another field's answer: the field whose `fieldId` is `ref`
 * passes `test`. Every test but `filled` and `blank` compares against `value`.
 */
export type FieldConditionTest = Readonly<{
  ref: string;
  test: FieldTest;
  value?: boolean | number | string;
}>;

/**
 * When a field applies: one test on another field's answer, or a list of two
 * or more tests where every test (`all`) or any test (`any`) must hold.
 */
export type FieldCondition =
  | FieldConditionTest
  | Readonly<{ all: readonly FieldConditionTest[] }>
  | Readonly<{ any: readonly FieldConditionTest[] }>;

/** What a read finds wrong with a field. */
export type FieldProblem =
  | 'answer-conflict'
  | 'condition-loop'
  | 'invalid-value'
  | 'missing-target'
  | 'name-conflict'
  | 'unsupported-test';

/** A field: an inline void that collects one value of its `kind`. */
export type FieldElement = ElementNode & {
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
};

/** What `insert` takes: a field's kind, role and label, with its settings. */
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

/** What `update` changes. An optional setting given as `undefined` is removed. */
export type FieldPatch = Partial<FieldSettings>;

/** Minimal field schema shape used when validating field values. */
export type FieldShape = Readonly<{
  kind: FieldKind;
  max?: number;
  min?: number;
  options?: readonly FieldOption[];
  value?: FieldValue;
}>;

/** A field as the plugin reads it, with what the read finds wrong with it. */
export type FieldRead = Readonly<{
  applies: boolean | null;
  fieldId: string;
  node: FieldElement;
  problems: readonly FieldProblem[];
}>;

/** Live editor access flags for one field chip. */
export type FieldAccess = Readonly<{
  locked: boolean;
  waitsForReview: boolean;
}>;

/** One role's field values, keyed by `fieldId`. */
export type FieldSubmission = Readonly<{
  role: string;
  values: Readonly<Record<string, FieldValue>>;
}>;

/** Why `applyFieldValues` or `startFieldValues` refused a template, submission or start. */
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

/** Outcome of applying or starting field submissions on a document. */
export type FieldApplyResult<D extends DocumentJSON | readonly NodeJSON[]> =
  | Readonly<{ document: D; ok: true; pending: readonly string[] }>
  | Readonly<{
      ok: false;
      refusals: readonly [FieldRefusal, ...FieldRefusal[]];
    }>;

/** Typed answer or conflict entry read for a named field. */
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

/** Summary record describing a field's identity, role, kind, and constraints. */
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

/** Violation reported when a document edit alters or drops a preserved field. */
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

/** Configuration options for the inline form field plugin. */
export interface FieldPluginOptions {
  readonly type?: string;
  readonly component?: unknown;
  readonly initialState?: Readonly<{ fillRole?: string | null }>;
  readonly [key: string]: unknown;
}
