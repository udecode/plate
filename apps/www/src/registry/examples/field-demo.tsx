'use client';

import { cn } from 'cn';
import { CheckIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { createEditor, type EditorDocumentValue } from 'platejs';
import {
  applyFieldValues,
  BaseFieldPlugin,
  fieldSubmission,
  fillsField,
  type FieldRefusal,
  type FieldSubmission,
  startFieldValues,
} from 'platejs/field';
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
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { DateKit } from '@/registry/components/editor/date';
import { BaseDateKit } from '@/registry/components/editor/date-static';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  FieldKit,
} from '@/registry/components/editor/field';
import { BaseFieldKit } from '@/registry/components/editor/field-static';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MentionKit } from '@/registry/components/editor/mention';
import { BaseMentionKit } from '@/registry/components/editor/mention-static';
import { TableKit } from '@/registry/components/editor/table';
import { BaseTableKit } from '@/registry/components/editor/table-static';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { fieldValue as fieldValueCn } from '@/registry/examples/values/cn/field-value';
import { fieldValue } from '@/registry/examples/values/field-value';

const presentation = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  ...BaseDateKit,
  ...BaseFieldKit,
  ...BaseMentionKit,
  ...BaseTableKit,
];
const AUTHOR = 'author';

type Copy = Readonly<{
  answerConflict: (label: string) => string;
  complete: string;
  continueAs: (role: string) => string;
  dismiss: string;
  fallback: string;
  invalidValue: (label: string) => string;
  missingRequired: (label: string) => string;
  prefill: string;
  progress: (done: number, total: number) => string;
  ready: string;
  skipped: (label: string) => string;
  submit: string;
  submitted: (role: string, pending: string) => string;
  waiting: (label: string, role: string) => string;
  wrongRole: (label: string) => string;
}>;

const cnCopy: Copy = {
  answerConflict: (label) => `${label}在同名字段中的值不一致。`,
  complete: '租约已完成，所有必填字段均已提交。',
  continueAs: (role) => `继续以${role}身份填写`,
  dismiss: '关闭',
  fallback: '模板暂时无法提交，请在编辑模板中检查字段。',
  invalidValue: (label) => `${label}的值无效。`,
  missingRequired: (label) => `请填写${label}。`,
  prefill: '填入示例',
  progress: (done, total) => `必填 ${done}/${total}`,
  ready: '可以提交',
  skipped: (label) => `${label}不适用，请清空后再提交。`,
  submit: '提交',
  submitted: (role, pending) => `已以${role}身份提交。等待${pending}。`,
  waiting: (label, role) => `${label}需要${role}先填写。`,
  wrongRole: (label) => `${label}由其他角色填写。`,
};

const enCopy: Copy = {
  answerConflict: (label) =>
    `${label} has conflicting values across matching fields.`,
  complete: 'Lease complete. All required fields are submitted.',
  continueAs: (role) => `Continue as ${role}`,
  dismiss: 'Dismiss',
  fallback:
    'This lease cannot be submitted yet. Review its fields in Author mode.',
  invalidValue: (label) => `${label} has an invalid value.`,
  missingRequired: (label) => `Fill in ${label}.`,
  prefill: 'Prefill sample',
  progress: (done, total) => `${done}/${total} required`,
  ready: 'Ready to submit',
  skipped: (label) => `${label} does not apply. Clear it before submitting.`,
  submit: 'Submit',
  submitted: (role, pending) => `Submitted as ${role}. Waiting on ${pending}.`,
  waiting: (label, role) => `${label} is waiting on ${role} first.`,
  wrongRole: (label) => `${label} belongs to another role.`,
};

const cnRoles: Readonly<Record<string, string>> = {
  应用: '应用数据',
  房东: '房东',
  租客: '租客',
};

const enRoles: Readonly<Record<string, string>> = {
  app: 'App data',
  landlord: 'Landlord',
  tenant: 'Tenant',
};

const leases = {
  cn: {
    app: '应用',
    copy: cnCopy,
    labels: {
      [AUTHOR]: '编辑模板',
      房东: '房东',
      租客: '租客',
    },
    roles: cnRoles,
    sample: {
      address: '北京市朝阳区建国路 1 号',
      rent: 8000,
      tenant_name: '林小雨',
    },
    separator: '、',
    tenant: '租客',
    value: fieldValueCn,
  },
  en: {
    app: 'app',
    copy: enCopy,
    labels: {
      [AUTHOR]: 'Author',
      landlord: 'Landlord',
      tenant: 'Tenant',
    },
    roles: enRoles,
    sample: { address: '1 Main St', rent: 1200, tenant_name: 'Ada Lovelace' },
    separator: ' and ',
    tenant: 'tenant',
    value: fieldValue,
  },
};

type Lease = (typeof leases)[keyof typeof leases];

const withoutAnswers = (document: EditorDocumentValue) => {
  const author = createEditor({
    initialValue: document,
    plugins: presentation,
  });

  author.update((tx) => {
    for (const { fieldId } of author.plugin(BaseFieldPlugin).read.fields()) {
      tx.plugin(BaseFieldPlugin).update(fieldId, { value: undefined });
    }
  });

  return author.read.value();
};

const sortedKeys = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
      )
    : value;

const json = (value: unknown) => JSON.stringify(value, sortedKeys);

type Accepted = Readonly<{
  submissions: readonly FieldSubmission[];
  templateJson: string;
}>;

type Shown = Readonly<{ children: unknown; role: string }> &
  (
    | { messages: readonly string[]; ok: false }
    | { ok: true; pending: readonly string[] }
  );

const sameAnswer = (left: unknown, right: unknown) => {
  if (!Array.isArray(left) || !Array.isArray(right)) {
    return Object.is(left, right);
  }
  if (left.length !== right.length) return false;

  const counts = new Map<unknown, number>();

  for (const entry of left) {
    counts.set(entry, (counts.get(entry) ?? 0) + 1);
  }
  for (const entry of right) {
    const count = counts.get(entry);

    if (!count) return false;
    if (count === 1) counts.delete(entry);
    else counts.set(entry, count - 1);
  }

  return counts.size === 0;
};

const sameSubmission = (left: FieldSubmission, right: FieldSubmission) => {
  if (left.role !== right.role) return false;

  const leftKeys = Object.keys(left.values);
  const rightKeys = Object.keys(right.values);

  if (leftKeys.length !== rightKeys.length) return false;

  return leftKeys.every(
    (key) =>
      Object.hasOwn(right.values, key) &&
      sameAnswer(left.values[key], right.values[key])
  );
};

// Like a server, keep the accepted submissions before the first one that this
// role replaces or whose answers changed since, and none once the template changes.
const acceptedPrefix = (
  accepted: Accepted,
  templateJson: string,
  role: string,
  answers: (role: string) => FieldSubmission
) => {
  if (accepted.templateJson !== templateJson) return [];

  const firstStale = accepted.submissions.findIndex(
    (entry) =>
      entry.role === role || !sameSubmission(entry, answers(entry.role))
  );

  return firstStale === -1
    ? accepted.submissions
    : accepted.submissions.slice(0, firstStale);
};

const roleName = (lease: Lease, role: string) => lease.roles[role] ?? role;

const refusalMessage = (
  refusal: FieldRefusal,
  labels: ReadonlyMap<string, string>,
  lease: Lease
) => {
  const { copy } = lease;

  switch (refusal.code) {
    case 'answer-conflict': {
      return copy.answerConflict(labels.get(refusal.fieldIds[0] ?? '') ?? '');
    }
    case 'invalid-value': {
      return copy.invalidValue(labels.get(refusal.fieldId) ?? '');
    }
    case 'missing-required': {
      return copy.missingRequired(labels.get(refusal.fieldId) ?? '');
    }
    case 'skipped': {
      return copy.skipped(labels.get(refusal.fieldId) ?? '');
    }
    case 'waiting': {
      return copy.waiting(
        labels.get(refusal.fieldId) ?? '',
        roleName(lease, refusal.waitsOn)
      );
    }
    case 'unknown-field':
    case 'wrong-role': {
      return copy.wrongRole(labels.get(refusal.fieldId) ?? '');
    }
    default: {
      return copy.fallback;
    }
  }
};

function FieldWorkspace({ lease }: { lease: Lease }) {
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
    templateJson: '',
  });
  const [shown, setShown] = React.useState<Shown | null>(null);
  const current = shown?.children === value ? shown : null;
  const prefilled = accepted.submissions.some(
    (entry) => entry.role === lease.app
  );

  // The active role's required questions that apply now, one per name.
  const required = new Map<string, boolean>();

  for (const { applies, fieldId, node } of fields) {
    if (node.role !== fillRole || !node.required || applies !== true) continue;

    const key = node.name ?? fieldId;

    required.set(
      key,
      (required.get(key) ?? false) || fillsField(node, node.value)
    );
  }

  const done = [...required.values()].filter(Boolean).length;

  const switchRole = (role: string) => {
    if (!closeFieldSettings(modelEditor)) return;

    editor
      .plugin(FieldPlugin)
      .store.set({ fillRole: role === AUTHOR ? null : role });
  };

  const refuse = (role: string, refusals: readonly FieldRefusal[]) => {
    const labels = new Map(
      editor
        .plugin(FieldPlugin)
        .read.fields()
        .map(({ fieldId, node }) => [fieldId, node.label])
    );

    setShown({
      children: editor.read.children(),
      messages: refusals.map((refusal) =>
        refusalMessage(refusal, labels, lease)
      ),
      ok: false,
      role,
    });
  };

  const submit = (role: string) => {
    const { read } = editor.plugin(FieldPlugin);
    const children = editor.read.children();
    const template = withoutAnswers(editor.read.value());
    const templateJson = json(template);
    const before = acceptedPrefix(accepted, templateJson, role, (other) =>
      read.submission(other)
    );
    const submission = read.submission(role);
    const result = applyFieldValues(template, [...before, submission]);

    if (!result.ok) {
      refuse(role, result.refusals);

      return;
    }

    setAccepted({ submissions: [...before, submission], templateJson });
    setShown({ children, ok: true, pending: result.pending, role });
  };

  const prefill = () => {
    if (!closeFieldSettings(modelEditor)) return;

    const template = withoutAnswers(editor.read.value());
    const appSubmission = fieldSubmission(template, lease.app, lease.sample);
    const start = startFieldValues(
      template,
      [appSubmission],
      fieldSubmission(template, lease.tenant, lease.sample)
    );

    if (!start.ok) {
      refuse(lease.tenant, start.refusals);

      return;
    }

    const started = createEditor({
      initialValue: start.document,
      plugins: presentation,
    })
      .plugin(BaseFieldPlugin)
      .read.fields();

    editor.update((tx) => {
      for (const { fieldId, node } of started) {
        tx.plugin(FieldPlugin).update(fieldId, { value: node.value });
      }
    });
    setAccepted({ submissions: [appSubmission], templateJson: json(template) });
    editor.plugin(FieldPlugin).store.set({ fillRole: lease.tenant });
  };

  const nextRole =
    current?.ok === true
      ? current.pending.find(
          (role) => role !== fillRole && Object.hasOwn(lease.labels, role)
        )
      : undefined;

  return (
    <>
      <div className="overflow-hidden rounded-xl border bg-background shadow-xs">
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <ToggleGroup
            aria-label="Fill role"
            onValueChange={(role) => {
              if (role) switchRole(role);
            }}
            size="sm"
            type="single"
            value={fillRole ?? AUTHOR}
            variant="outline"
          >
            {Object.entries(lease.labels).map(([role, label]) => (
              <ToggleGroupItem key={role} className="px-3" value={role}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          <div className="ms-auto flex items-center gap-2">
            {fillRole === null ? (
              <>
                <Toolbar className="p-0">
                  <FieldToolbarButton />
                </Toolbar>
                <Button size="sm" variant="outline" onClick={prefill}>
                  {lease.copy.prefill}
                </Button>
              </>
            ) : (
              <>
                {!prefilled && (
                  <Button size="sm" variant="outline" onClick={prefill}>
                    {lease.copy.prefill}
                  </Button>
                )}
                {required.size > 0 && (
                  <span
                    className={cn(
                      'text-xs text-muted-foreground tabular-nums',
                      done === required.size &&
                        'text-emerald-600 dark:text-emerald-400'
                    )}
                  >
                    {done === required.size
                      ? lease.copy.ready
                      : lease.copy.progress(done, required.size)}
                  </span>
                )}
                <Button size="sm" onClick={() => submit(fillRole)}>
                  {lease.copy.submit}
                </Button>
              </>
            )}
          </div>
        </div>

        <EditorFrame className="h-[560px]">
          <EditorContainer>
            <Editor variant="demo" className="pt-8 pb-24" />
          </EditorContainer>
        </EditorFrame>
      </div>

      {current && !current.ok && (
        <section
          aria-label="Submission"
          className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
        >
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <ul className="flex flex-1 flex-col gap-1">
            {current.messages.map((message, index) => (
              <li key={`${index}-${message}`}>{message}</li>
            ))}
          </ul>
          <Button
            aria-label={lease.copy.dismiss}
            className="-my-1 text-destructive hover:bg-destructive/10 hover:text-destructive"
            size="icon-sm"
            variant="ghost"
            onClick={() => setShown(null)}
          >
            <XIcon />
          </Button>
        </section>
      )}

      {current?.ok && (
        <section
          aria-label="Submission"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2.5 text-sm text-emerald-700 dark:text-emerald-400"
        >
          <CheckIcon className="size-4 shrink-0" />
          <p className="flex-1">
            {current.pending.length > 0
              ? lease.copy.submitted(
                  roleName(lease, current.role),
                  current.pending
                    .map((role) => roleName(lease, role))
                    .join(lease.separator)
                )
              : lease.copy.complete}
          </p>
          {nextRole && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => switchRole(nextRole)}
            >
              {lease.copy.continueAs(roleName(lease, nextRole))}
            </Button>
          )}
        </section>
      )}
    </>
  );
}

export default function FieldDemo() {
  const lease = useLocale() === 'cn' ? leases.cn : leases.en;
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
      <div className="@container flex flex-col gap-3 p-4">
        <FieldWorkspace lease={lease} />
      </div>
    </EditorRoot>
  );
}
