import { createEditor, type EditorDocumentValue, type Value } from 'platejs';
import {
  applyFieldValues,
  BaseFieldPlugin,
  type FieldElement,
  fieldSubmission,
  fillsField,
  type FieldKind,
  type FieldRead,
  type FieldRefusal,
  type FieldSettings,
  type FieldSubmission,
  type FieldValue,
  startFieldValues,
} from 'platejs/field';

import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { BaseFieldKit } from '@/registry/components/editor/field-static';

export const field = (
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

const leaseValue: Value = [
  {
    children: [{ text: 'Residential Lease' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'The landlord lets the home at ' },
      field('address', 'text', 'Address', 'app', {
        name: 'address',
        required: true,
      }),
      { text: ' to ' },
      field('tenant', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      }),
      { text: ' for twelve months, at a monthly rent of $' },
      field('rent', 'number', 'Rent', 'app', { name: 'rent', required: true }),
      { text: ', due on the first of each month.' },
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
      { text: ". If so, the tenant's pet is " },
      field('pet-name', 'text', 'Pet name', 'tenant', {
        condition: { ref: 'pets', test: 'equals', value: 'yes' },
        name: 'pet_name',
        required: true,
      }),
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      field('rules', 'checkbox', 'House rules', 'tenant', {
        name: 'house_rules',
        required: true,
      }),
      {
        text: ' I accept the house rules: quiet hours after 10 pm and no smoking indoors. Signed, ',
      },
      field('tenant-again', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      }),
    ],
    type: 'paragraph',
  },
];

export type SubmitLease = Readonly<{
  /** Role that owns data the app fills in, such as the address and rent. */
  app: string;
  copy: Readonly<{
    accepted: string;
    complete: string;
    continueAs: (role: string) => string;
    fixBeforeSubmit: string;
    notAccepted: string;
    notAnswered: string;
    notApplicable: string;
    prefill: string;
    printPreview: string;
    progress: (done: number, total: number) => string;
    ready: string;
    refusals: Readonly<{
      'answer-conflict': string;
      fallback: string;
      'invalid-value': string;
      'missing-required': string;
      skipped: string;
      waiting: (role: string) => string;
      'wrong-role': string;
    }>;
    submit: string;
    submittedAs: (role: string) => string;
    summary: string;
    waitingOn: (roles: string) => string;
  }>;
  /** Fill-role switcher labels, keyed by role; `author` edits the template. */
  labels: Readonly<Record<string, string>>;
  locale: string;
  roles: Readonly<Record<string, string>>;
  sample: Readonly<Record<string, FieldValue>>;
  separator: string;
  tenant: string;
  value: Value;
}>;

export const submitLease: SubmitLease = {
  app: 'app',
  copy: {
    accepted: 'Accepted',
    complete: 'Complete',
    continueAs: (role) => `Continue as ${role}`,
    fixBeforeSubmit: 'Fix these fields before submitting',
    notAccepted: 'Not accepted',
    notAnswered: 'Not answered yet',
    notApplicable: 'Not applicable',
    prefill: 'Prefill sample',
    printPreview: 'Print preview',
    progress: (done, total) => `${done}/${total} required`,
    ready: 'Ready to submit',
    refusals: {
      'answer-conflict': 'Matching fields hold different values.',
      fallback:
        'This lease cannot be submitted yet. Review its fields in Author mode.',
      'invalid-value': 'This value is not valid.',
      'missing-required': 'Required. Fill it in before submitting.',
      skipped: 'Does not apply. Clear it before submitting.',
      waiting: (role) => `Waiting on ${role} to answer first.`,
      'wrong-role': 'Belongs to another role.',
    },
    submit: 'Submit',
    submittedAs: (role) => `Submitted as ${role}`,
    summary: 'Summary',
    waitingOn: (roles) => `Waiting on ${roles}`,
  },
  labels: { author: 'Author', landlord: 'Landlord', tenant: 'Tenant' },
  locale: 'en-US',
  roles: { app: 'Property details', landlord: 'Landlord', tenant: 'Tenant' },
  sample: { address: '1 Main St', rent: 1200, tenant_name: 'Ada Lovelace' },
  separator: ' and ',
  tenant: 'tenant',
  value: leaseValue,
};

// The lease's server side: it stores the answer-free template and the
// submissions it accepted, and replays them with `applyFieldValues`.
const headless = (document: EditorDocumentValue) =>
  createEditor({
    initialValue: document,
    plugins: [...BaseBasicBlocksKit, ...BaseBasicMarksKit, ...BaseFieldKit],
  });

const documentFields = (document: EditorDocumentValue) =>
  headless(document).plugin(BaseFieldPlugin).read.fields();

const withoutAnswers = (document: EditorDocumentValue) => {
  const author = headless(document);

  author.update((tx) => {
    for (const { fieldId } of author.plugin(BaseFieldPlugin).read.fields()) {
      tx.plugin(BaseFieldPlugin).update(fieldId, { value: undefined });
    }
  });

  return author.read.value();
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const definedKeys = (value: Readonly<Record<string, unknown>>) =>
  Object.keys(value).filter((key) => value[key] !== undefined);

// Key order and absent-versus-undefined keys do not count.
const sameValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((entry, index) => sameValue(entry, right[index]))
    );
  }
  if (!isRecord(left) || !isRecord(right)) return false;

  const keys = definedKeys(left);

  return (
    keys.length === definedKeys(right).length &&
    keys.every((key) => sameValue(left[key], right[key]))
  );
};

const sameSubmission = (left: FieldSubmission, right: FieldSubmission) =>
  left.role === right.role && sameValue(left.values, right.values);

type Accepted = Readonly<{
  submissions: readonly FieldSubmission[];
  template: EditorDocumentValue | null;
}>;

export const noneAccepted: Accepted = { submissions: [], template: null };

/**
 * Replays this role's answers after the accepted submissions that still hold,
 * like a server would: the ones before the first that this role replaces or
 * whose answers changed since, and none once the template changes.
 */
export const replaySubmission = (
  accepted: Accepted,
  document: EditorDocumentValue,
  role: string,
  answers: (role: string) => FieldSubmission,
  lease: SubmitLease
) => {
  const template = withoutAnswers(document);
  const kept = sameValue(accepted.template, template)
    ? accepted.submissions
    : [];
  const firstStale = kept.findIndex(
    (entry) =>
      entry.role === role || !sameSubmission(entry, answers(entry.role))
  );
  const submissions = [
    ...(firstStale === -1 ? kept : kept.slice(0, firstStale)),
    answers(role),
  ];

  const result = applyFieldValues(template, submissions);

  if (!result.ok) return refused(result.refusals, document, lease);

  const { copy } = lease;
  const complete = result.pending.length === 0;

  return {
    accepted: { submissions, template },
    complete,
    document: result.document,
    nextRole: result.pending.find(
      (entry) => entry !== role && Object.hasOwn(lease.labels, entry)
    ),
    ok: true as const,
    status: complete
      ? copy.complete
      : copy.waitingOn(
          result.pending
            .map((entry) => roleName(lease, entry))
            .join(lease.separator)
        ),
    title: copy.submittedAs(roleName(lease, role)),
  };
};

/**
 * Locks the app's sample data and returns the tenant's pre-filled values,
 * keyed by `fieldId`.
 */
export const prefillSubmission = (
  document: EditorDocumentValue,
  lease: SubmitLease
) => {
  const template = withoutAnswers(document);
  const app = fieldSubmission(template, lease.app, lease.sample);
  const start = startFieldValues(
    template,
    [app],
    fieldSubmission(template, lease.tenant, lease.sample)
  );

  return start.ok
    ? {
        accepted: { submissions: [app], template },
        ok: true as const,
        values: documentFields(start.document).map(
          ({ fieldId, node }) => [fieldId, node.value] as const
        ),
      }
    : refused(start.refusals, document, lease);
};

/** The role's required questions that apply now, one per name, and how many hold an answer. */
export const requiredProgress = (
  fields: readonly FieldRead[],
  role: string | null
) => {
  const required = new Map<string, boolean>();

  for (const { applies, fieldId, node } of fields) {
    if (node.role !== role || !node.required || applies !== true) continue;

    const key = node.name ?? fieldId;

    required.set(key, required.get(key) || fillsField(node, node.value));
  }

  return {
    done: [...required.values()].filter(Boolean).length,
    total: required.size,
  };
};

export const roleName = (lease: SubmitLease, role: string) =>
  lease.roles[role] ?? role;

type Issue = Readonly<{ fieldId?: string; label?: string; text: string }>;

/** One labeled issue per distinct refusal, in refusal order. */
const refused = (
  refusals: readonly FieldRefusal[],
  document: EditorDocumentValue,
  lease: SubmitLease
) => {
  const labels = new Map(
    documentFields(document).map(({ fieldId, node }) => [fieldId, node.label])
  );
  const issues = new Map<string, Issue>();

  for (const refusal of refusals) {
    const issue = refusalIssue(refusal, labels, lease);
    const key = `${issue.label ?? ''}\n${issue.text}`;

    if (!issues.has(key)) issues.set(key, issue);
  }

  return { issues: [...issues.values()], ok: false as const };
};

const refusalIssue = (
  refusal: FieldRefusal,
  labels: ReadonlyMap<string, string>,
  lease: SubmitLease
): Issue => {
  const { refusals } = lease.copy;

  if (refusal.code === 'answer-conflict') {
    const fieldId = refusal.fieldIds[0];

    return {
      fieldId,
      label: labels.get(fieldId ?? ''),
      text: refusals[refusal.code],
    };
  }
  if (refusal.code === 'invalid-template' || !('fieldId' in refusal)) {
    return { text: refusals.fallback };
  }

  const label = labels.get(refusal.fieldId);

  if (refusal.code === 'waiting') {
    return {
      fieldId: refusal.fieldId,
      label,
      text: refusals.waiting(roleName(lease, refusal.waitsOn)),
    };
  }

  return {
    fieldId: refusal.fieldId,
    label,
    text: refusals[
      refusal.code === 'unknown-field' ? 'wrong-role' : refusal.code
    ],
  };
};

const formatAnswer = (node: FieldElement, lease: SubmitLease) => {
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

/**
 * The filled lease's answers grouped by role, one row per question: fields
 * that share a name hold one answer.
 */
export const summaryGroups = (
  document: EditorDocumentValue,
  lease: SubmitLease
) => {
  const groups = new Map(
    Object.keys(lease.roles).map((role) => [
      role,
      new Map<
        string,
        { answered: boolean; key: string; label: string; text: string }
      >(),
    ])
  );

  for (const { applies, fieldId, node } of documentFields(document)) {
    const group = groups.get(node.role);
    const key = node.name ?? fieldId;

    if (!group || group.has(key)) continue;

    const answer = formatAnswer(node, lease);

    group.set(key, {
      answered: answer !== null,
      key,
      label: node.label,
      text:
        answer ??
        (applies === false ? lease.copy.notApplicable : lease.copy.notAnswered),
    });
  }

  return [...groups].map(([role, rows]) => ({
    role,
    rows: [...rows.values()],
    title: roleName(lease, role),
  }));
};
