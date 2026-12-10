import { type RefObject, useEffect, useRef } from 'react';

import type { HistoryReplayOptions, HistoryScopeFilter } from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import {
  getHistoryCoordinatorShortcutBridge,
  hasEditorHistoryRuntime,
} from '../../core/public-state';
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
  event: InputEvent | KeyboardEvent;
  rootElement?: HTMLElement | null;
  target: EventTarget | null;
  targetElement: Element | null;
}>;

/** Declarative selector or predicate for `useGlobalHistoryShortcuts` routing rules. */
export type GlobalHistoryShortcutRule =
  | string
  | ((context: GlobalHistoryShortcutContext) => boolean);

/**
 * Target-agnostic history controller for `useGlobalHistoryShortcuts` (for
 * example a `HistoryCoordinator`, `WorkspaceUndoManager`, or custom app stack).
 */
export interface GlobalHistoryTarget {
  readonly id?: string;
  canRedo?(
    options?: HistoryScopeFilter & Readonly<{ editorId?: string }>
  ): boolean;
  canUndo?(
    options?: HistoryScopeFilter & Readonly<{ editorId?: string }>
  ): boolean;
  matchesEditorId?(editorId: string): boolean;
  redo(options?: HistoryScopeFilter & Readonly<{ editorId?: string }>): unknown;
  undo(options?: HistoryScopeFilter & Readonly<{ editorId?: string }>): unknown;
}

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
   * Optional target-agnostic history controller (such as `HistoryCoordinator`
   * or `WorkspaceUndoManager`). When provided, global shortcuts route directly
   * to this target instead of requiring a mounted `Editor`.
   */
  target?: GlobalHistoryTarget | null;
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

const HISTORY_ATTR = 'data-editor-history';
const HISTORY_ATTR_SELECTOR = '[data-editor-history]';
const HISTORY_EDITOR_ATTR = 'data-editor-history-editor';
const HISTORY_EDITOR_ATTR_SELECTOR = '[data-editor-history-editor]';

type DeclarativeHistoryMode = 'ignore' | 'surface' | 'text';

const readDeclarativeHistoryMode = (
  el: Element | null
): DeclarativeHistoryMode | null => {
  const val = el
    ? closestShadowAware(el, HISTORY_ATTR_SELECTOR)?.getAttribute(HISTORY_ATTR)
    : null;

  return val === 'ignore' || val === 'surface' || val === 'text' ? val : null;
};

const readDeclarativeHistoryEditorId = (el: Element | null): string | null =>
  (el &&
    closestShadowAware(el, HISTORY_EDITOR_ATTR_SELECTOR)?.getAttribute(
      HISTORY_EDITOR_ATTR
    )) ||
  null;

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
  event: Event,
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

  for (const root of new Set([
    listenerTarget,
    targetElement?.getRootNode(),
    mountedRoot?.getRootNode(),
  ])) {
    if (
      isShadowRootNode(root) &&
      root.querySelector(OPEN_BLOCKING_OVERLAY_SELECTOR)
    ) {
      return true;
    }
  }

  return Boolean(ownerDocument.querySelector(OPEN_BLOCKING_OVERLAY_SELECTOR));
};

const resolveActiveTarget = (
  resolvedEditor: ReactRuntimeEditor,
  followsContext: boolean,
  contextScope: HistoryGateScope | null
) => {
  const targetEditor =
    followsContext && contextScope
      ? (readLatestShownWritableView(
          contextScope.owner,
          contextScope.presentation
        ).view as ReactRuntimeEditor | null)
      : resolvedEditor;

  return targetEditor
    ? { editor: targetEditor, runtime: getHistoryRuntime(targetEditor) }
    : { editor: null, runtime: null };
};

const resolveTrackingRuntime = (
  resolvedEditor: ReactRuntimeEditor,
  followsContext: boolean,
  contextScope: HistoryGateScope | null
): EditableDOMRuntime | null =>
  resolveActiveTarget(resolvedEditor, followsContext, contextScope).runtime ??
  (followsContext
    ? (getMountedEditableDOMRuntimes(resolvedEditor)[0] ?? null)
    : null);

type ShortcutRegistration = {
  contextScopeRef: RefObject<HistoryGateScope | null>;
  followsContext: boolean;
  listenerTarget: Document | ShadowRoot;
  optionsRef: RefObject<UseGlobalHistoryShortcutsOptions>;
  ownerDocument: Document;
  resolvedEditor: ReactRuntimeEditor | null;
  resolvedTarget: GlobalHistoryTarget | null;
};

type ShortcutDispatchOutcome = 'claimed' | 'unmatched';

type DispatchEventInfo = Readonly<{
  direction: HistoryDirection;
  event: InputEvent | KeyboardEvent;
  historyEditorId: string | null;
  historyMode: DeclarativeHistoryMode | null;
  repeat: boolean;
  target: EventTarget | null;
  targetElement: Element | null;
}>;

const dispatchGlobalHistoryCandidate = (
  registration: ShortcutRegistration,
  info: DispatchEventInfo,
  inScope: boolean
): ShortcutDispatchOutcome => {
  const {
    direction,
    event,
    historyEditorId,
    historyMode,
    repeat,
    target,
    targetElement,
  } = info;
  const options = registration.optionsRef.current;

  if (options.enabled === false) return 'unmatched';

  const historyTarget = registration.resolvedTarget;
  let targetEditor: ReactRuntimeEditor | null = null;
  let targetRuntime: EditableDOMRuntime | null = null;

  if (historyTarget) {
    if (
      historyEditorId !== null &&
      historyTarget.id !== historyEditorId &&
      !historyTarget.matchesEditorId?.(historyEditorId)
    ) {
      return 'unmatched';
    }
  } else {
    if (!registration.resolvedEditor) {
      return inScope ? 'claimed' : 'unmatched';
    }

    const active = resolveActiveTarget(
      registration.resolvedEditor,
      registration.followsContext,
      registration.contextScopeRef.current
    );

    targetEditor = active.editor;
    targetRuntime = active.runtime;

    if (
      !targetEditor ||
      !targetRuntime ||
      targetRuntime.rootElement?.ownerDocument !== registration.ownerDocument
    ) {
      return inScope ? 'claimed' : 'unmatched';
    }

    if (
      historyEditorId !== null &&
      targetEditor.id !== historyEditorId &&
      registration.resolvedEditor.id !== historyEditorId
    ) {
      return 'unmatched';
    }
  }

  const shortcutContext: GlobalHistoryShortcutContext = {
    direction,
    document: registration.ownerDocument,
    event,
    rootElement: targetRuntime?.rootElement ?? null,
    target,
    targetElement,
  };

  if (
    !options.allowInOverlay &&
    hasBlockingOverlay(
      targetElement,
      registration.ownerDocument,
      registration.listenerTarget,
      targetRuntime?.rootElement ?? null
    )
  ) {
    return inScope ? 'claimed' : 'unmatched';
  }
  if (
    historyMode === 'ignore' ||
    matchesRule(options.blockWhen, shortcutContext)
  ) {
    return inScope ? 'claimed' : 'unmatched';
  }

  // Foreign surfaces own their own #14 undo routing via `useForeignSurface`.
  if (
    findForeignSurfaceRecord(target) !== null ||
    (targetElement &&
      closestShadowAware(targetElement, '[data-editor-foreign-surface]'))
  ) {
    return inScope ? 'claimed' : 'unmatched';
  }

  const allowTextTarget =
    historyMode === 'text' ||
    matchesRule(options.allowTextTarget, shortcutContext);

  if (
    targetElement &&
    isInsideContentEditable(targetElement) &&
    !allowTextTarget
  ) {
    return inScope ? 'claimed' : 'unmatched';
  }
  if (isNativeFormControlTarget(target) && !allowTextTarget) {
    return inScope ? 'claimed' : 'unmatched';
  }

  if (options.scope !== undefined && !inScope) {
    const scopeElement = resolveScopeElement(options.scope);

    if (!scopeElement) return 'unmatched';

    const isDocumentCanvas =
      target === registration.ownerDocument.body ||
      target === registration.ownerDocument.documentElement ||
      target === registration.listenerTarget;

    if (
      !isDocumentCanvas &&
      historyMode !== 'surface' &&
      historyMode !== 'text' &&
      historyEditorId === null &&
      !matchesRule(options.allowOutsideScope, shortcutContext)
    ) {
      return 'unmatched';
    }
  }

  if (historyTarget) {
    const scopedEditorId =
      historyEditorId !== null &&
      historyTarget.id !== historyEditorId &&
      historyTarget.matchesEditorId
        ? historyEditorId
        : undefined;
    const coordinatorBridge =
      getHistoryCoordinatorShortcutBridge(historyTarget);

    if (coordinatorBridge) {
      const handled = coordinatorBridge.runShortcut(direction, {
        ...(scopedEditorId !== undefined ? { editorId: scopedEditorId } : {}),
        ...(options.filter !== undefined ? { filter: options.filter } : {}),
        focusPolicy: options.focusPolicy ?? 'preserve',
        ...(repeat ? { repeat: true } : {}),
      });

      if (handled) {
        // native-override: target history handled this global undo/redo shortcut
        event.preventDefault();
      }

      return 'claimed';
    }

    const targetOptions =
      options.filter !== undefined || scopedEditorId !== undefined
        ? {
            ...options.filter,
            ...(scopedEditorId !== undefined
              ? { editorId: scopedEditorId }
              : {}),
          }
        : undefined;
    const canRun =
      direction === 'undo'
        ? (historyTarget.canUndo?.(targetOptions) ?? true)
        : (historyTarget.canRedo?.(targetOptions) ?? true);

    if (canRun) {
      const outcome =
        direction === 'undo'
          ? historyTarget.undo(targetOptions)
          : historyTarget.redo(targetOptions);

      if (outcome !== false) {
        // native-override: target history handled this global undo/redo shortcut
        event.preventDefault();
      }
    }

    return 'claimed';
  }

  if (
    !targetEditor ||
    !targetRuntime ||
    targetEditor.read.view.isReadOnly() ||
    isProposeOnlyView(targetEditor) ||
    targetEditor.read.view.isComposing() ||
    targetRuntime.readOnly ||
    targetRuntime.hasForeignComposing() ||
    !hasEditorHistoryRuntime(targetEditor)
  ) {
    return 'claimed';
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
    rootCheck: registration.followsContext ? 'check' : 'skip',
    runtime: targetRuntime,
  });

  if (handled) {
    // native-override: model history handled this global undo/redo shortcut
    event.preventDefault();
  }

  return 'claimed';
};

type ShortcutRegistry = {
  active: ShortcutRegistration[];
  onActivate: (event: Event) => void;
  onBeforeInput: (event: Event) => void;
  onKeyDown: (event: Event) => void;
};

const shortcutRegistries = new WeakMap<
  Document | ShadowRoot,
  ShortcutRegistry
>();
const claimedShortcutEvents = new WeakSet<Event>();

const resolveRegistrationOwnershipElement = (
  registration: ShortcutRegistration
): HTMLElement | null => {
  const scopeElement = resolveScopeElement(
    registration.optionsRef.current.scope
  );

  if (scopeElement) return scopeElement;
  if (!registration.resolvedEditor) return null;

  return (
    resolveActiveTarget(
      registration.resolvedEditor,
      registration.followsContext,
      registration.contextScopeRef.current
    ).runtime?.rootElement ?? null
  );
};

const isOwnedByAncestorTarget = (
  reg: ShortcutRegistration,
  candidates: readonly ShortcutRegistration[]
): boolean => {
  if (reg.resolvedTarget || !reg.resolvedEditor) return false;

  const ids = [
    reg.resolvedEditor.id,
    getEditorRuntimeOwner(reg.resolvedEditor).id,
  ];
  const active = resolveActiveTarget(
    reg.resolvedEditor,
    reg.followsContext,
    reg.contextScopeRef.current
  ).editor;

  if (active && !ids.includes(active.id)) ids.push(active.id);

  const regScopeEl = resolveRegistrationOwnershipElement(reg);

  for (const candidate of candidates) {
    if (
      candidate === reg ||
      candidate.optionsRef.current.enabled === false ||
      !candidate.resolvedTarget?.matchesEditorId
    ) {
      continue;
    }

    const candidateScope = resolveScopeElement(
      candidate.optionsRef.current.scope
    );

    if (
      candidateScope &&
      regScopeEl &&
      !containsShadowAware(candidateScope, regScopeEl)
    ) {
      continue;
    }
    if (ids.some((id) => candidate.resolvedTarget?.matchesEditorId?.(id))) {
      return true;
    }
  }

  return false;
};

const pickInnermostRegistration = (
  registrations: readonly ShortcutRegistration[],
  target: Node,
  resolveEl: (reg: ShortcutRegistration) => HTMLElement | null
): ShortcutRegistration | null => {
  let winner: ShortcutRegistration | null = null;
  let winnerEl: HTMLElement | null = null;

  for (const reg of registrations) {
    if (reg.optionsRef.current.enabled === false) continue;
    if (isOwnedByAncestorTarget(reg, registrations)) continue;

    const el = resolveEl(reg);

    if (!el || !containsShadowAware(el, target)) continue;
    if (!winnerEl || (winnerEl !== el && containsShadowAware(winnerEl, el))) {
      winner = reg;
      winnerEl = el;
    }
  }

  return winner;
};

const promoteMatchingRegistration = (
  registry: ShortcutRegistry,
  ownerDocument: Document,
  event: Event
): void => {
  if (registry.active.length <= 1) return;

  const target = resolveShortcutTarget(event, ownerDocument);

  if (!isDOMNode(target)) return;

  const winner = pickInnermostRegistration(
    registry.active.slice().reverse(),
    target,
    resolveRegistrationOwnershipElement
  );

  if (!winner) return;

  const idx = registry.active.indexOf(winner);

  if (idx !== -1 && idx < registry.active.length - 1) {
    registry.active.splice(idx, 1);
    registry.active.push(winner);
  }
};

const dispatchRegistryHistoryEvent = (
  registry: ShortcutRegistry,
  ownerDocument: Document,
  event: InputEvent | KeyboardEvent,
  direction: HistoryDirection,
  repeat: boolean
): void => {
  const target = resolveShortcutTarget(event, ownerDocument);
  const targetElement = asShadowElement(target);
  const info: DispatchEventInfo = {
    direction,
    event,
    historyEditorId: readDeclarativeHistoryEditorId(targetElement),
    historyMode: readDeclarativeHistoryMode(targetElement),
    repeat,
    target,
    targetElement,
  };
  const candidates = registry.active.slice().reverse();

  // Pass 1: route exclusively to the innermost matching `scope` container
  // unless an explicit `data-editor-history-editor` targets another editor.
  if (isDOMNode(target) && info.historyEditorId === null) {
    const scopedWinner = pickInnermostRegistration(candidates, target, (reg) =>
      resolveScopeElement(reg.optionsRef.current.scope)
    );

    if (scopedWinner) {
      dispatchGlobalHistoryCandidate(scopedWinner, info, true);
      claimedShortcutEvents.add(event);

      return;
    }
  }

  // Pass 2: target is outside all explicit scopes (document canvas, portaled
  // panels, or unscoped editors). Walk in priority order (most recently
  // focused / mounted first) and stop at the first claiming registration.
  for (const reg of candidates) {
    if (isOwnedByAncestorTarget(reg, candidates)) continue;

    if (dispatchGlobalHistoryCandidate(reg, info, false) === 'claimed') {
      claimedShortcutEvents.add(event);
      return;
    }
  }
};

const dispatchRegistryKeyDown = (
  registry: ShortcutRegistry,
  ownerDocument: Document,
  rawEvent: Event
): void => {
  const event = rawEvent as KeyboardEvent;

  if (
    event.defaultPrevented ||
    claimedShortcutEvents.has(event) ||
    isComposingKeyEvent(event) ||
    event.altKey
  ) {
    return;
  }

  const direction = getHistoryDirectionFromNativeEvent(event);

  if (!direction) return;
  dispatchRegistryHistoryEvent(
    registry,
    ownerDocument,
    event,
    direction,
    Boolean(event.repeat)
  );
};

const dispatchRegistryBeforeInput = (
  registry: ShortcutRegistry,
  ownerDocument: Document,
  rawEvent: Event
): void => {
  const event = rawEvent as InputEvent;

  if (event.defaultPrevented || claimedShortcutEvents.has(event)) return;

  const direction: HistoryDirection | null =
    event.inputType === 'historyUndo'
      ? 'undo'
      : event.inputType === 'historyRedo'
        ? 'redo'
        : null;

  if (!direction) return;
  dispatchRegistryHistoryEvent(
    registry,
    ownerDocument,
    event,
    direction,
    false
  );
};

const registerShortcut = (
  listenerTarget: Document | ShadowRoot,
  registration: ShortcutRegistration
): (() => void) => {
  let registry = shortcutRegistries.get(listenerTarget);

  if (!registry) {
    const { ownerDocument } = registration;
    const created: ShortcutRegistry = {
      active: [],
      onActivate: (event) => {
        promoteMatchingRegistration(created, ownerDocument, event);
      },
      onBeforeInput: (event) => {
        dispatchRegistryBeforeInput(created, ownerDocument, event);
      },
      onKeyDown: (event) => {
        dispatchRegistryKeyDown(created, ownerDocument, event);
      },
    };

    listenerTarget.addEventListener('keydown', created.onKeyDown);
    listenerTarget.addEventListener('beforeinput', created.onBeforeInput);
    listenerTarget.addEventListener('focusin', created.onActivate, true);
    listenerTarget.addEventListener('pointerdown', created.onActivate, {
      capture: true,
      passive: true,
    });
    shortcutRegistries.set(listenerTarget, created);
    registry = created;
  }

  registry.active.push(registration);

  return () => {
    const current = shortcutRegistries.get(listenerTarget);

    if (!current) return;

    const idx = current.active.indexOf(registration);

    if (idx !== -1) current.active.splice(idx, 1);

    if (current.active.length === 0) {
      listenerTarget.removeEventListener('keydown', current.onKeyDown);
      listenerTarget.removeEventListener('beforeinput', current.onBeforeInput);
      listenerTarget.removeEventListener('focusin', current.onActivate, true);
      listenerTarget.removeEventListener(
        'pointerdown',
        current.onActivate,
        true
      );
      shortcutRegistries.delete(listenerTarget);
    }
  };
};

const bindGlobalHistoryShortcuts = ({
  contextScopeRef,
  followsContext,
  optionsRef,
  resolvedEditor,
  resolvedTarget,
  targetDocument,
}: Readonly<{
  contextScopeRef: RefObject<HistoryGateScope | null>;
  followsContext: boolean;
  optionsRef: RefObject<UseGlobalHistoryShortcutsOptions>;
  resolvedEditor: ReactRuntimeEditor | null;
  resolvedTarget: GlobalHistoryTarget | null;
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
  let unregisterCurrent: (() => void) | null = null;
  let trackedRuntime: EditableDOMRuntime | null = null;
  let unsubscribeRootChange: (() => void) | undefined;

  const detach = () => {
    unregisterCurrent?.();
    unregisterCurrent = null;
    currentTarget = null;
  };

  const attach = (nextTarget: Document | ShadowRoot | null) => {
    if (nextTarget === currentTarget) return;
    detach();
    if (!nextTarget) return;

    const ownerDocument = isShadowRootNode(nextTarget)
      ? nextTarget.ownerDocument
      : nextTarget;

    unregisterCurrent = registerShortcut(nextTarget, {
      contextScopeRef,
      followsContext,
      listenerTarget: nextTarget,
      optionsRef,
      ownerDocument,
      resolvedEditor,
      resolvedTarget,
    });
    currentTarget = nextTarget;
  };

  const syncTarget = () => {
    if (!resolvedEditor) {
      attach(resolveListenerTarget(null));
      return;
    }

    const runtime = resolveTrackingRuntime(
      resolvedEditor,
      followsContext,
      contextScopeRef.current
    );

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

  const stopDOMScope =
    !targetDocument && resolvedEditor
      ? subscribeEditorDOMScope(resolvedEditor, syncTarget)
      : undefined;
  const presentation = contextScopeRef.current?.presentation;
  const stopPresentation =
    !targetDocument && followsContext && presentation && resolvedEditor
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
 * history shortcuts for an editor or target-agnostic history controller while
 * respecting `ForeignSurface` boundaries, declarative
 * `data-editor-history="surface" | "text" | "ignore"` markers, stacked/focused
 * scopes, native form controls, nested editable hosts, blocking overlays, IME
 * composition, read-only views, and Shadow DOM / iframe `ownerDocument`
 * isolation.
 */
export function useGlobalHistoryShortcuts(
  options: UseGlobalHistoryShortcutsOptions = {}
): void {
  const {
    editor: providedEditor,
    enabled = true,
    scope,
    target: providedTarget,
    targetDocument,
  } = options;
  const hasExplicitEditor = providedEditor !== undefined;
  const hasExplicitTarget = providedTarget !== undefined;
  const context = useOptionalPliteRuntimeContext();
  const resolvedTarget = providedTarget ?? null;
  const resolvedEditor = (
    hasExplicitTarget
      ? null
      : hasExplicitEditor
        ? providedEditor
        : (context?.runtime ?? null)
  ) as ReactRuntimeEditor | null;
  const followsContext =
    !hasExplicitTarget && !hasExplicitEditor && Boolean(context?.historyScope);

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
    if (!enabled || (!resolvedEditor && !resolvedTarget)) return undefined;

    return bindGlobalHistoryShortcuts({
      contextScopeRef,
      followsContext,
      optionsRef,
      resolvedEditor,
      resolvedTarget,
      targetDocument,
    });
  }, [
    enabled,
    explicitScopeElement,
    followsContext,
    presentation,
    resolvedEditor,
    resolvedTarget,
    targetDocument,
  ]);
}
