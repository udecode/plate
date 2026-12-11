import React from 'react';

import {
  type EditorRuntimeCarrier,
  ElementApi,
  getInternalEditorRuntimeOwner,
  type NodeKey,
} from '../../../facade';
import { DOMPlugin } from '../../../lib/plugins/dom/DOMPlugin';
import type { Editor } from '../../editor';
import {
  definePlugin,
  type ViewElementAttributeEntry,
  type ViewElementAttributes,
} from '../../plugin';
import type {
  NavigationFeedbackPluginState,
  NavigationFlashTargetOptions,
} from './types';

type FeedbackTarget = Readonly<{
  key: NodeKey;
  attributes: ViewElementAttributes;
  duration: number;
  pulse: number;
}>;

type MountedFeedbackSubscriber = {
  activeState: MountedFeedback | null;
  listener: () => void;
  view: Editor;
};

type MountedFeedback = {
  pulse: number;
  root: HTMLElement;
  subscriber: MountedFeedbackSubscriber | null;
  target: FeedbackTarget | null;
  timeout: ReturnType<typeof setTimeout> | null;
  unsubscribeCommit: (() => void) | null;
};

const feedbackByRoot = new WeakMap<HTMLElement, MountedFeedback>();
const subscribersByOwner = new WeakMap<
  EditorRuntimeCarrier,
  Set<MountedFeedbackSubscriber>
>();
const EMPTY_ENTRIES: readonly ViewElementAttributeEntry[] = Object.freeze([]);
let activeFeedbackCount = 0;
const useIsomorphicLayoutEffect =
  typeof document === 'undefined' ? React.useEffect : React.useLayoutEffect;

const isModelEditor = (editor: EditorRuntimeCarrier) =>
  getInternalEditorRuntimeOwner(editor) === editor;
const emptySnapshot = () => null;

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
  const { subscriber } = state;

  if (unmount) {
    if (subscriber?.activeState === state) subscriber.activeState = null;
    state.subscriber = null;
  }
  if (state.target !== null) {
    state.target = null;
    activeFeedbackCount -= 1;
    if (!unmount) subscriber?.listener();
  }
};

const initialState: NavigationFeedbackPluginState = { duration: 1600 };

export const NavigationFeedbackPlugin = definePlugin('navigation', {
  dependencies: [DOMPlugin],
  initialState,
  api: ({ editor, store }) => ({
    /** Flash one live element in this mounted view without changing the document or selection. */
    flashTarget: ({
      key,
      attributes = {},
      duration = store.get('duration'),
    }: NavigationFlashTargetOptions) => {
      const root = isModelEditor(editor) ? null : editor.api.dom.root();
      const subscriber = root ? findMountedSubscriber(editor, root) : null;
      if (!root || !subscriber) return false;
      const path = editor.read.nodes.path(key);
      if (!path || !ElementApi.isElement(editor.read.nodes.get(path)?.[0])) {
        return false;
      }
      if (!Number.isFinite(duration) || duration < 0) {
        throw new RangeError(
          'Flash duration must be a finite non-negative number.'
        );
      }
      if (subscriber.activeState && subscriber.activeState.root !== root) {
        clear(subscriber.activeState, true);
      }
      let state = feedbackByRoot.get(root);
      if (!state) {
        state = {
          pulse: 0,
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
      state.pulse += 1;
      const { pulse } = state;
      const copied = Object.freeze({
        ...attributes,
        ...(attributes.style
          ? { style: Object.freeze({ ...attributes.style }) }
          : {}),
      });
      const wasActive = state.target !== null;
      state.target = Object.freeze({
        key,
        attributes: copied,
        duration,
        pulse,
      });
      if (!wasActive) {
        activeFeedbackCount += 1;
        const activeState = state;
        state.unsubscribeCommit = subscriber.view.subscribeCommit(() => {
          if (
            activeState.target &&
            !subscriber.view.read.nodes.path(activeState.target.key)
          ) {
            clear(activeState);
          }
        });
      }
      const activeState = state;
      state.timeout = setTimeout(() => {
        if (
          feedbackByRoot.get(root) === activeState &&
          activeState.target?.pulse === pulse
        ) {
          clear(activeState);
        }
      }, duration);
      subscriber.listener();
      return true;
    },
    /** Clear this mounted view's feedback, returning whether a target was active. */
    clear: () => {
      if (activeFeedbackCount === 0 || isModelEditor(editor)) return false;
      const root = editor.api.dom.root();
      const state = root && feedbackByRoot.get(root);
      if (!state || state.target === null) return false;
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
        if (activeFeedbackCount === 0) return null;
        const root = view.api.dom.root();

        return root ? (feedbackByRoot.get(root)?.target ?? null) : null;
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
