import { isPlainRecord } from '../internal/engine-kit';
import {
  DROPDOWN_CHIP_TYPE,
  asciiLower,
  type SanitizedBuildingBlockNodesResult,
  MAX_BUILDING_BLOCK_DEPTH,
  MAX_BUILDING_BLOCK_NODES,
  FORBIDDEN_OBJECT_KEYS,
  canonicalFormatBlocksJson,
  deepCloneJson,
  MAX_BUILDING_BLOCK_BYTES,
  type EvaluateBuildingBlockMutationInput,
  type BuildingBlockMutationDecision,
  type BuildingBlockDefinition,
} from './contracts';
import {
  parseDropdownChipNodeData,
  collectAllStrings,
  hasDefaultSecretPattern,
} from './dropdown';

const ALLOWED_TEXT_MARKS = new Set<string>([
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
]);

/** What any block of text can have: its place in a list, its indent and its spacing. */
const TEXT_BLOCK_PROPS = [
  'checked',
  'firstLineIndent',
  'fontFamily',
  'indent',
  'indentEnd',
  'indentStart',
  'lineHeight',
  'listId',
  'listLevels',
  'listRestart',
  'listStart',
  'listStyle',
  'listType',
  'spaceAfter',
  'spaceBefore',
  'tabStops',
  'textAlign',
];

/**
 * The blocks that a building block can hold, each with the properties it keeps. The `actions` of a callout are left
 * out, because a shared template must not bring buttons that run something.
 */
const ALLOWED_PROPS_BY_TYPE: Readonly<Record<string, readonly string[]>> = {
  blockquote: TEXT_BLOCK_PROPS,
  callout: [...TEXT_BLOCK_PROPS, 'backgroundColor', 'icon', 'tone', 'variant'],
  codeBlock: [...TEXT_BLOCK_PROPS, 'lang', 'language'],
  [DROPDOWN_CHIP_TYPE]: ['label', 'options', 'presetId', 'selectedValue'],
  heading: [...TEXT_BLOCK_PROPS, 'level'],
  horizontalRule: [],
  link: ['target', 'title', 'url'],
  paragraph: TEXT_BLOCK_PROPS,
  table: [
    'borderStyle',
    'columnWidths',
    'density',
    'layout',
    'marginLeft',
    'stickyColumn',
    'stickyHeader',
    'striped',
  ],
  tableCell: [
    'backgroundColor',
    'borders',
    'colSpan',
    'header',
    'rowSpan',
    'verticalAlign',
  ],
  tableRow: ['height'],
};

/** Properties that hold an object or a list, such as the borders of a cell. */
const STRUCTURED_PROPS = new Set(['borders', 'listLevels', 'tabStops']);

const MAX_STRING_LENGTH = 120;

const isScalar = (value: unknown): value is boolean | number | string =>
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

/** Whether a value is plain data of a few short entries. */
function isSmallData(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.length <= MAX_STRING_LENGTH;
  if (isScalar(value)) return true;
  if (depth > 2 || !(Array.isArray(value) || isPlainRecord(value))) {
    return false;
  }
  const entries = Object.entries(value);
  return (
    entries.length <= 32 &&
    entries.every(
      ([key, item]) =>
        !FORBIDDEN_OBJECT_KEYS.has(key) && isSmallData(item, depth + 1)
    )
  );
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
    if (!Object.hasOwn(ALLOWED_PROPS_BY_TYPE, type)) {
      rejectedTypes.add(type || 'unknown');
      failureCode = 'disallowed-node';
      return null;
    }

    const allowedProps = ALLOWED_PROPS_BY_TYPE[type];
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
      if (FORBIDDEN_OBJECT_KEYS.has(key) || !allowedProps.includes(key)) {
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
        if ([1, 2, 3, 4, 5, 6].includes(val as number)) {
          out.level = val;
        } else {
          changed = true;
        }
        continue;
      }
      if (key === 'columnWidths') {
        if (
          Array.isArray(val) &&
          val.length <= 12 &&
          val.every(
            (n) =>
              n === null ||
              (typeof n === 'number' &&
                Number.isFinite(n) &&
                n >= 40 &&
                n <= 1200)
          )
        ) {
          out.columnWidths = [...val];
        } else {
          changed = true;
        }
        continue;
      }
      if (STRUCTURED_PROPS.has(key)) {
        if (typeof val === 'object' && isSmallData(val)) {
          out[key] = deepCloneJson(val);
        } else {
          changed = true;
        }
      } else if (isScalar(val)) {
        if (typeof val === 'string' && val.length > MAX_STRING_LENGTH) {
          changed = true;
          out[key] = val.slice(0, MAX_STRING_LENGTH);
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

/** Built-in approved reusable Building Blocks shipped for demos and default templates. */
export const BUILTIN_BUILDING_BLOCKS: readonly BuildingBlockDefinition[] = [
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-meeting-notes',
    category: 'Collaboration',
    contentDigestSha256: 'builtin-bb-meeting-notes-v1',
    contributorIds: ['builtin'],
    description:
      'Structured meeting notes with status pill, agenda, and action items.',
    locked: true,
    nodes: [
      { children: [{ text: 'Meeting Notes' }], level: 2, type: 'heading' },
      {
        children: [
          { bold: true, text: 'Status: ' },
          {
            children: [{ text: '' }],
            presetId: 'project-status',
            selectedValue: 'in-progress',
            type: DROPDOWN_CHIP_TYPE,
          },
          { text: '   Owner: Unassigned' },
        ],
        type: 'paragraph',
      },
      {
        children: [
          { text: 'Agenda: align on scope, open risks, and next milestone.' },
        ],
        tone: 'info',
        type: 'callout',
      },
      { children: [{ text: 'Action Items' }], level: 3, type: 'heading' },
      {
        children: [
          { text: 'Confirm launch readiness checklist and owner handoff.' },
        ],
        type: 'paragraph',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'meeting-notes',
    status: 'approved',
    tenantId: 'default',
    title: 'Meeting notes',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-decision-log',
    category: 'Governance',
    contentDigestSha256: 'builtin-bb-decision-log-v1',
    contributorIds: ['builtin'],
    description:
      'Org-approved decision record with approval stage chip and tradeoffs.',
    locked: true,
    nodes: [
      { children: [{ text: 'Decision Log' }], level: 2, type: 'heading' },
      {
        children: [
          { bold: true, text: 'Stage: ' },
          {
            children: [{ text: '' }],
            presetId: 'approval-stage',
            selectedValue: 'pending',
            type: DROPDOWN_CHIP_TYPE,
          },
          { text: '   Priority: ' },
          {
            children: [{ text: '' }],
            presetId: 'priority',
            selectedValue: 'p1',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'paragraph',
      },
      {
        children: [
          {
            text: 'Decision: capture the chosen option, rejected alternative, and reversal trigger.',
          },
        ],
        tone: 'warning',
        type: 'callout',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'decision-log',
    status: 'approved',
    tenantId: 'default',
    title: 'Decision log',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-email-draft',
    category: 'Communication',
    contentDigestSha256: 'builtin-bb-email-draft-v1',
    contributorIds: ['builtin'],
    description: 'Reusable stakeholder update email draft block.',
    locked: false,
    nodes: [
      { children: [{ text: 'Email Draft' }], level: 2, type: 'heading' },
      {
        children: [
          { bold: true, text: 'Review: ' },
          {
            children: [{ text: '' }],
            presetId: 'review-status',
            selectedValue: 'draft',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'paragraph',
      },
      {
        children: [
          { bold: true, text: 'Subject: ' },
          { text: 'Weekly milestone summary' },
        ],
        type: 'paragraph',
      },
      {
        children: [
          { text: 'Key updates, blockers, and decisions needed this week.' },
        ],
        type: 'paragraph',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'email-draft',
    status: 'approved',
    tenantId: 'default',
    title: 'Email draft',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-product-brief',
    category: 'Product',
    contentDigestSha256: 'builtin-bb-product-brief-v1',
    contributorIds: ['builtin'],
    description:
      'Concise product brief with problem statement, launch status, and risks.',
    locked: true,
    nodes: [
      { children: [{ text: 'Product Brief' }], level: 2, type: 'heading' },
      {
        children: [
          { bold: true, text: 'Launch: ' },
          {
            children: [{ text: '' }],
            presetId: 'project-status',
            selectedValue: 'not-started',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'paragraph',
      },
      { children: [{ text: 'Problem Statement' }], level: 3, type: 'heading' },
      {
        children: [
          {
            text: 'Summarize user job, measurable success metric, and non-goals.',
          },
        ],
        type: 'paragraph',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'product-brief',
    status: 'approved',
    tenantId: 'default',
    title: 'Product brief',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
];
