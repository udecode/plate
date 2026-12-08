/** `agentAnchor` marks the paragraph the external agent and the clash both rewrite. */
export const VAULT_NOTES = [
  {
    agentAnchor: 'Ship lossless Markdown',
    path: 'notes/launch-plan.md',
    source: `---
# Obsidian + Claude Code shared vault
title: Q3 Sync Launch Plan
owner: Maya Chen
private: false
tags: [launch, local-first]
---

# Q3 Sync Launch Plan

Packaging follows [[q4-pricing|Q4 Pricing Model]], so every tier ships with the same local-first vault and nobody waits on a server migration.

<!-- keep: release checklist anchor -->

## Rollout Milestones

Ship lossless Markdown round-tripping on June 14 with zero \`<block id>\` clutter and automatic echo suppression.

## Security Gate

No build leaves the team until ![[security-checklist]] is green on every device.
`,
  },
  {
    agentAnchor: 'Team seats',
    path: 'notes/q4-pricing.md',
    source: `---
title: Q4 Pricing Model
owner: Maya Chen
private: false
---

# Q4 Pricing Model

Pricing lands after [[launch-plan|Q3 Sync Launch Plan]] proves the vault stays lossless for a full month.

## Tiers

Solo vaults stay free forever, including Obsidian round-trips and offline edits.

Team seats cost $12 per editor with shared vaults and agent edits merged on disk.
`,
  },
  {
    agentAnchor: 'Conflicts never overwrite',
    path: 'notes/security-checklist.md',
    source: `---
title: Security Checklist
private: false
---

# Security Checklist

1. Notes marked \`private: true\` never leave the device, and malformed frontmatter fails closed.
2. One writer owns the vault at a time through \`.workspace/authority.lock\`.
3. Conflicts never overwrite a file; the losing edit lands in a \`.conflict-<sha>.md\` sidecar.
`,
  },
];

export const CLASH_PLATE_TEXT =
  'Move the public beta to June 21 so the lock-file review lands first.';

export const CLASH_DISK_TEXT =
  'Claude Code: hold the public beta until the sync audit passes on June 18.';

const CLASH_PLATE_ALT_TEXT =
  'Move the public beta to June 24 after the final multi-device vault pass.';

const CLASH_DISK_ALT_TEXT =
  'Claude Code: ship the public beta on June 19 with automated vault canary checks.';

const AGENT_NOTE = ' (beta.26 verified by Claude Code)';

const PRIVATE_LINE = /^(---\r?\n[\s\S]*?^private:[ \t]*)(true|false)/m;

/** Flips `private:` inside the YAML frontmatter, leaving every other byte alone. */
export const toggleFrontmatterPrivate = (source: string): string =>
  source.replace(PRIVATE_LINE, (_, head: string, value: string) =>
    head.concat(value === 'true' ? 'false' : 'true')
  );

const agentPrefixes = (path: string) => {
  const anchor = VAULT_NOTES.find((note) => note.path === path)?.agentAnchor;

  return anchor
    ? [
        anchor,
        CLASH_PLATE_TEXT,
        CLASH_DISK_TEXT,
        CLASH_PLATE_ALT_TEXT,
        CLASH_DISK_ALT_TEXT,
      ]
    : [];
};

/** Returns a competing editor/disk pair that differs from the current line so repeated clashes always collide. */
export const nextClashPair = (currentText: string) =>
  currentText.startsWith(CLASH_PLATE_TEXT)
    ? { disk: CLASH_DISK_ALT_TEXT, editor: CLASH_PLATE_ALT_TEXT }
    : { disk: CLASH_DISK_TEXT, editor: CLASH_PLATE_TEXT };

/** True when a Plate block's text is the paragraph the external agent owns. */
export const isAgentParagraph = (text: string, path: string) =>
  agentPrefixes(path).some((prefix) => text.startsWith(prefix));

const findAnchorLine = (source: string, path: string) => {
  const start = Math.min(
    ...agentPrefixes(path)
      .map((prefix) => source.indexOf(prefix))
      .filter((index) => index !== -1)
  );

  if (!Number.isFinite(start)) return null;

  const newline = source.indexOf('\n', start);

  return { end: newline === -1 ? source.length : newline, start };
};

/** Simulates Claude Code appending a verification note to one paragraph on disk. */
export const applyExternalAgentDisjointEdit = (
  source: string,
  path: string
): string => {
  const line = findAnchorLine(source, path);

  if (!line) return source;

  const text = source.slice(line.start, line.end);

  if (text.includes(AGENT_NOTE)) return source;

  const body = text.replace(/\.$/, '');

  return `${source.slice(0, line.start)}${body}${AGENT_NOTE}.${source.slice(line.end)}`;
};

/** Rewrites the agent-owned paragraph on disk with a competing decision. */
export const applyExternalAgentClash = (
  source: string,
  path: string,
  replacement = CLASH_DISK_TEXT
) => {
  const line = findAnchorLine(source, path);

  return line
    ? `${source.slice(0, line.start)}${replacement}${source.slice(line.end)}`
    : source;
};
