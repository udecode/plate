import {
  AUTHORED_AS_KEYS,
  AUTHORED_BASE_KEYS,
  AUTHORED_FORMAT_KEYS,
  AUTHORED_IN_KEYS,
  AUTHORED_INSERT_KEYS,
  AUTHORED_KEYED_KEYS,
  AUTHORED_SPLIT_KEYS,
  GITHUB_NUMBER_RE,
  hasControlChar,
  hasOnlyAllowedKeys,
  hasValidMarkBase,
  HUBSPOT_PORTAL_RE,
  HUBSPOT_RECORD_RE,
  HUBSPOT_REGIONAL_HOST_RE,
  isAuthoredId,
  isPlainRecord,
  isSafeGitHubSegment,
  isValidSmartChipAppearance,
  isValidSmartChipNodeId,
  LINEAR_ISSUE_KEY_RE,
  LINEAR_WORKSPACE_RE,
  MAX_AUTHORED_MEMBERS,
  MAX_AUTHORED_OVER_LINKS,
  MAX_AUTHORED_OVER_STEPS,
  MAX_LABEL_COUNT,
  MAX_LABEL_LENGTH,
  MAX_URL_LENGTH,
  normalizeSalesforceHost,
  type ParsedSmartChipUrl,
  parseHubSpotObjectType,
  parseSalesforceObjectType,
  SALESFORCE_RECORD_ID_RE,
  sanitizeHttpsAvatarUrl,
  sanitizeString,
  SMART_CHIP_ALLOWED_NODE_KEYS,
  SMART_CHIP_ALLOWED_VOID_LEAF_MARKS,
  SMART_CHIP_CI_STATES,
  SMART_CHIP_STATUS_TONES,
  type SmartChipAssignee,
  type SmartChipCiBadge,
  type SmartChipEntityKind,
  type SmartChipFieldName,
  type SmartChipResolvedData,
  type SmartChipStatusBadge,
} from './smart-chip-01';

/**
 * Parses and canonicalizes a supported GitHub PR/issue, Linear issue, or
 * HubSpot deal/company/ticket HTTPS URL. Strips query parameters and fragments
 * so callers never persist untrusted query or fragment text in document JSON.
 */
export function parseSmartChipUrl(rawUrl: string): ParsedSmartChipUrl | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_URL_LENGTH ||
    hasControlChar(trimmed) ||
    trimmed.includes('\\')
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);

  if (host === 'github.com') {
    if (segments.length < 4 || segments.length > 5) return null;
    const [owner = '', repo = '', kindSegment = '', num = '', extra] = segments;
    if (!isSafeGitHubSegment(owner) || !isSafeGitHubSegment(repo)) return null;
    if (kindSegment !== 'pull' && kindSegment !== 'issues') return null;
    if (!GITHUB_NUMBER_RE.test(num)) return null;
    if (
      extra !== undefined &&
      extra !== 'files' &&
      extra !== 'commits' &&
      extra !== 'checks'
    ) {
      return null;
    }

    const kind: SmartChipEntityKind =
      kindSegment === 'pull' ? 'github-pr' : 'github-issue';
    const resourceKind = kind === 'github-pr' ? 'pr' : 'issue';
    return {
      canonicalUrl: `https://github.com/${owner}/${repo}/${kindSegment}/${num}`,
      fallbackLabel: `${owner}/${repo}#${num}`,
      kind,
      provider: 'github',
      resourceId: `github:${owner.toLowerCase()}/${repo.toLowerCase()}:${resourceKind}:${num}`,
      workspace: owner.toLowerCase(),
    };
  }

  if (host === 'linear.app') {
    if (segments.length < 3 || segments.length > 4) return null;
    const [workspace = '', kindSegment = '', issueKey = ''] = segments;
    if (kindSegment !== 'issue') return null;
    if (!LINEAR_WORKSPACE_RE.test(workspace)) return null;
    if (!LINEAR_ISSUE_KEY_RE.test(issueKey)) return null;

    const normalizedWorkspace = workspace.toLowerCase();
    const normalizedKey = issueKey.toUpperCase();
    return {
      canonicalUrl: `https://linear.app/${normalizedWorkspace}/issue/${normalizedKey}`,
      fallbackLabel: normalizedKey,
      kind: 'linear-issue',
      provider: 'linear',
      resourceId: `linear:${normalizedWorkspace}:${normalizedKey}`,
      workspace: normalizedWorkspace,
    };
  }

  if (host === 'app.hubspot.com' || HUBSPOT_REGIONAL_HOST_RE.test(host)) {
    if (segments[0] !== 'contacts') return null;
    const portalId = segments[1] ?? '';
    if (!HUBSPOT_PORTAL_RE.test(portalId)) return null;

    let rawObjectType = '';
    let recordId = '';

    if (segments.length === 5 && segments[2] === 'record') {
      rawObjectType = segments[3] ?? '';
      recordId = segments[4] ?? '';
    } else if (segments.length === 4) {
      rawObjectType = segments[2] ?? '';
      recordId = segments[3] ?? '';
    } else {
      return null;
    }

    if (!HUBSPOT_RECORD_RE.test(recordId)) return null;
    const mapped = parseHubSpotObjectType(rawObjectType);
    if (!mapped) return null;

    return {
      canonicalUrl: `https://${host}/contacts/${portalId}/record/${mapped.objectTypeId}/${recordId}`,
      fallbackLabel: `HubSpot ${mapped.labelNoun} #${recordId}`,
      kind: mapped.kind,
      provider: 'hubspot',
      resourceId: `hubspot:${portalId}:${mapped.resourceSegment}:${recordId}`,
      workspace: portalId,
    };
  }

  const sfHost = normalizeSalesforceHost(host);
  if (sfHost) {
    if (
      (segments.length === 4 || segments.length === 5) &&
      segments[0] === 'lightning' &&
      segments[1] === 'r' &&
      (segments.length === 4 || segments[4] === 'view')
    ) {
      const mapped = parseSalesforceObjectType(segments[2] ?? '');
      const recordId = segments[3] ?? '';
      if (!mapped || !SALESFORCE_RECORD_ID_RE.test(recordId)) {
        return null;
      }

      return {
        canonicalUrl: `https://${sfHost}/lightning/r/${mapped.canonicalObject}/${recordId}/view`,
        fallbackLabel: `Salesforce ${mapped.labelNoun} #${recordId}`,
        kind: mapped.kind,
        provider: 'salesforce',
        resourceId: `salesforce:${sfHost}:${mapped.resourceSegment}:${recordId}`,
        workspace: sfHost,
      };
    }
    return null;
  }

  return null;
}

/**
 * Returns true only when `rawUrl` is already in exact canonical smart-chip form
 * (lowercase host, no query string, no fragment, no leading/trailing spaces).
 */
export function isCanonicalSmartChipUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const parsed = parseSmartChipUrl(rawUrl);
  return parsed !== null && parsed.canonicalUrl === rawUrl;
}

function isValidSmartChipFormatKeyValue(key: string, value: unknown): boolean {
  if (SMART_CHIP_ALLOWED_VOID_LEAF_MARKS.has(key)) {
    return typeof value === 'boolean';
  }
  if (key === 'appearance') {
    return isValidSmartChipAppearance(value);
  }
  if (key === 'id') {
    return isValidSmartChipNodeId(value);
  }
  if (key === 'url') {
    return typeof value === 'string' && isCanonicalSmartChipUrl(value);
  }
  return false;
}

function isValidSmartChipFormatWrite(key: string, value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (value.kind === 'remove') {
    return keys.length === 1;
  }
  if (value.kind === 'set') {
    return (
      keys.length === 2 &&
      'value' in value &&
      isValidSmartChipFormatKeyValue(key, value.value)
    );
  }
  return false;
}

function isValidSmartChipFormatRecord(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > 12) return false;
  for (const [k, v] of entries) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      return false;
    }
    if (!isValidSmartChipFormatKeyValue(k, v)) {
      return false;
    }
  }
  return true;
}

function isValidSmartChipAuthoredMember(member: unknown): boolean {
  if (!isPlainRecord(member) || typeof member.kind !== 'string') {
    return false;
  }

  switch (member.kind) {
    case 'in': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_IN_KEYS) && isAuthoredId(member.ctx)
      );
    }
    case 'as': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_AS_KEYS) &&
        isValidSmartChipFormatRecord(member.values)
      );
    }
    case 'insert': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_INSERT_KEYS) &&
        hasValidMarkBase(member) &&
        (member.follows === undefined || isAuthoredId(member.follows))
      );
    }
    case 'delete':
    case 'held':
    case 'unwrap':
    case 'wrap': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_BASE_KEYS) &&
        hasValidMarkBase(member)
      );
    }
    case 'end': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_KEYED_KEYS) &&
        hasValidMarkBase(member) &&
        isAuthoredId(member.key)
      );
    }
    case 'join':
    case 'joined': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_KEYED_KEYS) &&
        hasValidMarkBase(member) &&
        (member.key === undefined || isAuthoredId(member.key))
      );
    }
    case 'split': {
      if (
        !hasOnlyAllowedKeys(member, AUTHORED_SPLIT_KEYS) ||
        !hasValidMarkBase(member) ||
        !isAuthoredId(member.cut) ||
        (member.side !== 'start' && member.side !== 'end')
      ) {
        return false;
      }
      if (
        member.kept !== undefined &&
        !isValidSmartChipFormatRecord(member.kept)
      ) {
        return false;
      }
      return true;
    }
    case 'format': {
      if (
        !hasOnlyAllowedKeys(member, AUTHORED_FORMAT_KEYS) ||
        !hasValidMarkBase(member) ||
        !isAuthoredId(member.id) ||
        typeof member.key !== 'string' ||
        (!SMART_CHIP_ALLOWED_VOID_LEAF_MARKS.has(member.key) &&
          member.key !== 'appearance' &&
          member.key !== 'id' &&
          member.key !== 'url')
      ) {
        return false;
      }
      const { key } = member;
      if (!isValidSmartChipFormatWrite(key, member.write)) {
        return false;
      }
      if (
        member.base !== undefined &&
        !isValidSmartChipFormatWrite(key, member.base)
      ) {
        return false;
      }
      if (
        member.before !== undefined &&
        member.before !== null &&
        !isValidSmartChipFormatKeyValue(key, member.before)
      ) {
        return false;
      }
      if (member.split !== undefined && !isAuthoredId(member.split)) {
        return false;
      }
      if (member.over !== undefined) {
        if (
          !Array.isArray(member.over) ||
          member.over.length > MAX_AUTHORED_OVER_STEPS
        ) {
          return false;
        }
        for (const step of member.over) {
          if (!Array.isArray(step) || step.length > MAX_AUTHORED_OVER_LINKS) {
            return false;
          }
          for (const link of step) {
            if (
              !isPlainRecord(link) ||
              Object.keys(link).length !== 2 ||
              !isAuthoredId(link.id) ||
              !isValidSmartChipFormatWrite(key, link.write)
            ) {
              return false;
            }
          }
        }
      }
      return true;
    }
    default: {
      return false;
    }
  }
}

/** Validates persisted `authored` array payloads on a `smartChip` node against shape and size caps. */
export function isValidSmartChipAuthoredValue(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_AUTHORED_MEMBERS) {
    return false;
  }
  return value.every((member) => isValidSmartChipAuthoredMember(member));
}

/**
 * Allowlist-only viewer field projector. Returns ONLY validated fields listed
 * in `allowedFields` and never emits a data-dependent `redactedFields` oracle.
 */
export function projectSmartChipFields(
  data: SmartChipResolvedData,
  allowedFields: readonly SmartChipFieldName[]
): SmartChipResolvedData {
  if (!data || typeof data !== 'object' || !Array.isArray(allowedFields)) {
    return {};
  }

  const allowed = new Set<SmartChipFieldName>(allowedFields);
  const projected: {
    amount?: string;
    assignee?: SmartChipAssignee;
    ci?: SmartChipCiBadge;
    labels?: readonly string[];
    owner?: string;
    priority?: string;
    stage?: string;
    status?: SmartChipStatusBadge;
    title?: string;
    updatedAt?: string;
  } = {};

  if (allowed.has('title')) {
    const title = sanitizeString(data.title);
    if (title) projected.title = title;
  }

  if (allowed.has('status') && data.status && typeof data.status === 'object') {
    const label = sanitizeString(data.status.label, 64);
    const { tone } = data.status;
    if (
      label &&
      typeof tone === 'string' &&
      SMART_CHIP_STATUS_TONES.has(tone)
    ) {
      projected.status = { label, tone };
    }
  }

  if (
    allowed.has('assignee') &&
    data.assignee &&
    typeof data.assignee === 'object'
  ) {
    const name = sanitizeString(data.assignee.name, 96);
    if (name) {
      const avatarUrl = sanitizeHttpsAvatarUrl(data.assignee.avatarUrl);
      projected.assignee = avatarUrl ? { avatarUrl, name } : { name };
    }
  }

  if (allowed.has('ci') && data.ci && typeof data.ci === 'object') {
    const { state } = data.ci;
    if (typeof state === 'string' && SMART_CHIP_CI_STATES.has(state)) {
      const label = sanitizeString(data.ci.label, 64);
      projected.ci = label ? { label, state } : { state };
    }
  }

  if (allowed.has('priority')) {
    const priority = sanitizeString(data.priority, 48);
    if (priority) projected.priority = priority;
  }

  if (allowed.has('updatedAt')) {
    const updatedAt = sanitizeString(data.updatedAt, 64);
    if (updatedAt) projected.updatedAt = updatedAt;
  }

  if (allowed.has('amount')) {
    const amount = sanitizeString(data.amount, 64);
    if (amount) projected.amount = amount;
  }

  if (allowed.has('stage')) {
    const stage = sanitizeString(data.stage, 64);
    if (stage) projected.stage = stage;
  }

  if (allowed.has('owner')) {
    const owner = sanitizeString(data.owner, 96);
    if (owner) projected.owner = owner;
  }

  if (allowed.has('labels') && Array.isArray(data.labels)) {
    const cleanLabels: string[] = [];
    for (const raw of data.labels) {
      if (cleanLabels.length >= MAX_LABEL_COUNT) break;
      const clean = sanitizeString(raw, MAX_LABEL_LENGTH);
      if (clean && !cleanLabels.includes(clean)) {
        cleanLabels.push(clean);
      }
    }
    if (cleanLabels.length > 0) {
      projected.labels = cleanLabels;
    }
  }

  return projected;
}

/**
 * Collapses `forbidden` and `not_found` into one identical opaque wire shell so
 * unauthorized viewers cannot probe whether a private resource exists.
 */
export function collapseInaccessibleResolution(
  _reason: 'forbidden' | 'not_found'
): Readonly<{ status: 'unavailable' }> {
  return { status: 'unavailable' };
}

/**
 * Validates that a `smartChip` AST node carries strictly canonical identity
 * (`{ type, url, children: [{ text: '' }], id?, authored? }`) and zero
 * smuggled external metadata on the element or its void leaf.
 */
export function findSmartChipViolations(
  node: Readonly<Record<string, unknown>>
): readonly string[] {
  const violations: string[] = [];

  if (node.type !== 'smartChip') {
    violations.push('invalid-node-type');
  }

  for (const key of Object.keys(node)) {
    if (!SMART_CHIP_ALLOWED_NODE_KEYS.has(key)) {
      violations.push(`disallowed-prop:${key}`);
    }
  }

  if (
    node.appearance !== undefined &&
    !isValidSmartChipAppearance(node.appearance)
  ) {
    violations.push('invalid-appearance');
  }

  if (node.id !== undefined && !isValidSmartChipNodeId(node.id)) {
    violations.push('invalid-node-id');
  }

  if (
    node.authored !== undefined &&
    !isValidSmartChipAuthoredValue(node.authored)
  ) {
    violations.push('invalid-authored-prop');
  }

  if (typeof node.url !== 'string' || !isCanonicalSmartChipUrl(node.url)) {
    violations.push('non-canonical-url');
  }

  const { children } = node;
  if (!Array.isArray(children) || children.length !== 1) {
    violations.push('invalid-void-children');
    return violations;
  }

  const leaf = children[0];
  if (!leaf || typeof leaf !== 'object' || Array.isArray(leaf)) {
    violations.push('invalid-void-leaf');
    return violations;
  }

  const leafRecord = leaf as Record<string, unknown>;
  if (leafRecord.text !== '') {
    violations.push('non-empty-void-text');
  }

  for (const [key, value] of Object.entries(leafRecord)) {
    if (key === 'text') continue;
    if (key === 'authored') {
      if (!isValidSmartChipAuthoredValue(value)) {
        violations.push('invalid-leaf-authored');
      }
      continue;
    }
    if (!SMART_CHIP_ALLOWED_VOID_LEAF_MARKS.has(key)) {
      violations.push(`disallowed-leaf-prop:${key}`);
      continue;
    }
    if (typeof value !== 'boolean') {
      violations.push(`disallowed-leaf-value:${key}`);
    }
  }

  return violations;
}
