import { type RefObject, use, useEffect, useRef } from 'react';

import { type Editor, historyOf } from '../../../core';
import { isComposingKeyEvent, isHotkey } from '../../../dom';
import { ScopeContext } from '../../../react/context';

/** Event payload emitted when undo or redo replays through editor history. */
export interface EditableHistoryReplayEvent {
  readonly direction: 'redo' | 'undo';
}

/** Target editor or history route wired to global keyboard undo/redo shortcuts. */
export interface GlobalHistoryTarget {
  readonly canRedo?: () => boolean;
  readonly canUndo?: () => boolean;
  readonly redo: () => unknown;
  readonly undo: () => unknown;
}

/** Options controlling scope, enabled state, and replay callbacks for global history shortcuts. */
export interface UseGlobalHistoryShortcutsOptions {
  readonly allowInOverlay?: boolean;
  readonly editor?: Editor | null;
  readonly enabled?: boolean;
  readonly onReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly scope?: RefObject<HTMLElement | null> | HTMLElement | null;
  readonly target?: GlobalHistoryTarget | null;
  readonly targetDocument?: Document | ShadowRoot | null;
}

const OPEN_OVERLAY_SELECTOR = [
  'dialog[open]',
  '[role="dialog"]:not([aria-hidden="true"]):not([data-state="closed"]):not([hidden])',
  '[role="alertdialog"]:not([aria-hidden="true"]):not([data-state="closed"]):not([hidden])',
  '[aria-modal="true"]:not([aria-hidden="true"]):not([data-state="closed"]):not([hidden])',
].join(', ');

function hasOpenOverlayInRoot(
  root: Document | ShadowRoot | null | undefined
): boolean {
  if (!root) return false;
  return root.querySelector(OPEN_OVERLAY_SELECTOR) !== null;
}

function isQueryRoot(value: unknown): value is Document | ShadowRoot {
  return (
    (typeof Document !== 'undefined' && value instanceof Document) ||
    (typeof ShadowRoot !== 'undefined' && value instanceof ShadowRoot)
  );
}

function hasOpenOverlay(
  listenerTarget: EventTarget,
  eventTarget: EventTarget | null
): boolean {
  if (isQueryRoot(listenerTarget) && hasOpenOverlayInRoot(listenerTarget)) {
    return true;
  }
  const targetRoot =
    typeof Node !== 'undefined' && eventTarget instanceof Node
      ? eventTarget.getRootNode()
      : null;
  if (
    targetRoot &&
    targetRoot !== listenerTarget &&
    isQueryRoot(targetRoot) &&
    hasOpenOverlayInRoot(targetRoot)
  ) {
    return true;
  }
  if (
    typeof document !== 'undefined' &&
    document !== listenerTarget &&
    document !== targetRoot &&
    hasOpenOverlayInRoot(document)
  ) {
    return true;
  }
  return false;
}

function isNativeTextControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'TEXTAREA') return true;
  if (target.tagName !== 'INPUT') return false;
  const { type } = target as HTMLInputElement;
  return (
    type !== 'button' &&
    type !== 'checkbox' &&
    type !== 'radio' &&
    type !== 'submit' &&
    type !== 'reset'
  );
}

/** Binds global undo and redo keyboard shortcuts to the active editor or custom target. */
export function useGlobalHistoryShortcuts(
  options?: UseGlobalHistoryShortcutsOptions
): void {
  const editor = options?.editor ?? use(ScopeContext)?.editor ?? null;
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const explicitTarget = options?.target ?? null;
  const hasTarget = Boolean(explicitTarget || editor);

  useEffect(() => {
    if (
      options?.enabled === false ||
      !hasTarget ||
      typeof document === 'undefined'
    ) {
      return undefined;
    }

    const rawScope = options?.scope;
    const scopeEl =
      rawScope && 'current' in rawScope ? rawScope.current : rawScope;
    const listenerTarget: EventTarget =
      options?.targetDocument ?? scopeEl?.ownerDocument ?? document;

    const handleKeyDown = (rawEvent: Event) => {
      const event = rawEvent as KeyboardEvent;
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      if (isNativeTextControl(event.target)) return;
      if (
        !optionsRef.current?.allowInOverlay &&
        hasOpenOverlay(listenerTarget, event.target)
      ) {
        return;
      }

      const isRedo = isHotkey('mod+shift+z', event) || isHotkey('mod+y', event);
      if (!isRedo && !isHotkey('mod+z', event)) return;

      const custom = optionsRef.current?.target;
      if (custom) {
        const allowed = isRedo
          ? (custom.canRedo?.() ?? true)
          : (custom.canUndo?.() ?? true);
        if (!allowed) return;
        // native-override: custom global history target owns undo and redo keyboard shortcuts
        event.preventDefault();
        if (event.repeat) return;
        if (isRedo) custom.redo();
        else custom.undo();
        optionsRef.current?.onReplay?.({ direction: isRedo ? 'redo' : 'undo' });
        return;
      }

      if (!editor || editor.readOnly) return;
      const history = historyOf(editor);
      if (!history) return;
      if (isRedo ? !history.canRedo : !history.canUndo) return;
      // native-override: editor history owns undo and redo keyboard shortcuts
      event.preventDefault();
      if (event.repeat) return;
      history.turn(isRedo ? 'redo' : 'undo');
      optionsRef.current?.onReplay?.({ direction: isRedo ? 'redo' : 'undo' });
    };

    const capture = Boolean(explicitTarget);
    listenerTarget.addEventListener('keydown', handleKeyDown, capture);
    return () => {
      listenerTarget.removeEventListener('keydown', handleKeyDown, capture);
    };
  }, [
    editor,
    explicitTarget,
    hasTarget,
    options?.enabled,
    options?.scope,
    options?.targetDocument,
  ]);
}
