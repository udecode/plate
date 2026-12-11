'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import { type Element, ElementApi, type NodeKey } from 'platejs';
import { BaseLockPlugin } from 'platejs/lock';
import { useIsLocked, useIsOwnLocked } from 'platejs/lock/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';

import { AIKit } from '@/registry/components/editor/ai';
import { AIToolbarButton } from '@/registry/components/editor/ai-toolbar-button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { BlockMenuKit } from '@/registry/components/editor/block-menu';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldKit } from '@/registry/components/editor/field';
import { ListKit } from '@/registry/components/editor/list';
import { LockKit } from '@/registry/components/editor/lock';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import { lockValue } from './values/lock-value';

function LockToolbar() {
  const editor = useEditor();
  const locked = useIsLocked();
  const ownLocked = useIsOwnLocked();
  const lockedCellKey = useEditorSelector(
    (currentEditor): NodeKey | null => {
      const lock = currentEditor.plugin(BaseLockPlugin);

      if (!lock.installed) return null;

      return currentEditor.read((state) => {
        const selection = state.selection();

        if (!selection) return null;

        const cellEntry = state.nodes.above({
          at: selection,
          match: (node): node is Element =>
            ElementApi.isElement(node) &&
            node.type === 'tableCell' &&
            (node as { locked?: boolean }).locked === true,
        });

        return cellEntry ? (state.key(cellEntry[0]) ?? null) : null;
      });
    },
    {
      dependsOn: [
        'configuration',
        'properties',
        'structure',
        'replace',
        'selection',
      ],
    }
  );
  const canUnlockCell = lockedCellKey !== null && !ownLocked;
  const inheritedLock = locked && !ownLocked && !canUnlockCell;
  const lockShortcut = useFormatShortcut()('mod+shift+l');
  const lockTooltip = inheritedLock
    ? 'Locked by parent block'
    : canUnlockCell
      ? 'Unlock selected cell'
      : ownLocked
        ? lockShortcut
          ? `Unlock selected block (${lockShortcut.label})`
          : 'Unlock selected block'
        : lockShortcut
          ? `Lock selected block (${lockShortcut.label})`
          : 'Lock selected block';

  return (
    <Toolbar className="justify-between gap-2 border-b px-2 py-1">
      <ToolbarButton
        aria-keyshortcuts={
          inheritedLock || canUnlockCell
            ? undefined
            : lockShortcut?.ariaKeyShortcuts
        }
        aria-label={
          inheritedLock
            ? 'Locked by parent'
            : canUnlockCell
              ? 'Unlock cell'
              : ownLocked
                ? 'Unlock block'
                : 'Lock block'
        }
        disabled={inheritedLock}
        pressed={ownLocked || canUnlockCell}
        tooltip={lockTooltip}
        onClick={() => {
          editor.update((tx) => {
            if (canUnlockCell && lockedCellKey) {
              tx.plugin(BaseLockPlugin).unlock({ at: lockedCellKey });
            } else {
              tx.plugin(BaseLockPlugin).toggle();
            }
          });
        }}
      >
        {canUnlockCell || ownLocked ? (
          <LockOpenIcon className="size-4 shrink-0" />
        ) : (
          <LockIcon className="size-4 shrink-0" />
        )}
        <span>
          {canUnlockCell
            ? 'Unlock cell'
            : ownLocked
              ? 'Unlock block'
              : inheritedLock
                ? 'Locked by parent'
                : 'Lock block'}
        </span>
        {!inheritedLock && !canUnlockCell && lockShortcut && (
          <kbd className="ms-1 hidden rounded border border-border/80 bg-muted/60 px-1 py-0.5 font-sans text-[10px] leading-none font-medium text-muted-foreground sm:inline-block">
            {lockShortcut.label}
          </kbd>
        )}
      </ToolbarButton>

      <AIToolbarButton aria-label="Ask AI" tooltip="Ask AI">
        <PlateAiIcon className="size-4" />
        <span>Ask AI</span>
      </AIToolbarButton>
    </Toolbar>
  );
}

export default function LockDemo() {
  const editor = useCreateEditor({
    initialValue: lockValue,
    plugins: [
      ...AIKit,
      ...BasicNodesKit,
      ...TableKit,
      ...ListKit,
      ...SuggestionKit,
      ...MarkdownKit,
      ...FieldKit,
      ...DndKit,
      ...BlockMenuKit,
      ...LockKit,
    ],
  });

  return (
    <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
      <EditorFrame className="h-[540px]">
        <LockToolbar />
        <EditorContainer>
          <Editor
            className="ps-4 pe-4 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(24px,12.5%,64px),calc(50%-350px))]"
            variant="demo"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
