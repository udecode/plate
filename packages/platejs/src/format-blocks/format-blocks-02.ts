import {
  ALLOWED_BLOCK_TYPES,
  ALLOWED_PROPS_BY_TYPE,
  ALLOWED_TEXT_MARKS,
  asciiLower,
  canonicalFormatBlocksJson,
  DEFAULT_SECRET_PATTERNS,
  DROPDOWN_CHIP_TYPE,
  type DropdownChipNodeData,
  type DropdownChipTone,
  type DropdownOption,
  type DropdownPresetMutationDecision,
  type EvaluateDropdownPresetMutationInput,
  FORBIDDEN_OBJECT_KEYS,
  isPlainRecord,
  MAX_BUILDING_BLOCK_BYTES,
  MAX_BUILDING_BLOCK_DEPTH,
  MAX_BUILDING_BLOCK_NODES,
  MAX_DROPDOWN_OPTIONS,
  type SanitizedBuildingBlockNodesResult,
  type StyleCalloutTone,
  type StyleWritingMetrics,
  VALID_CALLOUT_TONES,
  VALID_TONES,
} from './format-blocks-01';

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

function isSafeBuildingBlockUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (
    trimmed.startsWith('#') ||
    (trimmed.startsWith('/') && !trimmed.startsWith('//'))
  ) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === 'mailto:') {
    return trimmed.length <= 320;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const host = asciiLower(parsed.hostname.replace(/^\[|\]$/gu, ''));
  if (
    !host ||
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('169.254.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./u.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u.test(host) ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80')
  ) {
    return false;
  }
  return true;
}

/** Enforces node-type allowlists, depth limits, and byte budgets on Building Block AST nodes. */
export function sanitizeBuildingBlockNodes(
  nodes: readonly unknown[]
): SanitizedBuildingBlockNodesResult {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return {
      changed: true,
      code: 'empty-nodes',
      nodes: [],
      ok: false,
      rejectedTypes: [],
    };
  }

  let totalNodes = 0;
  let changed = false;
  const rejectedTypes = new Set<string>();
  let failureCode: SanitizedBuildingBlockNodesResult['code'];

  const sanitizeNode = (
    raw: unknown,
    depth: number
  ): Record<string, unknown> | null => {
    if (depth > MAX_BUILDING_BLOCK_DEPTH) {
      failureCode = 'depth-exceeded';
      return null;
    }
    if (!isPlainRecord(raw)) {
      changed = true;
      failureCode = 'disallowed-node';
      return null;
    }

    totalNodes += 1;
    if (totalNodes > MAX_BUILDING_BLOCK_NODES) {
      failureCode = 'size-exceeded';
      return null;
    }

    // Text leaf
    if (typeof raw.text === 'string' && raw.type === undefined) {
      const out: Record<string, unknown> = { text: raw.text };
      for (const [key, val] of Object.entries(raw)) {
        if (key === 'text') continue;
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          changed = true;
          continue;
        }
        if (ALLOWED_TEXT_MARKS.has(key) && typeof val === 'boolean') {
          if (val) out[key] = true;
          else changed = true;
        } else {
          changed = true;
        }
      }
      return out;
    }

    const type = typeof raw.type === 'string' ? raw.type : '';
    if (!type || !ALLOWED_BLOCK_TYPES.has(type)) {
      rejectedTypes.add(type || 'unknown');
      failureCode = 'disallowed-node';
      return null;
    }

    const allowedProps = ALLOWED_PROPS_BY_TYPE[type] ?? new Set<string>();
    const out: Record<string, unknown> = { type };

    if (type === DROPDOWN_CHIP_TYPE) {
      const parsed = parseDropdownChipNodeData(raw);
      if (!parsed) {
        failureCode = 'invalid-dropdown';
        return null;
      }
      if ('presetId' in parsed) {
        out.presetId = parsed.presetId;
      } else {
        if (parsed.label) out.label = parsed.label;
        out.options = parsed.options;
      }
      out.selectedValue = parsed.selectedValue;
      for (const key of Object.keys(raw)) {
        if (key !== 'type' && key !== 'children' && !(key in out)) {
          changed = true;
        }
      }
      out.children = [{ text: '' }];
      return out;
    }

    for (const [key, val] of Object.entries(raw)) {
      if (key === 'type' || key === 'children') continue;
      if (FORBIDDEN_OBJECT_KEYS.has(key) || !allowedProps.has(key)) {
        changed = true;
        continue;
      }
      if (key === 'url') {
        if (typeof val !== 'string' || !isSafeBuildingBlockUrl(val)) {
          failureCode = 'disallowed-url';
          return null;
        }
        out.url = val.trim();
        if (out.url !== val) changed = true;
        continue;
      }
      if (key === 'level') {
        if (val === 1 || val === 2 || val === 3 || val === 4) {
          out.level = val;
        } else {
          changed = true;
        }
        continue;
      }
      if (key === 'colSizes') {
        if (
          Array.isArray(val) &&
          val.length <= 12 &&
          val.every(
            (n) =>
              typeof n === 'number' &&
              Number.isFinite(n) &&
              n >= 40 &&
              n <= 1200
          )
        ) {
          out.colSizes = [...val];
        } else {
          changed = true;
        }
        continue;
      }
      if (
        typeof val === 'string' ||
        typeof val === 'boolean' ||
        (typeof val === 'number' && Number.isFinite(val))
      ) {
        if (typeof val === 'string' && val.length > 120) {
          changed = true;
          out[key] = val.slice(0, 120);
        } else {
          out[key] = val;
        }
      } else {
        changed = true;
      }
    }

    if (!Array.isArray(raw.children) || raw.children.length === 0) {
      out.children = [{ text: '' }];
      changed = true;
      return out;
    }

    const children: Array<Record<string, unknown>> = [];
    for (const child of raw.children) {
      const cleanChild = sanitizeNode(child, depth + 1);
      if (!cleanChild) return null;
      children.push(cleanChild);
    }
    out.children = children;
    return out;
  };

  const sanitized: Array<Record<string, unknown>> = [];
  for (const node of nodes) {
    const clean = sanitizeNode(node, 1);
    if (!clean) {
      return {
        changed: true,
        code: failureCode ?? 'disallowed-node',
        nodes: [],
        ok: false,
        rejectedTypes: [...rejectedTypes],
      };
    }
    sanitized.push(clean);
  }

  const serializedBytes = new TextEncoder().encode(
    canonicalFormatBlocksJson(sanitized)
  ).byteLength;
  if (serializedBytes > MAX_BUILDING_BLOCK_BYTES) {
    return {
      changed: true,
      code: 'size-exceeded',
      nodes: [],
      ok: false,
      rejectedTypes: [],
    };
  }

  const inputCanonical = canonicalFormatBlocksJson(nodes);
  const outputCanonical = canonicalFormatBlocksJson(sanitized);
  if (inputCanonical !== outputCanonical) {
    changed = true;
  }

  return {
    changed,
    nodes: sanitized,
    ok: true,
    rejectedTypes: [],
  };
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

const CALLOUT_TONE_BY_VARIANT: Readonly<Record<string, StyleCalloutTone>> = {
  info: 'info',
  neutral: 'neutral',
  note: 'info',
  success: 'success',
  tip: 'success',
  warning: 'warning',
};

export function resolveCalloutTone(
  node: Record<string, unknown>
): StyleCalloutTone {
  if (
    typeof node.tone === 'string' &&
    VALID_CALLOUT_TONES.has(node.tone as StyleCalloutTone)
  ) {
    return node.tone as StyleCalloutTone;
  }
  if (typeof node.variant === 'string') {
    const mapped = CALLOUT_TONE_BY_VARIANT[node.variant];
    if (mapped) return mapped;
  }
  return 'info';
}

export function extractNodePlainText(node: unknown): string {
  if (!isPlainRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';
  return node.children.map((child) => extractNodePlainText(child)).join('');
}

export function quantizeAvgSentenceWords(
  avg: number
): StyleWritingMetrics['avgSentenceWordsBucket'] {
  if (avg <= 10) return 8;
  if (avg <= 14) return 12;
  if (avg <= 18) return 16;
  if (avg <= 22) return 20;
  if (avg <= 27) return 24;
  return 30;
}

export function quantizeMedianParagraphSentences(
  median: number
): StyleWritingMetrics['medianParagraphSentencesBucket'] {
  if (median <= 1) return 1;
  if (median <= 2) return 2;
  if (median <= 3) return 3;
  if (median <= 4) return 4;
  return 5;
}

export function clampColumnCount(count: number): 2 | 3 | 4 | 5 | 6 {
  if (count <= 2) return 2;
  if (count === 3) return 3;
  if (count === 4) return 4;
  if (count === 5) return 5;
  return 6;
}

export function classifyHeadingLevel(
  node: Record<string, unknown>
): 1 | 2 | 3 | 4 | null {
  const type = typeof node.type === 'string' ? node.type : '';
  if (type === 'h1') return 1;
  if (type === 'h2') return 2;
  if (type === 'h3') return 3;
  if (type === 'h4') return 4;
  if (type === 'heading') {
    const lvl = node.level;
    if (lvl === 1 || lvl === 2 || lvl === 3 || lvl === 4) return lvl;
    return 2;
  }
  return null;
}

export function containsDropdownChip(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => containsDropdownChip(item));
  }
  if (!isPlainRecord(node)) return false;
  if (node.type === DROPDOWN_CHIP_TYPE) return true;
  return Array.isArray(node.children) && containsDropdownChip(node.children);
}
