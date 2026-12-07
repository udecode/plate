import {
  type ApplyStyleBlueprintInput,
  asciiLower,
  type BuildingBlockMutationDecision,
  canonicalizeForScan,
  CLOUDSAFE_DENIED_SYNC_VALUES,
  CLOUDSAFE_DENIED_VISIBILITIES,
  CLOUDSAFE_DENY_BOOL_KEYS,
  CLOUDSAFE_REQUIRE_TRUE_KEYS,
  DROPDOWN_CHIP_TYPE,
  type DropdownPreset,
  type EvaluateBuildingBlockMutationInput,
  type FormatTransferCloudSafeDecision,
  type InspectFormatTransferCloudSafeInput,
  isPlainRecord,
  type StyleBlueprintApplyOp,
  type StyleBlueprintApplyPlan,
} from './format-blocks-01';
import {
  classifyHeadingLevel,
  containsDropdownChip,
  extractNodePlainText,
  hasDefaultSecretPattern,
  resolveCalloutTone,
  sanitizeBuildingBlockNodes,
} from './format-blocks-02';
import {
  deepCloneJson,
  parseSimpleFrontmatterLines,
  parseStyleBlueprint,
} from './format-blocks-03';

function inspectMetaRecordCloudSafe(
  meta: Readonly<Record<string, unknown>>,
  customDeniedKeys: ReadonlySet<string>
): FormatTransferCloudSafeDecision {
  for (const [rawKey, rawVal] of Object.entries(meta)) {
    const key = asciiLower(rawKey.trim());
    if (key === 'markdown.frontmatter') {
      if (typeof rawVal === 'string') {
        const fm = inspectFormatTransferCloudSafe({ frontmatter: rawVal });
        if (!fm.allowed) return fm;
      } else if (isPlainRecord(rawVal)) {
        if (typeof rawVal.value === 'string') {
          const fm = inspectFormatTransferCloudSafe({
            frontmatter: rawVal.value,
          });
          if (!fm.allowed) return fm;
        } else if (isPlainRecord(rawVal.value)) {
          const nested = inspectMetaRecordCloudSafe(
            rawVal.value,
            customDeniedKeys
          );
          if (!nested.allowed) return nested;
        }
      }
      continue;
    }

    if (customDeniedKeys.has(key) && rawVal !== false && rawVal !== 'false') {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by custom CloudSafe key "${key}".`,
      };
    }
    const strVal =
      typeof rawVal === 'string'
        ? asciiLower(rawVal.trim())
        : typeof rawVal === 'number' || typeof rawVal === 'boolean'
          ? String(rawVal)
          : '';
    if (
      CLOUDSAFE_DENY_BOOL_KEYS.has(key) &&
      (rawVal === true || strVal === 'true' || strVal === 'yes' || rawVal === 1)
    ) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by CloudSafe flag "${key}".`,
      };
    }
    if (
      CLOUDSAFE_REQUIRE_TRUE_KEYS.has(key) &&
      (rawVal === false ||
        strVal === 'false' ||
        strVal === 'no' ||
        rawVal === 0)
    ) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by CloudSafe flag "${key}=false".`,
      };
    }
    if (key === 'visibility' && CLOUDSAFE_DENIED_VISIBILITIES.has(strVal)) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by visibility="${strVal}".`,
      };
    }
    if (key === 'sync' && CLOUDSAFE_DENIED_SYNC_VALUES.has(strVal)) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by sync="${strVal}".`,
      };
    }
  }
  return { allowed: true, code: 'allowed' };
}

/**
 * Pure engine CloudSafe check covering YAML/TOML frontmatter, `docMeta`,
 * structured `docMeta['markdown.frontmatter']`, and section metadata. Business
 * `policy.formatTransfer` intersects this with `platejs/workspace`
 * `inspectFrontmatterCloudSafe` and `inspectDocumentMetaCloudSafe`.
 */
export function inspectFormatTransferCloudSafe(
  input: InspectFormatTransferCloudSafeInput
): FormatTransferCloudSafeDecision {
  const customDeniedKeys = new Set(
    (input.customDeniedFrontmatterKeys ?? []).map((k) => asciiLower(k.trim()))
  );

  if (
    typeof input.frontmatter === 'string' &&
    input.frontmatter.trim().length > 0
  ) {
    const parsed = parseSimpleFrontmatterLines(input.frontmatter);
    if (parsed.malformed) {
      return {
        allowed: false,
        code: 'malformed-frontmatter',
        reason: 'Malformed or colliding frontmatter failed closed.',
      };
    }
    const fmCheck = inspectMetaRecordCloudSafe(parsed.map, customDeniedKeys);
    if (!fmCheck.allowed) return fmCheck;
  }

  if (input.docMeta) {
    const metaCheck = inspectMetaRecordCloudSafe(
      input.docMeta,
      customDeniedKeys
    );
    if (!metaCheck.allowed) return metaCheck;
  }

  for (const secMeta of input.sectionMetas ?? []) {
    if (!secMeta) continue;
    const secCheck = inspectMetaRecordCloudSafe(secMeta, customDeniedKeys);
    if (!secCheck.allowed) return secCheck;
  }

  return { allowed: true, code: 'allowed' };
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
        key === 'align' ||
        key === 'fontFamily' ||
        key === 'lineHeight' ||
        (skipBuiltinPresetFields &&
          (key === 'presetId' || key === 'selectedValue'))
      ) {
        continue;
      }
      collectAllStrings(val, out);
    }
  }
}

/** Authorizes Building Block lifecycle mutations with separation-of-duties approval, CAS, and lock enforcement. */
export function evaluateBuildingBlockMutation(
  input: EvaluateBuildingBlockMutationInput
): BuildingBlockMutationDecision {
  if (input.actorIsAgent) {
    return {
      allowed: false,
      code: 'agent-forbidden',
      reason:
        'Agents cannot create, modify, approve, or lock org Building Blocks.',
    };
  }

  const isOrg = input.scope === 'org';
  if (isOrg && (!input.tenantId || input.tenantId.trim().length === 0)) {
    return {
      allowed: false,
      code: 'missing-tenant',
      reason: 'Org-scoped Building Blocks require a non-empty tenantId.',
    };
  }

  const isAdmin = input.actorRole === 'admin' || input.actorRole === 'owner';
  const canEdit =
    isAdmin || input.actorRole === 'editor' || input.actorRole === 'member';

  if (input.action === 'create') {
    if (!canEdit) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Role cannot create Building Blocks.',
      };
    }
    if (isOrg && input.sourceCloudSafeBlocked) {
      return {
        allowed: false,
        code: 'cloudsafe-source-blocked',
        reason:
          'Source document is CloudSafe-restricted and cannot be published as an org Building Block.',
      };
    }
    if (!input.candidateNodes) {
      return {
        allowed: false,
        code: 'invalid-nodes',
        reason: 'Building Block creation requires nodes.',
      };
    }
    const sanitized = sanitizeBuildingBlockNodes(input.candidateNodes);
    if (!sanitized.ok) {
      return {
        allowed: false,
        code: 'invalid-nodes',
        reason: `Building Block nodes failed allowlist validation (${sanitized.code ?? 'invalid'}).`,
      };
    }
    if (input.requireStrictSanitizedInput && sanitized.changed) {
      return {
        allowed: false,
        code: 'unsanitized-nodes',
        reason:
          'Submitted Building Block nodes contained disallowed properties or structure.',
      };
    }
    if (isOrg) {
      const strings: string[] = [];
      collectAllStrings(sanitized.nodes, strings);
      if (hasDefaultSecretPattern(strings.join('\n'))) {
        return {
          allowed: false,
          code: 'secret-taint-blocked',
          reason: 'Org Building Block nodes contain secret or PII patterns.',
        };
      }
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: isOrg ? 'draft' : 'approved',
      reason: isOrg
        ? 'Org Building Block created as draft awaiting non-contributor approval.'
        : 'Personal Building Block created.',
    };
  }

  const { existing } = input;
  if (!existing) {
    return {
      allowed: false,
      code: 'not-found',
      reason: 'Building Block not found.',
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
      reason: 'Building Block content digest changed since review.',
    };
  }

  if (input.action === 'approve') {
    if (!isAdmin) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Only admin or owner roles can approve org Building Blocks.',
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
        reason:
          'Building Block author or contributor cannot self-approve org publication.',
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: 'approved',
      reason: 'Org Building Block approved.',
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
        reason: `Only admin or owner roles can ${input.action} org Building Blocks.`,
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
      reason: `Building Block ${input.action} authorized.`,
    };
  }

  // update
  if (!canEdit) {
    return {
      allowed: false,
      code: 'role-forbidden',
      reason: 'Role cannot update Building Blocks.',
    };
  }
  if (existing.locked) {
    return {
      allowed: false,
      code: 'block-locked',
      reason:
        'Locked org Building Blocks cannot be mutated directly; unlock or open a new draft.',
    };
  }
  if (input.candidateNodes) {
    const sanitized = sanitizeBuildingBlockNodes(input.candidateNodes);
    if (!sanitized.ok) {
      return {
        allowed: false,
        code: 'invalid-nodes',
        reason: `Building Block nodes failed allowlist validation (${sanitized.code ?? 'invalid'}).`,
      };
    }
    if (input.requireStrictSanitizedInput && sanitized.changed) {
      return {
        allowed: false,
        code: 'unsanitized-nodes',
        reason:
          'Submitted Building Block nodes contained disallowed properties or structure.',
      };
    }
    if (isOrg) {
      const strings: string[] = [];
      collectAllStrings(sanitized.nodes, strings);
      if (hasDefaultSecretPattern(strings.join('\n'))) {
        return {
          allowed: false,
          code: 'secret-taint-blocked',
          reason: 'Org Building Block nodes contain secret or PII patterns.',
        };
      }
    }
  }

  return {
    allowed: true,
    code: 'allowed',
    nextStatus: isOrg ? 'draft' : existing.status,
    reason: isOrg
      ? 'Org Building Block updated as draft requiring fresh non-contributor approval.'
      : 'Personal Building Block updated.',
  };
}

/**
 * Deterministic lossless `match-format` application. Preserves 100% of target
 * document text, table cells, and locked blocks while harmonizing heading
 * levels, typography tokens, callout tones, and optional neutral status-row
 * scaffolding.
 */
export function applyStyleBlueprint(
  input: ApplyStyleBlueprintInput
): StyleBlueprintApplyPlan {
  const cleanBlueprint = parseStyleBlueprint(input.blueprint);
  if (!cleanBlueprint) {
    return {
      operations: [],
      proposedNodes: deepCloneJson(input.targetNodes),
      summary: 'Rejected invalid style blueprint.',
      targetTokensPreserved: true,
    };
  }

  const operations: StyleBlueprintApplyOp[] = [];
  const proposedNodes: Array<Record<string, unknown>> = [
    ...deepCloneJson(input.targetNodes),
  ];
  const headingSlots = cleanBlueprint.outlineSlots.filter(
    (slot): slot is Readonly<{ kind: 'heading'; level: 1 | 2 | 3 | 4 }> =>
      slot.kind === 'heading'
  );
  let headingCursor = 0;

  for (let i = 0; i < proposedNodes.length; i++) {
    const node = proposedNodes[i];
    if (!isPlainRecord(node) || node.locked === true) continue;

    const currentHeading = classifyHeadingLevel(node);
    if (currentHeading !== null) {
      const targetLevel =
        headingSlots[
          Math.min(headingCursor, Math.max(0, headingSlots.length - 1))
        ]?.level ?? currentHeading;
      headingCursor += 1;
      if (targetLevel !== currentHeading) {
        if (node.type === 'heading') {
          node.level = targetLevel;
        } else {
          node.type = `h${targetLevel}`;
        }
        operations.push({
          kind: 'normalize-heading',
          level: targetLevel,
          nodeIndex: i,
        });
      }
      const styleProps: Record<string, unknown> = {
        align: cleanBlueprint.typography.alignment,
        fontFamily: cleanBlueprint.typography.fontFamily,
        lineHeight: cleanBlueprint.typography.lineHeight,
      };
      Object.assign(node, styleProps);
      operations.push({
        kind: 'set-block-style',
        nodeIndex: i,
        props: styleProps,
      });
      continue;
    }

    if (node.type === 'callout') {
      if (resolveCalloutTone(node) !== cleanBlueprint.typography.calloutTone) {
        node.tone = cleanBlueprint.typography.calloutTone;
        operations.push({
          kind: 'harmonize-callout',
          nodeIndex: i,
          tone: cleanBlueprint.typography.calloutTone,
        });
      }
      continue;
    }

    if (node.type === 'p' || node.type === 'paragraph') {
      const styleProps: Record<string, unknown> = {
        align: cleanBlueprint.typography.alignment,
        fontFamily: cleanBlueprint.typography.fontFamily,
        lineHeight: cleanBlueprint.typography.lineHeight,
      };
      Object.assign(node, styleProps);
      operations.push({
        kind: 'set-block-style',
        nodeIndex: i,
        props: styleProps,
      });
    }
  }

  const targetHasDropdown = proposedNodes.some((n) => containsDropdownChip(n));
  if (
    input.includeNeutralStatusRow &&
    cleanBlueprint.metrics.usesDropdownChips &&
    !targetHasDropdown
  ) {
    const presetId = input.statusPresetId ?? 'project-status';
    const preset = BUILTIN_DROPDOWN_PRESETS.find(
      (p) => p.presetId === presetId
    );
    const defaultValue = preset?.defaultValue ?? 'in-progress';
    const firstNode = proposedNodes[0];
    const insertAt =
      firstNode && classifyHeadingLevel(firstNode) !== null ? 1 : 0;
    proposedNodes.splice(insertAt, 0, {
      children: [
        { text: '' },
        {
          children: [{ text: '' }],
          presetId,
          selectedValue: defaultValue,
          type: DROPDOWN_CHIP_TYPE,
        },
        { text: '' },
      ],
      type: 'p',
    });
    operations.push({ kind: 'insert-neutral-dropdown-row', presetId });
  }

  const beforeText = input.targetNodes
    .map((n) => extractNodePlainText(n))
    .join('\n');
  const afterText = proposedNodes
    .map((n) => extractNodePlainText(n))
    .join('\n');
  const targetTokensPreserved =
    canonicalizeForScan(beforeText) === canonicalizeForScan(afterText);

  return {
    operations,
    proposedNodes,
    summary: `Applied ${cleanBlueprint.typography.fontFamily}/${cleanBlueprint.typography.headingScale} format blueprint (${operations.length} lossless updates).`,
    targetTokensPreserved,
  };
}
