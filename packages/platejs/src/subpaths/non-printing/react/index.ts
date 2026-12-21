import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';

import {
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from '../../../core';
import {
  BaseNonPrintingPlugin,
  collectNonPrintingEntryDecorations,
  getNonPrintingBreakElementKind,
  resolveNonPrintingSymbols,
} from '../../../features/non-printing';
import {
  type EditableSiblingProps,
  toReactPlugin,
  useEditor,
  useOptionalEditor,
} from '../../react';
import { runtimeDecoratorOps } from '../../react/runtime-decorators.internal';

const EMPTY_SUBSCRIBE = () => () => {};
const RETURN_FALSE = () => false;
const MANAGED_WIDGET_ATTR = 'data-non-printing-managed';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function isBlockEmptyForPilcrow(node: ElementNode): boolean {
  for (const child of node.children) {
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
  const existingManaged = host.querySelectorAll(
    `[${MANAGED_WIDGET_ATTR}="true"]`
  );
  for (const el of existingManaged) {
    el.remove();
  }
  if (!enabled) return;

  const plugin = editor.plugin(BaseNonPrintingPlugin);
  const symbols = resolveNonPrintingSymbols(
    plugin.installed ? plugin.state.get('symbols') : undefined
  );
  const ownerDoc = host.ownerDocument;
  const elements = host.querySelectorAll<HTMLElement>(
    '[data-editor-node="element"]'
  );

  for (const domEl of elements) {
    const node = (domEl as HTMLElement & { readonly __edNode?: ElementNode })
      .__edNode;
    if (!node || !isElementNode(node)) continue;
    if (editor.kit.schema.isInline(node.type)) continue;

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
      continue;
    }

    if (
      (node as Readonly<Record<string, unknown>>).pageBreakBefore === true &&
      !domEl.querySelector(
        '[data-editor-decoration-widget][data-non-printing="page-break"]'
      )
    ) {
      domEl.prepend(
        createZeroHeightBreakWidget(ownerDoc, 'page-break', symbols.pageBreak)
      );
    }

    if (editor.kit.schema.isVoid(node.type) || node.children.length === 0) {
      continue;
    }

    const hasBlockChild = node.children.some(
      (child) => isElementNode(child) && !editor.kit.schema.isInline(child.type)
    );
    if (hasBlockChild) continue;

    if (
      domEl.querySelector(
        '[data-editor-decoration-widget][data-non-printing="paragraph"]'
      )
    ) {
      continue;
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
      // The zero-width text host is replaced when inline decorations refresh.
      domEl.prepend(pilcrow);
    } else {
      domEl.append(pilcrow);
    }
  }
}

function NonPrintingBlockWidgets({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const { enabled } = useNonPrinting();

  useIsomorphicLayoutEffect(() => {
    const host = editableRef.current;
    if (!host) return undefined;

    const sync = () => {
      syncNonPrintingBlockWidgets(host, editor, enabled);
    };

    sync();

    if (!enabled) return undefined;

    const unsub = editor.subscribe(() => {
      queueMicrotask(() => {
        if (editableRef.current === host) sync();
      });
    });

    return () => {
      unsub();
      syncNonPrintingBlockWidgets(host, editor, false);
    };
  }, [editableRef, editor, enabled]);

  return null;
}

/** React plugin for decorating non-printing characters such as spaces and line breaks. */
export const NonPrintingPlugin = toReactPlugin(
  BaseNonPrintingPlugin.extend({
    decorate: {
      ...(typeof BaseNonPrintingPlugin.spec.decorate === 'object'
        ? BaseNonPrintingPlugin.spec.decorate
        : {}),
      read: ({
        editor,
        entry,
      }: {
        readonly editor: Editor;
        readonly entry: readonly [Descendant, Path];
      }) => {
        const plugin = editor.plugin(BaseNonPrintingPlugin);
        if (!plugin.installed || !plugin.api.isEnabled()) {
          return [];
        }
        const symbols = resolveNonPrintingSymbols(plugin.state.get('symbols'));
        const decorations = collectNonPrintingEntryDecorations(
          editor,
          entry,
          symbols,
          () => null
        );
        // NonPrintingBlockWidgets paints these without replacing the text DOM.
        return isTextNode(entry[0])
          ? decorations
          : decorations.map(({ render: _render, ...widget }) => widget);
      },
      static: false,
    },
    slots: {
      afterEditable: NonPrintingBlockWidgets,
      runtimeDecorators: runtimeDecoratorOps,
    },
  })
);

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
  const plugin = editor?.plugin(NonPrintingPlugin);
  const installed = plugin?.installed ?? false;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!installed || !plugin) return EMPTY_SUBSCRIBE();

      const unsubscribeView = plugin.viewStore.subscribe(onStoreChange);
      const unsubscribeStore = plugin.store.subscribe(onStoreChange);

      return () => {
        unsubscribeView();
        unsubscribeStore();
      };
    },
    [installed, plugin]
  );

  const getSnapshot = useCallback(
    () => (installed && plugin ? plugin.api.isEnabled() : false),
    [installed, plugin]
  );

  const enabled = useSyncExternalStore(subscribe, getSnapshot, RETURN_FALSE);

  const setEnabled = useCallback(
    (next: boolean) =>
      installed && plugin ? plugin.api.setEnabled(next) : false,
    [installed, plugin]
  );

  const toggle = useCallback(
    () => (installed && plugin ? plugin.api.toggle() : false),
    [installed, plugin]
  );

  return { enabled, installed, setEnabled, toggle };
}
