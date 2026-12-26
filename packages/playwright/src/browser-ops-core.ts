import { createEditorCoreHelpers } from './browser-ops-core-sync';
import { createEditorBrowserDom } from './browser-ops-dom';
import type { CoreBrowserOpArg } from './browser-ops-types';
import { composeCachedBrowserOp } from './page-evaluator';

export const CORE_BROWSER_OP_SLOT = '__EDITOR_BROWSER_OP__';

type CoreBrowserOpDeps = {
  createCore: typeof createEditorCoreHelpers;
  createDom: typeof createEditorBrowserDom;
};

function executeCoreBrowserOp(
  deps: CoreBrowserOpDeps,
  element: HTMLElement,
  arg: CoreBrowserOpArg
): unknown {
  const dom = deps.createDom(element, arg.key);
  const core = deps.createCore(element, dom);
  const { handle } = dom;

  switch (arg.op) {
    case 'clickSyncState': {
      const state = core.readInteractionState(dom.getSelection());
      return {
        ...state,
        synced: state.hasDOMSelection
          ? core.readSelectionSyncState(false, undefined).synced
          : true,
      };
    }
    case 'collapseDOMAtTextPath': {
      handle?.scrollPathIntoView?.(arg.point.path, arg.align ?? 'center');
      const materialized = Boolean(
        dom.findTextElement(arg.point.path, { ownRootOnly: false })
      );
      if (!materialized) return { done: false, materialized: false };
      const selection = { anchor: arg.point, focus: arg.point };
      if (!handle?.selectRange) return { done: false, materialized: true };
      handle.selectRange(selection);
      element.focus({ preventScroll: true });
      if (!core.applyDOMSelection(selection)) {
        return { done: false, materialized: true };
      }
      handle.importDOMSelection?.();
      const matched = dom.selectionsEqual(handle.getSelection?.(), selection);
      return {
        done: matched && dom.hasNativeSelectionInRoot(dom.getSelection()),
        materialized: true,
      };
    }
    case 'collapsedModelDOMSelection': {
      const selection = dom.getSelection();
      const sel = handle?.getDOMSelection?.();
      return {
        dom: dom.readDOMSelection(selection),
        domLocation: core.readDOMSelectionLocation(selection),
        domResolved: sel
          ? {
              anchor: { offset: sel.anchor.offset, path: [...sel.anchor.path] },
              focus: { offset: sel.focus.offset, path: [...sel.focus.path] },
            }
          : null,
        model: core.readModelSelection(selection),
      };
    }
    case 'dispatchSelectionChange': {
      dom.dispatchSelectionChange();
      return undefined;
    }
    case 'domSelection': {
      return dom.readDOMSelection(dom.getSelection());
    }
    case 'domSelectionLocation': {
      return core.readDOMSelectionLocation(dom.getSelection());
    }
    case 'ensureInteractionState': {
      const dispatchShortcut = () => {
        const { eventInit } = arg;
        if (!eventInit) return false;
        const createKeyEvent = (type: 'keydown' | 'keyup') => {
          const event = new KeyboardEvent(type, {
            altKey: eventInit.altKey,
            bubbles: true,
            cancelable: true,
            code: eventInit.code,
            ctrlKey: eventInit.ctrlKey,
            key: eventInit.key,
            metaKey: eventInit.metaKey,
            shiftKey: eventInit.shiftKey,
          });
          if (eventInit.which != null) {
            Object.defineProperty(event, 'keyCode', { value: eventInit.which });
            Object.defineProperty(event, 'which', { value: eventInit.which });
          }
          return event;
        };
        element.dispatchEvent(createKeyEvent('keydown'));
        element.dispatchEvent(createKeyEvent('keyup'));
        return true;
      };
      const currentState = core.readInteractionState(dom.getSelection());
      if (currentState.hasDOMSelection && currentState.hasUsableKeyboardFocus) {
        return {
          dispatched: dispatchShortcut(),
          done: true,
          focused: true,
          interactionState: currentState,
          selectionBeforeFocus: null,
        };
      }
      const result = core.focusEditor(currentState);
      return result.done
        ? { ...result, dispatched: dispatchShortcut() }
        : { ...result, dispatched: false };
    }
    case 'focus': {
      return core.focusEditor(null);
    }
    case 'focusOwner': {
      return dom.readFocusOwner();
    }
    case 'handleSelectionMatches': {
      return dom.selectionsEqual(handle?.getSelection?.(), arg.selection);
    }
    case 'hasDOMSelection': {
      return dom.hasNativeSelectionInRoot(dom.getSelection());
    }
    case 'importAndMatchSelection': {
      handle?.importDOMSelection?.();
      return dom.selectionsEqual(handle?.getSelection?.(), arg.selection);
    }
    case 'interactionState': {
      return core.readInteractionState(dom.getSelection());
    }
    case 'modelSelection': {
      return core.readModelSelection(dom.getSelection());
    }
    case 'select': {
      const rootScoped = dom.supportsRootScoped();
      if (!handle?.selectRange) {
        return { done: false, selected: false, supportsRootScoped: rootScoped };
      }
      handle.selectRange(arg.selection);
      if (!dom.selectionsEqual(handle.getSelection?.(), arg.selection)) {
        return { done: false, selected: true, supportsRootScoped: rootScoped };
      }
      if (!rootScoped) {
        return { done: true, selected: true, supportsRootScoped: false };
      }
      let domSet = false;
      try {
        domSet = Boolean(handle.setNativeDOMSelection?.(arg.selection));
      } catch {
        domSet = false;
      }
      if (!domSet) {
        return { done: false, selected: true, supportsRootScoped: true };
      }
      dom.dispatchSelectionChange();
      return {
        done: core.readSelectionSyncState(true, arg.selection).synced,
        selected: true,
        supportsRootScoped: true,
      };
    }
    case 'selectAll': {
      if (!handle?.selectRange || !handle.selectAll) {
        return { done: false, expectedSelection: null, selected: false };
      }
      handle.selectAll();
      const expectedSelection = handle.getSelection?.() ?? null;
      if (!expectedSelection) {
        return { done: false, expectedSelection: null, selected: true };
      }
      return {
        done: core.readSelectionSyncState(false, expectedSelection).synced,
        expectedSelection,
        selected: true,
      };
    }
    case 'selectDOM': {
      if (
        element.closest('[data-editor-content-root-slot]') ||
        !handle?.setNativeDOMSelection ||
        !handle.importDOMSelection ||
        !handle.getSelection
      ) {
        return 'failed';
      }
      let domSet = false;
      try {
        domSet = Boolean(handle.setNativeDOMSelection(arg.selection));
      } catch {
        return 'failed';
      }
      if (!domSet) return 'failed';
      dom.dispatchSelectionChange();
      if (!dom.getSelection()?.rangeCount) return 'failed';
      handle.importDOMSelection();
      return dom.selectionsEqual(handle.getSelection(), arg.selection)
        ? 'matched'
        : 'pending';
    }
    case 'selectedText': {
      return dom.normalizeText(dom.getSelection()?.toString() ?? '');
    }
    case 'selectionSync': {
      return core.readSelectionSyncState(
        arg.allowMissingNativeSelection ?? false,
        arg.expectedSelection
      );
    }
    case 'setDOMSelection': {
      return core.applyDOMSelection(arg.selection);
    }
    case 'supportsRootScoped': {
      return dom.supportsRootScoped();
    }
    default: {
      return null;
    }
  }
}

export const runEditorBrowserOp = composeCachedBrowserOp<
  CoreBrowserOpArg,
  CoreBrowserOpDeps
>(
  'runEditorBrowserOp',
  CORE_BROWSER_OP_SLOT,
  {
    createCore: createEditorCoreHelpers,
    createDom: createEditorBrowserDom,
  },
  executeCoreBrowserOp
);
