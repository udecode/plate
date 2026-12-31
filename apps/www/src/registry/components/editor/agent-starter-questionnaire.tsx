'use client';

import { cn } from 'cn';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BadgeHelpIcon,
  CheckCheckIcon,
  CheckIcon,
} from 'lucide-react';
import {
  type StarterQuestionnaireSpec,
  type StarterQuestionnaireSubmission,
  toAskUserToolOutput,
  validateQuestionnaireSubmission,
} from 'platejs/agent/starter';
import * as React from 'react';

import { Button } from '@/components/ui/button';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GHOST_ACTION_CLASS =
  'cursor-pointer border border-transparent hover:border-border hover:bg-accent hover:text-accent-foreground dark:hover:border-input dark:hover:bg-accent dark:hover:text-accent-foreground';

type QuestionnaireCardProps = {
  className?: string;
  disabled?: boolean;
  spec: StarterQuestionnaireSpec;
  submitted?: StarterQuestionnaireSubmission;
  toolCallId: string;
  onDismiss?: () => void;
  onSubmit: (submission: StarterQuestionnaireSubmission) => void;
};

/**
 * Renders an `ask_user` tool call as a one-question-at-a-time questionnaire
 * with letter shortcuts, then collapses into a compact answer summary.
 */
export function AgentStarterQuestionnaireCard(props: QuestionnaireCardProps) {
  const { className, spec, submitted, toolCallId } = props;

  if (submitted) {
    return (
      <div
        className={cn(
          'flex flex-col gap-1.5 rounded-xl border bg-muted/30 px-3 py-2.5 text-sm',
          className
        )}
        data-slot="agent-starter-questionnaire"
        data-state="resolved"
      >
        <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <CheckCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          Answered
        </div>
        <dl className="grid gap-1">
          {toAskUserToolOutput(spec, submitted).map(({ answer, question }) => (
            <div key={question} className="flex min-w-0 flex-col">
              <dt className="truncate text-xs text-muted-foreground">
                {question}
              </dt>
              <dd className="font-medium">{answer || 'Skipped'}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  return <PendingQuestionnaireForm key={toolCallId} {...props} />;
}

function PendingQuestionnaireForm({
  className,
  disabled,
  spec,
  toolCallId,
  onDismiss,
  onSubmit,
}: QuestionnaireCardProps) {
  const formRef = React.useRef<HTMLFormElement>(null);
  const [step, setStep] = React.useState(0);
  const [selected, setSelected] = React.useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [freeText, setFreeText] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [error, setError] = React.useState<string | null>(null);

  const total = spec.questions.length;
  const activeIndex = Math.min(Math.max(step, 0), Math.max(total - 1, 0));
  const question = spec.questions[activeIndex];
  const multi = question?.mode === 'multi';
  const isFirst = activeIndex === 0;
  const isLast = activeIndex === total - 1;

  const hasAnswer = React.useCallback(
    (questionId: string) =>
      (selected[questionId]?.length ?? 0) > 0 ||
      Boolean(freeText[questionId]?.trim()),
    [freeText, selected]
  );

  const toggle = React.useCallback(
    (questionId: string, value: string, isMulti: boolean) => {
      if (disabled) return;
      setError(null);
      setSelected((prev) => {
        const current = prev[questionId] ?? [];
        const next = isMulti
          ? current.includes(value)
            ? current.filter((item) => item !== value)
            : [...current, value]
          : [value];

        return { ...prev, [questionId]: next };
      });
    },
    [disabled]
  );

  const goNext = React.useCallback(() => {
    if (!question) return;
    if (question.required !== false && !hasAnswer(question.id)) {
      setError('Choose an answer to continue.');
      return;
    }
    setError(null);
    setStep((prev) => Math.min(prev + 1, total - 1));
  }, [hasAnswer, question, total]);

  const submit = React.useCallback(
    (event?: React.SyntheticEvent<HTMLFormElement>) => {
      event?.preventDefault();
      if (disabled) return;

      if (!isLast) {
        goNext();
        return;
      }

      const result = validateQuestionnaireSubmission(spec, {
        answers: spec.questions
          .filter(
            (item) =>
              (selected[item.id]?.length ?? 0) > 0 ||
              Boolean(freeText[item.id]?.trim()) ||
              item.required !== false
          )
          .map((item) => ({
            freeText: freeText[item.id]?.trim() || undefined,
            questionId: item.id,
            selectedValues: selected[item.id] ?? [],
          })),
        toolCallId,
      });

      if (!result.ok) {
        setError('Answer every required question before sending.');
        return;
      }

      setError(null);
      onSubmit(result.submission);
    },
    [disabled, freeText, goNext, isLast, onSubmit, selected, spec, toolCallId]
  );

  const handleFormKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (!question || disabled || typeof event.key !== 'string') return;
    const target = event.target as HTMLElement | null;
    const isTextInput =
      target instanceof HTMLInputElement &&
      !['checkbox', 'radio'].includes(target.type);

    if (
      !isTextInput &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key.length === 1
    ) {
      const idx = LETTERS.indexOf(event.key.toUpperCase());
      const option = idx !== -1 ? question.options[idx] : undefined;

      if (option) {
        event.preventDefault();
        toggle(question.id, option.value, multi);
        return;
      }
    }

    if (event.key === 'Enter' && !isTextInput) {
      event.preventDefault();
      if (isLast) submit();
      else goNext();
    }
  });

  React.useEffect(() => {
    const form = formRef.current;
    if (!form) return undefined;

    const onKeyDown = (event: KeyboardEvent) => handleFormKeyDown(event);

    form.addEventListener('keydown', onKeyDown);

    return () => {
      form.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  if (!question) return null;

  const currentValues = selected[question.id] ?? [];
  const currentFreeText = freeText[question.id] ?? '';

  return (
    <form
      ref={formRef}
      className={cn(
        'flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 shadow-xs',
        className
      )}
      data-primary-action={isLast ? 'submit' : undefined}
      data-slot="agent-starter-questionnaire"
      data-state="pending"
      noValidate
      onSubmit={submit}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <BadgeHelpIcon className="size-4 shrink-0 text-foreground" />
          <span className="min-w-0 text-sm leading-snug font-medium">
            {spec.title ?? 'The agent needs your input'}
          </span>
        </div>
        <span
          aria-label="Questionnaire progress"
          aria-valuemax={total}
          aria-valuemin={1}
          aria-valuenow={activeIndex + 1}
          className="shrink-0 text-xs text-muted-foreground tabular-nums"
          role="progressbar"
        >
          Question {activeIndex + 1} of {total}
        </span>
      </div>

      <fieldset
        className="flex flex-col gap-3 border-0 p-0"
        disabled={disabled}
      >
        <div className="flex flex-col gap-1">
          <legend className="text-base leading-snug font-medium">
            {question.question}
          </legend>
          {question.description ? (
            <p className="text-sm text-muted-foreground">
              {question.description}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          {question.options.map((option, optionIndex) => {
            const checked = currentValues.includes(option.value);
            const letter = LETTERS[optionIndex] ?? '';

            return (
              <label
                key={option.value}
                className={cn(
                  'group/questionnaire-choice relative flex cursor-pointer items-start gap-2.5 rounded-lg border border-input bg-transparent px-3 py-2.5 text-sm transition-colors hover:bg-muted/50 has-[>input:focus-visible]:border-ring has-[>input:focus-visible]:ring-3 has-[>input:focus-visible]:ring-ring/50 dark:bg-input/20',
                  checked && 'border-primary/40 bg-muted dark:bg-muted'
                )}
                data-checked={checked ? '' : undefined}
              >
                <input
                  checked={checked}
                  className="sr-only"
                  disabled={disabled}
                  name={question.id}
                  type={multi ? 'checkbox' : 'radio'}
                  value={option.value}
                  onChange={() => toggle(question.id, option.value, multi)}
                />
                {letter ? (
                  <span
                    aria-hidden="true"
                    className="mt-px flex size-5 shrink-0 items-center justify-center rounded-md border border-input bg-background font-mono text-[0.625rem] leading-none font-medium text-muted-foreground uppercase"
                  >
                    {letter}
                  </span>
                ) : null}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium">{option.label}</span>
                  {option.description ? (
                    <span
                      className="text-muted-foreground"
                      data-slot="questionnaire-choice-description"
                    >
                      {option.description}
                    </span>
                  ) : null}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 flex size-4 shrink-0 items-center justify-center border border-input transition-colors dark:bg-input/30',
                    multi ? 'rounded-[4px]' : 'rounded-full',
                    checked &&
                      'border-primary bg-primary text-primary-foreground dark:bg-primary'
                  )}
                >
                  {multi ? (
                    <CheckIcon
                      className={cn(
                        'size-3.5 transition-opacity',
                        checked ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  ) : (
                    <span
                      className={cn(
                        'size-2 rounded-full bg-primary-foreground transition-opacity',
                        checked ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  )}
                </span>
              </label>
            );
          })}
          {question.allowFreeText ? (
            <input
              aria-label={`Other answer for: ${question.question}`}
              className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
              disabled={disabled}
              placeholder="Something else…"
              type="text"
              value={currentFreeText}
              onChange={(event) => {
                setError(null);
                setFreeText((prev) => ({
                  ...prev,
                  [question.id]: event.target.value,
                }));
              }}
            />
          ) : null}
        </div>
      </fieldset>

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-2 sm:min-h-8">
        {!isFirst ? (
          <Button
            className={GHOST_ACTION_CLASS}
            disabled={disabled}
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              setError(null);
              setStep((prev) => Math.max(prev - 1, 0));
            }}
          >
            <ArrowLeftIcon className="size-3.5" />
            Back
          </Button>
        ) : null}
        {onDismiss ? (
          <Button
            className={GHOST_ACTION_CLASS}
            disabled={disabled}
            size="sm"
            type="button"
            variant="ghost"
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        ) : null}
        {isFirst && !onDismiss ? (
          <span className="ms-auto hidden text-xs whitespace-nowrap text-muted-foreground sm:inline">
            Press a letter · Enter
          </span>
        ) : null}
        {isLast ? (
          <Button
            key="submit"
            className="ms-auto"
            disabled={disabled}
            size="sm"
            type="submit"
          >
            Send answers
          </Button>
        ) : (
          <Button
            key="next"
            className={cn(
              isFirst && !onDismiss ? 'ms-auto sm:ms-0' : 'ms-auto'
            )}
            disabled={disabled}
            size="sm"
            type="button"
            variant="secondary"
            onClick={goNext}
          >
            Next
            <ArrowRightIcon className="size-3.5" />
          </Button>
        )}
      </div>
    </form>
  );
}
