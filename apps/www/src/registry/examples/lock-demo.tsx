'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import {
  blocksIn,
  covered,
  type ElementNode,
  findAbove,
  hasPlugin,
  isElementNode,
  type NodeKey,
  nodeOf,
  pluginShortcuts,
  point,
  select,
  selectionOf,
} from 'platejs';
import { authoredEditor } from 'platejs/authored';
import {
  LockPlugin as CoreLockPlugin,
  isLocked,
  isOwnLocked,
  lockNodes,
  unlockNodes,
} from 'platejs/lock';
import { LockPlugin } from 'platejs/lock/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { AIKit } from '@/registry/components/editor/ai';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { BlockMenuKit } from '@/registry/components/editor/block-menu';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldKit } from '@/registry/components/editor/field';
import { FloatingToolbarKit } from '@/registry/components/editor/floating-toolbar-buttons';
import { ListKit } from '@/registry/components/editor/list';
import { LockKit } from '@/registry/components/editor/lock';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import { lockValue } from './values/lock-value';

function LockToolbar() {
  const editor = useEditor();
  const lockKeys = hasPlugin(editor, LockPlugin)
    ? pluginShortcuts(editor, LockPlugin).find(
        (shortcut) => shortcut.name === 'toggle'
      )?.keys
    : undefined;
  const state = useEditorSelector(
    (currentEditor) => {
      if (!hasPlugin(currentEditor, CoreLockPlugin)) {
        return {
          allCells: false,
          allOwnLocked: false,
          eligibleKeys: [] as NodeKey[],
          inheritedLock: false,
        };
      }

      const targetKeys = (() => {
        const view = currentEditor;
        const selection = selectionOf(view);

        if (!selection) return [] as NodeKey[];

        const keys = new Set<NodeKey>();
        const promotedCellKeys = new Set<NodeKey>();
        const innerLockedCellKeys = new Set<NodeKey>();
        const addBlockEntry = (
          blockKey: NodeKey,
          blockNode: ElementNode,
          blockPoint: ReturnType<typeof point>
        ) => {
          const cellEntry =
            blockNode.type === 'tableCell'
              ? { key: blockKey, node: blockNode }
              : findAbove(view, 'tableCell', blockPoint);
          const cellKey = cellEntry?.key ?? null;

          if ((blockNode as { locked?: boolean }).locked === true) {
            keys.add(blockKey);
            if (cellKey && cellKey !== blockKey) {
              innerLockedCellKeys.add(cellKey);
            }

            return;
          }

          if (cellKey) {
            keys.add(cellKey);
            promotedCellKeys.add(cellKey);
            return;
          }

          keys.add(blockKey);
        };

        if (selection.kind === 'grid') {
          const spans = covered(view.state);
          for (const cellSpan of spans) {
            const cell = findAbove(view, 'tableCell', cellSpan.anchor);
            if (cell) keys.add(cell.key);
          }

          return [...keys];
        }

        if (selection.kind === 'node') {
          for (const key of selection.keys) {
            keys.add(key);
          }

          return [...keys];
        }

        for (const block of blocksIn(view)) {
          addBlockEntry(block.key, block.node, point(block.start, block.root));
        }

        for (const cellKey of innerLockedCellKeys) {
          if (promotedCellKeys.has(cellKey)) keys.delete(cellKey);
        }

        return [...keys];
      })();

      const eligibleKeys: NodeKey[] = [];
      let inheritedCount = 0;

      for (const key of targetKeys) {
        if (isOwnLocked(currentEditor, key) || !isLocked(currentEditor, key)) {
          eligibleKeys.push(key);
        } else {
          inheritedCount += 1;
        }
      }

      const allOwnLocked =
        eligibleKeys.length > 0 &&
        eligibleKeys.every((key) => isOwnLocked(currentEditor, key));
      const allCells =
        eligibleKeys.length > 0 &&
        eligibleKeys.every((key) => {
          const node = nodeOf(currentEditor, key);

          return (
            node !== null && isElementNode(node) && node.type === 'tableCell'
          );
        });

      return {
        allCells,
        allOwnLocked,
        eligibleKeys,
        inheritedLock: eligibleKeys.length === 0 && inheritedCount > 0,
      };
    },
    {
      dependsOn: ['configuration', 'document', 'selection'],
      equalityFn: (left, right) =>
        left.allCells === right.allCells &&
        left.allOwnLocked === right.allOwnLocked &&
        left.inheritedLock === right.inheritedLock &&
        left.eligibleKeys.length === right.eligibleKeys.length &&
        left.eligibleKeys.every(
          (key, index) => key === right.eligibleKeys[index]
        ),
    }
  );
  const { allCells, allOwnLocked, eligibleKeys, inheritedLock } = state;
  const disabled = inheritedLock || eligibleKeys.length === 0;
  const lockShortcut = useFormatShortcut()(disabled ? undefined : lockKeys);
  const isMulti = eligibleKeys.length > 1;
  const noun = allCells ? (isMulti ? 'cells' : 'cell') : 'block';
  const baseLabel = inheritedLock
    ? 'Locked by parent'
    : allOwnLocked
      ? `Unlock ${noun}`
      : `Lock ${noun}`;
  const lockTooltip = inheritedLock
    ? 'Locked by parent block'
    : lockShortcut
      ? `${baseLabel} (${lockShortcut.label})`
      : baseLabel;

  return (
    <Toolbar
      className="gap-2 border-b px-4 py-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(24px,12.5%,64px),calc(50%-350px))]"
      data-editor-keep-selection-visible=""
    >
      <ToolbarButton
        aria-keyshortcuts={lockShortcut?.ariaKeyShortcuts}
        aria-label={baseLabel}
        disabled={disabled}
        pressed={allOwnLocked}
        tooltip={lockTooltip}
        onClick={() => {
          if (disabled) return;

          editor.update((tx) => {
            for (const key of eligibleKeys) {
              if (allOwnLocked) unlockNodes(tx, { at: key });
              else lockNodes(tx, { at: key });
            }
          });
        }}
      >
        {allOwnLocked ? (
          <LockOpenIcon className="size-4 shrink-0" />
        ) : (
          <LockIcon className="size-4 shrink-0" />
        )}
        <span>{baseLabel}</span>
        {lockShortcut && (
          <kbd className="ms-1 hidden rounded border border-border/80 bg-muted/60 px-1 py-0.5 font-sans text-[10px] leading-none font-medium text-muted-foreground sm:inline-block">
            {lockShortcut.label}
          </kbd>
        )}
      </ToolbarButton>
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
      ...FloatingToolbarKit,
      ...LockKit,
    ],
  });

  // Target §1 on load so the primary CTA starts active without focusing the DOM or opening mobile keyboards.
  React.useLayoutEffect(() => {
    const pt = editor.doc.point([2, 0], 0);
    if (pt) editor.update((tx) => select(tx, pt), { save: false });
  }, [editor]);

  return (
    <EditorRoot editor={authoredEditor(editor)}>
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
