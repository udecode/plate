'use client';

import {
  type DecorationAttributes,
  ElementApi,
  RangeApi,
  SelectionApi,
  type Element,
  type Location,
  type NodeKey,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import { LockPlugin } from 'platejs/lock/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

const LOCK_REFUSAL_PULSE_MS = 420;
const LOCK_REFUSAL_TOAST_COOLDOWN_MS = 800;

const LOCKED_BLOCK_ICON_IMAGE =
  "url(\"data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='12'%20height='12'%20viewBox='0%200%2024%2024'%20fill='none'%20stroke='%23b45309'%20stroke-opacity='0.68'%20stroke-width='2.2'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Crect%20width='18'%20height='11'%20x='3'%20y='11'%20rx='2'%20ry='2'/%3E%3Cpath%20d='M7%2011V7a5%205%200%200%201%2010%200v4'/%3E%3C/svg%3E\")";

const LOCK_CONTENT_CLASS = [
  '[&_[data-editor-node=element][data-locked=true]:not(td,th,blockquote,[data-slot=clause])]:rounded-sm',
  '[&_[data-editor-node=element][data-locked=true]:not(td,th,blockquote,[data-slot=clause])]:-mx-2',
  '[&_[data-editor-node=element][data-locked=true]:not(td,th,blockquote,[data-slot=clause])]:px-2',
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

const LOCK_SYNC_DEPENDENCIES = ['properties', 'structure', 'replace'] as const;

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

const collectOwnLockedKeysInRoot = (
  nodes: readonly unknown[],
  keyOf: (node: Element) => NodeKey | null,
  out: Set<NodeKey>
): void => {
  for (const node of nodes) {
    if (!ElementApi.isElement(node)) continue;

    if ((node as { locked?: boolean }).locked === true) {
      const key = keyOf(node);

      if (key) out.add(key);
    }

    collectOwnLockedKeysInRoot(node.children, keyOf, out);
  }
};

const isInheritedSelectionRefusal = (
  editor: ReturnType<typeof useEditor>,
  ownLockedKeys: readonly NodeKey[]
): boolean =>
  editor.read((state) => {
    const selection = state.selection();

    if (!selection) return false;

    const ownLockedSet = new Set<NodeKey>(ownLockedKeys);
    const selectedKeys = new Set<NodeKey>();
    const addLowestBlock = (at: Location) => {
      const entry = state.nodes.above({
        at,
        match: (node): node is Element =>
          ElementApi.isElement(node) && state.schema.isBlock(node),
        mode: 'lowest',
      });

      if (entry) {
        const key = state.key(entry[0]);

        if (key) selectedKeys.add(key);
      }
    };
    const addRangeBlocks = (range: Location) => {
      if (RangeApi.isRange(range) && RangeApi.isExpanded(range)) {
        for (const [node] of state.nodes.blocks({
          at: range,
          mode: 'lowest',
        })) {
          const key = state.key(node);

          if (key) selectedKeys.add(key);
        }
      } else {
        addLowestBlock(range);
      }
    };

    const selectedNodes = state.selection.nodes();

    if (selectedNodes.length > 0) {
      for (const [node, path] of selectedNodes) {
        if (ElementApi.isElement(node) && state.schema.isBlock(node)) {
          const key = state.key(node);

          if (key) selectedKeys.add(key);
        } else {
          addLowestBlock(path);
        }
      }
    } else if (SelectionApi.isMultiRange(selection)) {
      for (const range of selection.ranges) {
        addRangeBlocks(range);
      }
    } else if (RangeApi.isRange(selection)) {
      addRangeBlocks(selection);
    }

    if (selectedKeys.size === 0) return false;

    for (const key of selectedKeys) {
      if (ownLockedSet.has(key)) return false;

      const hasStrictLockedAncestor = Boolean(
        state.nodes.above({
          at: key,
          match: (node): node is Element => {
            if (!ElementApi.isElement(node)) return false;
            const ancestorKey = state.key(node);

            return (
              ancestorKey !== null &&
              ancestorKey !== key &&
              ownLockedSet.has(ancestorKey)
            );
          },
        })
      );

      if (!hasStrictLockedAncestor) return false;
    }

    return true;
  });

const nodeAtPath = (
  nodes: readonly unknown[],
  path: readonly number[]
): unknown => {
  let current: unknown = nodes[path[0]];

  for (let index = 1; index < path.length; index += 1) {
    if (!ElementApi.isElement(current)) return undefined;
    current = current.children[path[index]];
  }

  return current;
};

function LockRefusals({ unlockAction = true }: LockKitOptions) {
  const editor = useEditor();
  const lastToastAtRef = React.useRef(0);
  const lastToastKeyRef = React.useRef('');
  const pulseTimerRef = React.useRef<ReturnType<
    typeof globalThis.setTimeout
  > | null>(null);
  const pulsedElementsRef = React.useRef<HTMLElement[]>([]);
  const stampedElementsRef = React.useRef<Set<HTMLElement>>(new Set());

  const ownLockedKeys = useEditorSelector(
    editor,
    (currentEditor) => {
      const root = currentEditor.read.view.root();
      const children = root
        ? currentEditor.read.root(root)
        : currentEditor.read.value().children;
      const keys = new Set<NodeKey>();

      collectOwnLockedKeysInRoot(
        children,
        (node) => currentEditor.key(node),
        keys
      );

      return [...keys];
    },
    {
      dependsOn: LOCK_SYNC_DEPENDENCIES,
      equalityFn: (left, right) => {
        if (left === right) return true;
        if (left.length !== right.length) return false;

        return left.every((key, index) => key === right[index]);
      },
    }
  );

  React.useLayoutEffect(() => {
    const editable = editor.api.dom.editable();

    if (!editable) {
      for (const el of stampedElementsRef.current) {
        el.removeAttribute('data-locked');
      }
      stampedElementsRef.current.clear();

      return undefined;
    }

    const syncLockedAttributes = () => {
      const lockedElements = new Set<HTMLElement>();

      for (const key of ownLockedKeys) {
        const entry = editor.read.nodes.get(key);

        if (!entry || !ElementApi.isElement(entry[0])) continue;
        if (entry[0].type === 'tableCell') continue;

        const domNode = editor.api.dom.resolveDOMNode(entry[0]);

        if (
          domNode instanceof HTMLElement &&
          editable.contains(domNode) &&
          domNode.dataset.slot !== 'clause'
        ) {
          lockedElements.add(domNode);
          if (domNode.getAttribute('data-locked') !== 'true') {
            domNode.setAttribute('data-locked', 'true');
          }
        }
      }

      for (const el of stampedElementsRef.current) {
        if (!lockedElements.has(el)) {
          el.removeAttribute('data-locked');
        }
      }
      stampedElementsRef.current = lockedElements;
    };

    syncLockedAttributes();

    if (ownLockedKeys.length === 0 || typeof MutationObserver === 'undefined') {
      return undefined;
    }

    let disposed = false;
    let scheduled = false;
    const observer = new MutationObserver((mutations) => {
      let addedElement = false;

      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === 1) {
            addedElement = true;
            break;
          }
        }
        if (addedElement) break;
      }

      if (!addedElement || scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (!disposed) {
          syncLockedAttributes();
        }
      });
    });

    observer.observe(editable, { childList: true, subtree: true });

    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [editor, ownLockedKeys]);

  React.useEffect(
    () => () => {
      for (const el of stampedElementsRef.current) {
        el.removeAttribute('data-locked');
      }
      stampedElementsRef.current.clear();
    },
    []
  );

  React.useEffect(() => {
    const lock = editor.plugin(BaseLockPlugin);

    if (!lock.installed) return undefined;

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
      const authored = editor.plugin(AuthoredPlugin);

      if (!authored.installed) return false;

      const view = authored.read.view();

      return 'intent' in view && view.intent === 'propose';
    };

    const unsubscribe = lock.api.subscribeRefusals((refusal) => {
      const editable = editor.api.dom.editable();

      if (!editable) return;

      const rawKeys = (refusal.blockingKeys ?? []) as readonly NodeKey[];
      const targetElements: HTMLElement[] = [];
      const viewRoot = editor.read.view.root();
      const rootChildren = viewRoot
        ? editor.read.root(viewRoot)
        : editor.read.value().children;
      let ownsBlockedNode = rawKeys.length === 0;

      for (const key of rawKeys) {
        const entry = editor.read.nodes.get(key);

        if (!entry) continue;

        if (nodeAtPath(rootChildren, entry[1]) === entry[0]) {
          ownsBlockedNode = true;
        }

        const domNode = editor.api.dom.resolveDOMNode(entry[0]);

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
        lock.read.isOwnLocked(key)
      );
      const allLockedCells =
        refusalOwnLockedKeys.length > 0 &&
        refusalOwnLockedKeys.every((key) => {
          const entry = editor.read.nodes.get(key);

          return (
            entry !== undefined &&
            ElementApi.isElement(entry[0]) &&
            entry[0].type === 'tableCell'
          );
        });
      const inheritedLock =
        !allLockedCells &&
        (refusalOwnLockedKeys.length > 0
          ? isInheritedSelectionRefusal(editor, refusalOwnLockedKeys)
          : lock.read.isLocked() && !lock.read.isOwnLocked());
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
        !editor.read.view.isReadOnly() &&
        !isSuggestingMode() &&
        editor.can((tx) => {
          const lockTx = tx.plugin(BaseLockPlugin);

          for (const key of refusalOwnLockedKeys) {
            lockTx.unlock({ at: key });
          }
        });

      toast.info(message, {
        action: canOfferUnlock
          ? {
              label: inheritedLock ? 'Unlock parent' : 'Unlock',
              onClick: () => {
                if (editor.read.view.isReadOnly() || isSuggestingMode()) return;

                const liveKeys = refusalOwnLockedKeys.filter(
                  (key) =>
                    Boolean(editor.read.nodes.get(key)) &&
                    lock.read.isOwnLocked(key)
                );

                if (liveKeys.length === 0) return;

                editor.update((tx) => {
                  const lockTx = tx.plugin(BaseLockPlugin);

                  for (const key of liveKeys) {
                    lockTx.unlock({ at: key });
                  }
                });
              },
            }
          : undefined,
        id: 'lock-refusal',
      });
    });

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
    LockPlugin.configure({
      render: {
        contentAttributes: {
          className: LOCK_CONTENT_CLASS,
          style: {
            '--lock-corner-icon': LOCKED_BLOCK_ICON_IMAGE,
          } as NonNullable<DecorationAttributes['style']>,
        },
      },
      slots: {
        afterEditable: LockAfterEditable,
      },
    }),
  ];
};

export const LockKit = createLockKit();
