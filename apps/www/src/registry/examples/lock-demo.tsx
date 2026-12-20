'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import {
  type ElementNode,
  ElementApi,
  type Location,
  type NodeKey,
  RangeApi,
  SelectionApi,
} from 'platejs';
import { BaseLockPlugin } from 'platejs/lock';
import { LockPlugin } from 'platejs/lock/react';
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
  const lockPlugin = editor.plugin(LockPlugin);
  const lockKeys = lockPlugin.installed
    ? lockPlugin.shortcuts.toggle?.keys
    : undefined;
  const state = useEditorSelector(
    (currentEditor) => {
      const lock = currentEditor.plugin(BaseLockPlugin);

      if (!lock.installed) {
        return {
          allCells: false,
          allOwnLocked: false,
          eligibleKeys: [] as NodeKey[],
          inheritedLock: false,
        };
      }

      const targetKeys = currentEditor.read((view) => {
        const selection = view.selection.value();

        if (!selection) return [] as NodeKey[];

        const keys = new Set<NodeKey>();
        const promotedCellKeys = new Set<NodeKey>();
        const innerLockedCellKeys = new Set<NodeKey>();
        const addBlockEntry = (
          blockNode: ElementNode,
          blockPath: readonly number[]
        ) => {
          const blockKey = view.key(blockNode);
          const cellEntry =
            blockNode.type === 'tableCell'
              ? ([blockNode, blockPath] as const)
              : view.nodes.above({
                  at: blockPath,
                  match: (node): node is ElementNode =>
                    ElementApi.isElement(node) && node.type === 'tableCell',
                  mode: 'lowest',
                });
          const cellKey = cellEntry ? view.key(cellEntry[0]) : null;

          if ((blockNode as { locked?: boolean }).locked === true) {
            if (blockKey) keys.add(blockKey);
            if (cellKey && cellKey !== blockKey) {
              innerLockedCellKeys.add(cellKey);
            }

            return;
          }

          if (cellEntry) {
            const lockingAncestor = view.nodes.above({
              at: blockPath,
              match: (node): node is ElementNode =>
                ElementApi.isElement(node) &&
                (node as { locked?: boolean }).locked === true,
              mode: 'lowest',
            });

            if (
              lockingAncestor &&
              lockingAncestor[1].length > cellEntry[1].length
            ) {
              if (blockKey) keys.add(blockKey);
              if (cellKey) innerLockedCellKeys.add(cellKey);

              return;
            }

            if (cellKey) {
              keys.add(cellKey);
              promotedCellKeys.add(cellKey);
            }

            return;
          }

          if (blockKey) keys.add(blockKey);
        };
        const addBlock = (at: Location) => {
          const entry = view.nodes.above({
            at,
            match: (node): node is ElementNode =>
              ElementApi.isElement(node) && view.schema.isBlock(node),
            mode: 'lowest',
          });

          if (entry) addBlockEntry(entry[0], entry[1]);
        };

        if (SelectionApi.isGrid(selection)) {
          const grid = view.selection.grid(selection);

          if (!grid) return [] as NodeKey[];

          for (const cellPath of grid.cellPaths) {
            const entry = view.nodes.get(cellPath);

            if (
              entry &&
              ElementApi.isElement(entry[0]) &&
              view.schema.isBlock(entry[0])
            ) {
              const key = view.key(entry[0]);

              if (key) keys.add(key);
            }
          }

          return [...keys];
        }

        const selectedNodes = view.selection.nodes();

        if (selectedNodes.length > 0) {
          for (const [node, path] of selectedNodes) {
            if (ElementApi.isElement(node) && view.schema.isBlock(node)) {
              const key = view.key(node);

              if (key) keys.add(key);
            } else {
              addBlock(path);
            }
          }

          return [...keys];
        }

        const addRangeBlocks = (range: Location) => {
          if (RangeApi.isRange(range) && RangeApi.isExpanded(range)) {
            for (const [node, path] of view.nodes.blocks({
              at: range,
              mode: 'lowest',
            })) {
              addBlockEntry(node, path);
            }
          } else {
            addBlock(range);
          }
        };

        if (SelectionApi.isMultiRange(selection)) {
          for (const range of selection.ranges) {
            addRangeBlocks(range);
          }
        } else if (RangeApi.isRange(selection)) {
          addRangeBlocks(selection);
        }

        for (const cellKey of innerLockedCellKeys) {
          if (promotedCellKeys.has(cellKey)) keys.delete(cellKey);
        }

        return [...keys];
      });

      const eligibleKeys: NodeKey[] = [];
      let inheritedCount = 0;

      for (const key of targetKeys) {
        if (lock.read.isOwnLocked(key) || !lock.read.isLocked(key)) {
          eligibleKeys.push(key);
        } else {
          inheritedCount += 1;
        }
      }

      const allOwnLocked =
        eligibleKeys.length > 0 &&
        eligibleKeys.every((key) => lock.read.isOwnLocked(key));
      const allCells =
        eligibleKeys.length > 0 &&
        eligibleKeys.every((key) => {
          const entry = currentEditor.read.nodes.get(key);

          return (
            entry !== undefined &&
            ElementApi.isElement(entry[0]) &&
            entry[0].type === 'tableCell'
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
      dependsOn: [
        'configuration',
        'properties',
        'structure',
        'replace',
        'selection',
      ],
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
    <Toolbar className="justify-between gap-2 border-b px-2 py-1">
      <ToolbarButton
        aria-keyshortcuts={lockShortcut?.ariaKeyShortcuts}
        aria-label={baseLabel}
        disabled={disabled}
        pressed={allOwnLocked}
        tooltip={lockTooltip}
        onClick={() => {
          if (disabled) return;

          editor.update((tx) => {
            const lockTx = tx.plugin(BaseLockPlugin);

            for (const key of eligibleKeys) {
              if (allOwnLocked) lockTx.unlock({ at: key });
              else lockTx.lock({ at: key });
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
