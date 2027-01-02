'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { CircleDotIcon } from 'lucide-react';
import * as React from 'react';
import { Controller, useForm } from 'react-hook-form';
import * as z from 'zod';

import { Button } from '@/components/ui/button';
import {
  type SelectItem,
  SelectEditor,
} from '@/registry/components/editor/select-editor';

const MAX_LABELS = 10;

const LABELS: ReadonlyArray<SelectItem & { url: string }> = [
  { url: '/docs/debugging', value: 'Bug' },
  { url: '/docs/table', value: 'Tables' },
  { url: '/docs/clipboard', value: 'Paste' },
  { url: '/docs/troubleshooting', value: 'Needs repro' },
  { url: '/docs/markdown', value: 'Markdown' },
  { url: '/docs/html', value: 'Serialization' },
  { url: '/docs/link', value: 'Link' },
  { url: '/docs/list', value: 'List' },
  { url: '/docs/media', value: 'Media' },
  { url: '/docs/dom-coverage', value: 'Accessibility' },
  { url: '/docs/performance', value: 'Performance' },
  { url: '/docs/collaboration', value: 'Collaboration' },
];

const formSchema = z.object({
  labels: z
    .array(
      z.object({
        url: z.string().optional(),
        value: z.string(),
      })
    )
    .min(1, 'Select at least one label')
    .max(MAX_LABELS, `Select up to ${MAX_LABELS} labels`),
});

type FormValues = z.infer<typeof formSchema>;

export default function EditorSelectForm() {
  const [saved, setSaved] = React.useState(false);
  const errorId = React.useId();
  const form = useForm<FormValues>({
    defaultValues: { labels: LABELS.slice(0, 3) },
    resolver: zodResolver(formSchema),
    // Focusing the field opens its menu over the error.
    shouldFocusError: false,
  });

  return (
    <div className="flex min-h-full w-full items-start justify-center px-4 py-8 sm:px-6 sm:py-12">
      <form
        className="w-full max-w-xl rounded-xl border border-border bg-card text-card-foreground shadow-xs"
        onSubmit={form.handleSubmit(() => setSaved(true))}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/60 px-4 py-3.5 sm:px-5">
          <div className="flex min-h-8 min-w-0 flex-wrap content-center items-center gap-x-2 gap-y-1">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 py-0.5 pr-2 pl-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
              <CircleDotIcon className="size-3" />
              Open
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              #4821
            </span>
            <h2 className="text-sm font-medium text-balance">
              Pasting from Google Docs drops table borders
            </h2>
          </div>

          {saved ? (
            <Button
              key="edit"
              autoFocus
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setSaved(false)}
            >
              Edit
            </Button>
          ) : (
            <Button key="save" size="sm" type="submit">
              Save labels
            </Button>
          )}
        </div>

        <Controller
          name="labels"
          control={form.control}
          render={({ field, fieldState }) => (
            <div
              className="space-y-3 px-4 py-4 sm:px-5"
              data-invalid={fieldState.invalid}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium">Labels</span>
                <span
                  className="text-xs text-muted-foreground tabular-nums"
                  role="status"
                >
                  {saved
                    ? `Saved · ${field.value.length} ${field.value.length === 1 ? 'label' : 'labels'}`
                    : `${field.value.length} / ${MAX_LABELS}`}
                </span>
              </div>

              <SelectEditor
                ref={field.ref}
                aria-describedby={fieldState.error ? errorId : undefined}
                aria-invalid={fieldState.invalid}
                aria-label="Labels"
                creatable
                items={LABELS}
                placeholder={saved ? 'No labels' : 'Add labels…'}
                readOnly={saved}
                value={field.value}
                onBlur={field.onBlur}
                onValueChange={saved ? undefined : field.onChange}
              />

              {fieldState.error?.message ? (
                <p
                  id={errorId}
                  className="text-sm text-destructive"
                  role="alert"
                >
                  {fieldState.error.message}
                </p>
              ) : (
                <p className="text-xs/5 text-muted-foreground">
                  {saved ? (
                    'Click a linked label to open its docs'
                  ) : (
                    <>
                      Type to filter or create · Drag to reorder
                      <span className="hidden sm:inline"> · ⌘Z to undo</span>
                    </>
                  )}
                </p>
              )}
            </div>
          )}
        />
      </form>
    </div>
  );
}
