import type { RefObject } from 'react';

import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { readLatestShownWritableView } from '../../core/root-target';
import { isProposeOnlyView } from '../../core/view-scope';
import {
  closestShadowAware,
  containsShadowAware,
  getActiveElement,
  isComposingKeyEvent,
  isDOMElement,
  isDOMNode,
} from '../../dom';
import { asShadowElement, getShadowRootOf } from '../../internal/shadow-dom';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import {
  getHistoryDirectionFromNativeEvent,
  type HistoryDirection,
} from '../editable/history-keyboard';
import { getMountedEditableDOMRuntimes } from '../editable/mounted-dom-runtimes';
import {
  getHistoryRuntime,
  type HistoryGateScope,
} from '../editable/mutation-history';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import type {
  GlobalHistoryTarget,
  UseGlobalHistoryShortcutsOptions,
} from './use-global-history-shortcuts';

const HISTORY_ATTR = 'data-editor-history';
const HISTORY_ATTR_SELECTOR = '[data-editor-history]';
const HISTORY_EDITOR_ATTR = 'data-editor-history-editor';
const HISTORY_EDITOR_ATTR_SELECTOR = '[data-editor-history-editor]';

type DeclarativeHistoryMode = 'ignore' | 'surface' | 'text';

export type ShortcutRegistration = {
  contextScopeRef: RefObject<HistoryGateScope | null>;
  followsContext: boolean;
  listenerTarget: Document | ShadowRoot;
  optionsRef: RefObject<UseGlobalHistoryShortcutsOptions>;
  ownerDocument: Document;
  resolvedEditor: ReactRuntimeEditor | null;
  resolvedTarget: GlobalHistoryTarget | null;
};

export type ShortcutDispatchOutcome = 'claimed' | 'unmatched';

export type DispatchEventInfo = Readonly<{
  direction: HistoryDirection;
  event: InputEvent | KeyboardEvent;
  historyEditorId: string | null;
  historyMode: DeclarativeHistoryMode | null;
  repeat: boolean;
  target: EventTarget | null;
  targetElement: Element | null;
}>;

export type ShortcutCandidateDispatcher = (
  registration: ShortcutRegistration,
  info: DispatchEventInfo,
  inScope: boolean
) => ShortcutDispatchOutcome;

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

export const isScopeRef = (
  scope: UseGlobalHistoryShortcutsOptions['scope']
): scope is RefObject<HTMLElement | null> =>
  Boolean(scope && typeof scope === 'object' && 'current' in scope);

export const resolveScopeElement = (
  scope: UseGlobalHistoryShortcutsOptions['scope']
): HTMLElement | null => (isScopeRef(scope) ? scope.current : (scope ?? null));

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

export const resolveActiveShortcutTarget = (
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

export const resolveTrackingShortcutRuntime = (
  resolvedEditor: ReactRuntimeEditor,
  followsContext: boolean,
  contextScope: HistoryGateScope | null
): EditableDOMRuntime | null =>
  resolveActiveShortcutTarget(resolvedEditor, followsContext, contextScope)
    .runtime ??
  (followsContext
    ? (getMountedEditableDOMRuntimes(resolvedEditor)[0] ?? null)
    : null);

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
    resolveActiveShortcutTarget(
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
  if (
    reg.resolvedTarget ||
    !reg.resolvedEditor ||
    isProposeOnlyView(reg.resolvedEditor)
  ) {
    return false;
  }

  const ids = [
    reg.resolvedEditor.id,
    getEditorRuntimeOwner(reg.resolvedEditor).id,
  ];
  const active = resolveActiveShortcutTarget(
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

const collectContainingRegistrations = (
  registrations: readonly ShortcutRegistration[],
  target: Node,
  resolveEl: (reg: ShortcutRegistration) => HTMLElement | null
): ShortcutRegistration[] => {
  const matched: Array<{
    el: HTMLElement;
    order: number;
    reg: ShortcutRegistration;
  }> = [];

  for (let order = 0; order < registrations.length; order += 1) {
    const reg = registrations[order];

    if (reg.optionsRef.current.enabled === false) continue;
    if (isOwnedByAncestorTarget(reg, registrations)) continue;

    const el = resolveEl(reg);

    if (!el || !containsShadowAware(el, target)) continue;
    matched.push({ el, order, reg });
  }

  matched.sort((a, b) => {
    if (a.el === b.el) return a.order - b.order;
    if (containsShadowAware(b.el, a.el)) return -1;
    if (containsShadowAware(a.el, b.el)) return 1;
    return a.order - b.order;
  });

  return matched.map((item) => item.reg);
};

const promoteMatchingRegistration = (
  registry: ShortcutRegistry,
  ownerDocument: Document,
  event: Event
): void => {
  if (registry.active.length <= 1) return;

  const target = resolveShortcutTarget(event, ownerDocument);

  if (!isDOMNode(target)) return;

  const winner =
    collectContainingRegistrations(
      registry.active.slice().reverse(),
      target,
      resolveRegistrationOwnershipElement
    )[0] ?? null;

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
  repeat: boolean,
  dispatchCandidate: ShortcutCandidateDispatcher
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
  const tried = new Set<ShortcutRegistration>();

  // Walk enclosing scopes innermost-to-outermost (LIFO tie-break) unless an
  // explicit `data-editor-history-editor` targets another owner.
  if (isDOMNode(target) && info.historyEditorId === null) {
    const scopedCandidates = collectContainingRegistrations(
      candidates,
      target,
      (reg) => resolveScopeElement(reg.optionsRef.current.scope)
    );

    for (const reg of scopedCandidates) {
      tried.add(reg);
      if (dispatchCandidate(reg, info, true) === 'claimed') {
        claimedShortcutEvents.add(event);
        return;
      }
    }
  }

  // Fall through to remaining untried candidates in LIFO order.
  for (const reg of candidates) {
    if (tried.has(reg) || isOwnedByAncestorTarget(reg, candidates)) continue;

    if (dispatchCandidate(reg, info, false) === 'claimed') {
      claimedShortcutEvents.add(event);
      return;
    }
  }
};

const dispatchRegistryKeyDown = (
  registry: ShortcutRegistry,
  ownerDocument: Document,
  rawEvent: Event,
  dispatchCandidate: ShortcutCandidateDispatcher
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
    Boolean(event.repeat),
    dispatchCandidate
  );
};

const dispatchRegistryBeforeInput = (
  registry: ShortcutRegistry,
  ownerDocument: Document,
  rawEvent: Event,
  dispatchCandidate: ShortcutCandidateDispatcher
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
    false,
    dispatchCandidate
  );
};

export const registerGlobalHistoryShortcut = (
  listenerTarget: Document | ShadowRoot,
  registration: ShortcutRegistration,
  dispatchCandidate: ShortcutCandidateDispatcher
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
        dispatchRegistryBeforeInput(
          created,
          ownerDocument,
          event,
          dispatchCandidate
        );
      },
      onKeyDown: (event) => {
        dispatchRegistryKeyDown(
          created,
          ownerDocument,
          event,
          dispatchCandidate
        );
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
