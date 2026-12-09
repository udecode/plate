'use client';

import { ArrowRightIcon, CheckIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { fillsField, type FieldKind, type FieldSettings } from 'platejs/field';
import { FieldPlugin } from 'platejs/field/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useModelEditor,
  usePluginStore,
} from 'platejs/react';

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  FieldElement,
  focusNextRequiredField,
} from '@/registry/components/editor/field';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { Toolbar } from '@/registry/components/editor/toolbar';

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

const enCopy = {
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

const makeLease = (t: typeof enCopy): Value => [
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

const enValue = makeLease(enCopy);

const cnValue = makeLease({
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

const leases = {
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
    value: cnValue,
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
    value: enValue,
  },
};

export default function FieldFillDemo() {
  const lease = useLocale() === 'cn' ? leases.cn : leases.en;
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
  const lease = useLocale() === 'cn' ? leases.cn : leases.en;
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
