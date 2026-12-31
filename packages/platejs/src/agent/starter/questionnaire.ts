import { canonicalJson, isPlainRecord } from '../../internal/engine-kit';
import { isStarterId, stripControls } from './validation';

const MAX_QUESTIONS = 16;
const MAX_OPTIONS = 20;
const MAX_FREE_TEXT_CHARS = 1000;

interface QuestionOption {
  readonly description?: string;
  readonly label: string;
  readonly value: string;
}

interface Question {
  readonly allowFreeText?: boolean;
  readonly description?: string;
  readonly id: string;
  readonly mode: 'multi' | 'single';
  readonly options: readonly QuestionOption[];
  readonly question: string;
  readonly required?: boolean;
}

/** The questions that an agent asks before it goes on. */
export interface StarterQuestionnaireSpec {
  readonly questions: readonly Question[];
  readonly title?: string;
}

export interface QuestionnaireAnswer {
  readonly freeText?: string;
  readonly questionId: string;
  readonly selectedValues: readonly string[];
}

/** The answers of a person to one call of the ask_user tool. */
export interface StarterQuestionnaireSubmission {
  readonly answers: readonly QuestionnaireAnswer[];
  readonly toolCallId: string;
}

type Refusal = { readonly ok: false; readonly reason: string };

const refuse = (reason: string): Refusal => ({ ok: false, reason });

/** An optional text as a field to spread, left out when it is empty. */
const optionalText = <K extends string>(
  key: K,
  value: unknown,
  maxChars: number
): { readonly [P in K]?: string } => {
  const text =
    typeof value === 'string'
      ? stripControls(value).trim().slice(0, maxChars)
      : '';

  return (text ? { [key]: text } : {}) as { readonly [P in K]?: string };
};

/** Reads one option, or names what is wrong with it. */
function readOption(raw: unknown): QuestionOption | string {
  if (!isPlainRecord(raw)) return 'invalid-option-entry';
  if (typeof raw.value !== 'string' || typeof raw.label !== 'string') {
    return 'invalid-option-fields';
  }
  const value = stripControls(raw.value).trim();
  const label = stripControls(raw.label).trim();

  return !value || value.length > 120 || !label || label.length > 200
    ? 'option-length-out-of-range'
    : { ...optionalText('description', raw.description, 280), label, value };
}

/** Reads one question, or names what is wrong with it. */
function readQuestion(
  raw: unknown,
  seenIds: ReadonlySet<string>
): Question | string {
  if (!isPlainRecord(raw)) return 'invalid-question-entry';
  const { id, mode } = raw;

  if (!isStarterId(id) || seenIds.has(id)) {
    return 'invalid-or-duplicate-question-id';
  }
  if (typeof raw.question !== 'string') return 'invalid-question-text';
  const question = stripControls(raw.question).trim();

  if (!question || question.length > 500) return 'question-text-out-of-range';
  if (mode !== 'multi' && mode !== 'single') return 'invalid-question-mode';
  if (
    !Array.isArray(raw.options) ||
    !raw.options.length ||
    raw.options.length > MAX_OPTIONS
  ) {
    return 'options-count-out-of-range';
  }
  const options = new Map<string, QuestionOption>();

  for (const rawOption of raw.options) {
    const option = readOption(rawOption);

    if (typeof option === 'string') return option;
    if (options.has(option.value)) return 'duplicate-option-value';
    options.set(option.value, option);
  }

  return {
    allowFreeText: raw.allowFreeText === true,
    ...optionalText('description', raw.description, 400),
    id,
    mode,
    options: [...options.values()],
    question,
    required: raw.required !== false,
  };
}

type SpecResult =
  | { readonly ok: true; readonly spec: StarterQuestionnaireSpec }
  | Refusal;

function readSpec(input: unknown): SpecResult {
  if (!isPlainRecord(input)) return refuse('invalid-questionnaire-spec');
  if (!Array.isArray(input.questions)) return refuse('questions-must-be-array');
  if (!input.questions.length || input.questions.length > MAX_QUESTIONS) {
    return refuse('questions-count-out-of-range');
  }
  const questions: Question[] = [];
  const seenIds = new Set<string>();

  for (const raw of input.questions) {
    const question = readQuestion(raw, seenIds);

    if (typeof question === 'string') return refuse(question);
    seenIds.add(question.id);
    questions.push(question);
  }

  return {
    ok: true,
    spec: { questions, ...optionalText('title', input.title, 160) },
  };
}

/** Reads the arguments of a call to the ask_user tool as a questionnaire. */
export function fromAskUserToolInput(input: unknown): SpecResult {
  if (!isPlainRecord(input) || !Array.isArray(input.questions)) {
    return refuse('invalid-ask-user-input');
  }

  return readSpec({
    questions: input.questions.map((item, i) =>
      isPlainRecord(item) && Array.isArray(item.choices)
        ? {
            ...item,
            id: typeof item.id === 'string' ? item.id : `q_${i + 1}`,
            mode: item.mode === 'multi' ? 'multi' : 'single',
            options: item.choices.map((choice) =>
              typeof choice === 'string'
                ? { label: choice, value: choice }
                : choice
            ),
          }
        : null
    ),
    title: input.title,
  });
}

/** Tells two submissions apart. It is stored, so its value must not change. */
function digestAnswers(submission: StarterQuestionnaireSubmission): string {
  const text = canonicalJson(submission);
  let first = 0x81_1c_9d_c5;
  let second = 0x9e_37_79_b9;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);

    first = Math.imul(first ^ code, 0x01_00_01_93);
    second = Math.imul(second ^ (code + i), 0x01_00_01_93);
  }

  return [first, second]
    .map((part) => (part >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

/** Reads one answer, or names what is wrong with it. */
function readAnswer(
  raw: unknown,
  questions: ReadonlyMap<unknown, Question>,
  seenIds: ReadonlySet<string>
): QuestionnaireAnswer | string {
  if (!isPlainRecord(raw)) return 'invalid-answer-entry';
  const question = questions.get(raw.questionId);

  if (!question) return 'unknown-question-id';
  if (seenIds.has(question.id)) return 'duplicate-question-answer';
  if (!Array.isArray(raw.selectedValues)) {
    return 'selected-values-must-be-array';
  }
  const allowed = new Set<unknown>(question.options.map(({ value }) => value));

  if (!raw.selectedValues.every((value) => allowed.has(value))) {
    return 'disallowed-option-value';
  }
  const selectedValues = [...new Set<string>(raw.selectedValues)].sort();

  if (question.mode === 'single' && selectedValues.length > 1) {
    return 'single-select-cardinality-exceeded';
  }
  if (raw.freeText !== undefined && typeof raw.freeText !== 'string') {
    return 'invalid-free-text';
  }
  const freeText = stripControls(raw.freeText ?? '').trim();

  if (freeText.length > MAX_FREE_TEXT_CHARS) return 'free-text-too-long';
  if (freeText && !question.allowFreeText) return 'free-text-not-allowed';
  if (question.required && !selectedValues.length && !freeText) {
    return 'required-question-unanswered';
  }

  return {
    ...(freeText ? { freeText } : {}),
    questionId: question.id,
    selectedValues,
  };
}

/** Checks the answers of a person against the questions, and digests them. */
export function validateQuestionnaireSubmission(
  spec: StarterQuestionnaireSpec,
  input: unknown
):
  | {
      readonly answerDigest: string;
      readonly ok: true;
      readonly submission: StarterQuestionnaireSubmission;
    }
  | Refusal {
  const checked = readSpec(spec);

  if (!checked.ok) return checked;
  if (!isPlainRecord(input)) return refuse('invalid-submission');
  if (!isStarterId(input.toolCallId)) return refuse('invalid-tool-call-id');
  if (!Array.isArray(input.answers)) return refuse('answers-must-be-array');
  const { questions } = checked.spec;
  const byId = new Map(questions.map((question) => [question.id, question]));
  const answers: QuestionnaireAnswer[] = [];
  const seenIds = new Set<string>();

  for (const raw of input.answers) {
    const answer = readAnswer(raw, byId, seenIds);

    if (typeof answer === 'string') return refuse(answer);
    seenIds.add(answer.questionId);
    answers.push(answer);
  }
  if (questions.some(({ id, required }) => required && !seenIds.has(id))) {
    return refuse('missing-required-question-answer');
  }
  answers.sort((a, b) => a.questionId.localeCompare(b.questionId));
  const submission = { answers, toolCallId: input.toolCallId };

  return { answerDigest: digestAnswers(submission), ok: true, submission };
}

/** The answers as the ask_user tool returns them to the model. */
export const toAskUserToolOutput = (
  { questions }: StarterQuestionnaireSpec,
  { answers }: StarterQuestionnaireSubmission
): ReadonlyArray<{ readonly answer: string; readonly question: string }> =>
  questions.map(({ id, options, question }) => {
    const answer = answers.findLast(({ questionId }) => questionId === id);
    const labels = (answer?.selectedValues ?? []).map(
      (value) =>
        options.find((option) => option.value === value)?.label ?? value
    );

    return {
      answer: [...labels, ...(answer?.freeText ? [answer.freeText] : [])].join(
        ', '
      ),
      question,
    };
  });
