'use client';

import { cn } from 'cn';
import { SparklesIcon } from 'lucide-react';
import type { InitialValue, Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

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

const DEMO_CODEOWNERS = '#sec-security @security-lead';

const DEMO_ROLES: ReadonlyArray<ApprovalActorIdentity & { role: string }> = [
  {
    actor: 'alice',
    principals: ['@author'],
    printedName: 'Alice Rivera',
    role: 'Author',
  },
  {
    actor: 'maya',
    principals: ['@security-lead'],
    printedName: 'Maya Chen',
    role: 'Security Lead',
  },
  {
    actor: 'agent',
    isAgent: true,
    principals: ['@agent'],
    printedName: 'Coding Agent',
    role: 'Agent',
  },
];

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Payment webhook cutover' }],
    id: 'sec-title',
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Security signs off before the coding agent ships this plan. A signed section locks, and any later edit asks for a fresh sign-off.',
      },
    ],
    id: 'p-intro',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Security' }],
    id: 'sec-security',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Verify every webhook signature before processing it, and reject any event older than five minutes.',
      },
    ],
    id: 'p-sec-1',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Rollout' }],
    id: 'sec-rollout',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Rotate both signing keys two days before the cutover, then switch traffic region by region.',
      },
    ],
    id: 'p-roll-1',
    type: 'paragraph',
  },
];

const INITIAL_STATE: ApprovalGovernanceState = {
  approvals: [],
  dismissedApprovalIds: [],
  readConfirmations: [],
  sectionEditors: { 'sec-security': ['alice'] },
  verifications: [],
};

export default function ApprovalsDemo() {
  const [actorId, setActorId] = React.useState('agent');
  const [handoff, setHandoff] = React.useState<'blocked' | 'cleared' | null>(
    null
  );
  const [state, setState] =
    React.useState<ApprovalGovernanceState>(INITIAL_STATE);
  const [startValue, setStartValue] =
    React.useState<InitialValue>(INITIAL_VALUE);

  const activeActor =
    DEMO_ROLES.find((role) => role.actor === actorId) ?? DEMO_ROLES[0];

  const editor = useCreateEditor({
    initialValue: startValue,
    plugins: [
      ...BasicNodesKit,
      ...ListKit,
      ...TocKit,
      ...SuggestionKit,
      ...LockKit,
    ],
    userId: activeActor.actor,
  });

  return (
    <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
      <div className="flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            aria-label="View as"
            className="flex items-center gap-0.5 rounded-full border bg-muted/40 p-0.5"
            role="radiogroup"
          >
            {DEMO_ROLES.map((role) => {
              const selected = role.actor === actorId;

              return (
                <button
                  aria-checked={selected}
                  className={cn(
                    'flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors',
                    selected
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-actor={role.actor}
                  key={role.actor}
                  onClick={() => {
                    // Each user gets a fresh editor, so carry the document and its locks over.
                    setStartValue({
                      document: editor.read.value(),
                      schema: editor.read.schema.identity(),
                    });
                    setActorId(role.actor);
                    setHandoff(null);
                  }}
                  role="radio"
                  type="button"
                >
                  {role.isAgent ? (
                    <SparklesIcon className="size-3.5" />
                  ) : (
                    <span
                      aria-hidden
                      className="flex size-4 items-center justify-center rounded-full bg-foreground/10 text-[9px] font-semibold"
                    >
                      {role.printedName[0]}
                    </span>
                  )}
                  {role.printedName}
                  {role.isAgent ? null : (
                    <span className="hidden font-normal text-muted-foreground sm:inline">
                      {role.role}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {handoff ? (
            <span
              className={cn(
                'rounded-full px-2.5 py-1 text-xs font-medium',
                handoff === 'cleared'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
              )}
              data-slot="spec-gate-log"
              data-state={handoff}
              role="status"
            >
              {handoff === 'cleared'
                ? 'Agent is building the signed plan'
                : 'Agent is waiting for Security sign-off'}
            </span>
          ) : null}
        </div>

        <div className="flex flex-col gap-3 lg:flex-row">
          <EditorFrame className="min-h-[300px] flex-1 lg:min-h-[480px]">
            <EditorContainer>
              <Editor variant="demo" />
            </EditorContainer>
          </EditorFrame>

          <ApprovalGovernancePanel
            activeActor={activeActor}
            autoLockOnApprove
            onExecuteSpec={(report) => {
              setHandoff(report.specGate.ready ? 'cleared' : 'blocked');
            }}
            onStateChange={setState}
            rules={DEMO_CODEOWNERS}
            state={state}
          />
        </div>
      </div>
    </EditorRoot>
  );
}
