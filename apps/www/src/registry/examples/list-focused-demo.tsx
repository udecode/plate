'use client';

import { type NodeJSON, select } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  IndentToolbarButton,
  OutdentToolbarButton,
} from '@/registry/components/editor/indent-toolbar-button';
import { ListKit } from '@/registry/components/editor/list';
import {
  BulletedListToolbarButton,
  NumberedListToolbarButton,
  TodoListToolbarButton,
} from '@/registry/components/editor/list-toolbar-button';
import { Toolbar, ToolbarGroup } from '@/registry/components/editor/toolbar';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';

const outlineLevels = {
  '1': { style: 'decimal' },
  '2': { label: '%1.%2.', style: 'decimal' },
  '3': { label: '%1.%2.%3.', style: 'decimal' },
} as const;

const diamondLevels = {
  '1': { label: '❖', style: 'disc' },
  '2': { label: '➢', style: 'circle' },
  '3': { style: 'square' },
};

const rollbackLevels = {
  '1': { label: '%1)', style: 'decimal' },
  '2': { label: '%2)', style: 'lower-alpha' },
  '3': { label: '%3)', style: 'lower-roman' },
};

const task = (text: string, checked: boolean) => ({
  checked,
  children: [{ text }],
  indent: 1,
  listId: 'go-no-go',
  listType: 'task',
  type: 'paragraph',
});

const step = (text: string, indent: number) => ({
  children: [{ text }],
  indent,
  listId: 'rollout',
  listLevels: outlineLevels,
  listType: 'numbered',
  type: 'paragraph',
});

const comms = (text: string, indent: number) => ({
  children: [{ text }],
  indent,
  listId: 'comms',
  listLevels: diamondLevels,
  listType: 'bulleted',
  type: 'paragraph',
});

const rollback = (text: string) => ({
  children: [{ text }],
  indent: 1,
  listId: 'rollback',
  listLevels: rollbackLevels,
  listType: 'numbered',
  type: 'paragraph',
});

const heading = (text: string) => ({
  children: [{ text }],
  level: 3,
  type: 'heading',
});

const initialValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Atlas 3.2 release runbook' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Release window opens Thursday at 14:00 UTC. Priya captains the rollout; Marco owns rollback until GA plus 48 hours.',
      },
    ],
    type: 'paragraph',
  },
  heading('Go / no-go'),
  task('Cut release/3.2 and freeze main', true),
  task('Staging soak: 24 hours, zero P1 alerts', true),
  task('Support signs off on the migration FAQ', false),
  task('Schedule the status page notice', false),
  heading('Rollout'),
  step('Canary to 5% of workspaces', 1),
  step('Enable sync v2 for internal orgs first', 2),
  step('Hold 30 minutes while p95 save latency stays under 180 ms', 3),
  {
    children: [
      {
        text: 'If error-budget burn passes 2%, stop here and page on-call before widening.',
      },
    ],
    type: 'paragraph',
  },
  step('Widen to 50%, then general availability at 17:00', 1),
  heading('Launch comms'),
  comms('Changelog post goes live with the GA flip', 1),
  comms('Embed the 40-second sync walkthrough', 2),
  comms('Email Pro workspaces once GA holds for an hour', 1),
  heading('Rollback'),
  rollback('Turn off sync v2 in the flag console'),
  rollback('Drain the sync v2 worker queue'),
  rollback('Post the incident note in #release'),
];

const rollbackStart = initialValue.findIndex(
  (node) => node.listId === 'rollback'
);

export default function ListFocusedDemo() {
  const editor = useCreateEditor({
    plugins: [...BasicBlocksKit, ...ListKit],
    initialValue,
  });

  React.useLayoutEffect(() => {
    const start = editor.doc.point([rollbackStart, 0], 0);
    if (!start) return;
    editor.update((tx) => select(tx, start), { save: false });
  }, [editor]);

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-full min-h-0 bg-background">
        <Toolbar className="shrink-0 flex-nowrap gap-0 border-b bg-background px-4 py-1.5 sm:gap-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]">
          <ToolbarGroup>
            <TurnIntoToolbarButton />
          </ToolbarGroup>
          <ToolbarGroup>
            <BulletedListToolbarButton />
            <NumberedListToolbarButton />
            <TodoListToolbarButton />
          </ToolbarGroup>
          <ToolbarGroup>
            <OutdentToolbarButton />
            <IndentToolbarButton />
          </ToolbarGroup>
        </Toolbar>
        <EditorContainer>
          <Editor
            aria-label="List document"
            className="pt-2 pb-16 sm:pt-3 [&_h1]:mt-3 sm:[&_h1]:mt-6"
            variant="demo"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
