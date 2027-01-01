'use client';

import {
  AlignLeftIcon,
  LanguagesIcon,
  ListChecksIcon,
  Loader2Icon,
  TagsIcon,
} from 'lucide-react';
import {
  type AutofillRequest,
  columnId,
  type DatabaseAutofillAction,
  type DatabaseEdit,
  type DatabasePropertyAI,
  DEFAULT_AUTOFILL_LANGUAGE,
  formatDatabaseAutofillPrompt,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
  OPTION_COLORS,
  type RecordRow,
  type RecordSource,
  type ValueProperty,
  type ValueType,
} from 'platejs/database';
import { useDatabaseHost } from 'platejs/database/react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  isCellEmpty,
  stopNonEscapeKeys,
  type TableEdit,
  takesOps,
} from './database-cell';

export const AI_ACTIONS: ReadonlyArray<{
  action: DatabaseAutofillAction;
  description: string;
  icon: ReactNode;
  label: string;
  propertyName: string;
  propertyType: ValueType;
}> = [
  {
    action: 'summarize',
    description: 'Condense each page into a short summary',
    icon: <AlignLeftIcon />,
    label: 'Summarize',
    propertyName: 'Summary',
    propertyType: 'text',
  },
  {
    action: 'key-info',
    description: 'Pull out key takeaways and action items',
    icon: <ListChecksIcon />,
    label: 'Key info',
    propertyName: 'Key info',
    propertyType: 'text',
  },
  {
    action: 'keywords',
    description: 'Extract concise keywords and tags',
    icon: <TagsIcon />,
    label: 'Keywords',
    propertyName: 'Keywords',
    propertyType: 'multi-select',
  },
  {
    action: 'translate',
    description: 'Translate each page into another language',
    icon: <LanguagesIcon />,
    label: 'Translate',
    propertyName: 'Translation',
    propertyType: 'text',
  },
  {
    action: 'custom',
    description: 'Fill each cell from your own instructions',
    icon: <PlateAiIcon still />,
    label: 'Custom prompt',
    propertyName: 'AI prompt',
    propertyType: 'text',
  },
];

/** Whether AI autofill can target this property type. */
export function canAutofill(property: ValueProperty) {
  return (
    property.type === 'text' ||
    property.type === 'select' ||
    property.type === 'multi-select' ||
    property.type === 'status'
  );
}

export type DatabaseAutofill = {
  available: boolean;
  isRunning: (propertyId: string, rowId?: string) => boolean;
  run: (
    property: ValueProperty,
    rows: readonly RecordRow[],
    scope?: 'all' | 'empty'
  ) => void;
};

/**
 * Run AI autofill for one property at a time, committing only cells that
 * nobody edited while the request was in flight. `autoUpdating` marks cells an
 * auto-update run is refreshing so they show the same busy state.
 */
export function useDatabaseAutofill(
  source: RecordSource | null,
  edit: TableEdit | null,
  autoUpdating?: Readonly<Record<string, readonly string[]>>
): DatabaseAutofill {
  const host = useDatabaseHost();
  const available = Boolean(source?.autofill ?? host?.autofill);
  const [running, setRunning] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const latestEdit = useRef(edit);
  const controllers = useRef(new Map<string, AbortController>());

  useLayoutEffect(() => {
    latestEdit.current = edit;
  });

  // An answer is about the rows of one table, so it stops with that table.
  useLayoutEffect(() => {
    const active = controllers.current;

    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
      setRunning({});
    };
  }, [source]);

  const run: DatabaseAutofill['run'] = (property, rows, scope = 'all') => {
    const { ai } = property;
    const column = columnId(property.id);

    if (!source || !edit || !column) return;
    if (!ai) {
      toast.error(`Set an AI rule on ${property.name} first.`);

      return;
    }
    if (!available) {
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
    const prompt = formatDatabaseAutofillPrompt(ai);
    const request: AutofillRequest = {
      action: ai.action,
      column,
      rows: targets.map((row) => row.id),
      signal: controller.signal,
      ...(prompt ? { prompt } : {}),
      ...(ai.targetLanguage ? { targetLanguage: ai.targetLanguage } : {}),
    };
    const ask = async () =>
      source.autofill
        ? source.autofill(request)
        : host?.autofill?.(source, request);

    controllers.current.set(property.id, controller);
    setRunning((current) => ({ ...current, [property.id]: request.rows }));

    void ask()
      .then(async (answer) => {
        const { current } = latestEdit;

        if (controller.signal.aborted || !answer) return;
        if (current?.source !== source) return;

        // One cell that somebody typed into meanwhile does not take the others with it.
        const ops = answer.ops.filter((op) => takesOps(source, [op]));

        if (ops.length === 0) {
          toast('No cells changed.');

          return;
        }
        for (const { color, id, name } of answer.options ?? []) {
          current.changeSchema({
            option: {
              color: OPTION_COLORS.find((known) => known === color) ?? 'gray',
              id,
              name,
            },
            propertyId: property.id,
            type: 'addOption',
          });
        }

        const result = await current.commit(ops);

        if (!result.ok && result.code !== 'UNKNOWN') {
          toast.error('Could not save the AI results.');

          return;
        }

        toast.success(
          `Updated ${ops.length} ${ops.length === 1 ? 'cell' : 'cells'}`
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
        // The next table can run the same column by now.
        if (controllers.current.get(property.id) !== controller) return;

        controllers.current.delete(property.id);
        setRunning((current) => {
          const next = { ...current };

          delete next[property.id];

          return next;
        });
      });
  };

  return {
    available,
    isRunning: (propertyId, rowId) =>
      [running[propertyId], autoUpdating?.[propertyId]].some(
        (rowIds) =>
          !!rowIds &&
          (rowId === undefined ? rowIds.length > 0 : rowIds.includes(rowId))
      ),
    run,
  };
}

/** Build the `ai` config for a fresh property created from a quick action. */
export function defaultPropertyAI(
  action: DatabaseAutofillAction
): DatabasePropertyAI {
  return action === 'translate'
    ? { action, targetLanguage: DEFAULT_AUTOFILL_LANGUAGE }
    : { action };
}

/** Compare the parts of a rule that change what autofill writes. */
function sameRule(
  draft: DatabasePropertyAI,
  saved: DatabasePropertyAI | undefined
) {
  return (
    !!saved &&
    draft.action === saved.action &&
    draft.prompt === saved.prompt &&
    draft.targetLanguage ===
      (saved.action === 'translate' ? saved.targetLanguage : undefined)
  );
}

const fieldClassName =
  'w-full min-w-0 rounded-md border border-input bg-background px-2 py-1 text-xs outline-none select-text placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:text-base';

const actionButtonClassName =
  'inline-flex h-12 items-center justify-center gap-1.5 rounded-md border border-border px-2 text-xs whitespace-nowrap transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 md:h-7 pointer-coarse:h-12 [&_svg]:size-3.5 [&_svg]:shrink-0';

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
    property.ai?.targetLanguage ?? DEFAULT_AUTOFILL_LANGUAGE
  );
  const [prompt, setPrompt] = useState(property.ai?.prompt ?? '');
  const [autoUpdate, setAutoUpdate] = useState(
    property.ai?.autoUpdate === true
  );
  const busy = autofill.isRunning(property.id);
  const configured = Boolean(property.ai);
  const buildRule = (nextAutoUpdate: boolean): DatabasePropertyAI => ({
    action,
    ...(nextAutoUpdate ? { autoUpdate: true } : {}),
    ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
    ...(action === 'translate' && language.trim()
      ? { targetLanguage: language.trim() }
      : {}),
  });
  const draft = buildRule(autoUpdate);
  const ruleDirty = !sameRule(draft, property.ai);
  const dirty = ruleDirty || autoUpdate !== (property.ai?.autoUpdate === true);
  const saveRule = (ai: DatabasePropertyAI | null) =>
    edit.changeSchema({
      ai,
      propertyId: property.id,
      type: 'setPropertyAI',
    });
  const toggleAutoUpdate = () => {
    const next = !autoUpdate;

    setAutoUpdate(next);
    // A saved, unchanged rule commits the toggle now so closing the menu keeps it.
    if (configured && !ruleDirty) saveRule(buildRule(next));
  };

  return (
    <div className="space-y-2 px-2 py-1.5" data-autofill-editor="">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5">
        <PlateAiIcon still />
        AI autofill
      </p>
      <div
        aria-label="AI autofill action"
        className="grid grid-cols-2 gap-1"
        role="radiogroup"
      >
        {AI_ACTIONS.map((item, index) => (
          <button
            aria-checked={action === item.action}
            className={cn(
              'flex min-h-12 min-w-0 items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-0 pointer-coarse:min-h-12 [&_svg]:size-3.5 [&_svg]:shrink-0',
              index === AI_ACTIONS.length - 1 &&
                AI_ACTIONS.length % 2 === 1 &&
                'col-span-2',
              action === item.action
                ? 'border-primary/50 bg-accent font-medium text-foreground'
                : 'border-border text-muted-foreground hover:text-foreground'
            )}
            key={item.action}
            onClick={() => setAction(item.action)}
            role="radio"
            title={item.description}
            type="button"
          >
            {item.icon}
            <span className="truncate">{item.label}</span>
          </button>
        ))}
      </div>
      {action === 'translate' && (
        <input
          aria-label="Target language"
          className={fieldClassName}
          data-arrow-skip=""
          maxLength={MAX_NAME_LENGTH}
          onChange={(event) => setLanguage(event.target.value)}
          onKeyDown={stopNonEscapeKeys}
          placeholder="Target language, e.g. French"
          value={language}
        />
      )}
      <textarea
        aria-label={action === 'custom' ? 'Prompt' : 'Extra instructions'}
        className={cn(fieldClassName, 'min-h-14 resize-y')}
        data-arrow-skip=""
        maxLength={MAX_TEXT_LENGTH}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={stopNonEscapeKeys}
        placeholder={
          action === 'custom'
            ? 'Describe what to write in each cell'
            : 'Optional extra instructions'
        }
        rows={2}
        value={prompt}
      />
      <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5">
        <span
          className="text-xs font-medium text-foreground"
          id={`${property.id}-auto-update`}
        >
          Auto-update on page edits
        </span>
        <button
          aria-checked={autoUpdate}
          aria-labelledby={`${property.id}-auto-update`}
          className={cn(
            'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
            autoUpdate ? 'bg-primary' : 'bg-input'
          )}
          data-autofill-auto-update={autoUpdate ? 'on' : 'off'}
          onClick={toggleAutoUpdate}
          role="switch"
          type="button"
        >
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none block size-3.5 rounded-full bg-background shadow-sm transition-transform duration-150 ease-out motion-reduce:transition-none',
              autoUpdate ? 'translate-x-3.5' : 'translate-x-0.5'
            )}
          />
        </button>
      </div>
      <div className="flex flex-wrap gap-1">
        {(dirty || !configured) && (
          <button
            className={cn(
              actionButtonClassName,
              'border-transparent bg-primary text-primary-foreground hover:bg-primary/90'
            )}
            disabled={action === 'custom' && !prompt.trim()}
            onClick={() => saveRule(draft)}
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
                <PlateAiIcon still />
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
            onClick={() => saveRule(null)}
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

/** Small AI trigger that runs autofill for one column or one cell. */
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
        'inline-flex size-12 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground disabled:cursor-wait md:size-5 pointer-coarse:size-12 [&_svg]:size-3.5',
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
      {busy ? <Loader2Icon className="animate-spin" /> : <PlateAiIcon still />}
    </button>
  );
}
