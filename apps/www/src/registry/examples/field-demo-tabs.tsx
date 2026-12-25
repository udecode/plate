'use client';

import { cn } from 'cn';
import { TriangleAlertIcon } from 'lucide-react';
import { childrenGet, valueGet } from 'platejs';
import type { DocxDiagnostic } from 'platejs/docx';
import type { FieldRead } from 'platejs/field';
import { htmlSerialize } from 'platejs/html';
import { markdownSerialize } from 'platejs/markdown';
import { useEditorSelector, useModelEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

import {
  formatExportHtml,
  formatLeasePlainText,
  type replaySubmission,
  roleName,
  submissionViewModel,
  type SubmitLease,
  summarizeExportDiagnostics,
  templateFieldGroups,
} from './values/field-submit-value';

export type FieldDemoTab = 'authoring' | 'fill' | 'serialization' | 'submit';

export type FieldSubmitted = ReturnType<typeof replaySubmission> &
  Readonly<{ fields: readonly FieldRead[]; role: string }>;

export const segmented =
  'flex h-7 items-center gap-0.5 rounded-lg bg-muted p-0.5';
export const segment =
  'h-6 min-w-0 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:bg-input/60';
export const pill =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs text-foreground/80 tabular-nums data-[state=done]:border-emerald-500/30 data-[state=done]:bg-emerald-500/10 data-[state=done]:text-emerald-700 dark:data-[state=done]:text-emerald-400 [&>svg]:size-3.5';

export function SegmentedToggle({
  ariaLabel,
  onChange,
  options,
  value,
}: {
  ariaLabel: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<readonly [string, string]>;
  value: string;
}) {
  return (
    <ToggleGroup
      aria-label={ariaLabel}
      className={segmented}
      size="sm"
      spacing={1}
      type="single"
      value={value}
      onValueChange={(next) => next && onChange(next)}
    >
      {options.map(([id, label]) => (
        <ToggleGroupItem key={id} className={segment} value={id}>
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function DemoPanel({
  badge,
  children,
  label,
  right,
  title,
}: {
  badge?: React.ReactNode;
  children?: React.ReactNode;
  label: string;
  right?: React.ReactNode;
  title: string;
}) {
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-2.5 border-t bg-muted/20 px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{title}</h3>
        {badge}
        {right && (
          <div className="ms-auto flex flex-wrap items-center gap-2">
            {right}
          </div>
        )}
      </div>
      {children}
    </section>
  );
}

export function AuthorSchemaPanel({
  fields,
  lease,
  onFocus,
}: {
  fields: readonly FieldRead[];
  lease: SubmitLease;
  onFocus: (fieldId: string) => void;
}) {
  const { app, landlord, linkedCount, tenant } = templateFieldGroups(
    fields,
    lease
  );
  const chipList = (title: string, items: typeof tenant, bordered = false) => (
    <div className={cn('flex flex-col gap-1.5', bordered && 'border-t pt-2')}>
      <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {title}
      </h4>
      <div className="flex flex-wrap gap-1.5">
        {items.map(({ count, fieldId, node }) => (
          <button
            key={fieldId}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border bg-muted/30 px-2 text-xs transition-colors hover:border-foreground/30 hover:bg-muted/60"
            type="button"
            onClick={() => onFocus(fieldId)}
          >
            <span className="font-medium text-foreground">{node.label}</span>
            {node.required && <span className="text-destructive">*</span>}
            {node.label.toLowerCase() !== node.kind && (
              <span className="text-[11px] text-muted-foreground">
                {node.kind}
              </span>
            )}
            {count > 1 && (
              <span className="rounded bg-foreground/10 px-1 text-[10px] font-medium text-foreground tabular-nums">
                ×{count}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <DemoPanel
      badge={
        <span className={pill}>
          {lease.copy.fieldCounts(fields.length, linkedCount)}
        </span>
      }
      label="Template fields"
      title={lease.copy.templateFields}
    >
      <div className="grid gap-2.5 sm:h-44 @2xl:grid-cols-2">
        <div className="flex h-full min-w-0 flex-col gap-2 rounded-lg border bg-background p-2.5">
          {app.length > 0 && chipList(lease.copy.appRole, app)}
          {chipList(roleName(lease, lease.landlord), landlord, app.length > 0)}
        </div>
        <div className="flex h-full min-w-0 flex-col gap-1.5 rounded-lg border bg-background p-2.5">
          {chipList(roleName(lease, lease.tenant), tenant)}
        </div>
      </div>
    </DemoPanel>
  );
}

export function SubmissionPanel({
  current,
  lease,
  onContinue,
  onFocus,
  onView,
  role,
  view,
}: {
  current: FieldSubmitted | null;
  lease: SubmitLease;
  onContinue: (role: string) => void;
  onFocus: (fieldId: string) => void;
  onView: (view: string) => void;
  role: string;
  view: string;
}) {
  const { copy } = lease;
  const live = useEditorSelector((c) => valueGet(c), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const { activeGroup, alertText, issuesByKey, lockedLabel } =
    submissionViewModel(
      current?.ok ? current.document : live,
      role,
      current && !current.ok ? current.issues : [],
      current?.ok === true,
      lease
    );

  return (
    <DemoPanel
      badge={
        alertText && (
          <span
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-destructive/20 bg-destructive/10 px-2.5 text-xs font-medium text-destructive"
            role="alert"
          >
            <TriangleAlertIcon className="size-3.5 shrink-0" />
            {alertText}
          </span>
        )
      }
      label="Submission"
      right={
        <>
          {lockedLabel && (
            <span className="text-xs text-muted-foreground">{lockedLabel}</span>
          )}
          {current?.ok && current.nextRole && (
            <Button
              className="h-7 px-3 text-xs"
              size="sm"
              variant="outline"
              onClick={() => current.nextRole && onContinue(current.nextRole)}
            >
              {copy.continueAs(roleName(lease, current.nextRole))}
            </Button>
          )}
          <SegmentedToggle
            ariaLabel="Submission view"
            options={[
              ['summary', copy.liveView],
              ['print', copy.printPreview],
            ]}
            value={view}
            onChange={onView}
          />
        </>
      }
      title={copy.submissionOf(roleName(lease, role))}
    >
      {activeGroup && (
        <div className="flex flex-col justify-center rounded-lg border bg-background px-4 py-3 sm:h-44">
          <dl className="grid gap-x-8 gap-y-2.5 @xl:grid-cols-2">
            {activeGroup.rows.map((row) => {
              const issue = issuesByKey.get(row.key);
              return (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-3"
                >
                  <dt className="min-w-0">
                    {issue?.fieldId ? (
                      <button
                        className="cursor-pointer rounded bg-destructive/10 px-1.5 py-0.5 font-medium text-destructive transition-colors hover:bg-destructive/20"
                        title={issue.text}
                        type="button"
                        onClick={() => issue.fieldId && onFocus(issue.fieldId)}
                      >
                        {row.label}
                      </button>
                    ) : (
                      <span className="text-muted-foreground">{row.label}</span>
                    )}
                  </dt>
                  <dd
                    className="text-end font-medium tabular-nums data-[state=empty]:font-normal data-[state=empty]:text-muted-foreground/70 data-[state=empty]:italic data-[state=error]:font-medium data-[state=error]:text-destructive"
                    data-state={
                      issue ? 'error' : row.answered ? 'answered' : 'empty'
                    }
                  >
                    {issue
                      ? issue.code === 'missing-required'
                        ? copy.requiredLabel
                        : issue.text
                      : row.text}
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      )}
    </DemoPanel>
  );
}

export function ExportPanel({ lease }: { lease: SubmitLease }) {
  const { copy } = lease;
  const editor = useModelEditor();
  const [format, setFormat] = React.useState('HTML');
  const [word, setWord] = React.useState<readonly DocxDiagnostic[] | null>(
    null
  );
  const { children, html, markdown } = useEditorSelector(
    (c) => ({
      children: childrenGet(c),
      html: htmlSerialize(c),
      markdown: markdownSerialize(c),
    }),
    { dependsOn: 'document' }
  );

  React.useEffect(() => {
    let active = true;
    void import('platejs/docx')
      .then(({ exportDocx }) =>
        exportDocx(editor, { lossPolicy: 'allow', projection: 'proposed' })
      )
      .then((result) => {
        if (active) setWord(result.diagnostics);
      });
    return () => {
      active = false;
    };
  }, [children, editor]);

  const panels = [
    {
      data: 'data' in html ? formatExportHtml(html.data) : null,
      title: 'HTML',
      ...summarizeExportDiagnostics(html.diagnostics),
    },
    {
      data: 'data' in markdown ? markdown.data : null,
      title: 'Markdown',
      ...summarizeExportDiagnostics(markdown.diagnostics),
    },
    {
      data: formatLeasePlainText(children, lease),
      title: 'Word',
      ...summarizeExportDiagnostics(word ?? []),
    },
  ];
  const active = panels.find((panel) => panel.title === format) ?? panels[0];

  return (
    <DemoPanel
      badge={
        <span className={pill}>
          {active.total > 0 ? copy.dropped(active.total) : copy.fieldsPreserved}
        </span>
      }
      label="Export"
      right={
        <SegmentedToggle
          ariaLabel="Export format"
          options={panels.map(({ title }) => [title, title] as const)}
          value={format}
          onChange={setFormat}
        />
      }
      title={copy.tabs.serialization}
    >
      {active.data !== null && (
        <div className="relative flex h-44 flex-col overflow-hidden rounded-lg border bg-background">
          {active.title === 'Word' && active.lines.length > 0 && (
            <div className="flex items-center gap-2 border-b bg-amber-500/5 px-3 py-1.5 text-xs text-muted-foreground">
              <TriangleAlertIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{active.lines.map(([message]) => message).join(' ')}</span>
            </div>
          )}
          {active.title === 'Word' && word === null && (
            <div className="border-b px-3 py-1.5 text-xs text-muted-foreground">
              {copy.exporting}
            </div>
          )}
          <pre
            className={cn(
              'min-h-0 flex-1 overflow-auto p-3 pb-6 font-mono text-xs leading-relaxed',
              active.title === 'Word'
                ? 'break-words whitespace-pre-wrap'
                : 'whitespace-pre'
            )}
          >
            {active.data}
          </pre>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-background to-transparent"
          />
        </div>
      )}
    </DemoPanel>
  );
}
