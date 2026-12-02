'use client';

import { CalendarIcon, SparklesIcon, UsersIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  type ApprovalActorIdentity,
  ApprovalGovernancePanel,
  type ApprovalGovernanceState,
} from '@/registry/components/editor/approval-panel';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { LockKit } from '@/registry/components/editor/lock';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { TocKit } from '@/registry/components/editor/toc';

const DEMO_CODEOWNERS = [
  '# Section CODEOWNERS rules (last match wins)',
  '#sec-security @sec-lead @eng-lead [quorum=all]',
  '#sec-rollout @compliance-lead [quorum=all]',
].join('\n');

const DEMO_ACTORS: readonly ApprovalActorIdentity[] = [
  {
    actor: 'alice',
    principals: ['@author', '@eng-lead'],
    printedName: 'Alice Rivera (Author)',
  },
  {
    actor: 'sec-lead',
    principals: ['@sec-lead'],
    printedName: 'Maya Chen (Security Lead)',
  },
  {
    actor: 'eng-lead',
    principals: ['@eng-lead'],
    printedName: 'Devon Park (Eng Lead)',
  },
  {
    actor: 'compliance-lead',
    principals: ['@compliance-lead'],
    printedName: 'Priya Nair (Compliance)',
  },
  {
    actor: 'bob',
    principals: ['@reader'],
    printedName: 'Bob Patel (On-Call Reader)',
  },
  {
    actor: 'agent:codex',
    isAgent: true,
    principals: ['@agent'],
    printedName: 'Coding Agent (agent:codex)',
  },
];

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'RFC-042: Payment Webhook Cutoff & Sign-Off' }],
    id: 'sec-title',
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Route security and compliance sections through CODEOWNERS sign-offs. Approved blocks auto-lock, edits invalidate stale approvals without touching unrelated sections, and the coding agent stays gated on the live document hash.',
      },
    ],
    id: 'p-intro',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Security & Threat Model' }],
    id: 'sec-security',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'All inbound webhook handlers must verify HMAC-SHA256 signatures before nonce consumption and enforce a 300-second replay window.',
      },
    ],
    id: 'p-sec-1',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Rollout & Compliance' }],
    id: 'sec-rollout',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Deploy dual-key secret rotation 48 hours prior to cutover and retain 21 CFR Part 11 sign-off logs in WORM storage.',
      },
    ],
    id: 'p-roll-1',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Open Notes' }],
    id: 'sec-notes',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Unowned scratchpad notes can be freely updated without invalidating approved Security or Rollout sections.',
      },
    ],
    id: 'p-notes-1',
    type: 'paragraph',
  },
];

const INITIAL_STATE: ApprovalGovernanceState = {
  approvals: [],
  dismissedApprovalIds: [],
  readConfirmations: [],
  sectionEditors: {
    'sec-rollout': ['alice'],
    'sec-security': ['alice'],
  },
  verifications: [],
};

export default function ApprovalsDemo() {
  const [actorId, setActorId] = React.useState('sec-lead');
  const [baseNowMs] = React.useState(() => Date.now());
  const [clockOffsetDays, setClockOffsetDays] = React.useState(0);
  const [gateLog, setGateLog] = React.useState<string | null>(null);
  const [state, setState] =
    React.useState<ApprovalGovernanceState>(INITIAL_STATE);

  const activeActor = DEMO_ACTORS.find((a) => a.actor === actorId) ??
    DEMO_ACTORS[0] ?? {
      actor: 'sec-lead',
      principals: ['@sec-lead'],
      printedName: 'Maya Chen (Security Lead)',
    };

  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [
      ...BasicNodesKit,
      ...ListKit,
      ...TocKit,
      ...SuggestionKit,
      ...LockKit,
    ],
    userId: activeActor.actor,
  });

  const nowMs = baseNowMs + clockOffsetDays * 24 * 60 * 60 * 1000;

  return (
    <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
      <div className="flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="flex items-center gap-1 font-medium text-muted-foreground">
              <UsersIcon className="size-3.5" />
              Acting as:
            </span>
            {DEMO_ACTORS.map((actor) => (
              <Button
                key={actor.actor}
                size="sm"
                variant={actor.actor === actorId ? 'default' : 'outline'}
                className="h-6 px-2 text-xs"
                data-actor={actor.actor}
                onClick={() => setActorId(actor.actor)}
              >
                {actor.isAgent ? (
                  <SparklesIcon className="mr-1 size-3" />
                ) : null}
                {actor.actor}
              </Button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant={clockOffsetDays > 0 ? 'secondary' : 'outline'}
              className="h-6 px-2 text-xs"
              data-slot="advance-clock-button"
              onClick={() =>
                setClockOffsetDays((prev) => (prev === 0 ? 35 : 0))
              }
            >
              <CalendarIcon className="mr-1 size-3" />
              {clockOffsetDays > 0 ? 'Reset clock (+35d)' : 'Simulate +35d'}
            </Button>
          </div>
        </div>

        {gateLog ? (
          <div
            className="rounded-md border bg-card px-3 py-2 text-xs"
            data-slot="spec-gate-log"
            role="status"
          >
            {gateLog}
          </div>
        ) : null}

        <div className="flex flex-col gap-3 lg:flex-row">
          <EditorFrame className="min-h-[540px] flex-1">
            <EditorContainer>
              <Editor variant="demo" />
            </EditorContainer>
          </EditorFrame>

          <ApprovalGovernancePanel
            activeActor={activeActor}
            autoLockOnApprove
            nowMs={nowMs}
            requireAllSectionsOwned={false}
            requiredReaders={['bob']}
            rules={DEMO_CODEOWNERS}
            state={state}
            onExecuteSpec={(report) => {
              if (report.specGate.ready) {
                setGateLog(
                  `ALLOWED: agent:codex cleared to execute pinned spec revision ${report.docContentSha256.slice(0, 12)}.`
                );
              } else {
                setGateLog(
                  `BLOCKED: ${report.specGate.blockingReasons[0] ?? 'Governance requirements not met.'}`
                );
              }
            }}
            onStateChange={setState}
          />
        </div>
      </div>
    </EditorRoot>
  );
}
