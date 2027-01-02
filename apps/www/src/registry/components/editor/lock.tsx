'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import {
  blockOf,
  blocksIn,
  chainAt,
  contributionFacet,
  elementOf,
  ends,
  hasPlugin,
  injectFacet,
  isCollapsed,
  isElementNode,
  nodeOf,
  type NodeKey,
  pluginShortcuts,
  point,
  provide,
  rangeOf,
  selectionOf,
  type Span,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import { focusEditor, getEditableElement, resolveDOMNode } from 'platejs/dom';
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
  slotView,
  type Editor,
  useEditor,
  useEditorSelector,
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
  const selection = selectionOf(editor);

  if (!selection) return false;

  const ownLockedSet = new Set(ownLockedKeys.map(String));
  const selectedKeys = new Set<NodeKey>();
  const addRangeBlocks = (range: Span) => {
    if (!isCollapsed(range)) {
      for (const block of blocksIn(editor, range)) {
        selectedKeys.add(block.key);
      }
    } else {
      const { from, root } = ends(range);
      const block = blockOf(editor, point(from, root));
      if (block) selectedKeys.add(block.key);
    }
  };

  if (selection.kind === 'node') {
    for (const key of selection.keys) {
      selectedKeys.add(key);
    }
  } else if (selection.kind === 'multi-range') {
    for (const range of selection.ranges) {
      addRangeBlocks(range);
    }
  } else {
    const range = rangeOf(selection);
    if (range) addRangeBlocks(range);
  }

  if (selectedKeys.size === 0) return false;

  for (const key of selectedKeys) {
    if (ownLockedSet.has(String(key))) return false;

    const el = elementOf(editor, key);
    if (!el) return false;

    const hasStrictLockedAncestor = chainAt(editor, point(el.at, el.root)).some(
      (ancestor) =>
        ancestor.key !== key && ownLockedSet.has(String(ancestor.key))
    );

    if (!hasStrictLockedAncestor) return false;
  }

  return true;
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
        let ownsBlockedNode = rawKeys.length === 0;

        for (const key of rawKeys) {
          if (nodeOf(editor, key)) {
            ownsBlockedNode = true;
          }

          const domNode = resolveDOMNode(editor, key);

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
            const node = nodeOf(editor, key);

            return (
              node !== null && isElementNode(node) && node.type === 'tableCell'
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
          !editor.readOnly &&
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
                  if (editor.readOnly || isSuggestingMode()) return;

                  const liveKeys = refusalOwnLockedKeys.filter(
                    (key) =>
                      Boolean(nodeOf(editor, key)) && isOwnLocked(editor, key)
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
    provide(injectFacet, (node, spec) =>
      node.locked === true &&
      node.type !== 'tableCell' &&
      node.type !== 'clause'
        ? {
            ...spec,
            attrs: { ...spec.attrs, 'data-locked': 'true' },
          }
        : spec
    ),
    slotView('afterEditable', LockAfterEditable),
    provide(contributionFacet, {
      id: 'table.toolbar',
      pluginKey: LockPlugin.key,
      value: {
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
    ? pluginShortcuts(editor, 'lock').find(
        (shortcut) => shortcut.name === 'toggle'
      )?.keys
    : undefined;
  const snapshot = useEditorSelector(
    (current) => {
      if (!hasPlugin(current, 'lock')) return null;

      const cellKeys = getSelectedCellKeys(current);
      if (cellKeys.length === 0) return null;

      const selection = selectionOf(current);
      if (selection?.kind === 'node' && selection.keys.includes(tableNodeKey)) {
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
      const authoredIntent = hasPlugin(current, AuthoredPlugin)
        ? authoredView(current).intent
        : null;

      if (eligibleKeys.length === 0) {
        return {
          allOwnLocked: false,
          authoredIntent,
          eligibleKeys,
          inherited: inheritedCount > 0,
          readOnly: current.readOnly,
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
        readOnly: current.readOnly,
      };
    },
    {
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
