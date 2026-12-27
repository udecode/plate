'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import {
  type ElementNode,
  type Location,
  type NodeKey,
  isElementNode,
  isGridSelection,
  isMultiRangeSelection,
  isRange,
  rangeIsExpanded,
  nodesGet,
  nodeKey,
  nodesAbove,
  nodesBlocks,
  schemaGet,
  selectionGet,
  selectionGridCells,
  selectionNodeEntries,
  hasPlugin,
  pluginShortcuts,
} from 'platejs';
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

const INITIAL_LOCK_SELECTION = {
  anchor: { offset: 0, path: [2, 0] },
  focus: { offset: 0, path: [2, 0] },
};

function LockToolbar() {
  const editor = useEditor();
  const lockKeys = hasPlugin(editor, LockPlugin)
    ? pluginShortcuts(editor, LockPlugin).toggle?.keys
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
        const selection = selectionGet(view);

        if (!selection) return [] as NodeKey[];

        const keys = new Set<NodeKey>();
        const promotedCellKeys = new Set<NodeKey>();
        const innerLockedCellKeys = new Set<NodeKey>();
        const addBlockEntry = (
          blockNode: ElementNode,
          blockPath: readonly number[]
        ) => {
          const blockKey = nodeKey(view, blockNode);
          const cellEntry =
            blockNode.type === 'tableCell'
              ? ([blockNode, blockPath] as const)
              : nodesAbove(view, {
                  at: blockPath,
                  match: (node): node is ElementNode =>
                    isElementNode(node) && node.type === 'tableCell',
                  mode: 'lowest',
                });
          const cellKey = cellEntry ? nodeKey(view, cellEntry[0]) : null;

          if ((blockNode as { locked?: boolean }).locked === true) {
            if (blockKey) keys.add(blockKey);
            if (cellKey && cellKey !== blockKey) {
              innerLockedCellKeys.add(cellKey);
            }

            return;
          }

          if (cellEntry) {
            const lockingAncestor = nodesAbove(view, {
              at: blockPath,
              match: (node): node is ElementNode =>
                isElementNode(node) &&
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
          const entry = nodesAbove(view, {
            at,
            match: (node): node is ElementNode =>
              isElementNode(node) && schemaGet(view).isBlock(node),
            mode: 'lowest',
          });

          if (entry) addBlockEntry(entry[0], entry[1]);
        };

        if (isGridSelection(selection)) {
          const grid = selectionGridCells(view, selection);

          if (!grid) return [] as NodeKey[];

          for (const cellPath of grid.cellPaths) {
            const entry = nodesGet(view, cellPath);

            if (
              entry &&
              isElementNode(entry[0]) &&
              schemaGet(view).isBlock(entry[0])
            ) {
              const key = nodeKey(view, entry[0]);

              if (key) keys.add(key);
            }
          }

          return [...keys];
        }

        const selectedNodes = selectionNodeEntries(view);

        if (selectedNodes.length > 0) {
          for (const [node, path] of selectedNodes) {
            if (isElementNode(node) && schemaGet(view).isBlock(node)) {
              const key = nodeKey(view, node);

              if (key) keys.add(key);
            } else {
              addBlock(path);
            }
          }

          return [...keys];
        }

        const addRangeBlocks = (range: Location) => {
          if (isRange(range) && rangeIsExpanded(range)) {
            for (const [node, path] of nodesBlocks(view, {
              at: range,
              mode: 'lowest',
            })) {
              addBlockEntry(node, path);
            }
          } else {
            addBlock(range);
          }
        };

        if (isMultiRangeSelection(selection)) {
          for (const range of selection.ranges) {
            addRangeBlocks(range);
          }
        } else if (isRange(selection)) {
          addRangeBlocks(selection);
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
          const entry = nodesGet(currentEditor, key);

          return (
            entry !== undefined &&
            isElementNode(entry[0]) &&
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
    // Target §1 on load so the primary CTA starts active without focusing the DOM or opening mobile keyboards.
    initialSelection: INITIAL_LOCK_SELECTION,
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
