import {
  formatFormulaScalar,
  isBlockedPropertyKey,
  normalizeCanonicalScalar,
  type FormulaLimits,
  type FormulaScalar,
} from '../records/scalars';
import { conditionsFor, isSafeScalarValue } from './conditions';
import type {
  PortalActor,
  PortalDefinition,
  PortalIntakeEvaluation,
  PortalIntakeFieldState,
} from './model';

/** Evaluates intake form state from `portal`, `actor`, `draftValues`, `limits` deterministically in the edge-safe engine. */
export function evaluateIntakeFormState(
  portal: PortalDefinition,
  actor: PortalActor,
  draftValues: Readonly<Record<string, unknown>>,
  limits?: FormulaLimits
): PortalIntakeEvaluation {
  const specs = new Map(
    portal.intake?.fields.map((spec) => [spec.columnId, spec])
  );
  const { check, test } = conditionsFor(actor, { limits });
  const form: Record<string, FormulaScalar> = Object.create(null);
  // A condition sees a locked value even before the turn of its field.
  for (const [id, { defaultValue, locked }] of specs) {
    form[id] = locked ? normalizeCanonicalScalar(defaultValue) : null;
  }
  const fieldErrors: Record<string, string> = Object.create(null);
  const hiddenSubmittedColumns: string[] = [];
  const lockedTamperedColumns: string[] = [];
  const states = new Map<string, PortalIntakeFieldState>();

  /** Reads what somebody typed into a field, or else its default. */
  const settle = (id: string): FormulaScalar => {
    const { defaultValue, locked } = specs.get(id) ?? {};
    const preset = normalizeCanonicalScalar(defaultValue);
    const draft = draftValues[id];
    const isSafe = isSafeScalarValue(draft);
    const value = isSafe ? normalizeCanonicalScalar(draft) : null;
    if (locked) {
      const isSame =
        isSafe && formatFormulaScalar(value) === formatFormulaScalar(preset);
      if (Object.hasOwn(draftValues, id) && !isSame) {
        lockedTamperedColumns.push(id);
        fieldErrors[id] = 'Field is locked';
      }
      return preset;
    }
    if (!Object.hasOwn(draftValues, id) || draft === undefined) return preset;
    if (!isSafe) fieldErrors[id] = 'Invalid scalar value';
    return value;
  };
  const started = new Set<string>();
  /** The fields that a condition reads come before its own. */
  const visit = (id: string): void => {
    const spec = specs.get(id);
    if (!spec || started.has(id)) return;
    started.add(id);
    const { label = id, options, requiredWhen, visibleWhen } = spec;
    for (const condition of [visibleWhen, requiredWhen]) {
      const checked = condition && check(condition, ['user', 'form']);
      if (!checked || !checked.ok) continue;
      for (const other of checked.referencedFormColumns) visit(other);
    }
    const visible = !visibleWhen || test(visibleWhen, { form }) === true;
    form[id] = visible ? settle(id) : null;
    const value = form[id];
    if (!visible && Object.hasOwn(draftValues, id)) {
      hiddenSubmittedColumns.push(id);
    }
    // A blank counts as zero here, so that it can't end an `||`. An error makes the field required.
    const required =
      visible &&
      (spec.required === true ||
        (!!requiredWhen && test(requiredWhen, { form }, false) !== false));
    const isEmpty =
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0);
    if (required && isEmpty) fieldErrors[id] ??= `${label} is required`;
    else if (
      !isEmpty &&
      options?.length &&
      !options.includes(formatFormulaScalar(value))
    ) {
      fieldErrors[id] ??= `Value must be one of: ${options.join(', ')}`;
    }
    states.set(id, {
      columnId: id,
      ...(fieldErrors[id] ? { error: fieldErrors[id] } : {}),
      helperText: spec.helperText,
      label,
      locked: spec.locked === true,
      options,
      placeholder: spec.placeholder,
      required,
      value,
      visible,
    });
  };
  for (const id of specs.keys()) visit(id);

  const unknownSubmittedColumns = Object.keys(draftValues).filter(
    (key) =>
      isBlockedPropertyKey(key) ||
      !(specs.has(key) || portal.rowOwnerColumns?.includes(key))
  );
  return {
    effectiveValues: form,
    fieldErrors,
    fields: [...specs.keys()].flatMap((id) => states.get(id) ?? []),
    hiddenSubmittedColumns,
    lockedTamperedColumns,
    ok:
      Object.keys(fieldErrors).length === 0 &&
      hiddenSubmittedColumns.length === 0 &&
      unknownSubmittedColumns.length === 0,
    unknownSubmittedColumns,
  };
}
