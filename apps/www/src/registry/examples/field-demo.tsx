'use client';

import { ArrowRightIcon, CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { fillsField, type FieldRefusal } from 'platejs/field';
import { FieldPlugin } from 'platejs/field/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useModelEditor,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { DateKit } from '@/registry/components/editor/date';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  FieldKit,
  focusNextRequiredField,
} from '@/registry/components/editor/field';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MentionKit } from '@/registry/components/editor/mention';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { fieldLease as fieldLeaseCn } from '@/registry/examples/values/cn/field-value';
import {
  type Accepted,
  documentFields,
  type FieldLease,
  fieldLease,
  prefillLease,
  refusalMessages,
  roleName,
  submitLease,
  submittedMessage,
} from '@/registry/examples/values/field-value';

const AUTHOR = 'author';

type Shown = Readonly<{ children: unknown; role: string }> &
  (
    | { messages: readonly string[]; ok: false }
    | { ok: true; pending: readonly string[] }
  );

function FieldWorkspace({ lease }: { lease: FieldLease }) {
  const { copy } = lease;
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const fillRole = usePluginStore(FieldPlugin, 'fillRole') ?? null;
  const value = useEditorSelector((current) => current.read.children(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const fields = useEditorSelector(
    (current) => current.plugin(FieldPlugin).read.fields(),
    { dependsOn: 'document', equalityFn: Object.is }
  );
  const [accepted, setAccepted] = React.useState<Accepted>({
    submissions: [],
    template: null,
  });
  const [shown, setShown] = React.useState<Shown | null>(null);
  // Any edit after a submit makes its feedback stale, so it hides.
  const current = shown?.children === value ? shown : null;
  const prefilled = accepted.submissions.some(
    (entry) => entry.role === lease.app
  );

  // The active role's required questions that apply now, one per name.
  const required = new Map<string, boolean>();

  for (const { applies, fieldId, node } of fields) {
    if (node.role !== fillRole || !node.required || applies !== true) continue;

    const key = node.name ?? fieldId;

    required.set(key, required.get(key) || fillsField(node, node.value));
  }

  const done = [...required.values()].filter(Boolean).length;
  const ready = required.size > 0 && done === required.size;

  const switchRole = (role: string) => {
    if (!closeFieldSettings(modelEditor)) return;

    editor
      .plugin(FieldPlugin)
      .store.set({ fillRole: role === AUTHOR ? null : role });
  };

  const refuse = (role: string, refusals: readonly FieldRefusal[]) =>
    setShown({
      children: editor.read.children(),
      messages: refusalMessages(refusals, editor.read.value(), lease),
      ok: false,
      role,
    });

  const submit = (role: string) => {
    const { read } = editor.plugin(FieldPlugin);
    const children = editor.read.children();
    const next = submitLease(accepted, editor.read.value(), role, (other) =>
      read.submission(other)
    );

    if (!next.result.ok) {
      refuse(role, next.result.refusals);

      return;
    }

    setAccepted(next.accepted);
    setShown({ children, ok: true, pending: next.result.pending, role });
  };

  // Locks the app's data, syncs the tenant's name and hands over to Tenant.
  const prefill = () => {
    if (!closeFieldSettings(modelEditor)) return;

    const { accepted: started, start } = prefillLease(
      editor.read.value(),
      lease
    );

    if (!start.ok) {
      refuse(lease.tenant, start.refusals);

      return;
    }

    editor.update((tx) => {
      for (const { fieldId, node } of documentFields(start.document)) {
        tx.plugin(FieldPlugin).update(fieldId, { value: node.value });
      }
    });
    setAccepted(started);
    editor.plugin(FieldPlugin).store.set({ fillRole: lease.tenant });
  };

  const nextRole =
    current?.ok === true
      ? current.pending.find(
          (role) => role !== fillRole && Object.hasOwn(lease.labels, role)
        )
      : undefined;

  return (
    <div className="overflow-hidden rounded-xl border bg-background shadow-xs">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
        {fillRole === null && (
          <Toolbar className="p-0">
            <FieldToolbarButton />
          </Toolbar>
        )}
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
        {fillRole !== null &&
          required.size > 0 &&
          (ready ? (
            <span
              className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs text-muted-foreground tabular-nums data-[state=ready]:border-emerald-500/30 data-[state=ready]:bg-emerald-500/10 data-[state=ready]:text-emerald-700 dark:data-[state=ready]:text-emerald-400"
              data-state="ready"
            >
              <CheckIcon className="size-3.5" />
              {copy.ready}
            </span>
          ) : (
            <button
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs text-muted-foreground tabular-nums transition-colors hover:border-foreground/30 hover:text-foreground"
              data-state="pending"
              title="Jump to next required field"
              type="button"
              onClick={() => focusNextRequiredField(modelEditor)}
            >
              {copy.progress(done, required.size)}
              <ArrowRightIcon className="size-3.5" />
            </button>
          ))}
        <div className="ms-auto flex items-center gap-2">
          <ToggleGroup
            aria-label="Fill role"
            className="rounded-lg bg-muted p-0.5"
            onValueChange={(role) => role && switchRole(role)}
            size="sm"
            spacing={1}
            type="single"
            value={fillRole ?? AUTHOR}
          >
            {Object.entries(lease.labels).map(([role, label]) => (
              <ToggleGroupItem
                key={role}
                className="h-7 rounded-md px-3 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:bg-input/60"
                value={role}
              >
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

      {current && (
        <section
          aria-label="Submission"
          className="flex items-start gap-2.5 border-b px-3 py-2 text-sm data-[state=done]:bg-emerald-500/5 data-[state=done]:text-emerald-700 data-[state=refused]:bg-destructive/5 data-[state=refused]:text-destructive dark:data-[state=done]:text-emerald-400 [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0"
          data-state={current.ok ? 'done' : 'refused'}
        >
          {current.ok ? <CheckIcon /> : <TriangleAlertIcon />}
          {current.ok ? (
            <p className="flex-1">
              {submittedMessage(lease, current.role, current.pending)}
            </p>
          ) : (
            <ul className="flex flex-1 flex-col gap-1">
              {current.messages.map((message, index) => (
                <li key={`${index}-${message}`}>{message}</li>
              ))}
            </ul>
          )}
          {nextRole && (
            <Button
              className="-my-1"
              size="sm"
              variant="outline"
              onClick={() => switchRole(nextRole)}
            >
              {copy.continueAs(roleName(lease, nextRole))}
            </Button>
          )}
        </section>
      )}

      <EditorFrame className="min-h-[540px]">
        <EditorContainer>
          <Editor variant="demo" className="pt-6 pb-10" />
        </EditorContainer>
      </EditorFrame>
    </div>
  );
}

export default function FieldDemo() {
  const lease = useLocale() === 'cn' ? fieldLeaseCn : fieldLease;
  const editor = useCreateEditor({
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...TableKit,
      ...DateKit,
      ...MentionKit,
      ...FieldKit,
      ...MarkdownKit,
    ],
    initialValue: lease.value,
  });

  return (
    <EditorRoot editor={editor}>
      <div
        className="@container mx-auto max-w-4xl p-3 sm:p-4 [&_h2]:mt-0 [&_h2]:mb-3 [&_h2]:text-3xl [&_th]:text-xs [&_th]:tracking-wide [&_th]:text-muted-foreground [&_th]:uppercase"
        data-slot="field-demo"
      >
        <FieldWorkspace lease={lease} />
      </div>
    </EditorRoot>
  );
}
