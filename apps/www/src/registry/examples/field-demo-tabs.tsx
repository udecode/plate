'use client';

import { cn } from 'cn';
import { ArrowRightIcon, CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { HtmlPlugin, createEditor, type EditorDocumentValue } from 'platejs';
import { BaseDatePlugin } from 'platejs/date';
import type { DocxDiagnostic } from 'platejs/docx';
import { BaseFieldPlugin } from 'platejs/field';
import { FieldPlugin } from 'platejs/field/react';
import { MarkdownPlugin } from 'platejs/markdown';
import { BaseMentionPlugin } from 'platejs/mention';
import {
  useEditor,
  useEditorSelector,
  useModelEditor,
  usePluginStore,
} from 'platejs/react';
import {
  type EditorElementProps,
  EditorElement,
  EditorStatic,
} from 'platejs/static';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  focusField,
  focusNextRequiredField,
} from '@/registry/components/editor/field';
import { FieldElementStatic } from '@/registry/components/editor/field-static';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { BaseTableKit } from '@/registry/components/editor/table-static';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { formatDateChipLabel } from '@/registry/lib/date-reminder';

import {
  formatFieldDisplayValue,
  replaySubmission,
  requiredProgress,
  roleName,
  sampleAnswers,
  seededSubmissions,
  type SubmitLease,
  summaryGroups,
} from './values/field-submit-value';

export type FieldDemoTab = 'authoring' | 'fill' | 'serialization' | 'submit';

type VisibleTab = 'authoring' | 'fill' | 'serialization';

const TABS: readonly VisibleTab[] = ['fill', 'authoring', 'serialization'];

const normalizeTab = (tab: FieldDemoTab): VisibleTab =>
  tab === 'submit' ? 'fill' : tab;

const segmented = 'flex h-7 items-center gap-0.5 rounded-lg bg-muted p-0.5';

const segment =
  'h-6 min-w-0 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:bg-input/60';

const pill =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs text-foreground/80 tabular-nums data-[state=done]:border-emerald-500/30 data-[state=done]:bg-emerald-500/10 data-[state=done]:text-emerald-700 dark:data-[state=done]:text-emerald-400 [&>svg]:size-3.5';

type Submitted = ReturnType<typeof replaySubmission> &
  Readonly<{ fields: unknown; role: string }>;

const SAFE_FIELD_ID = /^[\w-]+$/u;

function invalidFieldIds(
  fields: ReadonlyArray<{
    fieldId: string;
    node: { name?: string; role: string };
  }>,
  current: Submitted | null
) {
  if (!current || current.ok) return [];
  const direct = new Set(
    current.issues
      .map((issue) => issue.fieldId)
      .filter((id): id is string => Boolean(id))
  );
  const names = new Set(
    fields
      .filter(({ fieldId }) => direct.has(fieldId))
      .map(({ node }) => `${node.role}\n${node.name ?? ''}`)
      .filter((key) => !key.endsWith('\n'))
  );

  return fields
    .filter(
      ({ fieldId, node }) =>
        SAFE_FIELD_ID.test(fieldId) &&
        (direct.has(fieldId) ||
          (node.name !== undefined && names.has(`${node.role}\n${node.name}`)))
    )
    .map(({ fieldId }) => fieldId);
}

export function FieldWorkspace({
  defaultTab,
  lease,
}: {
  defaultTab: FieldDemoTab;
  lease: SubmitLease;
}) {
  const { copy } = lease;
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const fillRole = usePluginStore(FieldPlugin, 'fillRole') ?? null;
  const fields = useEditorSelector((c) => c.plugin(FieldPlugin).read.fields(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const [tab, setTab] = React.useState<VisibleTab>(() =>
    normalizeTab(defaultTab)
  );
  const [role, setRole] = React.useState(lease.tenant);
  const [accepted, setAccepted] = React.useState(() =>
    seededSubmissions(lease)
  );
  const [shown, setShown] = React.useState<Submitted | null>(null);
  const [view, setView] = React.useState('summary');
  const current =
    shown?.fields === fields && shown.role === fillRole ? shown : null;
  const { done, total } = requiredProgress(fields, fillRole);
  const ready = done === total;
  const submitted = current?.ok === true;
  const fillsLease = tab === 'fill';
  const invalidIds = invalidFieldIds(fields, current);

  const setFillRole = (next: string | null) =>
    editor.plugin(FieldPlugin).store.set({ fillRole: next });

  const openTab = (next: VisibleTab) => {
    if (!closeFieldSettings(modelEditor)) return;
    setTab(next);
    setFillRole(next === 'authoring' ? null : role);
  };

  const switchRole = (next: string) => {
    if (!closeFieldSettings(modelEditor)) return;
    setRole(next);
    setFillRole(next);
  };

  const submit = () => {
    if (fillRole === null || !closeFieldSettings(modelEditor)) return;
    const next = replaySubmission(
      accepted,
      editor.read.value(),
      fillRole,
      (other) => editor.plugin(FieldPlugin).read.submission(other),
      lease
    );
    if (next.ok) setAccepted(next.accepted);
    setShown({ ...next, fields, role: fillRole });
    setTab('fill');
  };

  const prefill = () => {
    if (!closeFieldSettings(modelEditor)) return;
    editor.update((tx) => {
      for (const [fieldId, value] of sampleAnswers(fields, lease)) {
        tx.plugin(FieldPlugin).update(fieldId, { value });
      }
    });
    if (tab === 'fill') switchRole(lease.tenant);
  };

  const mirrorCss = `[data-slot="field-demo"] [data-field-id][data-state="open"]{border-color:var(--foreground)!important;background-color:color-mix(in oklab,var(--primary) 8%,transparent)!important;box-shadow:0 0 0 2px color-mix(in oklab,var(--ring) 35%,transparent);}[data-slot="field-demo"]:has([data-field-id="tenant"][data-state="open"]) [data-field-id="tenant-again"],[data-slot="field-demo"]:has([data-field-id="tenant-again"][data-state="open"]) [data-field-id="tenant"]{border-style:dashed!important;border-color:var(--ring)!important;background-color:color-mix(in oklab,var(--primary) 3%,transparent)!important;}`;
  const invalidCss =
    invalidIds.length > 0
      ? `${invalidIds
          .map((id) => `[data-slot="field-demo"] [data-field-id="${id}"]`)
          .join(
            ','
          )}{border-color:var(--destructive)!important;background-color:color-mix(in oklab,var(--destructive) 8%,transparent)!important;box-shadow:0 0 0 2px color-mix(in oklab,var(--destructive) 20%,transparent);}`
      : '';

  return (
    <div className="@container w-full overflow-hidden rounded-xl border bg-background shadow-xs">
      <style>{`${mirrorCss}${invalidCss}`}</style>
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
        <div aria-label="Field demo views" className={segmented} role="tablist">
          {TABS.map((id) => (
            <button
              key={id}
              aria-selected={tab === id}
              className={segment}
              data-state={tab === id ? 'on' : 'off'}
              role="tab"
              type="button"
              onClick={() => openTab(id)}
            >
              {copy.tabs[id]}
            </button>
          ))}
        </div>
        {tab === 'fill' && (
          <Button
            className="ms-auto h-7 px-2 text-xs sm:px-2.5"
            size="sm"
            variant="ghost"
            onClick={prefill}
          >
            <PlateAiIcon />
            <span className="hidden sm:inline">{copy.prefill}</span>
            <span className="sm:hidden">{copy.prefillShort}</span>
          </Button>
        )}
        {(tab === 'authoring' || fillsLease) && (
          <div
            className={cn(
              'flex w-full items-center gap-2 sm:w-auto sm:flex-nowrap',
              tab === 'authoring' && 'sm:ms-auto'
            )}
          >
            {tab === 'authoring' && (
              <Toolbar className="gap-0.5 p-0 [&_button]:h-7">
                <FieldToolbarButton label={copy.insertField} />
                <UndoToolbarButton />
                <RedoToolbarButton />
              </Toolbar>
            )}
            {fillsLease && (
              <>
                <ToggleGroup
                  aria-label="Fill role"
                  className={segmented}
                  size="sm"
                  spacing={1}
                  type="single"
                  value={fillRole ?? ''}
                  onValueChange={(next) => next && switchRole(next)}
                >
                  {[lease.tenant, lease.landlord].map((id) => (
                    <ToggleGroupItem key={id} className={segment} value={id}>
                      {roleName(lease, id)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {total > 0 && (
                  <button
                    className={`${pill} justify-center px-2.5 enabled:cursor-pointer enabled:transition-colors enabled:hover:border-foreground/30 enabled:hover:text-foreground sm:w-32`}
                    data-state={submitted || ready ? 'done' : 'todo'}
                    disabled={submitted || ready}
                    title={
                      submitted || ready
                        ? undefined
                        : 'Jump to next required field'
                    }
                    type="button"
                    onClick={() => focusNextRequiredField(modelEditor)}
                  >
                    {(submitted || ready) && <CheckIcon />}
                    {submitted
                      ? copy.submitted
                      : ready
                        ? copy.ready
                        : copy.progress(done, total)}
                    {!submitted && !ready && <ArrowRightIcon />}
                  </button>
                )}
                <Button
                  className="ms-auto h-7 px-3 text-xs sm:ms-0"
                  disabled={submitted}
                  size="sm"
                  onClick={submit}
                >
                  {copy.submit}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {tab === 'fill' && view === 'print' ? (
        <PrintCanvas current={current} lease={lease} />
      ) : (
        <EditorFrame className="min-h-[545px] [&_[data-editor-value]]:text-base [&_[data-editor-value]]:font-normal [&_[data-slot=popover-trigger]:not([data-field-id])]:text-foreground [&_h2]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl sm:[&_h2]:text-3xl [&_th]:text-xs [&_th]:tracking-wide [&_th]:text-muted-foreground [&_th]:uppercase">
          <EditorContainer>
            <Editor aria-label="Lease" className="pt-5 pb-6" variant="demo" />
          </EditorContainer>
        </EditorFrame>
      )}
      {tab === 'fill' && (
        <SubmissionPanel
          current={current}
          lease={lease}
          role={fillRole ?? role}
          view={view}
          onContinue={switchRole}
          onFocus={(fieldId) =>
            focusField(modelEditor, fieldId, { open: true })
          }
          onView={setView}
        />
      )}
      {tab === 'authoring' && (
        <AuthorSchemaPanel
          fields={fields}
          lease={lease}
          onFocus={(fieldId) =>
            focusField(modelEditor, fieldId, { open: true })
          }
        />
      )}
      {tab === 'serialization' && <ExportPanel lease={lease} />}
    </div>
  );
}

function PrintMention(props: EditorElementProps<typeof BaseMentionPlugin>) {
  const { element } = props;

  return (
    <EditorElement as="span" {...props}>
      {element.label ?? element.ref}
      {props.children}
    </EditorElement>
  );
}

function PrintDate(props: EditorElementProps<typeof BaseDatePlugin>) {
  return (
    <EditorElement as="span" {...props}>
      {formatDateChipLabel(props.element.value, { relative: false })}
      {props.children}
    </EditorElement>
  );
}

const LeaseContext = React.createContext<
  Pick<SubmitLease, 'currency' | 'locale'>
>({ currency: 'USD', locale: 'en-US' });

function PrintField(props: EditorElementProps<typeof BaseFieldPlugin>) {
  const { editor, element } = props;
  const lease = React.useContext(LeaseContext);
  const skipped =
    editor.plugin(BaseFieldPlugin).read.field(element.fieldId)?.applies ===
    false;

  if (skipped) {
    return (
      <EditorElement
        as="span"
        className="text-muted-foreground italic"
        {...props}
      >
        N/A
        {props.children}
      </EditorElement>
    );
  }

  if (element.kind === 'checkbox' && element.name === 'has_pet') {
    return (
      <span className="inline-flex items-baseline gap-1">
        <FieldElementStatic {...props} />
        <span>{element.label}</span>
      </span>
    );
  }

  if (
    (element.kind === 'number' || element.kind === 'date') &&
    element.value !== undefined
  ) {
    const formatted = formatFieldDisplayValue(element, lease);

    if (formatted) {
      return (
        <EditorElement as="span" {...props}>
          {formatted}
          {props.children}
        </EditorElement>
      );
    }
  }

  return <FieldElementStatic {...props} />;
}

function AuthorSchemaPanel({
  fields,
  lease,
  onFocus,
}: {
  fields: ReadonlyArray<{
    fieldId: string;
    node: {
      condition?: unknown;
      kind: string;
      label: string;
      name?: string;
      required?: boolean;
      role: string;
    };
  }>;
  lease: SubmitLease;
  onFocus: (fieldId: string) => void;
}) {
  const uniqueMap = new Map<
    string,
    {
      count: number;
      fieldId: string;
      kind: string;
      label: string;
      required: boolean;
      role: string;
    }
  >();

  for (const { fieldId, node } of fields) {
    const key = `${node.role}\n${node.name ?? fieldId}`;
    const existing = uniqueMap.get(key);

    if (existing) {
      existing.count += 1;
    } else {
      uniqueMap.set(key, {
        count: 1,
        fieldId,
        kind: node.kind,
        label: node.label,
        required: Boolean(node.required),
        role: node.role,
      });
    }
  }

  const unique = [...uniqueMap.values()];
  const linkedCount = unique.filter((item) => item.count > 1).length;
  const appItems = unique.filter((item) => item.role === lease.app);
  const landlordItems = unique.filter((item) => item.role === lease.landlord);
  const tenantItems = unique.filter((item) => item.role === lease.tenant);

  const renderChips = (items: typeof unique) => (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <button
          key={item.fieldId}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border bg-muted/30 px-2 text-xs transition-colors hover:border-foreground/30 hover:bg-muted/60"
          type="button"
          onClick={() => onFocus(item.fieldId)}
        >
          <span className="font-medium text-foreground">{item.label}</span>
          {item.required && <span className="text-destructive">*</span>}
          {item.label.toLowerCase() !== item.kind && (
            <span className="text-[11px] text-muted-foreground">
              {item.kind}
            </span>
          )}
          {item.count > 1 && (
            <span className="rounded bg-foreground/10 px-1 text-[10px] font-medium text-foreground tabular-nums">
              ×{item.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <section
      aria-label="Template fields"
      className="flex flex-col gap-2.5 border-t bg-muted/20 px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{lease.copy.templateFields}</h3>
        <span className={pill}>
          {lease.copy.fieldCounts(fields.length, linkedCount)}
        </span>
      </div>
      <div className="grid gap-2.5 sm:h-44 @2xl:grid-cols-2">
        <div className="flex h-full min-w-0 flex-col gap-2 rounded-lg border bg-background p-2.5">
          {appItems.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {lease.copy.appRole}
              </h4>
              {renderChips(appItems)}
            </div>
          )}
          <div
            className={cn(
              'flex flex-col gap-1.5',
              appItems.length > 0 && 'border-t pt-2'
            )}
          >
            <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {roleName(lease, lease.landlord)}
            </h4>
            {renderChips(landlordItems)}
          </div>
        </div>
        <div className="flex h-full min-w-0 flex-col gap-1.5 rounded-lg border bg-background p-2.5">
          <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {roleName(lease, lease.tenant)}
          </h4>
          {renderChips(tenantItems)}
        </div>
      </div>
    </section>
  );
}

const presentation = createEditor({
  plugins: [
    HtmlPlugin,
    ...BaseBasicBlocksKit,
    ...BaseBasicMarksKit,
    ...BaseTableKit,
    BaseDatePlugin.configure({ component: PrintDate }),
    BaseMentionPlugin.configure({ component: PrintMention }),
    BaseFieldPlugin.configure({ component: PrintField }),
  ],
});

function PrintCanvas({
  current,
  lease,
}: {
  current: Submitted | null;
  lease: SubmitLease;
}) {
  const live = useEditorSelector((c) => c.read.value(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const document: EditorDocumentValue = current?.ok ? current.document : live;

  return (
    <div className="min-h-[545px] bg-background px-4 pt-5 pb-6 text-base sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] [&_.group\/table]:pe-7 [&_h2]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl sm:[&_h2]:text-3xl [&_th]:text-xs [&_th]:tracking-wide [&_th]:text-muted-foreground [&_th]:uppercase">
      <LeaseContext.Provider value={lease}>
        <EditorStatic
          className="text-base break-words whitespace-break-spaces"
          document={document}
          editor={presentation}
        />
      </LeaseContext.Provider>
    </div>
  );
}

function SubmissionPanel({
  current,
  lease,
  onContinue,
  onFocus,
  onView,
  role,
  view,
}: {
  current: Submitted | null;
  lease: SubmitLease;
  onContinue: (role: string) => void;
  onFocus: (fieldId: string) => void;
  onView: (view: string) => void;
  role: string;
  view: string;
}) {
  const { copy } = lease;
  const live = useEditorSelector((c) => c.read.value(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const document: EditorDocumentValue = current?.ok ? current.document : live;
  const groups = summaryGroups(document, lease, current?.ok === true);
  const activeGroup =
    groups.find((group) => group.role === role) ??
    groups.find((group) => group.role === lease.tenant);
  const appCount =
    groups.find((group) => group.role === lease.app)?.rows.length ?? 0;
  const landlordCount =
    role === lease.tenant
      ? (groups.find((group) => group.role === lease.landlord)?.rows.length ??
        0)
      : 0;
  const lockedLabel = copy.lockedRoles(appCount, landlordCount);
  const issuesByKey = new Map<
    string,
    { code: string; fieldId?: string; text: string }
  >();

  if (current && !current.ok) {
    for (const issue of current.issues) {
      const lookup = issue.key ?? issue.fieldId ?? issue.label;
      if (lookup && !issuesByKey.has(lookup)) {
        issuesByKey.set(lookup, {
          code: issue.code,
          fieldId: issue.fieldId,
          text: issue.text,
        });
      }
    }
  }
  const allMissing =
    current !== null &&
    !current.ok &&
    current.issues.length > 0 &&
    current.issues.every((issue) => issue.code === 'missing-required');
  const alertText =
    current && !current.ok
      ? allMissing
        ? copy.fixCount(current.issues.length)
        : (current.issues[0]?.text ?? copy.fixBeforeSubmit)
      : null;

  return (
    <section
      aria-label="Submission"
      className="flex flex-col gap-2.5 border-t bg-muted/20 px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">
          {copy.submissionOf(roleName(lease, role))}
        </h3>
        {alertText && (
          <span
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-destructive/20 bg-destructive/10 px-2.5 text-xs font-medium text-destructive"
            role="alert"
          >
            <TriangleAlertIcon className="size-3.5 shrink-0" />
            {alertText}
          </span>
        )}
        <div className="ms-auto flex flex-wrap items-center gap-2">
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
          <ToggleGroup
            aria-label="Submission view"
            className={segmented}
            size="sm"
            spacing={1}
            type="single"
            value={view}
            onValueChange={(next) => next && onView(next)}
          >
            <ToggleGroupItem className={segment} value="summary">
              {copy.liveView}
            </ToggleGroupItem>
            <ToggleGroupItem className={segment} value="print">
              {copy.printPreview}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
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
    </section>
  );
}

const formatHtml = (html: string) =>
  html
    .replace(
      />(?=<\/?(?:h[1-6]|p|table|tbody|thead|tr)[\s>])(?!<\/(?:h[1-6]|p)\b)/gu,
      '>\n'
    )
    .replace(/<(span|time)\s+([^>]+)>/gu, (_, tag: string, attrs: string) => {
      const parts = attrs.match(/[\w-]+="[^"]*"|[\w-]+/gu) ?? [attrs];
      const lines: string[] = [];
      let line = `  <${tag}`;

      for (const part of parts) {
        if (line.length + part.length + 1 > 92 && line !== `  <${tag}`) {
          lines.push(line);
          line = `    ${part}`;
        } else {
          line = `${line} ${part}`;
        }
      }
      lines.push(`${line}>`);

      return `\n${lines.join('\n')}`;
    });

const textProp = (value: unknown) => (typeof value === 'string' ? value : '');

const formatWordText = (
  nodes: ReadonlyArray<Record<string, unknown>>,
  lease: SubmitLease
): string => {
  const inlineText = (
    children: ReadonlyArray<Record<string, unknown>>
  ): string =>
    children
      .map((child) => {
        if (typeof child.text === 'string') return child.text;
        if (child.type === 'mention') {
          return textProp(child.label) || textProp(child.ref);
        }
        if (child.type === 'date') {
          return typeof child.value === 'string'
            ? formatDateChipLabel(child.value, { relative: false })
            : '';
        }
        if (child.type === 'field') {
          const val = child.value;
          const fieldLabel = textProp(child.label);
          const options = Array.isArray(child.options)
            ? (child.options as ReadonlyArray<{ label: string; value: string }>)
            : [];
          if (child.kind === 'checkbox') {
            return val === true ? `[x] ${fieldLabel}` : `[ ] ${fieldLabel}`;
          }
          const formatted = formatFieldDisplayValue(
            {
              kind: child.kind as never,
              options,
              value: val as never,
            },
            lease
          );
          if (formatted) return formatted;
          return `[${fieldLabel}]`;
        }
        if (Array.isArray(child.children)) {
          return inlineText(child.children as Array<Record<string, unknown>>);
        }
        return '';
      })
      .join('');

  return nodes
    .map((block) => {
      if (block.type === 'table' && Array.isArray(block.children)) {
        return (block.children as Array<Record<string, unknown>>)
          .map((row) =>
            Array.isArray(row.children)
              ? (row.children as Array<Record<string, unknown>>)
                  .map((cell) =>
                    inlineText(
                      Array.isArray(cell.children)
                        ? (cell.children as Array<Record<string, unknown>>)
                        : []
                    )
                  )
                  .join(' | ')
              : ''
          )
          .join('\n');
      }
      return inlineText(
        Array.isArray(block.children)
          ? (block.children as Array<Record<string, unknown>>)
          : []
      );
    })
    .filter(Boolean)
    .join('\n\n');
};

function ExportPanel({ lease }: { lease: SubmitLease }) {
  const { copy } = lease;
  const editor = useModelEditor();
  const value = useEditorSelector((current) => current.read.children(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const [format, setFormat] = React.useState('HTML');
  const [word, setWord] = React.useState<readonly DocxDiagnostic[] | null>(
    null
  );
  const outputs = useEditorSelector(
    (current) => ({
      HTML: current.api.html.serialize(),
      Markdown: current.plugin(MarkdownPlugin).api.serialize(),
    }),
    { dependsOn: 'document' }
  );

  React.useEffect(() => {
    let current = true;

    void import('platejs/docx')
      .then(({ exportDocx }) =>
        exportDocx(editor, {
          lossPolicy: 'allow',
          projection: 'proposed',
        })
      )
      .then((result) => {
        if (current) setWord(result.diagnostics);
      });

    return () => {
      current = false;
    };
  }, [editor, value]);

  const wordPreview = formatWordText(value, lease);

  const panels = [
    {
      data: 'data' in outputs.HTML ? formatHtml(outputs.HTML.data) : null,
      diagnostics: outputs.HTML.diagnostics,
      title: 'HTML',
    },
    {
      data: 'data' in outputs.Markdown ? outputs.Markdown.data : null,
      diagnostics: outputs.Markdown.diagnostics,
      title: 'Markdown',
    },
    { data: wordPreview, diagnostics: word ?? [], title: 'Word' },
  ].map(({ data, diagnostics, title }) => {
    const lines = new Map<string, number>();

    for (const diagnostic of diagnostics) {
      const count = 'count' in diagnostic ? diagnostic.count : 1;

      lines.set(
        diagnostic.message,
        (lines.get(diagnostic.message) ?? 0) + count
      );
    }

    return {
      data,
      lines: [...lines],
      title,
      total: [...lines.values()].reduce((sum, count) => sum + count, 0),
    };
  });

  const active = panels.find((panel) => panel.title === format) ?? panels[0];

  return (
    <section
      aria-label="Export"
      className="flex flex-col gap-2.5 border-t bg-muted/20 px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{copy.tabs.serialization}</h3>
        <span className={pill}>
          {active.total > 0 ? copy.dropped(active.total) : copy.fieldsPreserved}
        </span>
        <div className="ms-auto flex items-center gap-2">
          <ToggleGroup
            aria-label="Export format"
            className={segmented}
            size="sm"
            spacing={1}
            type="single"
            value={format}
            onValueChange={(next) => next && setFormat(next)}
          >
            {panels.map(({ title }) => (
              <ToggleGroupItem key={title} className={segment} value={title}>
                {title}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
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
    </section>
  );
}
