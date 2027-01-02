import {
  type CodeownerRule,
  type CodeownerQuorum,
  sha256HexString,
  canonicalJsonString,
  APPROVAL_HASH_VERSION,
  type ApprovalSection,
  type ResolvedSectionOwners,
} from './sections';

/** Trims and normalizes a CODEOWNERS principal token so `@user`, `@team`, and `did:key:` identifiers compare consistently. */
export function normalizeCodeownerToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('did:key:')) return trimmed;

  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

/** Parses a CODEOWNERS text block into ordered section ownership rules with optional quorum annotations. */
export function parseCodeowners(source: string): readonly CodeownerRule[] {
  const rules: CodeownerRule[] = [];
  const lines = source.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed === '#' || /^#[\s#]/.test(trimmed)) continue;

    // Strip inline comments preceded by whitespace, preserving leading `#sectionId`
    const tokens = trimmed.split(/\s+/);
    const cleanedTokens: string[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok) continue;
      if (i > 0 && tok.startsWith('#')) break;
      cleanedTokens.push(tok);
    }

    if (cleanedTokens.length < 2) continue;

    const pattern = cleanedTokens[0];
    if (!pattern) continue;
    const isIdSelector = pattern.startsWith('#');
    let quorum: CodeownerQuorum | undefined;
    const owners: string[] = [];
    let isCommentLine = false;

    for (let i = 1; i < cleanedTokens.length; i += 1) {
      const tok = cleanedTokens[i];
      if (!tok) continue;
      const quorumMatch = /^\[quorum=(all|any|[1-9]\d*)\]$/i.exec(tok);
      const rawQuorum = quorumMatch?.[1];
      if (rawQuorum) {
        const rawQ = rawQuorum.toLowerCase();
        quorum =
          rawQ === 'all' || rawQ === 'any' ? rawQ : Number.parseInt(rawQ, 10);
        continue;
      }
      if (isIdSelector && !tok.startsWith('@') && !tok.startsWith('did:key:')) {
        isCommentLine = true;
        break;
      }
      const norm = normalizeCodeownerToken(tok);
      if (norm && !owners.includes(norm)) {
        owners.push(norm);
      }
    }

    if (isCommentLine || owners.length === 0) continue;
    rules.push(
      quorum !== undefined ? { owners, pattern, quorum } : { owners, pattern }
    );
  }

  return rules;
}

/** Accepts raw CODEOWNERS text or pre-parsed rules and returns a normalized rule array. */
export function normalizeCodeownerRules(
  rules: string | readonly CodeownerRule[]
): readonly CodeownerRule[] {
  if (typeof rules === 'string') return parseCodeowners(rules);

  const normalized: CodeownerRule[] = [];
  for (const rule of rules) {
    const pattern = rule.pattern.trim();
    if (!pattern) continue;
    const owners: string[] = [];
    for (const owner of rule.owners) {
      const norm = normalizeCodeownerToken(owner);
      if (norm && !owners.includes(norm)) owners.push(norm);
    }
    if (owners.length === 0) continue;
    normalized.push(
      rule.quorum !== undefined
        ? { owners, pattern, quorum: rule.quorum }
        : { owners, pattern }
    );
  }

  return normalized;
}

/** Computes a canonical SHA-256 digest of the active CODEOWNERS policy for attestation binding. */
export async function computeCodeownersSha256(
  rules: string | readonly CodeownerRule[]
): Promise<string> {
  const normalized = normalizeCodeownerRules(rules);

  return sha256HexString(
    canonicalJsonString({
      kind: 'codeowners',
      rules: normalized,
      v: APPROVAL_HASH_VERSION,
    })
  );
}

function globToRegExp(glob: string): RegExp {
  let out = '^';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (!ch) continue;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i += 1;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';

  return new RegExp(out, 'u');
}

/** Tests whether a section ID, heading ID, path, or slug matches a CODEOWNERS glob or heading pattern. */
export function matchesCodeownerPattern(
  section: Pick<
    ApprovalSection,
    'headingId' | 'sectionId' | 'sectionPath' | 'slug'
  >,
  pattern: string
): boolean {
  const p = pattern.trim();
  if (!p) return false;
  if (p === '*' || p === '/**') return true;

  if (p.startsWith('#')) {
    const targetId = p.slice(1);
    return (
      targetId.length > 0 &&
      (section.sectionId === targetId || section.headingId === targetId)
    );
  }

  const normalizedPath = section.sectionPath.toLowerCase();
  const normalizedPattern = p.toLowerCase();

  if (normalizedPattern.endsWith('/**')) {
    const prefix = normalizedPattern.slice(0, -3);
    return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`);
  }

  if (normalizedPattern.endsWith('/*')) {
    const prefix = normalizedPattern.slice(0, -2);
    return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`);
  }

  if (normalizedPattern.includes('*') || normalizedPattern.includes('?')) {
    return globToRegExp(normalizedPattern).test(normalizedPath);
  }

  if (normalizedPattern.startsWith('/')) {
    return normalizedPath === normalizedPattern;
  }

  return (
    section.slug.toLowerCase() === normalizedPattern ||
    normalizedPath.endsWith(`/${normalizedPattern}`)
  );
}

/** Resolves a `CodeownerQuorum` specification against an owner count into the required integer number of approvals. */
export function resolveQuorumCount(
  ownersCount: number,
  quorum?: CodeownerQuorum
): number {
  if (ownersCount <= 0) return 0;
  if (quorum === 'any') return 1;
  if (quorum === 'all' || quorum === undefined) return ownersCount;
  if (typeof quorum === 'number' && Number.isFinite(quorum)) {
    return Math.min(Math.max(1, Math.floor(quorum)), ownersCount);
  }

  return ownersCount;
}

/** Applies last-match-wins CODEOWNERS rules to determine a section's owning principals and required quorum. */
export function resolveSectionOwners(
  section: Pick<
    ApprovalSection,
    'headingId' | 'sectionId' | 'sectionPath' | 'slug'
  >,
  rules: string | readonly CodeownerRule[]
): ResolvedSectionOwners {
  const parsed = normalizeCodeownerRules(rules);
  let matched: CodeownerRule | null = null;

  // GitHub CODEOWNERS semantics: last matching rule wins.
  for (const rule of parsed) {
    if (matchesCodeownerPattern(section, rule.pattern)) {
      matched = rule;
    }
  }

  if (!matched) {
    return { matchedPattern: null, owners: [], quorum: 0 };
  }

  return {
    matchedPattern: matched.pattern,
    owners: matched.owners,
    quorum: resolveQuorumCount(matched.owners.length, matched.quorum),
  };
}

/** Expands an actor identifier into all normalized user and team principals it holds. */
export function actorPrincipalsOf(
  actor: string,
  resolveActorPrincipals?: (actor: string) => readonly string[]
): readonly string[] {
  const set = new Set<string>();
  const base = actor.trim();
  if (base) {
    set.add(normalizeCodeownerToken(base));
  }
  if (resolveActorPrincipals) {
    for (const p of resolveActorPrincipals(actor)) {
      const norm = normalizeCodeownerToken(p);
      if (norm) set.add(norm);
    }
  }

  return [...set];
}

/** Returns true if any normalized principal held by `actor` matches one of the section `owners`. */
export function actorMatchesOwners(
  actor: string,
  owners: readonly string[],
  resolveActorPrincipals?: (actor: string) => readonly string[]
): readonly string[] {
  const principals = new Set(actorPrincipalsOf(actor, resolveActorPrincipals));

  return owners.filter((owner) =>
    principals.has(normalizeCodeownerToken(owner))
  );
}
