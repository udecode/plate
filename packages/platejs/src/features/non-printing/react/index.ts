import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';

import {
  definePlugin,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isInline,
  isTextblock,
  isTextNode,
  type NodeJSON,
  span,
  visitBlocks,
} from '../../../core';
import { resolveDOMNode } from '../../../dom';
import {
  NonPrintingPlugin as CoreNonPrintingPlugin,
  getNonPrintingBreakElementKind,
  getNonPrintingSessionStore,
  getNonPrintingViewStore,
  nonPrintingIsEnabled,
  nonPrintingSetEnabled,
  nonPrintingToggle,
  resolveNonPrintingSymbols,
} from '../../../features/non-printing';
import { useOptionalEditor } from '../../../react/context';
import { slotView } from '../../../react/elements';
import type { SlotProps } from '../../../react/plate-view';

export { nonPrintingIsEnabled, nonPrintingSetEnabled, nonPrintingToggle };

const EMPTY_SUBSCRIBE = () => () => {};
const RETURN_FALSE = () => false;
const MANAGED_WIDGET_ATTR = 'data-non-printing-managed';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function isBlockEmptyForPilcrow(node: ElementNode): boolean {
  for (const child of node.children ?? []) {
    if (isTextNode(child)) {
      if (child.text.length > 0) return false;
    } else if (isElementNode(child) && !isBlockEmptyForPilcrow(child)) {
      return false;
    }
  }
  return true;
}

function createZeroHeightBreakWidget(
  ownerDoc: Document,
  kind: string,
  label: string
): HTMLDivElement {
  const widget = ownerDoc.createElement('div');
  widget.setAttribute('aria-hidden', 'true');
  widget.setAttribute('contenteditable', 'false');
  widget.setAttribute('data-editor-decoration-widget', 'true');
  widget.setAttribute(MANAGED_WIDGET_ATTR, 'true');
  widget.setAttribute('data-non-printing', kind);
  widget.setAttribute('data-non-printing-label', label);
  widget.style.position = 'relative';
  widget.style.height = '0px';
  widget.style.overflow = 'visible';
  widget.style.pointerEvents = 'none';
  return widget;
}

function syncNonPrintingBlockWidgets(
  host: HTMLElement,
  editor: Editor,
  enabled: boolean
): void {
  for (const el of host.querySelectorAll(`[${MANAGED_WIDGET_ATTR}="true"]`)) {
    el.remove();
  }
  if (!enabled) return;

  const installed = hasPlugin(editor, 'non_printing');
  const symbols = resolveNonPrintingSymbols(
    installed ? getNonPrintingSessionStore(editor).get('symbols') : undefined
  );
  const ownerDoc = host.ownerDocument;
  const { state } = editor;

  visitBlocks(state, span(0, state.doc.size()), (block) => {
    const node: NodeJSON = block.node;
    if (!isElementNode(node) || isInline(state, node)) return;
    const domEl = resolveDOMNode(editor, block.key);
    if (!domEl) return;

    const breakEl = getNonPrintingBreakElementKind(node, symbols);
    if (breakEl) {
      if (
        !domEl.querySelector(
          `[data-editor-decoration-widget][data-non-printing="${breakEl.kind}"]`
        )
      ) {
        domEl.prepend(
          createZeroHeightBreakWidget(ownerDoc, breakEl.kind, breakEl.label)
        );
      }
      return;
    }

    if (
      node.pageBreakBefore === true &&
      !domEl.querySelector(
        '[data-editor-decoration-widget][data-non-printing="page-break"]'
      )
    ) {
      domEl.prepend(
        createZeroHeightBreakWidget(ownerDoc, 'page-break', symbols.pageBreak)
      );
    }

    if (state.schema.nodes[node.type]?.void || !isTextblock(state, node.type)) {
      return;
    }

    if (
      domEl.querySelector(
        '[data-editor-decoration-widget][data-non-printing="paragraph"]'
      )
    ) {
      return;
    }

    const pilcrow = ownerDoc.createElement('span');
    pilcrow.setAttribute('aria-hidden', 'true');
    pilcrow.setAttribute('contenteditable', 'false');
    pilcrow.setAttribute('data-editor-decoration-widget', 'true');
    pilcrow.setAttribute(MANAGED_WIDGET_ATTR, 'true');
    pilcrow.setAttribute('data-non-printing', 'paragraph');
    pilcrow.setAttribute('data-non-printing-glyph', symbols.paragraph);
    pilcrow.style.width = '0px';
    pilcrow.style.height = '0px';
    pilcrow.style.lineHeight = '0';
    pilcrow.style.overflow = 'visible';
    pilcrow.style.pointerEvents = 'none';

    if (isBlockEmptyForPilcrow(node)) {
      domEl.prepend(pilcrow);
    } else {
      domEl.append(pilcrow);
    }
  });
}

function NonPrintingBlockWidgets({ editor, mounted }: SlotProps) {
  const { enabled } = useNonPrinting();

  useIsomorphicLayoutEffect(() => {
    const host = mounted?.host;
    if (!host) return undefined;

    const sync = () => {
      syncNonPrintingBlockWidgets(host, editor, enabled);
    };

    sync();
    if (!enabled) return undefined;

    const unsub = editor.subscribe(() => {
      queueMicrotask(() => {
        if (mounted?.host === host) sync();
      });
    });

    return () => {
      unsub();
      syncNonPrintingBlockWidgets(host, editor, false);
    };
  }, [editor, enabled, mounted]);

  return null;
}

/** React plugin for decorating non-printing characters such as spaces and line breaks. */
export const NonPrintingPlugin = definePlugin({
  build: () => [slotView('afterEditable', NonPrintingBlockWidgets)],
  key: CoreNonPrintingPlugin.key,
  requires: [CoreNonPrintingPlugin],
});

/** State and toggle controls returned by the non-printing characters hook. */
export type UseNonPrintingResult = Readonly<{
  enabled: boolean;
  installed: boolean;
  setEnabled: (enabled: boolean) => boolean;
  toggle: () => boolean;
}>;

/**
 * Subscribe to and control non-printing character visibility for the current
 * editor view. Returns `{ enabled: false, installed: false }` without throwing
 * when `NonPrintingPlugin` is not installed.
 */
export function useNonPrinting(): UseNonPrintingResult {
  const editor = useOptionalEditor();
  const installed = Boolean(editor && hasPlugin(editor, 'non_printing'));

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!installed || !editor) return EMPTY_SUBSCRIBE();

      const unsubscribeView =
        getNonPrintingViewStore(editor).subscribe(onStoreChange);
      const unsubscribeStore =
        getNonPrintingSessionStore(editor).subscribe(onStoreChange);

      return () => {
        unsubscribeView();
        unsubscribeStore();
      };
    },
    [editor, installed]
  );

  const getSnapshot = useCallback(
    () => (installed && editor ? nonPrintingIsEnabled(editor) : false),
    [editor, installed]
  );

  const enabled = useSyncExternalStore(subscribe, getSnapshot, RETURN_FALSE);

  const setEnabled = useCallback(
    (next: boolean) =>
      installed && editor ? nonPrintingSetEnabled(editor, next) : false,
    [editor, installed]
  );

  const toggle = useCallback(
    () => (installed && editor ? nonPrintingToggle(editor) : false),
    [editor, installed]
  );

  return { enabled, installed, setEnabled, toggle };
}
