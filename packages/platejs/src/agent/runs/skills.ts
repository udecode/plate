import { isRecord } from '../../internal/engine-kit';
import { LONE_SURROGATE_RE } from '../../safety/untrusted';
import { isPrototypeKey } from '../canonical-json';
import { defined, isFiniteNumber } from '../shared';
import type { ToolGovernanceDecision } from './governance';
import {
  digestOf,
  findRefusal,
  isListOf,
  isText,
  isValidAutomationIdentifier,
  type Refusal,
  refuse,
  refuseFields,
  type Rule,
  uniqueSorted,
} from './validation';

/** Instructions that agents can run again, with the tools and the connectors that they need. */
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
  status: 'approved' | 'archived' | 'draft';
  template?: string;
}>;

/** What the digest of a skill covers. */
type SkillInstructions = Pick<
  AgentSkillSpec,
  | 'allowedTools'
  | 'approvalOverrides'
  | 'instructions'
  | 'name'
  | 'requiredConnectors'
  | 'template'
>;

/** How long the instructions of a skill may be. */
export const MAX_SKILL_INSTRUCTIONS_CHARS = 16_384;
const MAX_TEMPLATE_CHARS = 8192;
const SLUG_RE = /^[a-z][a-z0-9-]{1,47}$/;

/** The digest that a scheduled task pins, so that edited instructions stop it. */
export const computeSkillInstructionDigestSha256 = (
  skill: SkillInstructions
): string =>
  digestOf(
    {
      allowedTools: uniqueSorted(skill.allowedTools),
      approvalOverrides: Object.fromEntries(
        Object.entries(skill.approvalOverrides ?? {}).filter(
          ([, decision]) => decision
        )
      ),
      instructions: skill.instructions,
      name: skill.name,
      requiredConnectors: uniqueSorted(skill.requiredConnectors),
      template: skill.template ?? '',
    },
    'skill payload for digest'
  );

/** Tells whether a skill changed after a task pinned its digest. */
export function detectSkillInstructionDrift(
  pinnedDigestSha256: string,
  skill: SkillInstructions
): Readonly<{
  actualDigestSha256: string;
  drifted: boolean;
  expectedDigestSha256: string;
}> {
  const actualDigestSha256 = computeSkillInstructionDigestSha256(skill);

  return {
    actualDigestSha256,
    drifted: actualDigestSha256 !== pinnedDigestSha256,
    expectedDigestSha256: pinnedDigestSha256,
  };
}

/** The part of a skill that the prompt editor offers after `/`. */
export const compileSkillToPromptSkill = ({
  description,
  group,
  keywords = [],
  label,
  name,
  template,
}: Pick<
  AgentSkillSpec,
  'description' | 'group' | 'keywords' | 'label' | 'name' | 'template'
>): Readonly<{
  description?: string;
  group?: string;
  keywords?: readonly string[];
  label: string;
  name: string;
  template?: string;
}> =>
  defined({
    description: description || undefined,
    group: group || undefined,
    keywords: keywords.length > 0 ? [...keywords] : undefined,
    label,
    name,
    template: template || undefined,
  });

const overrideRules = (overrides: unknown): readonly Rule[] => {
  const code = 'invalid-approval-overrides';
  if (overrides === undefined) return [];
  if (!isRecord(overrides)) {
    return [[true, code, 'approvalOverrides must be an object.']];
  }

  return Object.entries(overrides).flatMap(([key, decision]): Rule[] => [
    [!isValidAutomationIdentifier(key), code, `Invalid override key "${key}".`],
    [
      !['always-ask', 'auto', 'deny'].includes(decision as string),
      code,
      `Invalid override decision for "${key}".`,
    ],
  ]);
};

const trimmed = (value: unknown): string | undefined =>
  isText(value) ? value.trim() : undefined;

/** Reads a skill that came from outside, and seals it with its digest. */
export function validateSkillSpec(
  input: unknown
): Readonly<{ ok: true; skill: AgentSkillSpec }> | Refusal {
  const notFields = refuseFields(
    input,
    'invalid-skill',
    'Skill must be a plain object.'
  );
  if (notFields) return notFields;

  const raw = input as AgentSkillSpec;
  const refusal = findRefusal([
    [
      !isValidAutomationIdentifier(raw.id),
      'invalid-skill-id',
      'Skill id must be a canonical lowercase identifier.',
    ],
    [
      typeof raw.name !== 'string' ||
        !SLUG_RE.test(raw.name) ||
        isPrototypeKey(raw.name),
      'invalid-skill-name',
      'Skill name must match ^[a-z][a-z0-9-]{1,47}$.',
    ],
    [
      !isText(raw.label, 80),
      'invalid-skill-label',
      'Skill label must be 1..80 characters.',
    ],
    [
      !isText(raw.instructions, MAX_SKILL_INSTRUCTIONS_CHARS) ||
        LONE_SURROGATE_RE.test(raw.instructions),
      'invalid-skill-instructions',
      `Skill instructions must be 1..${MAX_SKILL_INSTRUCTIONS_CHARS} valid UTF-16 chars.`,
    ],
    [
      raw.template !== undefined &&
        (typeof raw.template !== 'string' ||
          raw.template.length > MAX_TEMPLATE_CHARS ||
          LONE_SURROGATE_RE.test(raw.template)),
      'invalid-skill-template',
      `Skill template must be <= ${MAX_TEMPLATE_CHARS} valid UTF-16 chars.`,
    ],
    [
      !isListOf(raw.allowedTools, isValidAutomationIdentifier),
      'invalid-allowed-tools',
      'allowedTools must be an array of canonical lowercase identifiers.',
    ],
    [
      !isListOf(raw.requiredConnectors, isValidAutomationIdentifier),
      'invalid-required-connectors',
      'requiredConnectors must be an array of canonical lowercase identifiers.',
    ],
    ...overrideRules(raw.approvalOverrides),
    [
      !['approved', 'archived', 'draft'].includes(raw.status),
      'invalid-skill-status',
      'Invalid skill status.',
    ],
    [
      !Number.isInteger(raw.revision) || raw.revision < 1,
      'invalid-skill-revision',
      'Skill revision must be an integer >= 1.',
    ],
    [!isText(raw.createdBy), 'invalid-created-by', 'createdBy is required.'],
    [
      !isListOf(raw.contributorIds, (id): id is string => isText(id)) ||
        raw.contributorIds.length === 0,
      'invalid-contributors',
      'contributorIds must be a non-empty array of strings.',
    ],
  ]);
  if (refusal) return refusal;

  const digest = computeSkillInstructionDigestSha256(raw);
  if (
    raw.instructionDigestSha256 !== undefined &&
    raw.instructionDigestSha256 !== digest
  ) {
    return refuse(
      'skill-digest-mismatch',
      'Submitted instructionDigestSha256 does not match canonical skill contents.'
    );
  }

  const keywords = isListOf(
    raw.keywords,
    (word): word is string => typeof word === 'string'
  )
    ? [...new Set(raw.keywords.map((word) => word.trim()).filter(Boolean))]
    : [];
  const overrides = raw.approvalOverrides ?? {};

  return {
    ok: true,
    skill: defined({
      allowedTools: uniqueSorted(raw.allowedTools),
      approvalOverrides:
        Object.keys(overrides).length > 0 ? { ...overrides } : undefined,
      approvedAtMs: isFiniteNumber(raw.approvedAtMs)
        ? raw.approvedAtMs
        : undefined,
      approvedBy: trimmed(raw.approvedBy),
      contributorIds: [...new Set(raw.contributorIds.map((id) => id.trim()))],
      createdBy: raw.createdBy.trim(),
      description: trimmed(raw.description),
      group: trimmed(raw.group),
      id: raw.id,
      instructionDigestSha256: digest,
      instructions: raw.instructions,
      keywords: keywords.length > 0 ? keywords : undefined,
      label: raw.label.trim(),
      name: raw.name,
      requiredConnectors: uniqueSorted(raw.requiredConnectors),
      revision: raw.revision,
      status: raw.status,
      template: raw.template,
    }),
  };
}
