'use client';

import dynamic from 'next/dynamic';
import type { PromptEditorItem } from 'platejs/agent/prompt';
import * as React from 'react';

import { cn } from '@/lib/utils';
import type { PromptContextItem } from '@/registry/blocks/editor-prompt/components/editor/prompt-composer';
import type {
  PromptCommand,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import {
  HOME_PROMPT,
  HOME_PROMPT_DIFF,
  HOME_PROMPT_DRAFT,
  HOME_PROMPT_MESSAGES,
  HOME_PROMPT_REDLINE,
} from './home-content';
import { ClauseExcerpt, EditorSkeleton } from './home-starter-shared';

const LazyPromptComposer = dynamic(
  () =>
    import('@/registry/blocks/editor-prompt/components/editor/prompt-composer').then(
      (mod) => mod.PromptComposer
    ),
  { loading: EditorSkeleton, ssr: false }
);

function RedlineDiff() {
  return (
    <div className="flex flex-col gap-1.5" data-slot="home-prompt-redline">
      <div className="overflow-hidden rounded-md border text-[13px] leading-5">
        <p className="flex gap-2 bg-red-500/[0.06] px-2 py-1 text-red-700 dark:bg-red-400/10 dark:text-red-400">
          <span aria-hidden className="select-none">
            −
          </span>
          <del>{HOME_PROMPT_REDLINE.from}</del>
        </p>
        <p className="flex gap-2 border-t bg-emerald-500/[0.07] px-2 py-1 font-medium text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-400">
          <span aria-hidden className="select-none">
            +
          </span>
          <ins className="no-underline">{HOME_PROMPT_REDLINE.to}</ins>
        </p>
      </div>
      <p className="text-xs leading-4 text-muted-foreground">
        From{' '}
        <span className="font-mono text-foreground">
          {HOME_PROMPT_REDLINE.author}
        </span>
      </p>
    </div>
  );
}

const PROMPT_CONTRACT_ITEMS: readonly PromptEditorItem[] = [
  {
    description: 'Master Services Agreement redline v4',
    group: 'Contracts',
    label: 'msa-v4.docx',
    ref: 'file:msa-v4.docx',
  },
  {
    description: 'Data Processing Addendum & breach notice',
    group: 'Contracts',
    label: 'dpa-exhibit-c.pdf',
    ref: 'file:dpa-exhibit-c.pdf',
  },
  {
    description: 'SOC 2 Type II IR-4 breach control',
    group: 'Compliance',
    label: 'soc2-type2-2026.pdf',
    ref: 'file:soc2-type2-2026.pdf',
  },
  {
    description: 'Fallback liability & super-cap rules',
    group: 'Playbooks',
    label: 'playbooks/liability.md',
    ref: 'doc:playbooks/liability.md',
  },
];

const PROMPT_CONTRACT_COMMANDS: readonly PromptCommand[] = [
  {
    description: 'Draft a tracked redline against fallback playbook terms',
    label: 'redline',
    name: 'redline',
    onRun: ({ insertText }) =>
      insertText('Draft a tracked redline against fallback terms for: '),
  },
  {
    description: 'List material deviations from the standard playbook',
    label: 'deviations',
    name: 'deviations',
    onRun: ({ insertText }) =>
      insertText('Summarize every material deviation from playbook in: '),
  },
  {
    description: 'Check breach notice timing against SOC 2 controls',
    label: 'breach-check',
    name: 'breach-check',
    onRun: ({ insertText }) =>
      insertText('Check breach notice windows against SOC 2 IR-4 in: '),
  },
];

const PROMPT_CONTRACT_SKILLS: readonly PromptSkill[] = [
  {
    description: 'Verify clauses against SOC 2 and DPA controls',
    label: 'compliance',
    name: 'compliance',
  },
  {
    description: 'Propose balanced fallback language for General Counsel',
    label: 'redline',
    name: 'redline',
  },
  {
    description: 'Summarize deal risks for CFO sign-off',
    label: 'deal-desk',
    name: 'deal-desk',
  },
];

const PROMPT_CONTRACT_CONTEXT: readonly PromptContextItem[] = [
  {
    badge: 'Section 8.2',
    content: <ClauseExcerpt />,
    icon: 'file',
    id: 'msa',
    title: `@${HOME_PROMPT.file.label}`,
  },
  {
    content: HOME_PROMPT.citeText,
    icon: 'quote',
    id: 'cite',
    title: 'Cited reply',
  },
  {
    badge: `§${HOME_PROMPT_REDLINE.clause} · Replace`,
    content: <RedlineDiff />,
    icon: 'file',
    id: 'diff',
    title: HOME_PROMPT.attachment,
  },
];

const PROMPT_CONTRACT_FOOTER = (
  <p className="text-xs leading-5 text-pretty text-muted-foreground">
    <span className="font-mono text-foreground">${HOME_PROMPT.skill}</span> runs
    your own review skill. Type{' '}
    <span className="font-mono text-foreground">@</span> for files,{' '}
    <span className="font-mono text-foreground">/</span> for commands, or paste
    a long log to attach it.
  </p>
);

/** Fits both exchanges above the composer without cropping the first one. */
const TALL_STAGE_QUERY = '(min-width: 640px) and (min-height: 880px)';

const readInitialMessages = () =>
  typeof window !== 'undefined' && window.matchMedia(TALL_STAGE_QUERY).matches
    ? HOME_PROMPT_MESSAGES
    : HOME_PROMPT_MESSAGES.slice(-2);

export function HomePromptView() {
  const [files] = React.useState(() => [
    new File([HOME_PROMPT_DIFF], HOME_PROMPT.attachment, {
      type: 'application/json',
    }),
  ]);
  const [messages] = React.useState(readInitialMessages);

  return (
    <div
      className={cn(HOME_STAGE_BODY_HEIGHT, 'overflow-hidden bg-background')}
    >
      <LazyPromptComposer
        // The bubble's 85% cap needs a full-width row, or every message wraps.
        className="[&_[data-slot=prompt-messages]>li]:self-stretch"
        commands={PROMPT_CONTRACT_COMMANDS}
        contextFooter={PROMPT_CONTRACT_FOOTER}
        contextItems={PROMPT_CONTRACT_CONTEXT}
        initialFiles={files}
        initialMessages={messages}
        initialSampleReply={HOME_PROMPT.initialSampleReply}
        initialValue={HOME_PROMPT_DRAFT}
        items={PROMPT_CONTRACT_ITEMS}
        skills={PROMPT_CONTRACT_SKILLS}
        suggestions={HOME_PROMPT.suggestions}
      />
    </div>
  );
}
