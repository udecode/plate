import { isPlainRecord } from '../../internal/engine-kit';
import {
  validateStarterId,
  stripControlChars,
  canonicalizeStarterJson,
} from './validation';

interface StarterQuestionnaireOption {
  readonly description?: string;
  readonly label: string;
  readonly value: string;
}

interface StarterQuestionnaireQuestion {
  readonly allowFreeText?: boolean;
  readonly description?: string;
  readonly id: string;
  readonly mode: 'multi' | 'single';
  readonly options: readonly StarterQuestionnaireOption[];
  readonly question: string;
  readonly required?: boolean;
}

/** Multi-question human-in-the-loop prompt specification produced by the ask_user tool. */
export interface StarterQuestionnaireSpec {
  readonly questions: readonly StarterQuestionnaireQuestion[];
  readonly title?: string;
}

export interface StarterQuestionnaireAnswerItem {
  readonly freeText?: string;
  readonly questionId: string;
  readonly selectedValues: readonly string[];
}

/** Validated user answers submitted to resolve a pending ask_user tool call. */
export interface StarterQuestionnaireSubmission {
  readonly answers: readonly StarterQuestionnaireAnswerItem[];
  readonly toolCallId: string;
}

function computeSyncFnvHex(input: string): string {
  let h1 = 0x81_1c_9d_c5;
  let h2 = 0x9e_37_79_b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01_00_01_93);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x01_00_01_93);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0')
  );
}

function validateQuestionnaireSpec(
  input: unknown
):
  | { readonly ok: true; readonly spec: StarterQuestionnaireSpec }
  | { readonly ok: false; readonly reason: string } {
  if (!isPlainRecord(input)) {
    return { ok: false, reason: 'invalid-questionnaire-spec' };
  }
  if (!Array.isArray(input.questions)) {
    return { ok: false, reason: 'questions-must-be-array' };
  }
  if (input.questions.length === 0 || input.questions.length > 16) {
    return { ok: false, reason: 'questions-count-out-of-range' };
  }
  const seenQuestionIds = new Set<string>();
  const questions: StarterQuestionnaireQuestion[] = [];
  for (const rawQ of input.questions) {
    if (!isPlainRecord(rawQ)) {
      return { ok: false, reason: 'invalid-question-entry' };
    }
    const idCheck = validateStarterId(rawQ.id);
    if (!idCheck.ok || seenQuestionIds.has(idCheck.id)) {
      return { ok: false, reason: 'invalid-or-duplicate-question-id' };
    }
    seenQuestionIds.add(idCheck.id);
    if (typeof rawQ.question !== 'string') {
      return { ok: false, reason: 'invalid-question-text' };
    }
    const questionText = stripControlChars(rawQ.question).trim();
    if (!questionText || questionText.length > 500) {
      return { ok: false, reason: 'question-text-out-of-range' };
    }
    const mode =
      rawQ.mode === 'multi'
        ? 'multi'
        : rawQ.mode === 'single'
          ? 'single'
          : null;
    if (!mode) {
      return { ok: false, reason: 'invalid-question-mode' };
    }
    if (
      !Array.isArray(rawQ.options) ||
      rawQ.options.length === 0 ||
      rawQ.options.length > 20
    ) {
      return { ok: false, reason: 'options-count-out-of-range' };
    }
    const seenOptionValues = new Set<string>();
    const options: StarterQuestionnaireOption[] = [];
    for (const rawOpt of rawQ.options) {
      if (!isPlainRecord(rawOpt)) {
        return { ok: false, reason: 'invalid-option-entry' };
      }
      if (
        typeof rawOpt.value !== 'string' ||
        typeof rawOpt.label !== 'string'
      ) {
        return { ok: false, reason: 'invalid-option-fields' };
      }
      const optValue = stripControlChars(rawOpt.value).trim();
      const optLabel = stripControlChars(rawOpt.label).trim();
      if (
        !optValue ||
        optValue.length > 120 ||
        !optLabel ||
        optLabel.length > 200
      ) {
        return { ok: false, reason: 'option-length-out-of-range' };
      }
      if (seenOptionValues.has(optValue)) {
        return { ok: false, reason: 'duplicate-option-value' };
      }
      seenOptionValues.add(optValue);
      const description =
        typeof rawOpt.description === 'string'
          ? stripControlChars(rawOpt.description).trim().slice(0, 280)
          : undefined;
      options.push({
        ...(description ? { description } : {}),
        label: optLabel,
        value: optValue,
      });
    }
    const description =
      typeof rawQ.description === 'string'
        ? stripControlChars(rawQ.description).trim().slice(0, 400)
        : undefined;
    questions.push({
      allowFreeText: rawQ.allowFreeText === true,
      ...(description ? { description } : {}),
      id: idCheck.id,
      mode,
      options,
      question: questionText,
      required: rawQ.required !== false,
    });
  }
  const title =
    typeof input.title === 'string'
      ? stripControlChars(input.title).trim().slice(0, 160)
      : undefined;
  return {
    ok: true,
    spec: {
      questions,
      ...(title ? { title } : {}),
    },
  };
}

/** Validates and normalizes raw ask_user tool call arguments into a questionnaire specification. */
export function fromAskUserToolInput(
  input: unknown
):
  | { readonly ok: true; readonly spec: StarterQuestionnaireSpec }
  | { readonly ok: false; readonly reason: string } {
  if (!isPlainRecord(input) || !Array.isArray(input.questions)) {
    return { ok: false, reason: 'invalid-ask-user-input' };
  }
  const converted = input.questions.map((item, idx) => {
    if (!isPlainRecord(item)) return null;
    const rawChoices = Array.isArray(item.choices) ? item.choices : null;
    if (!rawChoices) return null;
    return {
      allowFreeText: item.allowFreeText === true,
      description:
        typeof item.description === 'string' ? item.description : undefined,
      id: typeof item.id === 'string' ? item.id : `q_${idx + 1}`,
      mode: item.mode === 'multi' ? 'multi' : 'single',
      options: rawChoices.map((choice) =>
        typeof choice === 'string' ? { label: choice, value: choice } : choice
      ),
      question: item.question,
      required: item.required !== false,
    };
  });
  return validateQuestionnaireSpec({
    questions: converted,
    title: typeof input.title === 'string' ? input.title : undefined,
  });
}

/** Validates submitted questionnaire answers against option rules and computes an answer digest. */
export function validateQuestionnaireSubmission(
  spec: StarterQuestionnaireSpec,
  input: unknown
):
  | {
      readonly answerDigest: string;
      readonly ok: true;
      readonly submission: StarterQuestionnaireSubmission;
    }
  | { readonly ok: false; readonly reason: string } {
  const specCheck = validateQuestionnaireSpec(spec);
  if (!specCheck.ok) {
    return specCheck;
  }
  if (!isPlainRecord(input)) {
    return { ok: false, reason: 'invalid-submission' };
  }
  const toolCallCheck = validateStarterId(input.toolCallId);
  if (!toolCallCheck.ok) {
    return { ok: false, reason: 'invalid-tool-call-id' };
  }
  if (!Array.isArray(input.answers)) {
    return { ok: false, reason: 'answers-must-be-array' };
  }

  const questionMap = new Map(
    specCheck.spec.questions.map((q) => [q.id, q] as const)
  );
  const seen = new Set<string>();
  const normalizedAnswers: StarterQuestionnaireAnswerItem[] = [];

  for (const rawItem of input.answers) {
    if (!isPlainRecord(rawItem)) {
      return { ok: false, reason: 'invalid-answer-entry' };
    }
    const qIdCheck = validateStarterId(rawItem.questionId);
    if (!qIdCheck.ok || !questionMap.has(qIdCheck.id)) {
      return { ok: false, reason: 'unknown-question-id' };
    }
    if (seen.has(qIdCheck.id)) {
      return { ok: false, reason: 'duplicate-question-answer' };
    }
    seen.add(qIdCheck.id);

    const question = questionMap.get(qIdCheck.id);
    if (!question) {
      return { ok: false, reason: 'unknown-question-id' };
    }
    if (!Array.isArray(rawItem.selectedValues)) {
      return { ok: false, reason: 'selected-values-must-be-array' };
    }
    const allowedValues = new Set(question.options.map((o) => o.value));
    const selectedSet = new Set<string>();
    for (const rawVal of rawItem.selectedValues) {
      if (typeof rawVal !== 'string' || !allowedValues.has(rawVal)) {
        return { ok: false, reason: 'disallowed-option-value' };
      }
      selectedSet.add(rawVal);
    }
    const selectedValues = [...selectedSet].sort();

    if (question.mode === 'single' && selectedValues.length > 1) {
      return { ok: false, reason: 'single-select-cardinality-exceeded' };
    }

    let freeText: string | undefined;
    if (rawItem.freeText !== undefined) {
      if (typeof rawItem.freeText !== 'string') {
        return { ok: false, reason: 'invalid-free-text' };
      }
      const trimmed = stripControlChars(rawItem.freeText).trim();
      if (trimmed.length > 1000) {
        return { ok: false, reason: 'free-text-too-long' };
      }
      if (trimmed.length > 0) {
        if (!question.allowFreeText) {
          return { ok: false, reason: 'free-text-not-allowed' };
        }
        freeText = trimmed;
      }
    }

    if (
      question.required !== false &&
      selectedValues.length === 0 &&
      !freeText
    ) {
      return { ok: false, reason: 'required-question-unanswered' };
    }

    normalizedAnswers.push({
      ...(freeText ? { freeText } : {}),
      questionId: qIdCheck.id,
      selectedValues,
    });
  }

  for (const question of specCheck.spec.questions) {
    if (question.required !== false && !seen.has(question.id)) {
      return { ok: false, reason: 'missing-required-question-answer' };
    }
  }

  normalizedAnswers.sort((a, b) => a.questionId.localeCompare(b.questionId));
  const submission: StarterQuestionnaireSubmission = {
    answers: normalizedAnswers,
    toolCallId: toolCallCheck.id,
  };
  return {
    answerDigest: computeSyncFnvHex(canonicalizeStarterJson(submission)),
    ok: true,
    submission,
  };
}

/** Formats validated questionnaire answers into the structured tool result returned to the model. */
export function toAskUserToolOutput(
  spec: StarterQuestionnaireSpec,
  submission: StarterQuestionnaireSubmission
): ReadonlyArray<{ readonly answer: string; readonly question: string }> {
  const byId = new Map(
    submission.answers.map((item) => [item.questionId, item] as const)
  );
  return spec.questions.map((question) => {
    const answerItem = byId.get(question.id);
    if (!answerItem) {
      return { answer: '', question: question.question };
    }
    const labels = answerItem.selectedValues.map(
      (val) => question.options.find((o) => o.value === val)?.label ?? val
    );
    if (answerItem.freeText) {
      labels.push(answerItem.freeText);
    }
    return {
      answer: labels.join(', '),
      question: question.question,
    };
  });
}
