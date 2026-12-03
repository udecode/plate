/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import { createEditor, type EditorDocumentValue, type Value } from 'platejs';
import {
  applyFieldValues,
  BaseFieldPlugin,
  fieldSubmission,
  startFieldValues,
  type FieldKind,
  type FieldRefusal,
  type FieldSettings,
  type FieldSubmission,
  type FieldValue,
} from 'platejs/field';

import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { BaseDateKit } from '@/registry/components/editor/date-static';
import { BaseFieldKit } from '@/registry/components/editor/field-static';
import { BaseMentionKit } from '@/registry/components/editor/mention-static';
import { BaseTableKit } from '@/registry/components/editor/table-static';

jsx;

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

export const fieldValue: Value = (
  <fragment>
    <hheading level={2}>Lease</hheading>
    <hp>
      Prepared by{' '}
      <hmention label="Ada Lovelace" ref="ada">
        <htext />
      </hmention>{' '}
      on{' '}
      <hdate value="2026-11-20">
        <htext />
      </hdate>{' '}
      for{' '}
      {field('tenant', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      })}
      .
    </hp>
    <hp>
      The landlord,{' '}
      {field('landlord', 'text', 'Landlord', 'landlord', {
        name: 'landlord_name',
        required: true,
      })}
      , lets the home at{' '}
      {field('address', 'text', 'Address', 'app', {
        name: 'address',
        required: true,
      })}{' '}
      from{' '}
      {field('start', 'date', 'Start date', 'landlord', { name: 'start_date' })}
      .
    </hp>
    <htable>
      <htr>
        <hth>
          <hp>Fee</hp>
        </hth>
        <hth>
          <hp>Amount</hp>
        </hth>
      </htr>
      <htr>
        <htd>
          <hp>Monthly rent</hp>
        </htd>
        <htd>
          <hp>
            {field('rent', 'number', 'Rent', 'app', {
              name: 'rent',
              required: true,
            })}
          </hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>Deposit</hp>
        </htd>
        <htd>
          <hp>
            {field('deposit', 'number', 'Deposit', 'landlord', {
              name: 'deposit',
            })}
          </hp>
        </htd>
      </htr>
    </htable>
    <hp>
      Pets allowed?{' '}
      {field('pets', 'choice', 'Pets allowed', 'landlord', {
        name: 'pets_allowed',
        options: [
          { label: 'Yes', value: 'yes' },
          { label: 'No', value: 'no' },
        ],
        required: true,
      })}{' '}
      {field('has-pet', 'checkbox', 'I have a pet', 'tenant', {
        name: 'has_pet',
      })}{' '}
      Pet name:{' '}
      {field('pet-name', 'text', 'Pet name', 'tenant', {
        condition: {
          all: [
            { ref: 'pets', test: 'equals', value: 'yes' },
            { ref: 'has-pet', test: 'equals', value: true },
          ],
        },
        name: 'pet_name',
        required: true,
      })}
    </hp>
    <hp>
      Utilities paid by the tenant:{' '}
      {field('utilities', 'multiple', 'Utilities', 'tenant', {
        max: 2,
        name: 'utilities',
        options: [
          { label: 'Water', value: 'water' },
          { label: 'Gas', value: 'gas' },
          { label: 'Electric', value: 'electric' },
        ],
        required: true,
      })}{' '}
      Gas meter number:{' '}
      {field('gas-meter', 'text', 'Gas meter number', 'tenant', {
        condition: { ref: 'utilities', test: 'includes', value: 'gas' },
        name: 'gas_meter',
        required: true,
      })}
    </hp>
    <hp>
      {field('rules', 'checkbox', 'House rules', 'tenant', {
        name: 'house_rules',
        required: true,
      })}{' '}
      I accept the house rules.
    </hp>
    <hp>
      Signed by the landlord{' '}
      {field('landlord-signature', 'signature', 'Signature', 'landlord', {
        name: 'landlord_signature',
      })}{' '}
      and the tenant{' '}
      {field('tenant-again', 'text', 'Tenant name', 'tenant', {
        name: 'tenant_name',
        required: true,
      })}{' '}
      {field('tenant-signature', 'signature', 'Signature', 'tenant', {
        name: 'tenant_signature',
      })}
    </hp>
  </fragment>
);

type Message = (label: string) => string;

export type FieldLease = Readonly<{
  /** Role that owns data the app fills in, such as the address and rent. */
  app: string;
  copy: Readonly<{
    complete: string;
    continueAs: (role: string) => string;
    fallback: string;
    prefill: string;
    progress: (done: number, total: number) => string;
    ready: string;
    refusals: Readonly<{
      'answer-conflict': Message;
      'invalid-value': Message;
      'missing-required': Message;
      skipped: Message;
      waiting: (label: string, role: string) => string;
      'wrong-role': Message;
    }>;
    submit: string;
    submitted: (role: string, pending: string) => string;
  }>;
  /** Fill-role switcher labels, keyed by role; `author` edits the template. */
  labels: Readonly<Record<string, string>>;
  roles: Readonly<Record<string, string>>;
  sample: Readonly<Record<string, FieldValue>>;
  separator: string;
  tenant: string;
  value: Value;
}>;

export const fieldLease: FieldLease = {
  app: 'app',
  copy: {
    complete: 'Lease complete. All required fields are submitted.',
    continueAs: (role) => `Continue as ${role}`,
    fallback:
      'This lease cannot be submitted yet. Review its fields in Author mode.',
    prefill: 'Prefill sample',
    progress: (done, total) => `${done}/${total} required`,
    ready: 'Ready to submit',
    refusals: {
      'answer-conflict': (label) =>
        `${label} has conflicting values across matching fields.`,
      'invalid-value': (label) => `${label} has an invalid value.`,
      'missing-required': (label) => `Fill in ${label}.`,
      skipped: (label) =>
        `${label} does not apply. Clear it before submitting.`,
      waiting: (label, role) => `${label} is waiting on ${role} first.`,
      'wrong-role': (label) => `${label} belongs to another role.`,
    },
    submit: 'Submit',
    submitted: (role, pending) =>
      `Submitted as ${role}. Waiting on ${pending}.`,
  },
  labels: { author: 'Author', landlord: 'Landlord', tenant: 'Tenant' },
  roles: { app: 'App data', landlord: 'Landlord', tenant: 'Tenant' },
  sample: { address: '1 Main St', rent: 1200, tenant_name: 'Ada Lovelace' },
  separator: ' and ',
  tenant: 'tenant',
  value: fieldValue,
};

// The lease's server side: it stores the answer-free template and the
// submissions it accepted, and replays them with `applyFieldValues`.
const headless = (document: EditorDocumentValue) =>
  createEditor({
    initialValue: document,
    plugins: [
      ...BaseBasicBlocksKit,
      ...BaseBasicMarksKit,
      ...BaseDateKit,
      ...BaseFieldKit,
      ...BaseMentionKit,
      ...BaseTableKit,
    ],
  });

export const documentFields = (document: EditorDocumentValue) =>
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

// Multiple-choice answers compare as multisets, so picking order never matters.
const sameAnswer = (left: unknown, right: unknown) => {
  if (!Array.isArray(left) || !Array.isArray(right)) {
    return Object.is(left, right);
  }
  if (left.length !== right.length) return false;

  const counts = new Map<unknown, number>();

  for (const entry of left) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  for (const entry of right) {
    const count = counts.get(entry);

    if (!count) return false;
    if (count === 1) counts.delete(entry);
    else counts.set(entry, count - 1);
  }

  return counts.size === 0;
};

const sameSubmission = (left: FieldSubmission, right: FieldSubmission) => {
  const keys = Object.keys(left.values);

  return (
    left.role === right.role &&
    keys.length === Object.keys(right.values).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right.values, key) &&
        sameAnswer(left.values[key], right.values[key])
    )
  );
};

export type Accepted = Readonly<{
  submissions: readonly FieldSubmission[];
  template: EditorDocumentValue | null;
}>;

// Like a server, keep the accepted submissions before the first one that this
// role replaces or whose answers changed since, and none once the template changes.
const acceptedPrefix = (
  accepted: Accepted,
  template: EditorDocumentValue,
  role: string,
  answers: (role: string) => FieldSubmission
) => {
  if (!sameValue(accepted.template, template)) return [];

  const firstStale = accepted.submissions.findIndex(
    (entry) =>
      entry.role === role || !sameSubmission(entry, answers(entry.role))
  );

  return firstStale === -1
    ? accepted.submissions
    : accepted.submissions.slice(0, firstStale);
};

/** Replays the still-valid accepted submissions plus this role's answers. */
export const submitLease = (
  accepted: Accepted,
  document: EditorDocumentValue,
  role: string,
  answers: (role: string) => FieldSubmission
) => {
  const template = withoutAnswers(document);
  const submissions = [
    ...acceptedPrefix(accepted, template, role, answers),
    answers(role),
  ];

  return {
    accepted: { submissions, template },
    result: applyFieldValues(template, submissions),
  };
};

/** Locks the app's sample data and pre-fills the tenant's sample answers. */
export const prefillLease = (
  document: EditorDocumentValue,
  lease: FieldLease
) => {
  const template = withoutAnswers(document);
  const app = fieldSubmission(template, lease.app, lease.sample);

  return {
    accepted: { submissions: [app], template },
    start: startFieldValues(
      template,
      [app],
      fieldSubmission(template, lease.tenant, lease.sample)
    ),
  };
};

export const roleName = (lease: FieldLease, role: string) =>
  lease.roles[role] ?? role;

export const submittedMessage = (
  lease: FieldLease,
  role: string,
  pending: readonly string[]
) =>
  pending.length > 0
    ? lease.copy.submitted(
        roleName(lease, role),
        pending.map((entry) => roleName(lease, entry)).join(lease.separator)
      )
    : lease.copy.complete;

export const refusalMessages = (
  refusals: readonly FieldRefusal[],
  document: EditorDocumentValue,
  lease: FieldLease
) => {
  const labels = new Map(
    documentFields(document).map(({ fieldId, node }) => [fieldId, node.label])
  );

  return refusals.map((refusal) => refusalMessage(refusal, labels, lease));
};

const refusalMessage = (
  refusal: FieldRefusal,
  labels: ReadonlyMap<string, string>,
  lease: FieldLease
) => {
  const { refusals } = lease.copy;

  if (refusal.code === 'answer-conflict') {
    return refusals[refusal.code](labels.get(refusal.fieldIds[0] ?? '') ?? '');
  }
  if (refusal.code === 'invalid-template' || !('fieldId' in refusal)) {
    return lease.copy.fallback;
  }

  const label = labels.get(refusal.fieldId) ?? '';

  if (refusal.code === 'waiting') {
    return refusals.waiting(label, roleName(lease, refusal.waitsOn));
  }

  return refusals[
    refusal.code === 'unknown-field' ? 'wrong-role' : refusal.code
  ](label);
};
