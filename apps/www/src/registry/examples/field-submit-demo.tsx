'use client';

import { CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { createEditor, type EditorDocumentValue, type Value } from 'platejs';
import {
  applyFieldValues,
  BaseFieldPlugin,
  type FieldElement,
  fieldSubmission,
  type FieldKind,
  type FieldRefusal,
  type FieldSettings,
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
import { EditorStatic } from 'platejs/static';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  FieldKit,
} from '@/registry/components/editor/field';
import { BaseFieldKit } from '@/registry/components/editor/field-static';

const presentation = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  ...BaseFieldKit,
];
const AUTHOR = 'author';

const field = (
  fieldId: string,
  kind: FieldKind,
  label: string,
  role: string,
  settings?: Partial<FieldSettings>
) => ({
  children: [{ text: '' }],
  fieldId,
  kind,
  label,
  role,
  type: 'field',
  ...settings,
});

const enValue: Value = [
  {
    children: [{ text: 'Residential Lease' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'Lease of ' },
      field('address', 'text', 'Address', 'app', {
        name: 'address',
        required: true,
      }),
      { text: ' at a monthly rent of ' },
      field('rent', 'number', 'Rent', 'app', { name: 'rent', required: true }),
      { text: ', to ' },
      field('tenant', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      }),
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Pets allowed? ' },
      field('pets', 'choice', 'Pets allowed', 'landlord', {
        name: 'pets_allowed',
        options: [
          { label: 'Yes', value: 'yes' },
          { label: 'No', value: 'no' },
        ],
        required: true,
      }),
      { text: ' Pet name: ' },
      field('pet-name', 'text', 'Pet name', 'tenant', {
        condition: { ref: 'pets', test: 'equals', value: 'yes' },
        name: 'pet_name',
        required: true,
      }),
    ],
    type: 'paragraph',
  },
  {
    children: [
      field('rules', 'checkbox', 'House rules', 'tenant', {
        name: 'house_rules',
        required: true,
      }),
      { text: ' I accept the house rules. Signed ' },
      field('tenant-again', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      }),
    ],
    type: 'paragraph',
  },
];

const cnValue: Value = [
  {
    children: [{ text: '租赁合同' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: '出租位于 ' },
      field('address', 'text', '地址', '应用', {
        name: 'address',
        required: true,
      }),
      { text: ' 的房屋，月租 ' },
      field('rent', 'number', '月租', '应用', { name: 'rent', required: true }),
      { text: '，租客为 ' },
      field('tenant', 'text', '租客姓名', '租客', {
        name: 'tenant_name',
        required: true,
      }),
      { text: '。' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: '是否允许养宠物？' },
      field('pets', 'choice', '允许养宠物', '房东', {
        name: 'pets_allowed',
        options: [
          { label: '是', value: 'yes' },
          { label: '否', value: 'no' },
        ],
        required: true,
      }),
      { text: ' 宠物名字：' },
      field('pet-name', 'text', '宠物名字', '租客', {
        condition: { ref: 'pets', test: 'equals', value: 'yes' },
        name: 'pet_name',
        required: true,
      }),
    ],
    type: 'paragraph',
  },
  {
    children: [
      field('rules', 'checkbox', '房屋守则', '租客', {
        name: 'house_rules',
        required: true,
      }),
      { text: ' 我已阅读并接受房屋守则。租客签字 ' },
      field('tenant-again', 'text', '租客姓名', '租客', {
        name: 'tenant_name',
        required: true,
      }),
    ],
    type: 'paragraph',
  },
];

type Copy = Readonly<{
  accepted: string;
  answerConflict: string;
  complete: string;
  continueAs: (role: string) => string;
  fallback: string;
  fixBeforeSubmit: string;
  invalidValue: string;
  missingRequired: string;
  notAccepted: string;
  notAnswered: string;
  notApplicable: string;
  prefill: string;
  printPreview: string;
  skipped: string;
  submit: string;
  submittedAs: (role: string) => string;
  summary: string;
  waitingOn: (roles: string) => string;
  waitsOn: (role: string) => string;
  wrongRole: string;
}>;

const cnCopy: Copy = {
  accepted: '已接受',
  answerConflict: '同名字段的值不一致。',
  complete: '已完成',
  continueAs: (role) => `继续以${role}身份填写`,
  fallback: '模板暂时无法提交，请在编辑模板中检查字段。',
  fixBeforeSubmit: '提交前请先处理以下字段',
  invalidValue: '填写的值无效。',
  missingRequired: '必填，请先填写。',
  notAccepted: '未接受',
  notAnswered: '待填写',
  notApplicable: '不适用',
  prefill: '填入示例',
  printPreview: '打印预览',
  skipped: '不适用，请清空后再提交。',
  submit: '提交',
  submittedAs: (role) => `已以${role}身份提交`,
  summary: '摘要',
  waitingOn: (roles) => `等待${roles}`,
  waitsOn: (role) => `需要${role}先填写。`,
  wrongRole: '由其他角色填写。',
};

const enCopy: Copy = {
  accepted: 'Accepted',
  answerConflict: 'Matching fields hold different values.',
  complete: 'Complete',
  continueAs: (role) => `Continue as ${role}`,
  fallback:
    'This lease cannot be submitted yet. Review its fields in Author mode.',
  fixBeforeSubmit: 'Fix these fields before submitting',
  invalidValue: 'This value is not valid.',
  missingRequired: 'Required. Fill it in before submitting.',
  notAccepted: 'Not accepted',
  notAnswered: 'Not answered yet',
  notApplicable: 'Not applicable',
  prefill: 'Prefill sample',
  printPreview: 'Print preview',
  skipped: 'Does not apply. Clear it before submitting.',
  submit: 'Submit',
  submittedAs: (role) => `Submitted as ${role}`,
  summary: 'Summary',
  waitingOn: (roles) => `Waiting on ${roles}`,
  waitsOn: (role) => `Waiting on ${role} to answer first.`,
  wrongRole: 'Belongs to another role.',
};

const cnRoles: Readonly<Record<string, string>> = {
  应用: '房屋信息',
  房东: '房东',
  租客: '租客',
};

const enRoles: Readonly<Record<string, string>> = {
  app: 'Property details',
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
    locale: 'zh-CN',
    roles: cnRoles,
    sample: {
      address: '北京市朝阳区建国路 1 号',
      rent: 8000,
      tenant_name: '林小雨',
    },
    separator: '、',
    tenant: '租客',
    value: cnValue,
  },
  en: {
    app: 'app',
    copy: enCopy,
    labels: {
      [AUTHOR]: 'Author',
      landlord: 'Landlord',
      tenant: 'Tenant',
    },
    locale: 'en-US',
    roles: enRoles,
    sample: { address: '1 Main St', rent: 1200, tenant_name: 'Ada Lovelace' },
    separator: ' and ',
    tenant: 'tenant',
    value: enValue,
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

type Issue = Readonly<{ label?: string; text: string }>;

type Shown = Readonly<{ children: unknown; role: string }> &
  (
    | {
        filled: ReturnType<typeof createEditor>;
        ok: true;
        pending: readonly string[];
      }
    | { issues: readonly Issue[]; ok: false }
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

const refusalIssue = (
  refusal: FieldRefusal,
  labels: ReadonlyMap<string, string>,
  lease: Lease
): Issue => {
  const { copy } = lease;

  switch (refusal.code) {
    case 'answer-conflict': {
      return {
        label: labels.get(refusal.fieldIds[0] ?? ''),
        text: copy.answerConflict,
      };
    }
    case 'invalid-value': {
      return { label: labels.get(refusal.fieldId), text: copy.invalidValue };
    }
    case 'missing-required': {
      return { label: labels.get(refusal.fieldId), text: copy.missingRequired };
    }
    case 'skipped': {
      return { label: labels.get(refusal.fieldId), text: copy.skipped };
    }
    case 'waiting': {
      return {
        label: labels.get(refusal.fieldId),
        text: copy.waitsOn(roleName(lease, refusal.waitsOn)),
      };
    }
    case 'unknown-field':
    case 'wrong-role': {
      return { label: labels.get(refusal.fieldId), text: copy.wrongRole };
    }
    default: {
      return { text: copy.fallback };
    }
  }
};

const formatAnswer = (node: FieldElement, lease: Lease) => {
  const { value } = node;
  const optionLabel = (option: string) =>
    node.options?.find((entry) => entry.value === option)?.label ?? option;

  if (node.kind === 'checkbox') {
    return value === true ? lease.copy.accepted : lease.copy.notAccepted;
  }
  if (Array.isArray(value)) return value.map(optionLabel).join(', ');
  if (typeof value === 'number') {
    return new Intl.NumberFormat(lease.locale).format(value);
  }
  if (typeof value === 'string' && value.trim()) {
    return node.kind === 'choice' ? optionLabel(value) : value;
  }

  return null;
};

function SubmittedCard({
  lease,
  onSwitchRole,
  shown,
}: {
  lease: Lease;
  onSwitchRole: (role: string) => void;
  shown: Extract<Shown, { ok: true }>;
}) {
  const [view, setView] = React.useState('summary');
  const groups = new Map(
    Object.keys(lease.roles).map((role) => [
      role,
      new Map<string, { applies: boolean | null; node: FieldElement }>(),
    ])
  );

  // One row per question: fields that share a name hold one answer.
  for (const { applies, fieldId, node } of shown.filled
    .plugin(BaseFieldPlugin)
    .read.fields()) {
    const group = groups.get(node.role);
    const key = node.name ?? fieldId;

    if (group && !group.has(key)) group.set(key, { applies, node });
  }

  const complete = shown.pending.length === 0;
  const nextRole = shown.pending.find(
    (role) => role !== shown.role && Object.hasOwn(lease.labels, role)
  );

  return (
    <section
      aria-label="Submission"
      className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <CheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <h3 className="text-sm font-medium">
          {lease.copy.submittedAs(roleName(lease, shown.role))}
        </h3>
        <span
          className={
            complete
              ? 'rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-400'
              : 'rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground'
          }
        >
          {complete
            ? lease.copy.complete
            : lease.copy.waitingOn(
                shown.pending
                  .map((role) => roleName(lease, role))
                  .join(lease.separator)
              )}
        </span>
        <div className="ms-auto flex items-center gap-2">
          {nextRole && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onSwitchRole(nextRole)}
            >
              {lease.copy.continueAs(roleName(lease, nextRole))}
            </Button>
          )}
          <ToggleGroup
            aria-label="Submission view"
            onValueChange={(next) => {
              if (next) setView(next);
            }}
            size="sm"
            type="single"
            value={view}
            variant="outline"
          >
            <ToggleGroupItem className="px-3" value="summary">
              {lease.copy.summary}
            </ToggleGroupItem>
            <ToggleGroupItem className="px-3" value="print">
              {lease.copy.printPreview}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {view === 'summary' ? (
        <div className="grid gap-4 @2xl:grid-cols-3">
          {[...groups].map(([role, group]) => (
            <div key={role} className="flex min-w-0 flex-col gap-2">
              <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {roleName(lease, role)}
              </h4>
              <dl className="flex flex-col gap-1.5 text-sm">
                {[...group].map(([key, { applies, node }]) => {
                  const answer = formatAnswer(node, lease);

                  return (
                    <div key={key} className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{node.label}</dt>
                      <dd
                        className={
                          answer === null
                            ? 'text-end text-muted-foreground/70 italic'
                            : 'text-end font-medium'
                        }
                      >
                        {answer ??
                          (applies === false
                            ? lease.copy.notApplicable
                            : lease.copy.notAnswered)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-md border bg-background px-6 py-4">
          <EditorStatic className="text-sm" editor={shown.filled} />
        </div>
      )}
    </section>
  );
}

export default function FieldSubmitDemo() {
  const lease = useLocale() === 'cn' ? leases.cn : leases.en;
  const editor = useCreateEditor({
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...FieldKit],
    initialValue: lease.value,
  });

  return (
    <EditorRoot editor={editor}>
      <FieldSubmitContent />
    </EditorRoot>
  );
}

function FieldSubmitContent() {
  const lease = useLocale() === 'cn' ? leases.cn : leases.en;
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const fillRole = usePluginStore(FieldPlugin, 'fillRole') ?? null;
  const value = useEditorSelector((current) => current.read.children(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const [accepted, setAccepted] = React.useState<Accepted>({
    submissions: [],
    templateJson: '',
  });
  const [shown, setShown] = React.useState<Shown | null>(null);
  const current = shown?.children === value ? shown : null;
  const prefilled = accepted.submissions.some(
    (submission) => submission.role === lease.app
  );

  const refuse = (role: string, refusals: readonly FieldRefusal[]) => {
    const labels = new Map(
      editor
        .plugin(FieldPlugin)
        .read.fields()
        .map(({ fieldId, node }) => [fieldId, node.label])
    );
    const issues = new Map<string, Issue>();

    for (const refusal of refusals) {
      const issue = refusalIssue(refusal, labels, lease);

      issues.set(`${issue.label ?? ''}\n${issue.text}`, issue);
    }

    setShown({
      children: editor.read.children(),
      issues: [...issues.values()],
      ok: false,
      role,
    });
  };

  const submit = (role: string) => {
    const fields = editor.plugin(FieldPlugin).read;
    const children = editor.read.children();
    const template = withoutAnswers(editor.read.value());
    const templateJson = json(template);
    const before = acceptedPrefix(accepted, templateJson, role, (other) =>
      fields.submission(other)
    );
    const submission = fields.submission(role);
    const result = applyFieldValues(template, [...before, submission]);

    if (!result.ok) {
      refuse(role, result.refusals);

      return;
    }

    setAccepted({ submissions: [...before, submission], templateJson });
    setShown({
      children,
      filled: createEditor({
        initialValue: result.document,
        plugins: presentation,
      }),
      ok: true,
      pending: result.pending,
      role,
    });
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

  const switchRole = (role: string) => {
    if (!closeFieldSettings(modelEditor)) return;

    editor
      .plugin(FieldPlugin)
      .store.set({ fillRole: role === AUTHOR ? null : role });
  };

  return (
    <div className="@container flex w-full flex-col gap-3 p-4">
      <div className="overflow-hidden rounded-xl border bg-background shadow-xs">
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <ToggleGroup
            aria-label="Fill role"
            onValueChange={(next) => {
              if (next) switchRole(next);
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
          <div className="ms-auto flex gap-2">
            {(fillRole === null || !prefilled) && (
              <Button
                size="sm"
                variant={fillRole === null ? 'default' : 'outline'}
                onClick={prefill}
              >
                {lease.copy.prefill}
              </Button>
            )}
            {fillRole !== null && (
              <Button size="sm" onClick={() => submit(fillRole)}>
                {lease.copy.submit}
              </Button>
            )}
          </div>
        </div>
        <EditorContainer className="h-auto min-h-[190px]">
          <Editor
            aria-label="Lease to submit"
            className="h-auto ps-[clamp(24px,8%,48px)] pe-13 pt-6 pb-8"
            variant="demo"
          />
        </EditorContainer>
      </div>

      {current && !current.ok && (
        <section
          aria-label="Submission"
          className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
        >
          <div className="flex items-center gap-2 font-medium text-destructive">
            <TriangleAlertIcon className="size-4 shrink-0" />
            {lease.copy.fixBeforeSubmit}
          </div>
          <ul className="flex flex-col gap-1.5 ps-6">
            {current.issues.map((issue) => (
              <li
                key={`${issue.label ?? ''}\n${issue.text}`}
                className="flex flex-wrap items-center gap-2"
              >
                {issue.label && (
                  <span className="rounded-md bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">
                    {issue.label}
                  </span>
                )}
                <span className="text-foreground/80">{issue.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {current?.ok && (
        <SubmittedCard
          lease={lease}
          onSwitchRole={switchRole}
          shown={current}
        />
      )}
    </div>
  );
}
