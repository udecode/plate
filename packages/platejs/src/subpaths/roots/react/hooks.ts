import {
  type MouseEvent as ReactMouseEvent,
  type MouseEventHandler,
  useCallback,
  useMemo,
} from 'react';

import {
  allBlocks,
  type ElementNode,
  point,
  select,
  selectionOf,
} from '../../../core';
import { focusEditor, mountedOf } from '../../../dom';
import { useOptionalEditor } from '../../../react/context';
import { useElement, useNodeKey } from '../../../react/selectors';
import { DEFAULT_CHILD_ROOT_SLOT } from '../../nodes/react/hooks';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Resolves the scoped child root key for a nested editable slot on an element. */
export function useChildRoot(
  element?: ElementNode | null,
  slot: string = DEFAULT_CHILD_ROOT_SLOT
): string {
  const ctxElement = useElement();
  const nodeKey = useNodeKey();
  const targetElement = element ?? ctxElement;

  return useMemo(() => {
    if (!targetElement) {
      throw new Error(
        '`useChildRoot` must receive an element or be used inside an element renderer.'
      );
    }
    const record = targetElement as Readonly<Record<string, unknown>>;
    const childRoots = isRecord(record.childRoots) ? record.childRoots : null;
    const contentRoots = isRecord(record.contentRoots)
      ? record.contentRoots
      : null;
    const explicit =
      childRoots &&
      Object.hasOwn(childRoots, slot) &&
      typeof childRoots[slot] === 'string'
        ? childRoots[slot]
        : contentRoots &&
            Object.hasOwn(contentRoots, slot) &&
            typeof contentRoots[slot] === 'string'
          ? contentRoots[slot]
          : slot === DEFAULT_CHILD_ROOT_SLOT &&
              typeof record.childRoot === 'string'
            ? record.childRoot
            : null;
    if (explicit) {
      if (explicit === 'main') {
        throw new Error(
          'A child content root cannot target the primary document.'
        );
      }
      return explicit;
    }
    return `core:child:${String(nodeKey)}:${slot}`;
  }, [nodeKey, slot, targetElement]);
}

/** Options controlling enablement and selection behavior for root chrome handlers. */
export interface UseRootChromeOptions {
  readonly disabled?: boolean;
  readonly selection?: 'end' | 'restore';
}

/** Event handler props and root identifier returned by useRootChrome. */
export interface RootChromeController {
  readonly props: {
    readonly 'data-editor-root-chrome'?: string;
    readonly onMouseDownCapture: MouseEventHandler<HTMLElement>;
  };
  readonly root: string | undefined;
}

const CHROME_IGNORE_SELECTOR =
  'button, input, textarea, select, a, [role="button"], [data-foreign-surface], [data-editor-foreign-surface], [data-editor-root-chrome-ignore="true"]';

/** Creates pointer capture handlers so clicking blank root chrome focuses the target root. */
export function useRootChrome<const TRoot extends string = string>(
  root?: TRoot,
  { disabled = false, selection = 'restore' }: UseRootChromeOptions = {}
): RootChromeController {
  if (root === 'main') {
    throw new Error('Omit root to create chrome for the primary document.');
  }
  const editor = useOptionalEditor();

  const onMouseDownCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (disabled || event.defaultPrevented || event.button !== 0 || !editor) {
        return;
      }
      const rawTarget = event.target;
      const target =
        rawTarget instanceof Element
          ? rawTarget
          : rawTarget instanceof Node
            ? rawTarget.parentElement
            : null;
      if (!target || target.closest(CHROME_IGNORE_SELECTOR)) return;

      const mounted = mountedOf(editor, { root });
      if (!mounted) return;
      if (mounted.host.contains(target)) return;

      // native-override: focus target root and place caret at clicked chrome coordinates
      event.preventDefault();
      const hit = mounted.view.hit(event.clientX, event.clientY);
      if (hit) {
        editor.update((tx) => select(tx, hit), { save: false });
      } else if (selection === 'end' || !selectionOf(editor)) {
        const blocks = allBlocks(editor, root);
        const last = blocks.at(-1);
        if (last) {
          editor.update((tx) => select(tx, point(last.end, root)), {
            save: false,
          });
        }
      }
      focusEditor(editor, { root });
    },
    [disabled, editor, root, selection]
  );

  return useMemo(
    () => ({
      props: {
        ...(root ? { 'data-editor-root-chrome': root } : {}),
        onMouseDownCapture,
      },
      root,
    }),
    [onMouseDownCapture, root]
  );
}
