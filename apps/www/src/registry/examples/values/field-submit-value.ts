import {
  createEditor,
  type Descendant,
  type EditorDocumentValue,
  type Value,
} from 'platejs';
import {
  applyFieldValues,
  BaseFieldPlugin,
  type FieldElement,
  fillsField,
  type FieldKind,
  type FieldRead,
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

const paragraph = (...children: Descendant[]) => ({
  children,
  type: 'paragraph',
});

const cell = (header: boolean, ...children: Descendant[]) => ({
  children: [paragraph(...children)],
  header,
  type: 'tableCell',
});

type Roles = Readonly<{ app: string; landlord: string; tenant: string }>;

/** The lease's prose and field labels, one entry per piece of text. */
export type LeaseText = Readonly<{
  address: string;
  amount: string;
  deposit: string;
  depositLabel: string;
  electric: string;
  fee: string;
  gas: string;
  gasMeter: string;
  gasMeterPrompt: string;
  hasPet: string;
  heading: string;
  houseRules: string;
  houseRulesText: string;
  introAfter: string;
  introBefore: string;
  introEnd: string;
  introOn: string;
  landlord: string;
  no: string;
  partiesAt: string;
  partiesBefore: string;
  partiesEnd: string;
  partiesStart: string;
  period: string;
  petName: string;
  petNamePrompt: string;
  petsAfter: string;
  petsAllowed: string;
  petsPrompt: string;
  rent: string;
  rentLabel: string;
  signature: string;
  signedAnd: string;
  signedBy: string;
  signedMark: string;
  startDate: string;
  tenantName: string;
  utilities: string;
  utilitiesPrompt: string;
  water: string;
  yes: string;
}>;

export type LeaseAnswers = Readonly<{
  address: string;
  deposit: number;
  landlordName: string;
  landlordSignature: string;
  rent: number;
}>;

/**
 * The lease as the tenant receives it: the app's property details and the
 * landlord's terms are filled, and every tenant field is still empty.
 */
export const leaseValue = (
  t: LeaseText,
  roles: Roles,
  answers: LeaseAnswers
): Value => {
  const tenantName = (fieldId: string) =>
    field(fieldId, 'text', t.tenantName, roles.tenant, {
      name: 'tenant_name',
      required: true,
    });

  return [
    { children: [{ text: t.heading }], level: 2, type: 'heading' },
    paragraph(
      { text: t.introBefore },
      {
        children: [{ text: '' }],
        label: 'Ada Lovelace',
        ref: 'ada',
        type: 'mention',
      },
      { text: t.introOn },
      { children: [{ text: '' }], type: 'date', value: '2026-11-20' },
      { text: t.introAfter },
      tenantName('tenant'),
      { text: t.introEnd }
    ),
    paragraph(
      { text: t.partiesBefore },
      field('landlord', 'text', t.landlord, roles.landlord, {
        name: 'landlord_name',
        required: true,
        value: answers.landlordName,
      }),
      { text: t.partiesAt },
      field('address', 'text', t.address, roles.app, {
        name: 'address',
        required: true,
        value: answers.address,
      }),
      { text: t.partiesStart },
      field('start', 'date', t.startDate, roles.landlord, {
        name: 'start_date',
        value: '2026-12-01',
      }),
      { text: t.partiesEnd }
    ),
    {
      children: [
        {
          children: [
            cell(true, { text: t.fee }),
            cell(true, { text: t.amount }),
          ],
          type: 'tableRow',
        },
        {
          children: [
            cell(false, { text: t.rentLabel }),
            cell(
              false,
              field('rent', 'number', t.rent, roles.app, {
                name: 'rent',
                required: true,
                value: answers.rent,
              })
            ),
          ],
          type: 'tableRow',
        },
        {
          children: [
            cell(false, { text: t.depositLabel }),
            cell(
              false,
              field('deposit', 'number', t.deposit, roles.landlord, {
                name: 'deposit',
                value: answers.deposit,
              })
            ),
          ],
          type: 'tableRow',
        },
      ],
      type: 'table',
    },
    paragraph(
      { text: t.petsPrompt },
      field('pets', 'choice', t.petsAllowed, roles.landlord, {
        name: 'pets_allowed',
        options: [
          { label: t.yes, value: 'yes' },
          { label: t.no, value: 'no' },
        ],
        required: true,
        value: 'yes',
      }),
      { text: t.petsAfter },
      field('has-pet', 'checkbox', t.hasPet, roles.tenant, {
        name: 'has_pet',
      }),
      { text: t.petNamePrompt },
      field('pet-name', 'text', t.petName, roles.tenant, {
        condition: {
          all: [
            { ref: 'pets', test: 'equals', value: 'yes' },
            { ref: 'has-pet', test: 'equals', value: true },
          ],
        },
        name: 'pet_name',
        required: true,
      }),
      { text: t.period }
    ),
    paragraph(
      { text: t.utilitiesPrompt },
      field('utilities', 'multiple', t.utilities, roles.tenant, {
        max: 2,
        name: 'utilities',
        options: [
          { label: t.water, value: 'water' },
          { label: t.gas, value: 'gas' },
          { label: t.electric, value: 'electric' },
        ],
        required: true,
      }),
      { text: t.gasMeterPrompt },
      field('gas-meter', 'text', t.gasMeter, roles.tenant, {
        condition: { ref: 'utilities', test: 'includes', value: 'gas' },
        name: 'gas_meter',
        required: true,
      }),
      { text: t.period }
    ),
    paragraph(
      field('rules', 'checkbox', t.houseRules, roles.tenant, {
        name: 'house_rules',
        required: true,
      }),
      { text: t.houseRulesText }
    ),
    paragraph(
      { text: t.signedBy },
      field('landlord-signature', 'signature', t.signature, roles.landlord, {
        name: 'landlord_signature',
        value: answers.landlordSignature,
      }),
      { text: t.signedAnd },
      tenantName('tenant-again'),
      { text: t.signedMark },
      field('tenant-signature', 'signature', t.signature, roles.tenant, {
        name: 'tenant_signature',
      }),
      { text: t.period }
    ),
  ];
};

export type SubmitLease = Readonly<{
  /** Role that owns data the app fills in, such as the address and rent. */
  app: string;
  copy: Readonly<{
    appRole: string;
    complete: string;
    continueAs: (role: string) => string;
    dropped: (count: number) => string;
    exporting: string;
    fieldCounts: (chips: number, linked: number) => string;
    fieldsPreserved: string;
    fixBeforeSubmit: string;
    fixCount: (count: number) => string;
    insertField: string;
    leftBlank: string;
    liveView: string;
    lockedRoles: (appCount: number, landlordCount: number) => string;
    no: string;
    notAnswered: string;
    notApplicable: string;
    prefill: string;
    prefillShort: string;
    printPreview: string;
    progress: (done: number, total: number) => string;
    ready: string;
    readyToSubmit: string;
    requiredLabel: string;
    refusals: Readonly<{
      'answer-conflict': string;
      fallback: string;
      'invalid-value': string;
      'missing-required': string;
      skipped: string;
      waiting: (role: string) => string;
      'wrong-role': string;
    }>;
    submissionOf: (role: string) => string;
    submit: string;
    submitted: string;
    submittedAs: (role: string) => string;
    summary: string;
    tabs: Readonly<{
      authoring: string;
      fill: string;
      serialization: string;
      submit: string;
    }>;
    templateFields: string;
    waitingOn: (roles: string) => string;
    wordNote: string;
    yes: string;
  }>;
  currency: string;
  landlord: string;
  locale: string;
  roles: Readonly<Record<string, string>>;
  /** The tenant's sample answers, keyed by field name. */
  sample: Readonly<Record<string, FieldValue>>;
  separator: string;
  tenant: string;
  value: Value;
}>;

const roles = { app: 'app', landlord: 'landlord', tenant: 'tenant' };

export const submitLease: SubmitLease = {
  ...roles,
  copy: {
    appRole: 'App',
    complete: 'Complete',
    continueAs: (role) => `Continue as ${role}`,
    dropped: (count) => `${count} field chips flattened`,
    exporting: 'Exporting…',
    fieldCounts: (chips, linked) => `${chips} field chips · ${linked} linked`,
    fieldsPreserved: 'All field metadata preserved',
    fixBeforeSubmit: 'Fix these fields before submitting',
    fixCount: (count) =>
      `${count} required ${count === 1 ? 'field' : 'fields'} missing`,
    insertField: 'Insert field',
    leftBlank: 'Left blank',
    liveView: 'Live',
    lockedRoles: (appCount, landlordCount) =>
      [
        landlordCount > 0 ? `Landlord · ${landlordCount} locked` : '',
        appCount > 0 ? `App · ${appCount} prefilled` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    no: 'No',
    notAnswered: 'Not answered yet',
    notApplicable: 'N/A',
    prefill: 'Prefill sample',
    prefillShort: 'Prefill',
    printPreview: 'Print preview',
    progress: (done, total) => `${done}/${total} required`,
    ready: 'Ready',
    readyToSubmit: 'Ready to submit',
    requiredLabel: 'Required',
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
    submissionOf: (role) => `${role} summary`,
    submit: 'Submit',
    submitted: 'Submitted',
    submittedAs: (role) => `Submitted as ${role}`,
    summary: 'Summary',
    tabs: {
      authoring: 'Author',
      fill: 'Fill',
      serialization: 'Export',
      submit: 'Review',
    },
    templateFields: 'Template fields',
    waitingOn: (names) => `Waiting on ${names}`,
    wordNote: 'Word has no form fields, so it gets each field as plain text.',
    yes: 'Yes',
  },
  currency: 'USD',
  locale: 'en-US',
  roles: { app: 'Property details', landlord: 'Landlord', tenant: 'Tenant' },
  sample: {
    house_rules: true,
    tenant_name: 'Alan Turing',
    tenant_signature: 'A. Turing',
    utilities: ['water', 'electric'],
  },
  separator: ' and ',
  value: leaseValue(
    {
      address: 'Address',
      amount: 'Amount',
      deposit: 'Deposit',
      depositLabel: 'Security deposit',
      electric: 'Electric',
      fee: 'Fee',
      gas: 'Gas',
      gasMeter: 'Gas meter',
      gasMeterPrompt: '. Gas meter: ',
      hasPet: 'I have a pet',
      heading: 'Residential Lease',
      houseRules: 'House rules',
      houseRulesText:
        ' I accept the house rules: quiet hours after 10 pm and no smoking indoors.',
      introAfter: ' for ',
      introBefore: 'Prepared by ',
      introEnd: '.',
      introOn: ' on ',
      landlord: 'Landlord',
      no: 'No',
      partiesAt: ', lets the home at ',
      partiesBefore: 'The landlord, ',
      partiesEnd: ' for twelve months.',
      partiesStart: ' starting ',
      period: '.',
      petName: 'Pet name',
      petNamePrompt: '. Pet name: ',
      petsAfter: '. ',
      petsAllowed: 'Pets allowed',
      petsPrompt: 'Pets allowed? ',
      rent: 'Rent',
      rentLabel: 'Monthly rent',
      signature: 'Signature',
      signedAnd: ' and the tenant ',
      signedBy: 'Signed by the landlord ',
      signedMark: ', signature ',
      startDate: 'Start date',
      tenantName: 'Tenant name',
      utilities: 'Utilities',
      utilitiesPrompt: 'Tenant utilities: ',
      water: 'Water',
      yes: 'Yes',
    },
    roles,
    {
      address: '1 Main St',
      deposit: 2400,
      landlordName: 'Grace Hopper',
      landlordSignature: 'Grace Hopper',
      rent: 1200,
    }
  ),
};

// The lease's server side: it stores the answer-free template and the
// submissions it accepted, and replays them with `applyFieldValues`.
const headless = (document: EditorDocumentValue | Value) =>
  createEditor({
    initialValue: document,
    plugins: [
      ...BaseBasicBlocksKit,
      ...BaseBasicMarksKit,
      ...BaseTableKit,
      ...BaseDateKit,
      ...BaseMentionKit,
      ...BaseFieldKit,
    ],
  });

const documentFields = (document: EditorDocumentValue) =>
  headless(document).plugin(BaseFieldPlugin).read.fields();

const withoutAnswers = (document: EditorDocumentValue | Value) => {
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

/**
 * The app's and the landlord's submissions of the lease as it ships, so the
 * tenant is the only role left to submit.
 */
export const seededSubmissions = (lease: SubmitLease): Accepted => {
  const sent = headless(lease.value).plugin(BaseFieldPlugin).read;

  return {
    submissions: [sent.submission(lease.app), sent.submission(lease.landlord)],
    template: withoutAnswers(lease.value),
  };
};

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
      (entry) =>
        entry !== role && (entry === lease.landlord || entry === lease.tenant)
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

/** The tenant's sample answers for the fields that apply now, keyed by `fieldId`. */
export const sampleAnswers = (
  fields: readonly FieldRead[],
  lease: SubmitLease
) =>
  fields.flatMap(({ applies, fieldId, node }) =>
    node.role === lease.tenant &&
    applies !== false &&
    node.name !== undefined &&
    Object.hasOwn(lease.sample, node.name)
      ? [[fieldId, lease.sample[node.name]] as const]
      : []
  );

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

type Issue = Readonly<{
  code: FieldRefusal['code'];
  fieldId?: string;
  key?: string;
  label?: string;
  text: string;
}>;

/** One labeled issue per distinct refusal, in refusal order. */
const refused = (
  refusals: readonly FieldRefusal[],
  document: EditorDocumentValue,
  lease: SubmitLease
) => {
  const byId = new Map(
    documentFields(document).map(({ fieldId, node }) => [
      fieldId,
      { key: node.name ?? fieldId, label: node.label },
    ])
  );
  const issues = new Map<string, Issue>();

  for (const refusal of refusals) {
    const issue = refusalIssue(refusal, byId, lease);
    const key = `${issue.key ?? issue.label ?? ''}\n${issue.text}`;

    if (!issues.has(key)) issues.set(key, issue);
  }

  return { issues: [...issues.values()], ok: false as const };
};

const refusalIssue = (
  refusal: FieldRefusal,
  byId: ReadonlyMap<string, { key: string; label: string }>,
  lease: SubmitLease
): Issue => {
  const { refusals } = lease.copy;

  if (refusal.code === 'answer-conflict') {
    const fieldId = refusal.fieldIds[0];
    const meta = byId.get(fieldId ?? '');

    return {
      code: refusal.code,
      fieldId,
      key: meta?.key,
      label: meta?.label,
      text: refusals[refusal.code],
    };
  }
  if (refusal.code === 'invalid-template' || !('fieldId' in refusal)) {
    return { code: refusal.code, text: refusals.fallback };
  }

  const meta = byId.get(refusal.fieldId);

  if (refusal.code === 'waiting') {
    return {
      code: refusal.code,
      fieldId: refusal.fieldId,
      key: meta?.key,
      label: meta?.label,
      text: refusals.waiting(roleName(lease, refusal.waitsOn)),
    };
  }

  return {
    code: refusal.code,
    fieldId: refusal.fieldId,
    key: meta?.key,
    label: meta?.label,
    text: refusals[
      refusal.code === 'unknown-field' ? 'wrong-role' : refusal.code
    ],
  };
};

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const currencyFormatterCache = new Map<string, Intl.NumberFormat>();

const getDateFormatter = (locale: string) => {
  let formatter = dateFormatterCache.get(locale);

  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
      year: 'numeric',
    });
    dateFormatterCache.set(locale, formatter);
  }

  return formatter;
};

const getCurrencyFormatter = (locale: string, currency: string) => {
  const key = `${locale}\0${currency}`;
  let formatter = currencyFormatterCache.get(key);

  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      currency,
      maximumFractionDigits: 0,
      style: 'currency',
    });
    currencyFormatterCache.set(key, formatter);
  }

  return formatter;
};

const formatIsoDate = (iso: string, locale: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(iso);

  if (!match) return iso;

  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  );

  return getDateFormatter(locale).format(date);
};

export const formatFieldDisplayValue = (
  node: Pick<FieldElement, 'kind' | 'options' | 'value'>,
  lease: Pick<SubmitLease, 'currency' | 'locale'>
): string | undefined => {
  const { value } = node;
  const optionLabel = (option: string) =>
    node.options?.find((entry) => entry.value === option)?.label ?? option;

  if (Array.isArray(value)) {
    return value.length > 0 ? value.map(optionLabel).join(', ') : undefined;
  }
  if (typeof value === 'number') {
    return getCurrencyFormatter(lease.locale, lease.currency).format(value);
  }
  if (typeof value === 'string' && value.trim()) {
    if (node.kind === 'date') return formatIsoDate(value, lease.locale);

    return node.kind === 'choice' ? optionLabel(value) : value;
  }

  return undefined;
};

const formatAnswer = (node: FieldElement, lease: SubmitLease) => {
  if (node.kind === 'checkbox') {
    if (node.value === true) return lease.copy.yes;
    return node.required ? null : lease.copy.no;
  }

  return formatFieldDisplayValue(node, lease) ?? null;
};

/**
 * The lease's answers grouped by role, one row per question: fields that
 * share a name hold one answer.
 */
export const summaryGroups = (
  document: EditorDocumentValue,
  lease: SubmitLease,
  submitted = false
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
        (applies === false
          ? lease.copy.notApplicable
          : submitted && !node.required
            ? lease.copy.leftBlank
            : lease.copy.notAnswered),
    });
  }

  return [...groups].map(([role, rows]) => ({
    role,
    rows: [...rows.values()],
    title: roleName(lease, role),
  }));
};
