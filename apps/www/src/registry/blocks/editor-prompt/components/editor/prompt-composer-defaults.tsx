import {
  formatPromptCite,
  formatPromptMention,
  type PromptEditorItem,
} from 'platejs/agent/prompt';
import type * as React from 'react';

import type {
  PromptCommand,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';

export type PromptChatMessage = Readonly<{
  attachments?: readonly string[];
  caption?: string;
  id: string;
  role: 'assistant' | 'user';
  text: string;
}>;

/** A one-click starter prompt shown above the composer. */
export type PromptSuggestion = Readonly<{
  label: string;
  prompt: string;
  sampleReply?: string;
}>;

/** A card in the context rail (desktop) and context sheet (mobile). */
export type PromptContextItem = Readonly<{
  badge?: string;
  content: React.ReactNode;
  icon?: 'code' | 'file' | 'quote';
  id: string;
  mono?: boolean;
  title: string;
}>;

export const DEFAULT_ITEMS: readonly PromptEditorItem[] = [
  {
    description: 'App shell and global metadata',
    group: 'Files',
    label: 'src/app/layout.tsx',
    ref: 'file:src/app/layout.tsx',
  },
  {
    description: 'Session middleware and token checks',
    group: 'Files',
    label: 'src/lib/auth.ts',
    ref: 'file:src/lib/auth.ts',
  },
  {
    description: 'Database client and query helpers',
    group: 'Files',
    label: 'src/lib/db.ts',
    ref: 'file:src/lib/db.ts',
  },
  {
    description: 'REST endpoints and rate limits',
    group: 'Docs',
    label: 'docs/api.md',
    ref: 'doc:docs/api.md',
  },
  {
    description: 'Deployment checklist and env vars',
    group: 'Docs',
    label: 'docs/deploy.md',
    ref: 'doc:docs/deploy.md',
  },
];

export const DEFAULT_COMMANDS: readonly PromptCommand[] = [
  {
    description: 'Audit a diff or file for edge cases and regressions',
    label: 'review',
    name: 'review',
    onRun: ({ insertText }) =>
      insertText('Review for edge cases, race conditions, and missing tests: '),
  },
  {
    description: 'Write focused unit or integration tests',
    label: 'test',
    name: 'test',
    onRun: ({ insertText }) =>
      insertText('Add focused regression tests covering: '),
  },
  {
    description: 'Simplify structure without changing external behavior',
    label: 'refactor',
    name: 'refactor',
    onRun: ({ insertText }) =>
      insertText('Simplify and remove redundant layers in: '),
  },
  {
    description: 'Walk through how a module works step by step',
    label: 'explain',
    name: 'explain',
    onRun: ({ insertText }) =>
      insertText('Trace the runtime flow and invariants of: '),
  },
];

export const DEFAULT_SKILLS: readonly PromptSkill[] = [
  {
    description: 'Verify public contracts and edge cases before merging',
    label: 'review',
    name: 'review',
  },
  {
    description: 'Write a failing test first, then implement the fix',
    label: 'tdd',
    name: 'tdd',
  },
  {
    description: 'Update user-facing guides alongside code changes',
    label: 'docs',
    name: 'docs',
  },
];

const AUTH_FILE = { label: 'src/lib/auth.ts', ref: 'file:src/lib/auth.ts' };

const AUTH_SNIPPET = `async function refresh(req: Request) {
  const token = readCookie(req, 'sid');
  const row = await db.find(token);
  if (!row.refreshToken) {
    throw new Error('Missing token');
  }
  return verifySig(token, row);
}`;

const SESSION_DIFF = `{
  "file": "src/lib/auth.ts",
  "op": "replace",
  "verify": "before lookup",
  "missingRefreshToken": 401,
  "tests": ["expired", "tampered"]
}`;

const SESSION_FINDINGS =
  'Found 2 issues. refresh() looks up the cookie before verifying its signature, so a tampered token reaches the database. Expired sessions return 500 instead of 401 when the refresh token is missing. Rotation and logout look correct.';

const SESSION_CITE = 'Expired sessions return 500 instead of 401';

export const DEFAULT_MESSAGES: readonly PromptChatMessage[] = [
  {
    id: 'review-1',
    role: 'user',
    text: `Review ${formatPromptMention(AUTH_FILE)} for session expiry edge cases before we ship token refresh.`,
  },
  { id: 'review-2', role: 'assistant', text: SESSION_FINDINGS },
  {
    attachments: ['session-diff.json'],
    id: 'review-3',
    role: 'user',
    text: 'Here is the proposed patch. Check that it covers both cases.',
  },
  {
    id: 'review-4',
    role: 'assistant',
    text: 'The patch verifies the signature before the lookup and maps a missing refresh token to 401. One gap remains: the 401 path still sets an empty session cookie. Clear it with Max-Age=0.',
  },
];

const citeStart = SESSION_FINDINGS.indexOf(SESSION_CITE);
const citeEnd = citeStart + SESSION_CITE.length;

export const DEFAULT_INITIAL_VALUE = [
  formatPromptCite({
    end: citeEnd,
    prefix: SESSION_FINDINGS.slice(Math.max(0, citeStart - 32), citeStart),
    source: 'assistant',
    sourceId: 'review-2',
    start: citeStart,
    suffix: SESSION_FINDINGS.slice(citeEnd, citeEnd + 32),
    text: SESSION_CITE,
  }),
  ' Add a regression test for ',
  formatPromptMention(AUTH_FILE),
  ', run ',
  formatPromptMention({ label: 'review', ref: 'skill:review' }),
  ' and list any other status codes we leak.',
].join('');

export const DEFAULT_INITIAL_SAMPLE_REPLY =
  'Added regression tests in src/lib/auth.test.ts covering expired tokens (401 + Set-Cookie: sid=; Max-Age=0) and tampered cookies (401 before db.find).\n\nOther leaked status codes: refresh() returns 500 when the signing secret is missing from env (should fail at startup).';

export const DEFAULT_SUGGESTIONS: readonly PromptSuggestion[] = [
  {
    label: 'Write tests',
    prompt: 'Write regression tests for the expired-session path.',
    sampleReply:
      'Drafted 2 regression cases for src/lib/auth.ts: expired sid cookie returns 401 with Max-Age=0, and missing refreshToken returns 401 without hitting db.find.',
  },
  {
    label: 'Trace refresh',
    prompt: 'Trace the token refresh flow step by step.',
    sampleReply:
      '1. readCookie(req, "sid") extracts the token.\n2. verifySig(token) validates the HMAC before any DB read.\n3. db.find(token) loads the session row; missing refreshToken clears sid and returns 401.',
  },
  {
    label: 'Audit cookies',
    prompt: 'List every Set-Cookie header the refresh route sends.',
    sampleReply:
      'Refresh route writes sid on 200 (HttpOnly; Secure; SameSite=Lax; Max-Age=604800) and should clear sid on 401 (Max-Age=0) instead of sending an empty value.',
  },
];

// Guarded so server rendering on runtimes without a global `File` never throws.
export const DEFAULT_INITIAL_FILES: readonly File[] =
  typeof File === 'undefined'
    ? []
    : [
        new File([SESSION_DIFF], 'session-diff.json', {
          type: 'application/json',
        }),
      ];

export const DEFAULT_CONTEXT_ITEMS: readonly PromptContextItem[] = [
  {
    badge: 'L12–19',
    content: AUTH_SNIPPET,
    icon: 'code',
    id: 'auth',
    mono: true,
    title: `@${AUTH_FILE.label}`,
  },
  {
    content: SESSION_CITE,
    icon: 'quote',
    id: 'cite',
    title: 'Cited reply',
  },
  {
    content: SESSION_DIFF,
    icon: 'code',
    id: 'diff',
    mono: true,
    title: 'session-diff.json',
  },
];

export const DEFAULT_CONTEXT_FOOTER = (
  <p className="text-xs leading-5 text-pretty text-muted-foreground">
    <span className="font-mono text-foreground">$review</span> runs your own
    review skill. Type <span className="font-mono text-foreground">@</span> for
    files, <span className="font-mono text-foreground">/</span> for commands, or
    paste a long log to attach it.
  </p>
);
