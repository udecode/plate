import { cloneValue, sameValue } from './clone';
import type { CompiledSchema } from './schema';
import type { DocumentValue, Step } from './types';

type RecordWrite = Extract<Step, { kind: 'recordOp' }>;
type InkValidator = (
  doc: DocumentValue,
  writes: readonly RecordWrite[],
  actor: string
) => boolean;

// The sync server only loads the Ink codec when its editor installs Ink.
export const inkValidators =
  /*#__PURE__*/
  new WeakMap<CompiledSchema, InkValidator>();
const digitizations =
  /*#__PURE__*/
  new WeakMap<object, { id: string; value: unknown }>();

export function recordInkDigitization(doc: DocumentValue, id: string) {
  const value = doc.records?.['ink-digitized']?.[id];
  if (value && typeof value === 'object') {
    digitizations.set(value, { id, value: cloneValue(value) });
  }
}

export function isPluginDigitization(doc: DocumentValue, step: Step) {
  if (step.kind !== 'recordOp' || step.collection !== 'ink-digitized') {
    return false;
  }
  const value = doc.records?.['ink-digitized']?.[step.id];
  if (!value || typeof value !== 'object') return false;
  const proof = digitizations.get(value);
  return (
    proof?.id === step.id &&
    sameValue(proof.value, step.next) &&
    sameValue(value, step.next)
  );
}

export const isInkWrite = (step: Step): step is RecordWrite =>
  step.kind === 'recordOp' &&
  (step.collection === 'ink-marks' ||
    step.collection === 'ink-copies' ||
    step.collection === 'ink-digitized');

export function allowSuggestedInk(
  schema: CompiledSchema | undefined,
  doc: DocumentValue,
  steps: readonly Step[],
  actor: string,
  provenDigitization: (step: Step) => boolean
): boolean {
  const writes = steps.filter(isInkWrite);
  if (!writes.length) return true;

  if (
    !schema ||
    !actor ||
    writes.some(
      (step) => step.collection === 'ink-digitized' && !provenDigitization(step)
    )
  ) {
    return false;
  }
  return inkValidators.get(schema)?.(doc, writes, actor) === true;
}
