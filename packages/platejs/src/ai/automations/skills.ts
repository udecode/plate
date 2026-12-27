import {
  PROTOTYPE_KEYS,
  canonicalAutomationJson,
  automationSha256HexSync,
  isValidSha256Hex,
  isValidAutomationIdentifier,
  hasLoneSurrogate,
} from './canonical-json';
import type { ToolGovernanceDecision } from './governance';

/** Review lifecycle state of a reusable automation skill definition. */
export type AgentSkillStatus = 'approved' | 'archived' | 'draft';

/** Prompt-editor skill descriptor projected from an approved automation skill. */
export type CompiledPromptSkill = Readonly<{
  description?: string;
  group?: string;
  keywords?: readonly string[];
  label: string;
  name: string;
  template?: string;
}>;

/** Versioned automation skill specification binding instructions, allowed tools, and required connectors. */
export type AgentSkillSpec = Readonly<{
  allowedTools: readonly string[];
  approvalOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
  approvedAtMs?: number;
  approvedBy?: string;
  contributorIds: readonly string[];
  createdBy: string;
  description?: string;
  group?: string;
  id: string;
  instructionDigestSha256: string;
  instructions: string;
  keywords?: readonly string[];
  label: string;
  name: string;
  requiredConnectors: readonly string[];
  revision: number;
  status: AgentSkillStatus;
  template?: string;
}>;

/** Maximum character length permitted for automation skill instruction bodies. */
export const MAX_SKILL_INSTRUCTIONS_CHARS = 16_384;

/** Maximum character length permitted for prompt skill template snippets. */
export const MAX_SKILL_TEMPLATE_CHARS = 8192;

const SKILL_SLUG_RE = /^[a-z][a-z0-9-]{1,47}$/;

/** Validates lowercase kebab-case skill slugs invoked from the prompt editor. */
export function isValidSkillSlug(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (PROTOTYPE_KEYS.has(value)) return false;
  return SKILL_SLUG_RE.test(value);
}

/** Hashes a skill specification so scheduled runs detect unapproved instruction or tool drift. */
export function computeSkillInstructionDigestSha256(
  skill: Readonly<{
    allowedTools: readonly string[];
    approvalOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
    instructions: string;
    name: string;
    requiredConnectors: readonly string[];
    template?: string;
  }>
): string {
  const sortedOverrides: Record<string, ToolGovernanceDecision> = {};
  if (skill.approvalOverrides) {
    for (const key of Object.keys(skill.approvalOverrides).sort()) {
      const val = skill.approvalOverrides[key];
      if (val) sortedOverrides[key] = val;
    }
  }
  const payload = {
    allowedTools: [...new Set(skill.allowedTools)].sort(),
    approvalOverrides: sortedOverrides,
    instructions: skill.instructions,
    name: skill.name,
    requiredConnectors: [...new Set(skill.requiredConnectors)].sort(),
    template: skill.template ?? '',
  };
  const canonical = canonicalAutomationJson(payload);
  if (!canonical.ok) {
    throw new Error(`Invalid skill payload for digest: ${canonical.detail}`);
  }
  return automationSha256HexSync(canonical.canonicalJson);
}

/** Compares a task pinned digest against the current skill specification to block silent edits. */
export function detectSkillInstructionDrift(
  pinnedDigestSha256: string,
  skill: Pick<
    AgentSkillSpec,
    | 'allowedTools'
    | 'approvalOverrides'
    | 'instructions'
    | 'name'
    | 'requiredConnectors'
    | 'template'
  >
): Readonly<{
  actualDigestSha256: string;
  drifted: boolean;
  expectedDigestSha256: string;
}> {
  const actualDigestSha256 = computeSkillInstructionDigestSha256(skill);
  return {
    actualDigestSha256,
    drifted:
      !isValidSha256Hex(pinnedDigestSha256) ||
      actualDigestSha256 !== pinnedDigestSha256,
    expectedDigestSha256: pinnedDigestSha256,
  };
}

/** Projects an automation skill record into the lightweight descriptor consumed by the prompt editor. */
export function compileSkillToPromptSkill(
  skill: Pick<
    AgentSkillSpec,
    'description' | 'group' | 'keywords' | 'label' | 'name' | 'template'
  >,
  options?: Readonly<{ namespacePrefix?: string }>
): CompiledPromptSkill {
  const prefix = options?.namespacePrefix?.trim() ?? '';
  const name = prefix ? `${prefix}${skill.name}` : skill.name;
  return {
    ...(skill.description ? { description: skill.description } : {}),
    ...(skill.group ? { group: skill.group } : {}),
    ...(skill.keywords && skill.keywords.length > 0
      ? { keywords: [...skill.keywords] }
      : {}),
    label: skill.label,
    name,
    ...(skill.template ? { template: skill.template } : {}),
  };
}

/** Validates an untrusted skill payload and normalizes its identifier, tools, and instruction limits. */
export function validateSkillSpec(
  input: unknown
):
  | Readonly<{ ok: true; skill: AgentSkillSpec }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      code: 'invalid-skill',
      detail: 'Skill must be a plain object.',
      ok: false,
    };
  }
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (PROTOTYPE_KEYS.has(key)) {
      return {
        code: 'prototype-key',
        detail: `Forbidden key "${key}".`,
        ok: false,
      };
    }
  }
  if (typeof raw.id !== 'string' || !isValidAutomationIdentifier(raw.id)) {
    return {
      code: 'invalid-skill-id',
      detail: 'Skill id must be a canonical lowercase identifier.',
      ok: false,
    };
  }
  if (!isValidSkillSlug(raw.name)) {
    return {
      code: 'invalid-skill-name',
      detail: 'Skill name must match ^[a-z][a-z0-9-]{1,47}$.',
      ok: false,
    };
  }
  if (
    typeof raw.label !== 'string' ||
    raw.label.trim().length === 0 ||
    raw.label.length > 80
  ) {
    return {
      code: 'invalid-skill-label',
      detail: 'Skill label must be 1..80 characters.',
      ok: false,
    };
  }
  if (
    typeof raw.instructions !== 'string' ||
    raw.instructions.trim().length === 0 ||
    raw.instructions.length > MAX_SKILL_INSTRUCTIONS_CHARS ||
    hasLoneSurrogate(raw.instructions)
  ) {
    return {
      code: 'invalid-skill-instructions',
      detail: `Skill instructions must be 1..${MAX_SKILL_INSTRUCTIONS_CHARS} valid UTF-16 chars.`,
      ok: false,
    };
  }
  if (
    raw.template !== undefined &&
    (typeof raw.template !== 'string' ||
      raw.template.length > MAX_SKILL_TEMPLATE_CHARS ||
      hasLoneSurrogate(raw.template))
  ) {
    return {
      code: 'invalid-skill-template',
      detail: `Skill template must be <= ${MAX_SKILL_TEMPLATE_CHARS} valid UTF-16 chars.`,
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.allowedTools) ||
    !raw.allowedTools.every(isValidAutomationIdentifier)
  ) {
    return {
      code: 'invalid-allowed-tools',
      detail:
        'allowedTools must be an array of canonical lowercase identifiers.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.requiredConnectors) ||
    !raw.requiredConnectors.every(isValidAutomationIdentifier)
  ) {
    return {
      code: 'invalid-required-connectors',
      detail:
        'requiredConnectors must be an array of canonical lowercase identifiers.',
      ok: false,
    };
  }
  const approvalOverrides: Record<string, ToolGovernanceDecision> = {};
  if (raw.approvalOverrides !== undefined) {
    if (
      !raw.approvalOverrides ||
      typeof raw.approvalOverrides !== 'object' ||
      Array.isArray(raw.approvalOverrides)
    ) {
      return {
        code: 'invalid-approval-overrides',
        detail: 'approvalOverrides must be an object.',
        ok: false,
      };
    }
    for (const [rawKey, v] of Object.entries(
      raw.approvalOverrides as Record<string, unknown>
    )) {
      const k: unknown = rawKey;
      if (!isValidAutomationIdentifier(k)) {
        return {
          code: 'invalid-approval-overrides',
          detail: `Invalid override key "${rawKey}".`,
          ok: false,
        };
      }
      if (v !== 'auto' && v !== 'always-ask' && v !== 'deny') {
        return {
          code: 'invalid-approval-overrides',
          detail: `Invalid override decision for "${k}".`,
          ok: false,
        };
      }
      approvalOverrides[k] = v;
    }
  }
  const { status } = raw;
  if (status !== 'draft' && status !== 'approved' && status !== 'archived') {
    return {
      code: 'invalid-skill-status',
      detail: 'Invalid skill status.',
      ok: false,
    };
  }
  if (
    typeof raw.revision !== 'number' ||
    !Number.isInteger(raw.revision) ||
    raw.revision < 1
  ) {
    return {
      code: 'invalid-skill-revision',
      detail: 'Skill revision must be an integer >= 1.',
      ok: false,
    };
  }
  if (typeof raw.createdBy !== 'string' || raw.createdBy.trim().length === 0) {
    return {
      code: 'invalid-created-by',
      detail: 'createdBy is required.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.contributorIds) ||
    raw.contributorIds.length === 0 ||
    !raw.contributorIds.every(
      (id) => typeof id === 'string' && id.trim().length > 0
    )
  ) {
    return {
      code: 'invalid-contributors',
      detail: 'contributorIds must be a non-empty array of strings.',
      ok: false,
    };
  }

  const allowedTools = [...new Set(raw.allowedTools)].sort();
  const requiredConnectors = [...new Set(raw.requiredConnectors)].sort();
  const digest = computeSkillInstructionDigestSha256({
    allowedTools,
    approvalOverrides,
    instructions: raw.instructions,
    name: raw.name,
    requiredConnectors,
    template: typeof raw.template === 'string' ? raw.template : undefined,
  });

  if (
    raw.instructionDigestSha256 !== undefined &&
    raw.instructionDigestSha256 !== digest
  ) {
    return {
      code: 'skill-digest-mismatch',
      detail:
        'Submitted instructionDigestSha256 does not match canonical skill contents.',
      ok: false,
    };
  }

  const keywords =
    Array.isArray(raw.keywords) &&
    raw.keywords.every((k) => typeof k === 'string')
      ? [...new Set(raw.keywords.map((k) => k.trim()).filter(Boolean))]
      : undefined;

  return {
    ok: true,
    skill: {
      allowedTools,
      ...(Object.keys(approvalOverrides).length > 0
        ? { approvalOverrides }
        : {}),
      ...(typeof raw.approvedAtMs === 'number' &&
      Number.isFinite(raw.approvedAtMs)
        ? { approvedAtMs: raw.approvedAtMs }
        : {}),
      ...(typeof raw.approvedBy === 'string' && raw.approvedBy.trim()
        ? { approvedBy: raw.approvedBy.trim() }
        : {}),
      contributorIds: [
        ...new Set((raw.contributorIds as string[]).map((id) => id.trim())),
      ],
      createdBy: raw.createdBy.trim(),
      ...(typeof raw.description === 'string' && raw.description.trim()
        ? { description: raw.description.trim() }
        : {}),
      ...(typeof raw.group === 'string' && raw.group.trim()
        ? { group: raw.group.trim() }
        : {}),
      id: raw.id,
      instructionDigestSha256: digest,
      instructions: raw.instructions,
      ...(keywords && keywords.length > 0 ? { keywords } : {}),
      label: raw.label.trim(),
      name: raw.name,
      requiredConnectors,
      revision: raw.revision,
      status,
      ...(typeof raw.template === 'string' ? { template: raw.template } : {}),
    },
  };
}
