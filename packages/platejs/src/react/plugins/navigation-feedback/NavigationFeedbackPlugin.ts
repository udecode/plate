import React from 'react';

import {
  type Anchor,
  type DecorationAttributes,
  type DecorationRefresh,
  type EditorRuntimeCarrier,
  ElementApi,
  getInternalEditorRuntimeOwner,
  MAIN_ROOT_KEY,
  type NodeKey,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../../../facade';
import { DOMPlugin } from '../../../lib/plugins/dom/DOMPlugin';
import type { Editor } from '../../editor';
import { useIsomorphicLayoutEffect } from '../../internal/react-helpers';
import type { ReactDecoration, ReactDecorationSource } from '../../plite-react';
import {
  definePlugin,
  type ViewElementAttributeEntry,
  type ViewElementAttributes,
} from '../../plugin';
import type {
  NavigationFeedbackPluginState,
  NavigationFlashTargetOptions,
} from './types';

type ElementFeedbackTarget = Readonly<{
  attributes: ViewElementAttributes;
  duration: number;
  key: NodeKey;
  kind: 'element';
  pulse: number;
}>;

type RangeFeedbackTarget = Readonly<{
  anchor: Anchor<Range>;
  attributes: DecorationAttributes;
  duration: number;
  kind: 'range';
  pulse: number;
}>;

type MountedFeedbackTarget = ElementFeedbackTarget | RangeFeedbackTarget;

type MountedFeedbackSubscriber = {
  activeState: MountedFeedback | null;
  listener: () => void;
  view: Editor;
};

type MountedFeedback = {
  pulse: number;
  rangeSource: ReactDecorationSource | null;
  refreshRange: ((input: DecorationRefresh) => void) | null;
  root: HTMLElement;
  subscriber: MountedFeedbackSubscriber | null;
  target: MountedFeedbackTarget | null;
  timeout: ReturnType<typeof setTimeout> | null;
  unsubscribeCommit: (() => void) | null;
};

const feedbackByRoot = new WeakMap<HTMLElement, MountedFeedback>();
const subscribersByOwner = new WeakMap<
  EditorRuntimeCarrier,
  Set<MountedFeedbackSubscriber>
>();
const rangeHostListenersByOwner = new WeakMap<
  EditorRuntimeCarrier,
  Set<() => void>
>();
const EMPTY_ENTRIES: readonly ViewElementAttributeEntry[] = Object.freeze([]);
const EMPTY_DECORATIONS: readonly ReactDecoration[] = Object.freeze([]);
const NOOP = () => {};
const RESERVED_DECORATION_ATTRIBUTES = new Set([
  'data-editor-decoration',
  'data-editor-inactive-selection',
  'data-editor-inactive-selection-caret',
  'data-editor-inline',
  'data-editor-leaf',
  'data-editor-length',
  'data-editor-node',
  'data-editor-placeholder',
  'data-editor-spacer',
  'data-editor-string',
  'data-editor-view-selection',
  'data-editor-void',
  'data-editor-zero-width',
]);
let activeElementFeedbackCount = 0;
let activeRangeFeedbackCount = 0;

const isModelEditor = (editor: EditorRuntimeCarrier) =>
  getInternalEditorRuntimeOwner(editor) === editor;
const emptySnapshot = () => null;
const normalizeRootKey = (root: string | undefined) =>
  root === undefined || root === MAIN_ROOT_KEY ? undefined : root;

const assertValidDuration = (duration: number) => {
  if (!Number.isFinite(duration) || duration < 0) {
    throw new RangeError(
      'Flash duration must be a finite non-negative number.'
    );
  }
};

const findMountedSubscriber = (
  editor: EditorRuntimeCarrier,
  root: HTMLElement
): MountedFeedbackSubscriber | null => {
  const subscribers = subscribersByOwner.get(
    getInternalEditorRuntimeOwner(editor)
  );

  if (!subscribers) return null;

  for (const subscriber of subscribers) {
    if (subscriber.view.api.dom.root() === root) return subscriber;
  }

  return null;
};

const notifyRangeHostListeners = (owner: EditorRuntimeCarrier) => {
  const listeners = rangeHostListenersByOwner.get(owner);

  if (!listeners) return;

  for (const listener of listeners) {
    listener();
  }
};

const cloneSafeRangeAttributes = (
  attributes: DecorationAttributes | undefined
): DecorationAttributes | null => {
  if (attributes === undefined) {
    return Object.freeze({});
  }
  if (
    typeof attributes !== 'object' ||
    attributes === null ||
    Array.isArray(attributes)
  ) {
    return null;
  }

  const copied: Record<string, unknown> = {};

  for (const name of Object.keys(attributes)) {
    const value = (attributes as Record<string, unknown>)[name];

    if (RESERVED_DECORATION_ATTRIBUTES.has(name)) {
      return null;
    }
    if (name === 'className') {
      if (value !== undefined && typeof value !== 'string') return null;
      copied.className = value;
      continue;
    }
    if (name === 'style') {
      if (
        value !== undefined &&
        (typeof value !== 'object' || value === null || Array.isArray(value))
      ) {
        return null;
      }
      copied.style = value
        ? Object.freeze({ ...(value as Record<string, unknown>) })
        : value;
      continue;
    }
    if (!name.startsWith('aria-') && !name.startsWith('data-')) {
      return null;
    }
    if (
      value !== undefined &&
      typeof value !== 'boolean' &&
      typeof value !== 'number' &&
      typeof value !== 'string'
    ) {
      return null;
    }
    copied[name] = value;
  }

  return Object.freeze(copied) as DecorationAttributes;
};

const normalizeValidViewRange = (view: Editor, range: Range): Range | null => {
  if (!RangeApi.isRange(range) || RangeApi.isCollapsed(range)) return null;

  let rangeRoot: string | undefined;

  try {
    rangeRoot = normalizeRootKey(SelectionApi.root(range));
  } catch {
    return null;
  }
  const viewRoot = normalizeRootKey(view.read.view.root());

  if (rangeRoot !== viewRoot) return null;

  const [start, end] = RangeApi.edges(range);
  const startEntry = view.read.nodes.get(start.path);
  const endEntry = view.read.nodes.get(end.path);

  if (!startEntry || !endEntry) return null;
  if (!TextApi.isText(startEntry[0]) || !TextApi.isText(endEntry[0])) {
    return null;
  }
  if (
    !Number.isInteger(start.offset) ||
    start.offset < 0 ||
    start.offset > startEntry[0].text.length ||
    !Number.isInteger(end.offset) ||
    end.offset < 0 ||
    end.offset > endEntry[0].text.length
  ) {
    return null;
  }

  return { anchor: start, focus: end };
};

const collectRangeLeafKeys = (
  view: Editor,
  range: Range
): readonly NodeKey[] => {
  const keys: NodeKey[] = [];

  for (const [node, path] of view.read.nodes.entries({ at: range })) {
    if (!TextApi.isText(node)) continue;
    const key = view.key(path);

    if (key) keys.push(key);
  }

  return keys;
};

const getOrCreateRangeSource = (
  state: MountedFeedback
): ReactDecorationSource => {
  if (state.rangeSource) return state.rangeSource;

  const source: ReactDecorationSource = {
    id: 'navigation-feedback-range',
    observe: ({ editor: observedView, refresh }) => {
      state.refreshRange = refresh;

      const activeRange = state.target?.kind === 'range' ? state.target : null;

      if (activeRange) {
        const view = (observedView ?? state.subscriber?.view) as
          | Editor
          | undefined;
        const resolved = view ? activeRange.anchor.resolve(view) : null;

        refresh({
          nodeKeys:
            view && resolved && !RangeApi.isCollapsed(resolved)
              ? collectRangeLeafKeys(view, resolved)
              : [],
        });
      } else {
        refresh({ clear: true, nodeKeys: [] });
      }

      return () => {
        if (state.refreshRange === refresh) {
          state.refreshRange = null;
        }
      };
    },
    read: ({ editor: readView, entry: [node, path] }) => {
      const activeRange = state.target?.kind === 'range' ? state.target : null;

      if (!activeRange || !TextApi.isText(node)) return EMPTY_DECORATIONS;

      const view = (readView ?? state.subscriber?.view) as Editor | undefined;

      if (!view) return EMPTY_DECORATIONS;

      const resolved = activeRange.anchor.resolve(view);

      if (!resolved || RangeApi.isCollapsed(resolved)) {
        return EMPTY_DECORATIONS;
      }

      const textRange = view.read.ranges.get(path);

      if (!textRange) return EMPTY_DECORATIONS;

      const intersection = RangeApi.intersection(resolved, textRange);

      if (!intersection || RangeApi.isCollapsed(intersection)) {
        return EMPTY_DECORATIONS;
      }

      const leafKey = view.key(path);

      return [
        {
          attributes: {
            ...activeRange.attributes,
            'data-nav-cycle': String(activeRange.pulse % 2),
            'data-nav-pulse': String(activeRange.pulse),
            'data-nav-target': 'true',
            'data-nav-target-kind': 'range',
            style: {
              ...activeRange.attributes.style,
              '--editor-nav-feedback-duration': `${activeRange.duration}ms`,
            },
          },
          key: `nav-flash:${activeRange.pulse}:${leafKey ?? path.join('.')}`,
          range: intersection,
        },
      ];
    },
  };

  state.rangeSource = source;

  return source;
};

const clear = (state: MountedFeedback, unmount = false) => {
  if (state.timeout !== null) {
    clearTimeout(state.timeout);
    state.timeout = null;
  }
  if (state.unsubscribeCommit !== null) {
    const unsubscribe = state.unsubscribeCommit;

    state.unsubscribeCommit = null;
    unsubscribe();
  }
  if (unmount && feedbackByRoot.get(state.root) === state) {
    feedbackByRoot.delete(state.root);
  }
  const { subscriber, target } = state;
  const owner = subscriber
    ? getInternalEditorRuntimeOwner(subscriber.view)
    : null;

  if (unmount) {
    if (subscriber?.activeState === state) subscriber.activeState = null;
    state.subscriber = null;
  }

  state.target = null;

  if (target?.kind === 'element') {
    activeElementFeedbackCount -= 1;
    if (!unmount) subscriber?.listener();
  } else if (target?.kind === 'range') {
    target.anchor.release();
    activeRangeFeedbackCount -= 1;
    state.refreshRange?.({ clear: true, nodeKeys: [] });
    if (owner) notifyRangeHostListeners(owner);
  }
};

const activateTarget = (
  root: HTMLElement,
  subscriber: MountedFeedbackSubscriber,
  createTarget: (pulse: number) => MountedFeedbackTarget,
  resolvedRange?: Range
) => {
  if (subscriber.activeState && subscriber.activeState.root !== root) {
    clear(subscriber.activeState, true);
  }

  let state = feedbackByRoot.get(root);

  if (!state) {
    state = {
      pulse: 0,
      rangeSource: null,
      refreshRange: null,
      root,
      subscriber,
      target: null,
      timeout: null,
      unsubscribeCommit: null,
    };
    feedbackByRoot.set(root, state);
  }

  state.subscriber = subscriber;
  subscriber.activeState = state;
  if (state.timeout !== null) clearTimeout(state.timeout);

  const previous = state.target;

  state.pulse += 1;
  const { pulse } = state;
  const nextTarget = createTarget(pulse);

  if (previous?.kind === 'element') {
    activeElementFeedbackCount -= 1;
  } else if (previous?.kind === 'range') {
    previous.anchor.release();
    activeRangeFeedbackCount -= 1;
  }

  state.target = nextTarget;
  if (nextTarget.kind === 'element') {
    activeElementFeedbackCount += 1;
  } else {
    activeRangeFeedbackCount += 1;
  }

  const activeState = state;

  if (previous === null) {
    state.unsubscribeCommit = subscriber.view.subscribeCommit(() => {
      const current = activeState.target;

      if (!current) return;
      if (current.kind === 'element') {
        if (!subscriber.view.read.nodes.path(current.key)) {
          clear(activeState);
        }
        return;
      }

      const live = current.anchor.resolve(subscriber.view);

      if (!live || RangeApi.isCollapsed(live)) {
        clear(activeState);
      }
    });
  }

  state.timeout = setTimeout(() => {
    if (
      feedbackByRoot.get(root) === activeState &&
      activeState.target?.pulse === pulse
    ) {
      clear(activeState);
    }
  }, nextTarget.duration);

  const owner = getInternalEditorRuntimeOwner(subscriber.view);

  if (nextTarget.kind === 'range') {
    getOrCreateRangeSource(state);
    if (previous?.kind === 'element') subscriber.listener();
    if (previous?.kind === 'range' && state.refreshRange && resolvedRange) {
      state.refreshRange({ clear: true, nodeKeys: [] });
      state.refreshRange({
        nodeKeys: collectRangeLeafKeys(subscriber.view, resolvedRange),
      });
    }
    notifyRangeHostListeners(owner);
  } else {
    if (previous?.kind === 'range') {
      state.refreshRange?.({ clear: true, nodeKeys: [] });
      notifyRangeHostListeners(owner);
    }
    subscriber.listener();
  }
};

/**
 * Subscribe a mounted `<PlateRoot>` surface to its view-local inline range flash
 * `DecorationSource`. Returns `null` when idle or disabled so cold-mounted
 * editors keep `decorationStore.hasSources() === false`.
 */
export const useNavigationRangeDecorationSource = (
  editor: EditorRuntimeCarrier,
  editableRef: React.RefObject<HTMLElement | null>,
  enabled = true
): ReactDecorationSource | null => {
  const owner = getInternalEditorRuntimeOwner(editor);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      if (!enabled) return NOOP;

      let listeners = rangeHostListenersByOwner.get(owner);

      if (!listeners) {
        listeners = new Set();
        rangeHostListenersByOwner.set(owner, listeners);
      }

      listeners.add(listener);

      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          rangeHostListenersByOwner.delete(owner);
        }
      };
    },
    [enabled, owner]
  );
  const getSnapshot = React.useCallback(() => {
    if (!enabled || activeRangeFeedbackCount === 0) return null;
    const root = editableRef.current;

    if (!root) return null;

    const state = feedbackByRoot.get(root);

    return state?.target?.kind === 'range'
      ? getOrCreateRangeSource(state)
      : null;
  }, [editableRef, enabled]);

  return React.useSyncExternalStore(subscribe, getSnapshot, emptySnapshot);
};

const initialState: NavigationFeedbackPluginState = { duration: 1600 };

export const NavigationFeedbackPlugin = definePlugin('navigation', {
  dependencies: [DOMPlugin],
  initialState,
  api: ({ editor, store }) => ({
    /** Flash one live element or inline range in this mounted view without changing the document or selection. */
    flashTarget: (options: NavigationFlashTargetOptions) => {
      const root = isModelEditor(editor) ? null : editor.api.dom.root();
      const subscriber = root ? findMountedSubscriber(editor, root) : null;

      if (!root || !subscriber) return false;

      const duration = options.duration ?? store.get('duration');

      if ('range' in options && options.range !== undefined) {
        if ('key' in options && options.key !== undefined) return false;

        const normalizedRange = normalizeValidViewRange(
          subscriber.view,
          options.range
        );

        if (!normalizedRange) return false;

        const copiedAttributes = cloneSafeRangeAttributes(options.attributes);

        if (!copiedAttributes) return false;
        assertValidDuration(duration);

        const anchor = subscriber.view.anchor(normalizedRange, {
          association: 'inward',
          deletion: 'drop',
        });
        const resolved = anchor.resolve(subscriber.view);

        if (!resolved || RangeApi.isCollapsed(resolved)) {
          anchor.release();

          return false;
        }

        activateTarget(
          root,
          subscriber,
          (pulse) =>
            Object.freeze({
              anchor,
              attributes: copiedAttributes,
              duration,
              kind: 'range',
              pulse,
            }),
          resolved
        );

        return true;
      }

      const { key, attributes = {} } = options;

      if (!key) return false;

      const path = editor.read.nodes.path(key);

      if (!path || !ElementApi.isElement(editor.read.nodes.get(path)?.[0])) {
        return false;
      }
      assertValidDuration(duration);

      const copied = Object.freeze({
        ...attributes,
        ...(attributes.style
          ? { style: Object.freeze({ ...attributes.style }) }
          : {}),
      });

      activateTarget(root, subscriber, (pulse) =>
        Object.freeze({
          attributes: copied,
          duration,
          key,
          kind: 'element',
          pulse,
        })
      );

      return true;
    },
    /** Clear this mounted view's feedback, returning whether a target was active. */
    clear: () => {
      if (
        (activeElementFeedbackCount === 0 && activeRangeFeedbackCount === 0) ||
        isModelEditor(editor)
      ) {
        return false;
      }
      const root = editor.api.dom.root();
      const state = root && feedbackByRoot.get(root);

      if (!state || state.target === null) {
        return false;
      }
      clear(state);

      return true;
    },
  }),
  render: {
    useViewElementAttributes({ view }) {
      const listenerRef = React.useRef<(() => void) | null>(null);

      useIsomorphicLayoutEffect(() => {
        const owner = getInternalEditorRuntimeOwner(view);
        let subscribers = subscribersByOwner.get(owner);

        if (!subscribers) {
          subscribers = new Set();
          subscribersByOwner.set(owner, subscribers);
        }

        const subscriber: MountedFeedbackSubscriber = {
          activeState: null,
          listener: () => {
            listenerRef.current?.();
          },
          view: view as Editor,
        };

        subscribers.add(subscriber);

        return () => {
          subscribers.delete(subscriber);
          if (subscribers.size === 0) {
            subscribersByOwner.delete(owner);
          }
          if (subscriber.activeState) {
            clear(subscriber.activeState, true);
          }
        };
      }, [view]);

      const subscribe = React.useCallback((listener: () => void) => {
        listenerRef.current = listener;

        return () => {
          if (listenerRef.current === listener) {
            listenerRef.current = null;
          }
        };
      }, []);
      const getSnapshot = React.useCallback(() => {
        if (activeElementFeedbackCount === 0) return null;
        const root = view.api.dom.root();
        const target = root ? feedbackByRoot.get(root)?.target : null;

        return target?.kind === 'element' ? target : null;
      }, [view]);
      const target = React.useSyncExternalStore(
        subscribe,
        getSnapshot,
        emptySnapshot
      );

      return React.useMemo(
        () =>
          target
            ? [
                {
                  key: target.key,
                  attributes: {
                    ...target.attributes,
                    'data-nav-target': 'true',
                    'data-nav-pulse': String(target.pulse),
                    'data-nav-cycle': String(target.pulse % 2),
                    style: {
                      ...target.attributes.style,
                      '--editor-nav-feedback-duration': `${target.duration}ms`,
                    },
                  },
                },
              ]
            : EMPTY_ENTRIES,
        [target]
      );
    },
  },
});
