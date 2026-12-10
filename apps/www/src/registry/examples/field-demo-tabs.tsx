'use client';

import { ArrowRightIcon, CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { createEditor, type Value } from 'platejs';
import type { DocxDiagnostic } from 'platejs/docx/export';
import { fillsField, type FieldKind, type FieldSettings } from 'platejs/field';
import { FieldPlugin } from 'platejs/field/react';
import { MarkdownPlugin } from 'platejs/markdown';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { DateKit } from '@/registry/components/editor/date';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  FieldElement,
  FieldKit,
  focusField,
  focusNextRequiredField,
} from '@/registry/components/editor/field';
import { BaseFieldKit } from '@/registry/components/editor/field-static';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MentionKit } from '@/registry/components/editor/mention';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar } from '@/registry/components/editor/toolbar';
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

const petName = {
  condition: {
    all: [
      { ref: 'pets', test: 'equals', value: 'yes' },
      { ref: 'has-pet', test: 'equals', value: true },
    ],
  },
  name: 'pet_name',
  required: true,
} as const;

const gasMeter = {
  condition: { ref: 'utilities', test: 'includes', value: 'gas' },
  name: 'gas_meter',
  required: true,
} as const;

const authoringEnValue: Value = [
  { children: [{ text: 'Lease' }], level: 2, type: 'heading' },
  {
    children: [
      { text: 'This lease between ' },
      field('landlord', 'text', 'Landlord', 'landlord', {
        name: 'landlord_name',
        required: true,
      }),
      { text: ' and ' },
      field('tenant', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      }),
      { text: ' starts on ' },
      field('start', 'date', 'Start date', 'landlord', { name: 'start_date' }),
      { text: ' at a monthly rent of ' },
      field('rent', 'number', 'Rent', 'landlord', {
        name: 'rent',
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
      { text: ' ' },
      field('has-pet', 'checkbox', 'I have a pet', 'tenant', {
        name: 'has_pet',
      }),
      { text: ' Pet name: ' },
      field('pet-name', 'text', 'Pet name', 'tenant', petName),
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Utilities paid by the tenant: ' },
      field('utilities', 'multiple', 'Utilities', 'tenant', {
        max: 2,
        name: 'utilities',
        options: [
          { label: 'Water', value: 'water' },
          { label: 'Gas', value: 'gas' },
          { label: 'Electric', value: 'electric' },
        ],
        required: true,
      }),
      { text: ' Gas meter number: ' },
      field('gas-meter', 'text', 'Gas meter number', 'tenant', gasMeter),
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Signed by the tenant ' },
      field('tenant-again', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      }),
      { text: ' ' },
      field('tenant-signature', 'signature', 'Signature', 'tenant', {
        name: 'tenant_signature',
      }),
    ],
    type: 'paragraph',
  },
];

const authoringCnValue: Value = [
  { children: [{ text: '租赁合同' }], level: 2, type: 'heading' },
  {
    children: [
      { text: '本合同由房东 ' },
      field('landlord', 'text', '房东姓名', '房东', {
        name: 'landlord_name',
        required: true,
      }),
      { text: ' 与租客 ' },
      field('tenant', 'text', '租客姓名', '租客', {
        name: 'tenant_name',
        required: true,
      }),
      { text: ' 签订，自 ' },
      field('start', 'date', '起租日期', '房东', { name: 'start_date' }),
      { text: ' 起生效，月租 ' },
      field('rent', 'number', '月租', '房东', {
        name: 'rent',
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
      { text: ' ' },
      field('has-pet', 'checkbox', '我有宠物', '租客', { name: 'has_pet' }),
      { text: ' 宠物名字：' },
      field('pet-name', 'text', '宠物名字', '租客', petName),
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: '由租客支付的水电燃气：' },
      field('utilities', 'multiple', '水电燃气', '租客', {
        max: 2,
        name: 'utilities',
        options: [
          { label: '水', value: 'water' },
          { label: '燃气', value: 'gas' },
          { label: '电', value: 'electric' },
        ],
        required: true,
      }),
      { text: ' 燃气表号：' },
      field('gas-meter', 'text', '燃气表号', '租客', gasMeter),
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: '租客签字 ' },
      field('tenant-again', 'text', '租客姓名', '租客', {
        name: 'tenant_name',
        required: true,
      }),
      { text: ' ' },
      field('tenant-signature', 'signature', '签名', '租客', {
        name: 'tenant_signature',
      }),
    ],
    type: 'paragraph',
  },
];

export function FieldAuthoringTab() {
  const initialValue =
    useLocale() === 'cn' ? authoringCnValue : authoringEnValue;
  const editor = useCreateEditor({
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...TableKit, ...FieldKit],
    initialValue,
  });

  return (
    <EditorRoot editor={editor}>
      <EditorContainer className="h-[420px]">
        <Toolbar className="border-b px-3 py-1">
          <FieldToolbarButton />
        </Toolbar>
        <Editor
          aria-label="Lease template"
          className="h-auto ps-[clamp(24px,8%,48px)] pe-13 pb-16"
          variant="demo"
        />
      </EditorContainer>
    </EditorRoot>
  );
}

const fillEnCopy = {
  acceptRules: ' I accept the house rules.',
  hasPet: 'I have a pet',
  heading: 'Lease',
  houseRules: 'House rules',
  landlord: 'Landlord',
  landlordRole: 'landlord',
  landlordVal: 'Grace Hopper',
  lets: ', lets the home to ',
  no: 'No',
  period: '.',
  petName: 'Pet name',
  petPrompt: ' Pet name: ',
  petsAllowed: 'Pets allowed',
  petsPrompt: 'Pets allowed? ',
  prefix: 'The landlord, ',
  signature: 'Signature',
  signedBy: 'Signed by the tenant ',
  tenant: 'Tenant name',
  tenantRole: 'tenant',
  yes: 'Yes',
};

const makeFillLease = (t: typeof fillEnCopy): Value => [
  { children: [{ text: t.heading }], level: 2, type: 'heading' },
  {
    children: [
      { text: t.prefix },
      field('landlord', 'text', t.landlord, t.landlordRole, {
        name: 'landlord_name',
        required: true,
        value: t.landlordVal,
      }),
      { text: t.lets },
      field('tenant', 'text', t.tenant, t.tenantRole, {
        name: 'tenant_name',
        required: true,
      }),
      { text: t.period },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: t.petsPrompt },
      field('pets', 'choice', t.petsAllowed, t.landlordRole, {
        name: 'pets_allowed',
        options: [
          { label: t.yes, value: 'yes' },
          { label: t.no, value: 'no' },
        ],
        required: true,
        value: 'yes',
      }),
      { text: ' ' },
      field('has-pet', 'checkbox', t.hasPet, t.tenantRole, { name: 'has_pet' }),
      { text: t.petPrompt },
      field('pet-name', 'text', t.petName, t.tenantRole, petName),
    ],
    type: 'paragraph',
  },
  {
    children: [
      field('rules', 'checkbox', t.houseRules, t.tenantRole, {
        name: 'house_rules',
        required: true,
      }),
      { text: t.acceptRules },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: t.signedBy },
      field('tenant-again', 'text', t.tenant, t.tenantRole, {
        name: 'tenant_name',
        required: true,
      }),
      { text: ' ' },
      field('tenant-signature', 'signature', t.signature, t.tenantRole, {
        name: 'tenant_signature',
      }),
    ],
    type: 'paragraph',
  },
];

const fillEnValue = makeFillLease(fillEnCopy);

const fillCnValue = makeFillLease({
  acceptRules: ' 我已阅读并接受房屋守则。',
  hasPet: '我有宠物',
  heading: '租赁合同',
  houseRules: '房屋守则',
  landlord: '房东姓名',
  landlordRole: '房东',
  landlordVal: '王明',
  lets: ' 将房屋出租给 ',
  no: '否',
  period: '。',
  petName: '宠物名字',
  petPrompt: ' 宠物名字：',
  petsAllowed: '允许养宠物',
  petsPrompt: '是否允许养宠物？',
  prefix: '房东 ',
  signature: '签名',
  signedBy: '租客签字 ',
  tenant: '租客姓名',
  tenantRole: '租客',
  yes: '是',
});

const fillLeases = {
  cn: {
    authorHint:
      '正在编辑模板。可以修改正文，点击字段可修改类型、角色、名称和显示条件。',
    fillHint: (role: string) =>
      `正在以${role}身份填写。只有${role}的字段可以打开；正文和其他角色的字段保持锁定，撤销只撤回${role}的答案。`,
    labels: {
      [AUTHOR]: '编辑模板',
      房东: '以房东身份填写',
      租客: '以租客身份填写',
    },
    progress: (done: number, total: number) => `${done}/${total} 项必填`,
    ready: '已填完',
    tenant: '租客',
    value: fillCnValue,
  },
  en: {
    authorHint:
      'Authoring. Edit the text, or click any chip to change its kind, role, name or Show when.',
    fillHint: (role: string) =>
      `Filling as ${role}. Only ${role} chips open; document text and other roles stay locked, and undo reverts only ${role} answers.`,
    labels: {
      [AUTHOR]: 'Author',
      landlord: 'Fill as landlord',
      tenant: 'Fill as tenant',
    },
    progress: (done: number, total: number) => `${done}/${total} required`,
    ready: 'Ready',
    tenant: 'tenant',
    value: fillEnValue,
  },
};

export function FieldFillTab() {
  const lease = useLocale() === 'cn' ? fillLeases.cn : fillLeases.en;
  const editor = useCreateEditor({
    initialValue: lease.value,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      FieldPlugin.configure({
        component: FieldElement,
        initialState: { fillRole: lease.tenant },
      }),
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <FieldFillContent />
    </EditorRoot>
  );
}

function FieldFillContent() {
  const lease = useLocale() === 'cn' ? fillLeases.cn : fillLeases.en;
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const fillRole = usePluginStore(FieldPlugin, 'fillRole') ?? null;
  const fields = useEditorSelector(
    (current) => current.plugin(FieldPlugin).read.fields(),
    { dependsOn: 'document', equalityFn: Object.is }
  );
  const required = new Map<string, boolean>();
  for (const { applies, fieldId, node } of fields) {
    if (node.role !== fillRole || !node.required || applies !== true) continue;
    const key = node.name ?? fieldId;
    required.set(key, required.get(key) || fillsField(node, node.value));
  }
  const done = [...required.values()].filter(Boolean).length;
  const ready = required.size > 0 && done === required.size;

  return (
    <div className="flex w-full flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            aria-label="Fill role"
            onValueChange={(value) => {
              if (!value || !closeFieldSettings(modelEditor)) return;
              editor
                .plugin(FieldPlugin)
                .store.set({ fillRole: value === AUTHOR ? null : value });
            }}
            size="sm"
            type="single"
            value={fillRole ?? AUTHOR}
            variant="outline"
          >
            {Object.entries(lease.labels).map(([role, label]) => (
              <ToggleGroupItem key={role} value={role}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {fillRole !== null && required.size > 0 && (
            <button
              className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs text-muted-foreground tabular-nums enabled:cursor-pointer enabled:transition-colors enabled:hover:border-foreground/30 enabled:hover:text-foreground data-[state=ready]:border-emerald-500/30 data-[state=ready]:bg-emerald-500/10 data-[state=ready]:text-emerald-700 dark:data-[state=ready]:text-emerald-400"
              data-state={ready ? 'ready' : 'pending'}
              disabled={ready}
              title={ready ? undefined : 'Jump to next required field'}
              type="button"
              onClick={() => focusNextRequiredField(modelEditor)}
            >
              {ready && <CheckIcon className="size-3.5" />}
              {ready ? lease.ready : lease.progress(done, required.size)}
              {!ready && <ArrowRightIcon className="size-3.5" />}
            </button>
          )}
        </div>
        <Toolbar>
          <UndoToolbarButton />
          <RedoToolbarButton />
        </Toolbar>
      </div>
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {fillRole === null ? lease.authorHint : lease.fillHint(fillRole)}
      </p>
      <EditorContainer className="h-[300px] rounded-md border">
        <Editor
          aria-label="Lease to fill"
          className="h-auto ps-[clamp(24px,8%,48px)] pe-13 pb-8"
          variant="demo"
        />
      </EditorContainer>
    </div>
  );
}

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

export function FieldSubmitTab() {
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

const serializationGasMeter = {
  ...gasMeter,
  value: 'GM-4471',
} as const;

const serializationEnValue: Value = [
  {
    children: [
      { text: 'Prepared by ' },
      {
        children: [{ text: '' }],
        label: 'Ada Lovelace',
        ref: 'ada',
        type: 'mention',
      },
      { text: ' on ' },
      { children: [{ text: '' }], type: 'date', value: '2026-11-20' },
      { text: '. Pets allowed? ' },
      field('pets', 'choice', 'Pets allowed', 'landlord', {
        name: 'pets_allowed',
        options: [
          { label: 'Yes', value: 'yes' },
          { label: 'No', value: 'no' },
        ],
        value: 'yes',
      }),
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Utilities paid by the tenant: ' },
      field('utilities', 'multiple', 'Utilities', 'tenant', {
        max: 2,
        name: 'utilities',
        options: [
          { label: 'Water', value: 'water' },
          { label: 'Gas', value: 'gas' },
          { label: 'Electric', value: 'electric' },
        ],
        value: ['water', 'gas'],
      }),
      { text: ' Gas meter number: ' },
      field(
        'gas-meter',
        'text',
        'Gas meter number',
        'tenant',
        serializationGasMeter
      ),
    ],
    type: 'paragraph',
  },
];

const serializationCnValue: Value = [
  {
    children: [
      { text: '由 ' },
      {
        children: [{ text: '' }],
        label: 'Ada Lovelace',
        ref: 'ada',
        type: 'mention',
      },
      { text: ' 于 ' },
      { children: [{ text: '' }], type: 'date', value: '2026-11-20' },
      { text: ' 拟定。是否允许养宠物？' },
      field('pets', 'choice', '允许养宠物', '房东', {
        name: 'pets_allowed',
        options: [
          { label: '是', value: 'yes' },
          { label: '否', value: 'no' },
        ],
        value: 'yes',
      }),
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: '由租客支付的水电燃气：' },
      field('utilities', 'multiple', '水电燃气', '租客', {
        max: 2,
        name: 'utilities',
        options: [
          { label: '水', value: 'water' },
          { label: '燃气', value: 'gas' },
          { label: '电', value: 'electric' },
        ],
        value: ['water', 'gas'],
      }),
      { text: ' 燃气表号：' },
      field('gas-meter', 'text', '燃气表号', '租客', serializationGasMeter),
    ],
    type: 'paragraph',
  },
];

export function FieldSerializationTab() {
  const initialValue =
    useLocale() === 'cn' ? serializationCnValue : serializationEnValue;
  const editor = useCreateEditor({
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...DateKit,
      ...MentionKit,
      ...FieldKit,
      ...MarkdownKit,
    ],
    initialValue,
  });

  return (
    <EditorRoot editor={editor}>
      <div className="flex w-full flex-col gap-4 p-4 sm:p-6">
        <EditorContainer className="h-[170px] rounded-md border">
          <Editor
            aria-label="Lease excerpt"
            className="h-auto ps-[clamp(24px,8%,48px)] pe-13 pb-6"
            variant="demo"
          />
        </EditorContainer>
        <FieldOutputs />
      </div>
    </EditorRoot>
  );
}

function FieldOutputs() {
  const editor = useModelEditor();
  const value = useEditorSelector((current) => current.read.children(), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const [word, setWord] = React.useState<readonly DocxDiagnostic[]>([]);
  const outputs = useEditorSelector(
    (current) => ({
      HTML: current.api.html.serialize(),
      Markdown: current.plugin(MarkdownPlugin).api.serialize(),
    }),
    { dependsOn: 'document' }
  );

  React.useEffect(() => {
    let current = true;

    void import('platejs/docx/export')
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

  const panels = Object.entries({
    ...outputs,
    Word: { diagnostics: word },
  }).map(([title, result]) => {
    const lines = new Map<string, number>();

    for (const diagnostic of result.diagnostics) {
      const line = `${diagnostic.code}: ${diagnostic.message}`;
      const count = 'count' in diagnostic ? diagnostic.count : 1;

      lines.set(line, (lines.get(line) ?? 0) + count);
    }

    return {
      data: 'data' in result ? result.data : null,
      lines: [...lines],
      title,
      total: [...lines.values()].reduce((sum, count) => sum + count, 0),
    };
  });

  return (
    <Tabs defaultValue="HTML">
      <TabsList>
        {panels.map(({ title, total }) => (
          <TabsTrigger key={title} value={title}>
            {title}
            {total > 0 && (
              <span className="text-xs text-muted-foreground">{total}</span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {panels.map(({ data, lines, title }) => (
        <TabsContent
          key={title}
          aria-label={title}
          className="flex flex-col gap-2 rounded-md border p-3"
          value={title}
        >
          {data !== null && (
            <pre className="max-h-40 overflow-auto font-mono text-xs break-all whitespace-pre-wrap">
              {data}
            </pre>
          )}
          <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
            {lines.map(([line, count]) => (
              <li key={line}>
                {line}
                {count > 1 && ` (${count})`}
              </li>
            ))}
          </ul>
        </TabsContent>
      ))}
    </Tabs>
  );
}
