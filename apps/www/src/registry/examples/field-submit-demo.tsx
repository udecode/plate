'use client';

import { ArrowRightIcon, CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { createEditor } from 'platejs';
import { FieldPlugin } from 'platejs/field/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useModelEditor,
  usePluginStore,
} from 'platejs/react';
import { EditorStatic } from 'platejs/static';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  FieldKit,
  focusField,
  focusNextRequiredField,
} from '@/registry/components/editor/field';
import { BaseFieldKit } from '@/registry/components/editor/field-static';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { submitLease as submitLeaseCn } from '@/registry/examples/values/cn/field-submit-value';
import {
  noneAccepted,
  prefillSubmission,
  replaySubmission,
  requiredProgress,
  roleName,
  type SubmitLease,
  submitLease,
  summaryGroups,
} from '@/registry/examples/values/field-submit-value';

const AUTHOR = 'author';
const presentation = createEditor({
  plugins: [...BaseBasicBlocksKit, ...BaseBasicMarksKit, ...BaseFieldKit],
});
const pill =
  'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs text-muted-foreground tabular-nums data-[state=done]:border-emerald-500/30 data-[state=done]:bg-emerald-500/10 data-[state=done]:text-emerald-700 dark:data-[state=done]:text-emerald-400 [&>svg]:size-3.5';
const segment =
  'h-7 rounded-md px-3 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:bg-input/60';

function SubmitWorkspace({ lease }: { lease: SubmitLease }) {
  const { copy } = lease;
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const fillRole = usePluginStore(FieldPlugin, 'fillRole') ?? null;
  const fields = useEditorSelector((c) => c.plugin(FieldPlugin).read.fields(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const [accepted, setAccepted] = React.useState(noneAccepted);
  const [shown, setShown] = React.useState<
    (ReturnType<typeof replaySubmission> & { fields: unknown }) | null
  >(null);
  const [view, setView] = React.useState('summary');
  const current = shown?.fields === fields ? shown : null;
  const prefilled = accepted.submissions.some((e) => e.role === lease.app);
  const { done, total } = requiredProgress(fields, fillRole);
  const nextRole = current?.ok ? current.nextRole : undefined;
  const switchRole = (role: string) =>
    closeFieldSettings(modelEditor) &&
    editor
      .plugin(FieldPlugin)
      .store.set({ fillRole: role === AUTHOR ? null : role });
  const submit = (role: string) => {
    const next = replaySubmission(
      accepted,
      editor.read.value(),
      role,
      (other) => editor.plugin(FieldPlugin).read.submission(other),
      lease
    );
    if (next.ok) setAccepted(next.accepted);
    setShown({ ...next, fields });
  };
  const prefill = () => {
    if (!closeFieldSettings(modelEditor)) return;
    const next = prefillSubmission(editor.read.value(), lease);
    setShown(next.ok ? null : { ...next, fields });
    if (!next.ok) return;
    editor.update((tx) => {
      for (const [id, value] of next.values) {
        tx.plugin(FieldPlugin).update(id, { value });
      }
    });
    setAccepted(next.accepted);
    editor.plugin(FieldPlugin).store.set({ fillRole: lease.tenant });
  };

  return (
    <div className="overflow-hidden rounded-xl border bg-background shadow-xs">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
        {(fillRole === null || !prefilled) && (
          <Button
            className={fillRole === null ? 'rounded-full px-3.5' : undefined}
            size="sm"
            variant={fillRole === null ? 'default' : 'ghost'}
            onClick={prefill}
          >
            <PlateAiIcon />
            {copy.prefill}
          </Button>
        )}
        {fillRole !== null && total > 0 && (
          <button
            className={`${pill} enabled:cursor-pointer enabled:transition-colors enabled:hover:border-foreground/30 enabled:hover:text-foreground`}
            data-state={done === total ? 'done' : 'todo'}
            disabled={done === total}
            title={done === total ? undefined : 'Jump to next required field'}
            type="button"
            onClick={() => focusNextRequiredField(modelEditor)}
          >
            {done === total && <CheckIcon />}
            {done === total ? copy.ready : copy.progress(done, total)}
            {done < total && <ArrowRightIcon />}
          </button>
        )}
        <div className="ms-auto flex items-center gap-2">
          <ToggleGroup
            aria-label="Fill role"
            className="rounded-lg bg-muted p-0.5"
            size="sm"
            spacing={1}
            type="single"
            value={fillRole ?? AUTHOR}
            onValueChange={(role) => role && switchRole(role)}
          >
            {Object.entries(lease.labels).map(([role, label]) => (
              <ToggleGroupItem key={role} className={segment} value={role}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {fillRole !== null && (
            <Button size="sm" onClick={() => submit(fillRole)}>
              {copy.submit}
            </Button>
          )}
        </div>
      </div>
      <EditorFrame
        className="min-h-[340px] data-[state=submitted]:min-h-0 [&_h2]:mt-0 [&_h2]:mb-3 [&_h2]:text-3xl"
        data-state={current ? 'submitted' : undefined}
      >
        <EditorContainer>
          <Editor className="pt-6 pb-8" variant="demo" />
        </EditorContainer>
      </EditorFrame>

      {current && (
        <section
          aria-label="Submission"
          className="flex flex-col gap-3 border-t bg-muted/20 px-4 py-3 text-sm data-[state=refused]:gap-2 data-[state=refused]:bg-destructive/5"
          data-state={current.ok ? 'done' : 'refused'}
        >
          {current.ok ? (
            <div className="flex flex-wrap items-center gap-2">
              <CheckIcon className="size-6 rounded-full bg-emerald-500/10 p-1.5 text-emerald-600 dark:text-emerald-400" />
              <h3 className="font-medium">{current.title}</h3>
              <span
                className={pill}
                data-state={current.complete ? 'done' : 'todo'}
              >
                {current.status}
              </span>
              <div className="ms-auto flex flex-wrap items-center gap-2">
                {nextRole && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => switchRole(nextRole)}
                  >
                    {copy.continueAs(roleName(lease, nextRole))}
                  </Button>
                )}
                <ToggleGroup
                  aria-label="Submission view"
                  className="rounded-lg bg-muted p-0.5"
                  onValueChange={(next) => next && setView(next)}
                  size="sm"
                  spacing={1}
                  type="single"
                  value={view}
                >
                  <ToggleGroupItem className={segment} value="summary">
                    {copy.summary}
                  </ToggleGroupItem>
                  <ToggleGroupItem className={segment} value="print">
                    {copy.printPreview}
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
            </div>
          ) : (
            <>
              <h3 className="flex items-center gap-2 font-medium text-destructive">
                <TriangleAlertIcon className="size-4 shrink-0" />
                {copy.fixBeforeSubmit}
              </h3>
              <ul className="flex flex-col gap-1.5 ps-6">
                {current.issues.map((issue) => (
                  <li
                    key={`${issue.label ?? ''}\n${issue.text}`}
                    className="flex flex-wrap items-center gap-2"
                  >
                    {issue.label && (
                      <button
                        className="rounded-full border border-destructive/20 bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive enabled:cursor-pointer enabled:transition-colors enabled:hover:bg-destructive/20"
                        disabled={!issue.fieldId || fillRole === null}
                        type="button"
                        onClick={() =>
                          issue.fieldId &&
                          focusField(modelEditor, issue.fieldId, { open: true })
                        }
                      >
                        {issue.label}
                      </button>
                    )}
                    <span className="text-foreground/80">{issue.text}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {current.ok && view === 'summary' && (
            <div className="grid gap-3 @2xl:grid-cols-3">
              {summaryGroups(current.document, lease).map((group) => (
                <div
                  key={group.role}
                  className="flex min-w-0 flex-col gap-2 rounded-lg border bg-background p-3"
                >
                  <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {group.title}
                  </h4>
                  <dl className="flex flex-col gap-1.5">
                    {group.rows.map((row) => (
                      <div key={row.key} className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">{row.label}</dt>
                        <dd
                          className="text-end font-medium tabular-nums data-[state=empty]:font-normal data-[state=empty]:text-muted-foreground/70 data-[state=empty]:italic"
                          data-state={row.answered ? 'answered' : 'empty'}
                        >
                          {row.text}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          )}
          {current.ok && view === 'print' && (
            <div className="rounded-lg border bg-background px-6 py-5 shadow-xs sm:px-10 [&_h2]:mt-0">
              <EditorStatic
                className="text-sm break-words whitespace-break-spaces"
                document={current.document}
                editor={presentation}
              />
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default function FieldSubmitDemo() {
  const lease = useLocale() === 'cn' ? submitLeaseCn : submitLease;
  const editor = useCreateEditor({
    initialValue: lease.value,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...FieldKit],
  });
  return (
    <EditorRoot editor={editor}>
      <div
        className="@container mx-auto max-w-4xl p-3 sm:p-4"
        data-slot="field-submit-demo"
      >
        <SubmitWorkspace lease={lease} />
      </div>
    </EditorRoot>
  );
}
