'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import {
  AuthoredPolicyPort,
  type ElementNode,
  type Location,
  type NodeKey,
  focusEditor,
  isElementNode,
  isMultiRangeSelection,
  isRange,
  pluginShortcuts,
  rangeIsExpanded,
  getEditableElement,
  nodesGet,
  resolveDOMNode,
  rootGet,
  valueGet,
  nodeKey,
  nodesAbove,
  nodesBlocks,
  schemaGet,
  selectionGet,
  selectionNodeEntries,
  hasPlugin,
  provide,
  injectFacet,
  slotFacet,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import {
  LockPlugin as CoreLockPlugin,
  type LockRefusal,
  isLocked,
  isOwnLocked,
  lockNodes,
  subscribeLockRefusals,
  unlockNodes,
} from 'platejs/lock';
import { LockPlugin } from 'platejs/lock/react';
import {
  type Editor,
  useEditor,
  useEditorSelector,
  reactRenderFacet,
} from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';
import {
  TOOLBAR_DISABLED_CLASS,
  useToolbarOverlayButtonProps,
} from '@/registry/components/editor/toolbar-overlay';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

const TABLE_LOCK_BUTTON_CLASS =
  "inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md bg-transparent px-1.5 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none hover:bg-muted hover:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 size-10 min-h-10 min-w-10 touch-manipulation px-0 md:size-auto md:h-7 md:min-h-0 md:min-w-7 md:px-2.5 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:px-0";

const LOCK_REFUSAL_PULSE_MS = 420;
const LOCK_REFUSAL_TOAST_COOLDOWN_MS = 800;

const LOCKED_BLOCK_ICON_IMAGE =
  "url(\"data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='12'%20height='12'%20viewBox='0%200%2024%2024'%20fill='none'%20stroke='%23b45309'%20stroke-opacity='0.68'%20stroke-width='2.2'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Crect%20width='18'%20height='11'%20x='3'%20y='11'%20rx='2'%20ry='2'/%3E%3Cpath%20d='M7%2011V7a5%205%200%200%201%2010%200v4'/%3E%3C/svg%3E\")";

const LOCK_CONTENT_CLASS = [
  '[&_[data-editor-node=element][data-locked=true]:not(td,th,blockquote,[data-slot=clause])]:rounded-sm',
  '[&_[data-editor-node=element][data-locked=true]:not(td,th,blockquote,[data-slot=clause])]:-mx-2',
  '[&_[data-editor-node=element][data-locked=true]:not(td,th,blockquote,.editor-details,[data-slot=clause])]:px-2',
  '[&_.editor-details[data-editor-node=element][data-locked=true]]:ps-8',
  '[&_.editor-details[data-editor-node=element][data-locked=true]]:pe-2',
  '[&_blockquote[data-editor-node=element][data-locked=true]]:rounded-s-none',
  '[&_blockquote[data-editor-node=element][data-locked=true]]:rounded-e-sm',
  '[&_blockquote[data-editor-node=element][data-locked=true]]:-mx-2',
  '[&_blockquote[data-editor-node=element][data-locked=true]]:ps-6',
  '[&_blockquote[data-editor-node=element][data-locked=true]]:pe-2',
  '[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-amber-50/75',
  'dark:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-amber-950/25',
  'max-sm:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:pe-7',
  'max-sm:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-(image:--lock-corner-icon)',
  'max-sm:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-[length:12px_12px]',
  'max-sm:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-[position:right_6px_top_6px]',
  'max-sm:rtl:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-[position:left_6px_top_6px]',
  'max-sm:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-no-repeat',
  '[@media(hover:none)]:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:pe-7',
  '[@media(hover:none)]:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-(image:--lock-corner-icon)',
  '[@media(hover:none)]:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-[length:12px_12px]',
  '[@media(hover:none)]:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-[position:right_6px_top_6px]',
  '[@media(hover:none)]:rtl:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-[position:left_6px_top_6px]',
  '[@media(hover:none)]:[&_[data-editor-node=element][data-locked=true]:not(td,th,[data-slot=clause])]:bg-no-repeat',
  '[&_[data-lock-refused=true]:not(blockquote)]:rounded-sm',
  '[&_blockquote[data-lock-refused=true]]:rounded-s-none',
  '[&_blockquote[data-lock-refused=true]]:rounded-e-sm',
  '[&_[data-lock-refused=true]]:bg-amber-100/80',
  'dark:[&_[data-lock-refused=true]]:bg-amber-900/35',
  '[&_[data-lock-refused=true]]:ring-2',
  '[&_[data-lock-refused=true]]:ring-inset',
  '[&_[data-lock-refused=true]]:ring-amber-500/50',
  '[&_[data-lock-refused=true]]:transition-[box-shadow,background-color]',
  '[&_[data-lock-refused=true]]:duration-200',
].join(' ');

export type LockKitOptions = Readonly<{
  /**
   * Show a one-click Unlock action button inside the lock refusal toast when
   * the editor is writable, not in Suggesting mode, and permits unlocking.
   * Disable in server-governed editors where `onAdmit` restricts lock toggles.
   *
   * @default true
   */
  unlockAction?: boolean;
}>;

const isInheritedSelectionRefusal = (
  editor: ReturnType<typeof useEditor>,
  ownLockedKeys: readonly NodeKey[]
): boolean => {
  const state = editor;
  const selection = selectionGet(state);

  if (!selection) return false;

  const ownLockedSet = new Set(ownLockedKeys.map(String));
  const selectedKeys = new Set<NodeKey>();
  const addLowestBlock = (at: Location) => {
    const entry = nodesAbove(state, {
      at,
      match: (node): node is ElementNode =>
        isElementNode(node) && schemaGet(state).isBlock(node),
      mode: 'lowest',
    });

    if (entry) {
      const key = nodeKey(state, entry[0]);

      if (key) selectedKeys.add(key);
    }
  };
  const addRangeBlocks = (range: Location) => {
    if (isRange(range) && rangeIsExpanded(range)) {
      for (const [node] of nodesBlocks(state, {
        at: range,
        mode: 'lowest',
      })) {
        const key = nodeKey(state, node);

        if (key) selectedKeys.add(key);
      }
    } else {
      addLowestBlock(range);
    }
  };

  const selectedNodes = selectionNodeEntries(state);

  if (selectedNodes.length > 0) {
    for (const [node, path] of selectedNodes) {
      if (isElementNode(node) && schemaGet(state).isBlock(node)) {
        const key = nodeKey(state, node);

        if (key) selectedKeys.add(key);
      } else {
        addLowestBlock(path);
      }
    }
  } else if (isMultiRangeSelection(selection)) {
    for (const range of selection.ranges) {
      addRangeBlocks(range);
    }
  } else if (isRange(selection)) {
    addRangeBlocks(selection);
  }

  if (selectedKeys.size === 0) return false;

  for (const key of selectedKeys) {
    if (ownLockedSet.has(String(key))) return false;

    const hasStrictLockedAncestor = Boolean(
      nodesAbove(state, {
        at: key,
        match: (node): node is ElementNode => {
          if (!isElementNode(node)) return false;
          const ancestorKey = nodeKey(state, node);

          return (
            ancestorKey !== null &&
            ancestorKey !== key &&
            ownLockedSet.has(String(ancestorKey))
          );
        },
      })
    );

    if (!hasStrictLockedAncestor) return false;
  }

  return true;
};

const nodeAtPath = (
  nodes: readonly unknown[],
  path: readonly number[]
): unknown => {
  let current: unknown = nodes[path[0]];

  for (let index = 1; index < path.length; index += 1) {
    if (!isElementNode(current)) return undefined;
    current = current.children[path[index]];
  }

  return current;
};

function LockRefusals({ unlockAction = true }: LockKitOptions) {
  const editor = useEditor();
  const activeToastIdRef = React.useRef<string | null>(null);
  const toastSeqRef = React.useRef(0);
  const lastToastAtRef = React.useRef(0);
  const lastToastKeyRef = React.useRef('');
  const pulseTimerRef = React.useRef<ReturnType<
    typeof globalThis.setTimeout
  > | null>(null);
  const pulsedElementsRef = React.useRef<HTMLElement[]>([]);

  React.useEffect(() => {
    if (!hasPlugin(editor, CoreLockPlugin)) return undefined;

    const clearPulse = () => {
      if (pulseTimerRef.current !== null) {
        globalThis.clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = null;
      }
      for (const el of pulsedElementsRef.current) {
        el.removeAttribute('data-lock-refused');
      }
      pulsedElementsRef.current = [];
    };

    const isSuggestingMode = () => {
      if (!hasPlugin(editor, AuthoredPlugin)) return false;

      const view = authoredView(editor);

      return 'intent' in view && view.intent === 'propose';
    };

    const unsubscribe = subscribeLockRefusals(
      editor,
      (refusal: LockRefusal) => {
        const editable = getEditableElement(editor);

        if (!editable) return;

        const rawKeys = (refusal.blockingKeys ?? []) as readonly NodeKey[];
        const targetElements: HTMLElement[] = [];
        const viewRoot = editor.state.root;
        const rootChildren = viewRoot
          ? rootGet(editor, viewRoot)
          : valueGet(editor).children;
        let ownsBlockedNode = rawKeys.length === 0;

        for (const key of rawKeys) {
          const entry = nodesGet(editor, key);

          if (!entry) continue;

          if (nodeAtPath(rootChildren, entry[1]) === entry[0]) {
            ownsBlockedNode = true;
          }

          const domNode = resolveDOMNode(editor, entry[0]);

          if (domNode instanceof HTMLElement && editable.contains(domNode)) {
            ownsBlockedNode = true;
            targetElements.push(domNode);
          }
        }

        // Scope refusal feedback to the editable whose root owns the blocked nodes
        // so off-screen virtualized blocks still toast while sibling roots stay quiet.
        if (!ownsBlockedNode) return;

        if (targetElements.length > 0) {
          clearPulse();
          for (const el of targetElements) {
            el.setAttribute('data-lock-refused', 'true');
          }
          pulsedElementsRef.current = targetElements;
          pulseTimerRef.current = globalThis.setTimeout(
            clearPulse,
            LOCK_REFUSAL_PULSE_MS
          );
        }

        const refusalOwnLockedKeys = rawKeys.filter((key) =>
          isOwnLocked(editor, key)
        );
        const allLockedCells =
          refusalOwnLockedKeys.length > 0 &&
          refusalOwnLockedKeys.every((key) => {
            const entry = nodesGet(editor, key);

            return (
              entry !== undefined &&
              isElementNode(entry[0]) &&
              entry[0].type === 'tableCell'
            );
          });
        const inheritedLock =
          !allLockedCells &&
          (refusalOwnLockedKeys.length > 0
            ? isInheritedSelectionRefusal(editor, refusalOwnLockedKeys)
            : isLocked(editor) && !isOwnLocked(editor));
        const message = allLockedCells
          ? 'This cell is locked.'
          : inheritedLock
            ? 'Locked by parent block.'
            : 'This block is locked.';
        const toastKey = `${message}:${refusalOwnLockedKeys.join(',')}`;
        const now = Date.now();

        if (
          lastToastKeyRef.current === toastKey &&
          now - lastToastAtRef.current < LOCK_REFUSAL_TOAST_COOLDOWN_MS
        ) {
          return;
        }
        lastToastAtRef.current = now;
        lastToastKeyRef.current = toastKey;

        const canOfferUnlock =
          unlockAction &&
          refusalOwnLockedKeys.length > 0 &&
          refusalOwnLockedKeys.length === rawKeys.length &&
          !editor.state.readOnly &&
          !isSuggestingMode() &&
          editor.can((tx) => {
            for (const key of refusalOwnLockedKeys) {
              unlockNodes(tx, { at: key });
            }
          });

        if (activeToastIdRef.current !== null) {
          toast.dismiss(activeToastIdRef.current);
        }
        const nextToastId = `lock-refusal-${(toastSeqRef.current += 1)}`;
        activeToastIdRef.current = nextToastId;

        toast.info(message, {
          action: canOfferUnlock
            ? {
                label: inheritedLock ? 'Unlock parent' : 'Unlock',
                onClick: () => {
                  if (editor.state.readOnly || isSuggestingMode()) return;

                  const liveKeys = refusalOwnLockedKeys.filter(
                    (key) =>
                      Boolean(nodesGet(editor, key)) && isOwnLocked(editor, key)
                  );

                  if (liveKeys.length === 0) return;

                  editor.update((tx) => {
                    for (const key of liveKeys) {
                      unlockNodes(tx, { at: key });
                    }
                  });
                },
              }
            : undefined,
          id: nextToastId,
        });
      }
    );

    return () => {
      unsubscribe();
      clearPulse();
    };
  }, [editor, unlockAction]);

  return null;
}

export const createLockKit = (options: LockKitOptions = {}) => {
  const { unlockAction = true } = options;

  function LockAfterEditable() {
    return <LockRefusals unlockAction={unlockAction} />;
  }

  return [
    LockPlugin,
    provide(injectFacet, {
      inject: {
        isBlock: true,
        nodeProps: {
          nodeKey: 'locked',
          transformProps: ({
            element,
            nodeValue,
          }: {
            element?: { type: string };
            nodeValue?: unknown;
          }) =>
            nodeValue === true &&
            element &&
            element.type !== 'tableCell' &&
            element.type !== 'clause'
              ? { 'data-locked': 'true' }
              : {},
        },
      },
      pluginKey: LockPlugin.key,
    }),
    provide(reactRenderFacet, {
      pluginKey: LockPlugin.key,
      render: {
        contentAttributes: {
          className: LOCK_CONTENT_CLASS,
          style: {
            '--lock-corner-icon': LOCKED_BLOCK_ICON_IMAGE,
          },
        },
      },
      type: LockPlugin.key,
    }),
    provide(slotFacet, {
      component: LockAfterEditable,
      name: 'afterEditable',
      pluginKey: LockPlugin.key,
    }),
    provide(slotFacet, {
      component: {
        kind: 'lock',
        render: (ctx: {
          readonly disabled?: boolean;
          readonly getSelectedCellKeys?: (
            current: Editor
          ) => readonly NodeKey[];
          readonly tableKey: NodeKey;
        }) =>
          ctx.disabled || !ctx.getSelectedCellKeys ? null : (
            <TableCellLockToolbarButton
              getSelectedCellKeys={ctx.getSelectedCellKeys}
              tableNodeKey={ctx.tableKey}
            />
          ),
      },
      name: 'table.toolbar',
      pluginKey: LockPlugin.key,
    }),
  ];
};

function TableCellLockToolbarButton({
  getSelectedCellKeys,
  tableNodeKey,
}: Readonly<{
  getSelectedCellKeys: (current: Editor) => readonly NodeKey[];
  tableNodeKey: NodeKey;
}>) {
  const editor = useEditor();
  const lockKeys = hasPlugin(editor, 'lock')
    ? pluginShortcuts(editor, 'lock').toggle?.keys
    : undefined;
  const snapshot = useEditorSelector(
    (current) => {
      if (!hasPlugin(current, 'lock')) return null;

      const cellKeys = getSelectedCellKeys(current);
      if (cellKeys.length === 0) return null;

      const selectedNodes = selectionNodeEntries(current);
      if (selectedNodes.some(([node]) => current.key(node) === tableNodeKey)) {
        return null;
      }

      const eligibleKeys: NodeKey[] = [];
      let inheritedCount = 0;

      for (const key of cellKeys) {
        if (isOwnLocked(current, key) || !isLocked(current, key)) {
          eligibleKeys.push(key);
        } else {
          inheritedCount += 1;
        }
      }
      const authoredIntent = hasPlugin(current, 'authored')
        ? (current.getPort(AuthoredPolicyPort)?.getView().intent ?? null)
        : null;

      if (eligibleKeys.length === 0) {
        return {
          allOwnLocked: false,
          authoredIntent,
          eligibleKeys,
          inherited: inheritedCount > 0,
          readOnly: current.state.readOnly,
        };
      }

      const allOwnLocked = eligibleKeys.every((key) =>
        isOwnLocked(current, key)
      );

      return {
        allOwnLocked,
        authoredIntent,
        eligibleKeys,
        inherited: false,
        readOnly: current.state.readOnly,
      };
    },
    {
      dependsOn: [
        'configuration',
        'properties',
        'structure',
        'selection',
        'replace',
        'readOnly',
        'authored',
      ],
      equalityFn: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.allOwnLocked === right.allOwnLocked &&
          left.authoredIntent === right.authoredIntent &&
          left.inherited === right.inherited &&
          left.readOnly === right.readOnly &&
          left.eligibleKeys.length === right.eligibleKeys.length &&
          left.eligibleKeys.every(
            (key, index) => key === right.eligibleKeys[index]
          )),
    }
  );

  const canToggle = React.useMemo(() => {
    if (
      !snapshot ||
      snapshot.inherited ||
      snapshot.readOnly ||
      snapshot.eligibleKeys.length === 0
    ) {
      return false;
    }

    return editor.can((tx) => {
      for (const key of snapshot.eligibleKeys) {
        if (snapshot.allOwnLocked) unlockNodes(tx, { at: key });
        else lockNodes(tx, { at: key });
      }
    });
  }, [editor, snapshot]);

  const disabled = !snapshot || snapshot.inherited || !canToggle;
  const lockShortcut = useFormatShortcut()(disabled ? undefined : lockKeys);
  const overlayButtonProps = useToolbarOverlayButtonProps({ disabled });

  if (!snapshot) return null;

  const isMulti = snapshot.eligibleKeys.length > 1;
  const baseLabel = snapshot.inherited
    ? 'Locked by parent'
    : snapshot.allOwnLocked
      ? isMulti
        ? 'Unlock cells'
        : 'Unlock cell'
      : isMulti
        ? 'Lock cells'
        : 'Lock cell';
  const tooltip = lockShortcut
    ? `${baseLabel} (${lockShortcut.label})`
    : baseLabel;

  return (
    <button
      aria-keyshortcuts={lockShortcut?.ariaKeyShortcuts}
      aria-label={baseLabel}
      aria-pressed={snapshot.allOwnLocked}
      className={cn(TABLE_LOCK_BUTTON_CLASS, TOOLBAR_DISABLED_CLASS)}
      data-state={snapshot.allOwnLocked ? 'on' : 'off'}
      disabled={disabled}
      title={tooltip}
      type="button"
      onClick={() => {
        if (disabled || snapshot.eligibleKeys.length === 0) return;

        editor.update((tx) => {
          for (const key of snapshot.eligibleKeys) {
            if (snapshot.allOwnLocked) unlockNodes(tx, { at: key });
            else lockNodes(tx, { at: key });
          }
        });
        focusEditor(editor);
      }}
      {...overlayButtonProps}
    >
      {snapshot.allOwnLocked ? <LockOpenIcon /> : <LockIcon />}
    </button>
  );
}

export const LockKit = createLockKit();
