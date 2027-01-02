import { isPlainRecord } from '../internal/engine-kit';
import {
  type DropdownChipTone,
  type DropdownOption,
  MAX_DROPDOWN_OPTIONS,
  type DropdownChipNodeData,
  DROPDOWN_CHIP_TYPE,
  DEFAULT_SECRET_PATTERNS,
  type EvaluateDropdownPresetMutationInput,
  type DropdownPresetMutationDecision,
  type DropdownPreset,
} from './contracts';

const VALID_TONES = new Set<DropdownChipTone>([
  'slate',
  'blue',
  'green',
  'amber',
  'red',
  'purple',
  'pink',
  'teal',
]);

/** Type guard verifying whether an unknown value is a supported `DropdownChipTone`. */
export function isValidDropdownTone(value: unknown): value is DropdownChipTone {
  return (
    typeof value === 'string' && VALID_TONES.has(value as DropdownChipTone)
  );
}

/** Deduplicates, trims, and bounds dropdown option entries into a valid option array. */
export function normalizeDropdownOptions(
  options: readonly DropdownOption[]
): DropdownOption[] {
  if (!Array.isArray(options)) return [];
  const seen = new Set<string>();
  const normalized: DropdownOption[] = [];

  for (const raw of options) {
    if (!isPlainRecord(raw)) continue;
    const value =
      typeof raw.value === 'string' ? raw.value.trim().slice(0, 64) : '';
    const label =
      typeof raw.label === 'string' ? raw.label.trim().slice(0, 64) : '';
    const tone = isValidDropdownTone(raw.tone) ? raw.tone : 'slate';
    if (!value || !label || seen.has(value)) continue;
    seen.add(value);
    normalized.push({ label, tone, value });
    if (normalized.length >= MAX_DROPDOWN_OPTIONS) break;
  }

  return normalized;
}

/** Type guard distinguishing org-preset-bound `dropdownChip` data from ad-hoc option sets. */
export function isPresetBoundDropdownChip(
  data: DropdownChipNodeData
): data is Readonly<{ presetId: string; selectedValue: string }> {
  return 'presetId' in data && typeof data.presetId === 'string';
}

/** Validates and normalizes raw `dropdownChip` node properties while rejecting forged lock flags. */
export function parseDropdownChipNodeData(
  value: unknown
): DropdownChipNodeData | null {
  if (!isPlainRecord(value)) return null;
  const selectedValue =
    typeof value.selectedValue === 'string' ? value.selectedValue.trim() : '';
  if (!selectedValue || selectedValue.length > 64) return null;

  const hasPresetId =
    typeof value.presetId === 'string' && value.presetId.trim().length > 0;
  const hasOptions = Array.isArray(value.options);

  if (hasPresetId) {
    // Preset-bound chips must never carry per-node `options` or `locked`.
    if (hasOptions || 'locked' in value) return null;
    const presetId = (value.presetId as string).trim();
    if (!/^[a-zA-Z0-9._:-]{1,80}$/u.test(presetId)) return null;
    return { presetId, selectedValue };
  }

  if (!hasOptions || 'locked' in value) return null;
  const rawOptions = value.options as readonly DropdownOption[];
  const options = normalizeDropdownOptions(rawOptions);
  if (options.length === 0 || options.length !== rawOptions.length) return null;
  if (!options.some((opt) => opt.value === selectedValue)) return null;

  const label =
    typeof value.label === 'string' && value.label.trim().length > 0
      ? value.label.trim().slice(0, 64)
      : undefined;

  return label ? { label, options, selectedValue } : { options, selectedValue };
}

/** Collects all distinct org `presetId` references embedded within a slice of document nodes. */
export function extractDropdownPresetIdsFromNodes(
  nodes: readonly unknown[]
): string[] {
  const ids = new Set<string>();
  const walk = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (!isPlainRecord(item)) return;
    if (item.type === DROPDOWN_CHIP_TYPE && typeof item.presetId === 'string') {
      const id = item.presetId.trim();
      if (id) ids.add(id);
    }
    if (Array.isArray(item.children)) {
      for (const child of item.children) walk(child);
    }
  };
  walk(nodes);
  return [...ids].sort();
}

export function hasDefaultSecretPattern(
  text: string,
  extraPatterns?: readonly RegExp[]
): boolean {
  for (const pattern of DEFAULT_SECRET_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  if (extraPatterns) {
    for (const pattern of extraPatterns) {
      if (pattern.test(text)) return true;
    }
  }
  return false;
}

/** Authorizes dropdown preset lifecycle mutations with separation-of-duties approval and lock enforcement. */
export function evaluateDropdownPresetMutation(
  input: EvaluateDropdownPresetMutationInput
): DropdownPresetMutationDecision {
  if (input.actorIsAgent) {
    return {
      allowed: false,
      code: 'agent-forbidden',
      reason: 'Agents cannot mutate org Dropdown presets.',
    };
  }

  const isOrg = input.scope === 'org';
  if (isOrg && (!input.tenantId || input.tenantId.trim().length === 0)) {
    return {
      allowed: false,
      code: 'missing-tenant',
      reason: 'Org Dropdown presets require a non-empty tenantId.',
    };
  }

  const isAdmin = input.actorRole === 'admin' || input.actorRole === 'owner';
  const canEdit =
    isAdmin || input.actorRole === 'editor' || input.actorRole === 'member';

  if (input.locked === true && input.allowCustomValues === true) {
    return {
      allowed: false,
      code: 'invalid-lock-config',
      reason: 'Locked Dropdown presets must set allowCustomValues to false.',
    };
  }

  const validateOptions = (
    opts: readonly DropdownOption[] | undefined,
    defaultVal: string | undefined
  ): DropdownPresetMutationDecision | null => {
    if (!opts) return null;
    const normalized = normalizeDropdownOptions(opts);
    if (normalized.length === 0 || normalized.length !== opts.length) {
      return {
        allowed: false,
        code: 'invalid-options',
        reason:
          'Dropdown preset options must be unique, bounded, and use closed tones.',
      };
    }
    if (
      defaultVal !== undefined &&
      !normalized.some((o) => o.value === defaultVal)
    ) {
      return {
        allowed: false,
        code: 'invalid-default-value',
        reason: 'Dropdown preset defaultValue must exist in options.',
      };
    }
    return null;
  };

  if (input.action === 'create') {
    if (!canEdit) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Role cannot create Dropdown presets.',
      };
    }
    if (isOrg && !isAdmin && input.locked === true) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Only admin or owner roles can lock org Dropdown presets.',
      };
    }
    const err = validateOptions(input.candidateOptions, input.defaultValue);
    if (err) return err;
    if (!input.candidateOptions || input.candidateOptions.length === 0) {
      return {
        allowed: false,
        code: 'invalid-options',
        reason: 'Dropdown preset creation requires at least one option.',
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: isOrg ? 'draft' : 'approved',
      reason: isOrg
        ? 'Org Dropdown preset created as draft awaiting non-contributor approval.'
        : 'Personal Dropdown preset created.',
    };
  }

  const { existing } = input;
  if (!existing) {
    return {
      allowed: false,
      code: 'not-found',
      reason: 'Dropdown preset not found.',
    };
  }

  if (
    input.expectedRevision !== undefined &&
    existing.revision !== input.expectedRevision
  ) {
    return {
      allowed: false,
      code: 'revision-conflict',
      reason: `Expected revision ${input.expectedRevision}, found ${existing.revision}.`,
    };
  }

  if (
    input.expectedContentDigestSha256 !== undefined &&
    existing.contentDigestSha256 !== input.expectedContentDigestSha256
  ) {
    return {
      allowed: false,
      code: 'content-digest-mismatch',
      reason: 'Dropdown preset content digest changed since review.',
    };
  }

  if (input.action === 'approve') {
    if (!isAdmin) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Only admin or owner roles can approve org Dropdown presets.',
      };
    }
    const enforceSoD = input.enforceApprovalSoD ?? true;
    const contributors = new Set([
      existing.authorId,
      existing.updatedBy,
      ...existing.contributorIds,
    ]);
    if (enforceSoD && contributors.has(input.actorId)) {
      return {
        allowed: false,
        code: 'self-approval-forbidden',
        reason: 'Dropdown preset author or contributor cannot self-approve.',
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: 'approved',
      reason: 'Org Dropdown preset approved.',
    };
  }

  if (
    input.action === 'lock' ||
    input.action === 'unlock' ||
    input.action === 'deprecate'
  ) {
    if (isOrg && !isAdmin) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: `Only admin or owner roles can ${input.action} org Dropdown presets.`,
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus:
        input.action === 'deprecate'
          ? 'deprecated'
          : input.action === 'unlock'
            ? 'draft'
            : existing.status,
      reason: `Dropdown preset ${input.action} authorized.`,
    };
  }

  if (!canEdit) {
    return {
      allowed: false,
      code: 'role-forbidden',
      reason: 'Role cannot update Dropdown presets.',
    };
  }
  if (existing.locked) {
    return {
      allowed: false,
      code: 'preset-locked',
      reason:
        'Locked org Dropdown presets are immutable; unlock first to open a new draft.',
    };
  }
  if (isOrg && !isAdmin && input.locked === true) {
    return {
      allowed: false,
      code: 'role-forbidden',
      reason: 'Only admin or owner roles can lock org Dropdown presets.',
    };
  }
  const err = validateOptions(input.candidateOptions, input.defaultValue);
  if (err) return err;

  return {
    allowed: true,
    code: 'allowed',
    nextStatus: isOrg ? 'draft' : existing.status,
    reason: isOrg
      ? 'Org Dropdown preset updated as draft requiring fresh non-contributor approval.'
      : 'Personal Dropdown preset updated.',
  };
}

/** Built-in approved dropdown status presets shipped for demos and default templates. */
export const BUILTIN_DROPDOWN_PRESETS: readonly DropdownPreset[] = [
  {
    allowCustomValues: false,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-project-status-v1',
    contributorIds: ['builtin'],
    defaultValue: 'in-progress',
    description: 'Track delivery progress inline across specs and roadmaps.',
    label: 'Project status',
    locked: true,
    options: [
      { label: 'Not started', tone: 'slate', value: 'not-started' },
      { label: 'In progress', tone: 'blue', value: 'in-progress' },
      { label: 'Blocked', tone: 'red', value: 'blocked' },
      { label: 'Launched', tone: 'green', value: 'launched' },
    ],
    presetId: 'project-status',
    revision: 1,
    scope: 'org',
    status: 'approved',
    tenantId: 'default',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    allowCustomValues: false,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-review-status-v1',
    contributorIds: ['builtin'],
    defaultValue: 'in-review',
    description:
      'Mark document review stage for legal, design, and eng sign-off.',
    label: 'Review status',
    locked: true,
    options: [
      { label: 'Draft', tone: 'slate', value: 'draft' },
      { label: 'In review', tone: 'amber', value: 'in-review' },
      { label: 'Changes requested', tone: 'red', value: 'changes-requested' },
      { label: 'Approved', tone: 'green', value: 'approved' },
    ],
    presetId: 'review-status',
    revision: 1,
    scope: 'org',
    status: 'approved',
    tenantId: 'default',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    allowCustomValues: true,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-priority-v1',
    contributorIds: ['builtin'],
    defaultValue: 'p1',
    description: 'Inline priority pill for roadmaps and decision logs.',
    label: 'Priority',
    locked: false,
    options: [
      { label: 'P0 Critical', tone: 'red', value: 'p0' },
      { label: 'P1 High', tone: 'amber', value: 'p1' },
      { label: 'P2 Normal', tone: 'blue', value: 'p2' },
      { label: 'P3 Low', tone: 'slate', value: 'p3' },
    ],
    presetId: 'priority',
    revision: 1,
    scope: 'personal',
    status: 'approved',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    allowCustomValues: false,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-approval-stage-v1',
    contributorIds: ['builtin'],
    defaultValue: 'pending',
    description: 'Compliance and executive sign-off stage pill.',
    label: 'Approval stage',
    locked: true,
    options: [
      { label: 'Pending', tone: 'amber', value: 'pending' },
      { label: 'Legal review', tone: 'purple', value: 'legal-review' },
      { label: 'Signed off', tone: 'green', value: 'signed-off' },
      { label: 'Rejected', tone: 'red', value: 'rejected' },
    ],
    presetId: 'approval-stage',
    revision: 1,
    scope: 'org',
    status: 'approved',
    tenantId: 'default',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
];

function isCanonicalBuiltinDefaultDropdownChip(
  value: Record<string, unknown>
): boolean {
  if (value.type !== DROPDOWN_CHIP_TYPE) return false;
  if (
    typeof value.presetId !== 'string' ||
    typeof value.selectedValue !== 'string'
  ) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (
      key !== 'type' &&
      key !== 'presetId' &&
      key !== 'selectedValue' &&
      key !== 'children'
    ) {
      return false;
    }
  }
  return BUILTIN_DROPDOWN_PRESETS.some(
    (preset) =>
      preset.presetId === value.presetId &&
      preset.defaultValue === value.selectedValue
  );
}

export function collectAllStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (value.trim().length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllStrings(item, out);
    return;
  }
  if (isPlainRecord(value)) {
    const skipBuiltinPresetFields =
      isCanonicalBuiltinDefaultDropdownChip(value);
    for (const [key, val] of Object.entries(value)) {
      if (
        key === 'type' ||
        key === 'tone' ||
        key === 'variant' ||
        key === 'fontFamily' ||
        key === 'lineHeight' ||
        key === 'textAlign' ||
        (skipBuiltinPresetFields &&
          (key === 'presetId' || key === 'selectedValue'))
      ) {
        continue;
      }
      collectAllStrings(val, out);
    }
  }
}
