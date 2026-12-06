'use client';

import { AlignLeftIcon, LanguagesIcon, Loader2Icon } from 'lucide-react';
import {
  applyDatabaseAutofillResult,
  type DatabaseAutofillAction,
  type DatabaseAutofillInput,
  type DatabaseEdit,
  type DatabasePropertyAI,
  type DatabaseRow,
  type DatabaseSnapshot,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
  type ValueProperty,
} from 'platejs/database';
import { DatabasePlugin } from 'platejs/database/react';
import { usePluginStore } from 'platejs/react';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { isCellEmpty } from './database-cell';

export const AI_ACTIONS: ReadonlyArray<{
  action: DatabaseAutofillAction;
  description: string;
  icon: ReactNode;
  label: string;
  propertyName: string;
}> = [
  {
    action: 'summarize',
    description: 'Condense each page into a short summary',
    icon: <AlignLeftIcon />,
    label: 'Summarize',
    propertyName: 'Summary',
  },
  {
    action: 'translate',
    description: 'Translate each page into another language',
    icon: <LanguagesIcon />,
    label: 'Translate',
    propertyName: 'Translation',
  },
  {
    action: 'custom',
    description: 'Fill each cell from your own instructions',
    icon: <PlateAiIcon />,
    label: 'Custom prompt',
    propertyName: 'AI prompt',
  },
];

export const DEFAULT_TARGET_LANGUAGE = 'Spanish';

/** Whether AI autofill can target this property type. */
export function canAutofill(property: ValueProperty) {
  return (
    property.type === 'text' ||
    property.type === 'select' ||
    property.type === 'multi-select' ||
    property.type === 'status'
  );
}

function autofillPrompt(ai: DatabasePropertyAI) {
  if (ai.action !== 'translate') return ai.prompt;

  const language = ai.targetLanguage ?? DEFAULT_TARGET_LANGUAGE;

  return ai.prompt
    ? `Translate into ${language}. ${ai.prompt}`
    : `Translate into ${language}.`;
}

export type DatabaseAutofill = {
  available: boolean;
  isRunning: (propertyId: string, rowId?: string) => boolean;
  run: (
    property: ValueProperty,
    rows: readonly DatabaseRow[],
    scope?: 'all' | 'empty'
  ) => void;
};

/**
 * Run AI autofill for one property at a time, committing only cells that
 * nobody edited while the request was in flight.
 */
export function useDatabaseAutofill(
  database: DatabaseSnapshot | null,
  edit: DatabaseEdit | null
): DatabaseAutofill {
  const adapter = usePluginStore(DatabasePlugin, 'aiAutofill');
  const [running, setRunning] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const latest = useRef({ database, edit });
  const controllers = useRef(new Map<string, AbortController>());

  useLayoutEffect(() => {
    latest.current = { database, edit };
  });

  useEffect(() => {
    const active = controllers.current;

    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
    };
  }, []);

  const run: DatabaseAutofill['run'] = (property, rows, scope = 'all') => {
    const { ai } = property;

    if (!database || !edit) return;
    if (!ai) {
      toast.error(`Set an AI rule on ${property.name} first.`);

      return;
    }
    if (!adapter) {
      toast.error('AI autofill is not configured for this editor.');

      return;
    }
    if (controllers.current.has(property.id)) return;

    const targets =
      scope === 'empty'
        ? rows.filter((row) => isCellEmpty(property, row))
        : rows;

    if (targets.length === 0) {
      toast(scope === 'empty' ? 'No empty cells to fill.' : 'No rows to fill.');

      return;
    }

    const controller = new AbortController();
    const prompt = autofillPrompt(ai);
    const input: DatabaseAutofillInput = {
      action: ai.action,
      database,
      propertyId: property.id,
      rowIds: targets.map((row) => row.id),
      signal: controller.signal,
      ...(prompt ? { prompt } : {}),
    };

    controllers.current.set(property.id, controller);
    setRunning((current) => ({ ...current, [property.id]: input.rowIds }));

    void adapter
      .run(input)
      .then((result) => {
        const { current } = latest;

        if (controller.signal.aborted || !current.database || !current.edit) {
          return;
        }

        const applied = applyDatabaseAutofillResult(
          current.database,
          input,
          result
        );

        if (applied.rows.length === 0) {
          toast('No cells changed.');

          return;
        }
        if (!current.edit.write(applied.rows, { options: applied.options })) {
          toast.error('Could not save the AI results.');

          return;
        }

        toast.success(
          `Updated ${applied.rows.length} ${
            applied.rows.length === 1 ? 'cell' : 'cells'
          }`
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;

        toast.error(
          error instanceof Error && error.message
            ? error.message
            : 'AI autofill failed.'
        );
      })
      .finally(() => {
        controllers.current.delete(property.id);
        setRunning((current) => {
          const next = { ...current };

          delete next[property.id];

          return next;
        });
      });
  };

  return {
    available: adapter !== null,
    isRunning: (propertyId, rowId) => {
      const rowIds = running[propertyId];

      if (!rowIds) return false;

      return rowId === undefined || rowIds.includes(rowId);
    },
    run,
  };
}

/** Build the `ai` config for a fresh property created from a quick action. */
export function defaultPropertyAI(
  action: DatabaseAutofillAction
): DatabasePropertyAI {
  return action === 'translate'
    ? { action, targetLanguage: DEFAULT_TARGET_LANGUAGE }
    : { action };
}

const fieldClassName =
  'w-full min-w-0 rounded border border-input bg-background px-2 py-1 text-xs outline-none select-text placeholder:text-muted-foreground focus:ring-2 focus:ring-ring pointer-coarse:text-base';

const actionButtonClassName =
  'inline-flex h-7 items-center justify-center gap-1.5 rounded border border-border px-2 text-xs transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5';

/** Column-menu section that edits a property's AI rule and runs it. */
export function AutofillRuleEditor({
  autofill,
  edit,
  onRun,
  property,
}: {
  autofill: DatabaseAutofill;
  edit: DatabaseEdit;
  onRun: (scope: 'all' | 'empty') => void;
  property: ValueProperty;
}) {
  const [action, setAction] = useState<DatabaseAutofillAction>(
    property.ai?.action ?? 'summarize'
  );
  const [language, setLanguage] = useState(
    property.ai?.targetLanguage ?? DEFAULT_TARGET_LANGUAGE
  );
  const [prompt, setPrompt] = useState(property.ai?.prompt ?? '');
  const busy = autofill.isRunning(property.id);
  const configured = Boolean(property.ai);
  const draft: DatabasePropertyAI = {
    action,
    ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
    ...(action === 'translate' && language.trim()
      ? { targetLanguage: language.trim() }
      : {}),
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(property.ai ?? null);
  const save = () =>
    edit.changeSchema({
      ai: draft,
      propertyId: property.id,
      type: 'setPropertyAI',
    });

  return (
    <div className="space-y-2 px-2 py-1.5" data-autofill-editor="">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5">
        <PlateAiIcon />
        AI autofill
      </p>
      <div className="grid grid-cols-3 gap-1" role="radiogroup">
        {AI_ACTIONS.map((item) => (
          <button
            aria-checked={action === item.action}
            className={cn(
              'flex flex-col items-center gap-1 rounded border px-1 py-1.5 text-xs leading-tight transition-colors hover:bg-accent [&_svg]:size-3.5',
              action === item.action
                ? 'border-ring bg-accent text-foreground'
                : 'border-border text-muted-foreground'
            )}
            key={item.action}
            onClick={() => setAction(item.action)}
            role="radio"
            title={item.description}
            type="button"
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>
      {action === 'translate' && (
        <input
          aria-label="Target language"
          className={fieldClassName}
          maxLength={MAX_NAME_LENGTH}
          onChange={(event) => setLanguage(event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
          placeholder="Target language, e.g. French"
          value={language}
        />
      )}
      <textarea
        aria-label={action === 'custom' ? 'Prompt' : 'Extra instructions'}
        className={cn(fieldClassName, 'min-h-14 resize-y')}
        maxLength={MAX_TEXT_LENGTH}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => event.stopPropagation()}
        placeholder={
          action === 'custom'
            ? 'Describe what to write in each cell'
            : 'Optional extra instructions'
        }
        rows={2}
        value={prompt}
      />
      <div className="flex flex-wrap gap-1">
        {(dirty || !configured) && (
          <button
            className={cn(
              actionButtonClassName,
              'border-transparent bg-primary text-primary-foreground hover:bg-primary/90'
            )}
            disabled={action === 'custom' && !prompt.trim()}
            onClick={save}
            type="button"
          >
            {configured ? 'Update rule' : 'Save rule'}
          </button>
        )}
        {configured && !dirty && (
          <>
            <button
              className={actionButtonClassName}
              disabled={busy}
              onClick={() => onRun('all')}
              type="button"
            >
              {busy ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <PlateAiIcon />
              )}
              Fill all rows
            </button>
            <button
              className={actionButtonClassName}
              disabled={busy}
              onClick={() => onRun('empty')}
              type="button"
            >
              Fill empty rows
            </button>
          </>
        )}
        {configured && (
          <button
            className={cn(actionButtonClassName, 'text-muted-foreground')}
            onClick={() =>
              edit.changeSchema({
                ai: null,
                propertyId: property.id,
                type: 'setPropertyAI',
              })
            }
            type="button"
          >
            Clear AI rule
          </button>
        )}
      </div>
      {!autofill.available && (
        <p className="text-xs text-muted-foreground">
          Connect an AI autofill adapter to run this rule.
        </p>
      )}
    </div>
  );
}

/** Small sparkle trigger that runs autofill for one column or one cell. */
export function AutofillButton({
  busy,
  className,
  label,
  onRun,
}: {
  busy: boolean;
  label: string;
  onRun: () => void;
  className?: string;
}) {
  return (
    <button
      aria-busy={busy || undefined}
      aria-label={label}
      className={cn(
        'inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground disabled:cursor-wait [&_svg]:size-3.5',
        className
      )}
      data-autofill-run=""
      disabled={busy}
      onClick={(event) => {
        event.stopPropagation();
        onRun();
      }}
      tabIndex={-1}
      title={label}
      type="button"
    >
      {busy ? <Loader2Icon className="animate-spin" /> : <PlateAiIcon />}
    </button>
  );
}
