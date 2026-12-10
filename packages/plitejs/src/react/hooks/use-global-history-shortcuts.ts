import { type RefObject, useEffect, useRef } from 'react';

import type { HistoryReplayOptions, HistoryScopeFilter } from '../..';
import { hasEditorHistoryRuntime } from '../../core/public-state';
import {
  readLatestShownWritableView,
  subscribeRootViewPresentation,
} from '../../core/root-target';
import {
  closestShadowAware,
  containsShadowAware,
  getActiveElement,
  isComposingKeyEvent,
  isDOMElement,
  isDOMNode,
} from '../../dom';
import { isShadowRootNode } from '../../dom/foreign-surface';
import {
  findForeignSurfaceRecord,
  subscribeEditorDOMScope,
} from '../../dom/internal';
import { isProposeOnlyView } from '../../editor-runtime-view';
import { asShadowElement, getShadowRootOf } from '../../internal/shadow-dom';
import {
  type EditableDOMRuntime,
  type EditorHistoryFocusPolicy,
  getMountedEditableDOMRuntimes,
} from '../editable/editable-dom-runtime';
import {
  getHistoryDirectionFromNativeEvent,
  type HistoryDirection,
} from '../editable/history-keyboard';
import { isTextFieldTarget } from '../editable/input-controller';
import {
  applyModelOwnedHistoryIntent,
  getHistoryRuntime,
  type HistoryGateScope,
} from '../editable/mutation-history';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import type { Editor } from '../plugin/with-react';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';
import { useOptionalPliteRuntimeContext } from './use-plite-runtime';

/** Resolved DOM context passed to `useGlobalHistoryShortcuts` target/scope predicates. */
export type GlobalHistoryShortcutContext = Readonly<{
  direction: HistoryDirection;
  document: Document;
  event: KeyboardEvent;
  rootElement?: HTMLElement | null;
  target: EventTarget | null;
  targetElement: Element | null;
}>;

/** Declarative selector or predicate for `useGlobalHistoryShortcuts` routing rules. */
export type GlobalHistoryShortcutRule =
  | string
  | ((context: GlobalHistoryShortcutContext) => boolean);

/** Options for `useGlobalHistoryShortcuts`. */
export type UseGlobalHistoryShortcutsOptions = Readonly<{
  /**
   * Allow global history shortcuts while an ARIA/HTML blocking overlay, dialog,
   * menu, or listbox is open (defaults to `false`).
   */
  allowInOverlay?: boolean;
  /**
   * Extra targets outside `scope` that belong to this editor's global shortcuts
   * (for example a docked comments or agent panel). Native form controls and
   * nested editable hosts inside them still keep native undo unless opted in
   * via `allowTextTarget`.
   */
  allowOutsideScope?: GlobalHistoryShortcutRule;
  /**
   * Native form controls (`input`, `textarea`, `select`) or editable hosts
   * explicitly opted into editor history shortcuts instead of browser native
   * undo (for example a document title textarea).
   */
  allowTextTarget?: GlobalHistoryShortcutRule;
  /**
   * Selector or predicate that blocks global history shortcuts (for example
   * app-specific overlays, drawers, or widget boundaries).
   */
  blockWhen?: GlobalHistoryShortcutRule;
  /**
   * Target editor. Omit to follow the nearest `EditorRoot` (including named
   * secondary root tabs); pass `null` to explicitly disable shortcut handling.
   */
  editor?: Editor<any, any> | null;
  /** Enable or disable global history shortcuts (defaults to `true`). */
  enabled?: boolean;
  /** Optional scope filter forwarded to history availability and replay. */
  filter?: HistoryScopeFilter;
  /** Focus policy after replay applies (defaults to `'preserve'`). */
  focusPolicy?: EditorHistoryFocusPolicy;
  /**
   * Optional container element or ref defining this editor's primary DOM scope.
   * When set, targets outside `scope` only route here when `target` is
   * `document.body`/`document.documentElement` or matches `allowOutsideScope`.
   */
  scope?: RefObject<HTMLElement | null> | HTMLElement | null;
  /**
   * Explicit `Document` or `ShadowRoot` to attach the `keydown` listener to.
   * Defaults to the mounted editable root's or `scope`'s `ownerDocument` so
   * iframes and Shadow DOM roots stay isolated.
   */
  targetDocument?: Document | ShadowRoot | null;
}>;

const BLOCKING_OVERLAY_ANCESTOR_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open]';

const OPEN_BLOCKING_OVERLAY_SELECTOR =
  'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

const isInsideContentEditable = (element: Element): boolean => {
  const nearest = closestShadowAware(element, '[contenteditable]');

  if (nearest) {
    const value = nearest.getAttribute('contenteditable');

    return value !== null && value.toLowerCase() !== 'false';
  }

  return 'isContentEditable' in element && Boolean(element.isContentEditable);
};

const isScopeRef = (
  scope: UseGlobalHistoryShortcutsOptions['scope']
): scope is RefObject<HTMLElement | null> =>
  Boolean(scope && typeof scope === 'object' && 'current' in scope);

const resolveScopeElement = (
  scope: UseGlobalHistoryShortcutsOptions['scope']
): HTMLElement | null => (isScopeRef(scope) ? scope.current : (scope ?? null));

const matchesRule = (
  rule: GlobalHistoryShortcutRule | undefined,
  context: GlobalHistoryShortcutContext
): boolean => {
  if (!rule) return false;
  if (typeof rule === 'function') return rule(context);

  return Boolean(
    context.targetElement && closestShadowAware(context.targetElement, rule)
  );
};

const resolveShortcutTarget = (
  event: KeyboardEvent,
  ownerDocument: Document
): EventTarget | null => {
  const composedPath =
    typeof event.composedPath === 'function' ? event.composedPath() : null;
  let target: EventTarget | null =
    composedPath && composedPath.length > 0 ? composedPath[0] : event.target;

  // Closed shadow roots retarget keyboard events to their shadow host; pierce
  // registered closed roots via `getActiveElement` so inputs, editable hosts,
  // and foreign surfaces inside closed shadow trees stay accurate.
  if (isDOMElement(target) && getShadowRootOf(target) !== null) {
    const active = getActiveElement(ownerDocument);

    if (active && active !== target && containsShadowAware(target, active)) {
      target = active;
    }
  }

  return target;
};

const isNativeFormControlTarget = (target: EventTarget | null): boolean =>
  isTextFieldTarget(target) ||
  (isDOMElement(target) &&
    (target.localName === 'input' || target.localName === 'select'));

const hasBlockingOverlay = (
  targetElement: Element | null,
  ownerDocument: Document,
  listenerTarget: Document | ShadowRoot,
  mountedRoot: HTMLElement | null
): boolean => {
  if (
    targetElement &&
    closestShadowAware(targetElement, BLOCKING_OVERLAY_ANCESTOR_SELECTOR)
  ) {
    return true;
  }
  if (
    isShadowRootNode(listenerTarget) &&
    listenerTarget.querySelector(OPEN_BLOCKING_OVERLAY_SELECTOR)
  ) {
    return true;
  }

  const targetRoot = targetElement?.getRootNode();

  if (
    isShadowRootNode(targetRoot) &&
    targetRoot !== listenerTarget &&
    targetRoot.querySelector(OPEN_BLOCKING_OVERLAY_SELECTOR)
  ) {
    return true;
  }

  const mountedRootNode = mountedRoot?.getRootNode();

  if (
    isShadowRootNode(mountedRootNode) &&
    mountedRootNode !== listenerTarget &&
    mountedRootNode !== targetRoot &&
    mountedRootNode.querySelector(OPEN_BLOCKING_OVERLAY_SELECTOR)
  ) {
    return true;
  }

  return Boolean(ownerDocument.querySelector(OPEN_BLOCKING_OVERLAY_SELECTOR));
};

const resolveActiveTarget = ({
  contextScope,
  followsContext,
  resolvedEditor,
}: Readonly<{
  contextScope: HistoryGateScope | null;
  followsContext: boolean;
  resolvedEditor: ReactRuntimeEditor;
}>): Readonly<{
  editor: ReactRuntimeEditor | null;
  runtime: EditableDOMRuntime | null;
}> => {
  if (followsContext && contextScope) {
    const { view } = readLatestShownWritableView(
      contextScope.owner,
      contextScope.presentation
    );

    if (!view) return { editor: null, runtime: null };

    const targetEditor = view as ReactRuntimeEditor;

    return {
      editor: targetEditor,
      runtime: getHistoryRuntime(targetEditor),
    };
  }

  return {
    editor: resolvedEditor,
    runtime: getHistoryRuntime(resolvedEditor),
  };
};

const resolveTrackingRuntime = ({
  contextScope,
  followsContext,
  resolvedEditor,
}: Readonly<{
  contextScope: HistoryGateScope | null;
  followsContext: boolean;
  resolvedEditor: ReactRuntimeEditor;
}>): EditableDOMRuntime | null => {
  const active = resolveActiveTarget({
    contextScope,
    followsContext,
    resolvedEditor,
  });

  if (active.runtime) return active.runtime;
  if (followsContext) {
    return getMountedEditableDOMRuntimes(resolvedEditor)[0] ?? null;
  }

  return null;
};

const handleGlobalHistoryKeyDown = ({
  contextScope,
  event,
  followsContext,
  listenerTarget,
  options,
  ownerDocument,
  resolvedEditor,
}: Readonly<{
  contextScope: HistoryGateScope | null;
  event: KeyboardEvent;
  followsContext: boolean;
  listenerTarget: Document | ShadowRoot;
  options: UseGlobalHistoryShortcutsOptions;
  ownerDocument: Document;
  resolvedEditor: ReactRuntimeEditor;
}>): void => {
  if (
    event.defaultPrevented ||
    isComposingKeyEvent(event) ||
    event.altKey ||
    options.enabled === false
  ) {
    return;
  }

  const direction = getHistoryDirectionFromNativeEvent(event);

  if (!direction) return;

  const { editor: targetEditor, runtime: targetRuntime } = resolveActiveTarget({
    contextScope,
    followsContext,
    resolvedEditor,
  });

  if (
    !targetEditor ||
    !targetRuntime ||
    targetRuntime.rootElement?.ownerDocument !== ownerDocument
  ) {
    return;
  }

  if (
    targetEditor.read.view.isReadOnly() ||
    isProposeOnlyView(targetEditor) ||
    targetEditor.read.view.isComposing() ||
    targetRuntime.readOnly ||
    targetRuntime.hasForeignComposing() ||
    !hasEditorHistoryRuntime(targetEditor)
  ) {
    return;
  }

  const target = resolveShortcutTarget(event, ownerDocument);
  const targetElement = asShadowElement(target);
  const shortcutContext: GlobalHistoryShortcutContext = {
    direction,
    document: ownerDocument,
    event,
    rootElement: targetRuntime.rootElement,
    target,
    targetElement,
  };

  if (
    !options.allowInOverlay &&
    hasBlockingOverlay(
      targetElement,
      ownerDocument,
      listenerTarget,
      targetRuntime.rootElement
    )
  ) {
    return;
  }
  if (matchesRule(options.blockWhen, shortcutContext)) {
    return;
  }

  // Foreign surfaces own their own #14 undo routing via `useForeignSurface`.
  if (
    findForeignSurfaceRecord(target) !== null ||
    (targetElement &&
      closestShadowAware(targetElement, '[data-editor-foreign-surface]'))
  ) {
    return;
  }

  const allowTextTarget = matchesRule(options.allowTextTarget, shortcutContext);

  if (
    targetElement &&
    isInsideContentEditable(targetElement) &&
    !allowTextTarget
  ) {
    return;
  }
  if (isNativeFormControlTarget(target) && !allowTextTarget) {
    return;
  }

  if (options.scope !== undefined) {
    const scopeElement = resolveScopeElement(options.scope);

    if (!scopeElement) return;

    const inScope = Boolean(
      isDOMNode(target) && containsShadowAware(scopeElement, target)
    );

    if (!inScope) {
      const isDocumentCanvas =
        target === ownerDocument.body ||
        target === ownerDocument.documentElement ||
        target === listenerTarget;

      if (
        !isDocumentCanvas &&
        !matchesRule(options.allowOutsideScope, shortcutContext)
      ) {
        return;
      }
    }
  }

  const replayOptions: HistoryReplayOptions | undefined = options.filter
    ? { ...options.filter }
    : undefined;

  // Single-pass replay: settleInput(), readHistoryGate(), and session-owner
  // flush all execute once inside EditableDOMRuntime.dispatchHistory().
  const handled = applyModelOwnedHistoryIntent({
    direction,
    editor: targetEditor,
    focusPolicy: options.focusPolicy ?? 'preserve',
    origin: 'control',
    replayOptions,
    requireHandled: true,
    rootCheck: followsContext ? 'check' : 'skip',
    runtime: targetRuntime,
  });

  if (!handled) return;

  // native-override: model history handled this global undo/redo shortcut
  event.preventDefault();
};

const bindGlobalHistoryShortcuts = ({
  contextScopeRef,
  followsContext,
  optionsRef,
  resolvedEditor,
  targetDocument,
}: Readonly<{
  contextScopeRef: RefObject<HistoryGateScope | null>;
  followsContext: boolean;
  optionsRef: RefObject<UseGlobalHistoryShortcutsOptions>;
  resolvedEditor: ReactRuntimeEditor;
  targetDocument: Document | ShadowRoot | null | undefined;
}>): (() => void) => {
  const resolveListenerTarget = (
    rootElement: HTMLElement | null
  ): Document | ShadowRoot | null => {
    if (targetDocument) return targetDocument;
    if (rootElement?.ownerDocument) return rootElement.ownerDocument;

    const scopeElement = resolveScopeElement(optionsRef.current.scope);

    if (scopeElement?.ownerDocument) return scopeElement.ownerDocument;

    return typeof document !== 'undefined' ? document : null;
  };

  let currentTarget: Document | ShadowRoot | null = null;
  let currentListener: ((event: Event) => void) | null = null;
  let trackedRuntime: EditableDOMRuntime | null = null;
  let unsubscribeRootChange: (() => void) | undefined;

  const detach = () => {
    if (currentTarget && currentListener) {
      currentTarget.removeEventListener('keydown', currentListener);
    }
    currentTarget = null;
    currentListener = null;
  };

  const attach = (nextTarget: Document | ShadowRoot | null) => {
    if (nextTarget === currentTarget) return;
    detach();
    if (!nextTarget) return;

    const ownerDocument = isShadowRootNode(nextTarget)
      ? nextTarget.ownerDocument
      : nextTarget;

    const onKeyDown = (rawEvent: Event) => {
      handleGlobalHistoryKeyDown({
        contextScope: contextScopeRef.current,
        event: rawEvent as KeyboardEvent,
        followsContext,
        listenerTarget: nextTarget,
        options: optionsRef.current,
        ownerDocument,
        resolvedEditor,
      });
    };

    nextTarget.addEventListener('keydown', onKeyDown);
    currentTarget = nextTarget;
    currentListener = onKeyDown;
  };

  const syncTarget = () => {
    const runtime = resolveTrackingRuntime({
      contextScope: contextScopeRef.current,
      followsContext,
      resolvedEditor,
    });

    if (runtime !== trackedRuntime) {
      unsubscribeRootChange?.();
      unsubscribeRootChange = undefined;
      trackedRuntime = runtime;
      if (!targetDocument && runtime) {
        unsubscribeRootChange = runtime.subscribeRootChange(() => {
          syncTarget();
        });
      }
    }

    attach(resolveListenerTarget(runtime?.rootElement ?? null));
  };

  syncTarget();

  const stopDOMScope = !targetDocument
    ? subscribeEditorDOMScope(resolvedEditor, syncTarget)
    : undefined;
  const presentation = contextScopeRef.current?.presentation;
  const stopPresentation =
    !targetDocument && followsContext && presentation
      ? subscribeRootViewPresentation(presentation, syncTarget)
      : undefined;

  return () => {
    stopPresentation?.();
    stopDOMScope?.();
    unsubscribeRootChange?.();
    detach();
  };
};

/**
 * Bind document- or ShadowRoot-level `Mod+Z` / `Mod+Shift+Z` (`Ctrl+Y`)
 * history shortcuts for an editor while respecting `ForeignSurface`
 * boundaries, native form controls, nested editable hosts, blocking overlays,
 * IME composition, read-only views, and Shadow DOM / iframe `ownerDocument`
 * isolation.
 */
export function useGlobalHistoryShortcuts(
  options: UseGlobalHistoryShortcutsOptions = {}
): void {
  const {
    editor: providedEditor,
    enabled = true,
    scope,
    targetDocument,
  } = options;
  const hasExplicitEditor = providedEditor !== undefined;
  const context = useOptionalPliteRuntimeContext();
  const resolvedEditor = (
    hasExplicitEditor ? providedEditor : (context?.runtime ?? null)
  ) as ReactRuntimeEditor | null;
  const followsContext = !hasExplicitEditor && Boolean(context?.historyScope);

  const optionsRef = useRef(options);
  const contextScopeRef = useRef<HistoryGateScope | null>(
    context?.historyScope ?? null
  );

  useIsomorphicLayoutEffect(() => {
    optionsRef.current = options;
    contextScopeRef.current = context?.historyScope ?? null;
  });

  const explicitScopeElement = isScopeRef(scope) ? undefined : scope;
  const presentation = context?.historyScope?.presentation ?? null;

  useEffect(() => {
    if (!enabled || !resolvedEditor) return undefined;

    return bindGlobalHistoryShortcuts({
      contextScopeRef,
      followsContext,
      optionsRef,
      resolvedEditor,
      targetDocument,
    });
  }, [
    enabled,
    explicitScopeElement,
    followsContext,
    presentation,
    resolvedEditor,
    targetDocument,
  ]);
}
