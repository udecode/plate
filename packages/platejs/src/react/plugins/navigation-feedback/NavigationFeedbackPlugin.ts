import { subscribeEditorDOMScope } from '../../../dom/plite-dom.internal';
import {
  type EditorRuntimeCarrier,
  ElementApi,
  getInternalEditorRuntimeOwner,
  type NodeKey,
} from '../../../facade';
import {
  PLATE_SHELL_CAPABILITY,
  withBuiltInShellAttacher,
} from '../../../internal/plugin/plateRuntime';
import { DOMPlugin } from '../../../lib/plugins/dom/DOMPlugin';
import type { Editor } from '../../editor/Editor';
import type { PlateRenderedAttributeStore } from '../../internal/rendered-attributes';
import { definePlugin, type ViewElementAttributes } from '../../plugin';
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

type MountedFeedback = {
  pulse: number;
  store: PlateRenderedAttributeStore;
  target: FeedbackTarget | null;
  timeout: ReturnType<typeof setTimeout> | null;
  unsubscribeCommit: (() => void) | null;
  view: Editor;
};

const NAVIGATION_SOURCE_ID = 'navigation';
const feedbackByRoot = new WeakMap<HTMLElement, MountedFeedback>();
const isModelEditor = (editor: EditorRuntimeCarrier) =>
  getInternalEditorRuntimeOwner(editor) === editor;

const publishFeedback = (
  state: MountedFeedback,
  target: FeedbackTarget | null
) => {
  if (state.target === target) return;
  state.target = target;
  if (!target) {
    state.unsubscribeCommit?.();
    state.unsubscribeCommit = null;
    state.store.clearSource(NAVIGATION_SOURCE_ID);

    return;
  }

  state.unsubscribeCommit ??= state.view.subscribeCommit(() => {
    if (state.target && !state.view.read.nodes.path(state.target.key)) {
      clearFeedback(state);
    }
  });

  state.store.replaceSource(NAVIGATION_SOURCE_ID, 0, [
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
  ]);
};

const clearFeedback = (state: MountedFeedback) => {
  if (state.timeout !== null) {
    clearTimeout(state.timeout);
    state.timeout = null;
  }
  publishFeedback(state, null);
};

const attachNavigationFeedbackPublisher = (
  view: Editor,
  store: PlateRenderedAttributeStore
): (() => void) => {
  let boundRoot: HTMLElement | null = null;
  let boundState: MountedFeedback | null = null;

  const detach = () => {
    if (
      boundRoot &&
      boundState &&
      feedbackByRoot.get(boundRoot) === boundState
    ) {
      feedbackByRoot.delete(boundRoot);
    }
    if (boundState) clearFeedback(boundState);
    boundRoot = null;
    boundState = null;
  };
  const sync = () => {
    const root = view.api.dom.root();
    if (root === boundRoot) return;
    detach();
    if (!root) return;
    boundRoot = root;
    boundState = {
      pulse: 0,
      store,
      target: null,
      timeout: null,
      unsubscribeCommit: null,
      view,
    };
    feedbackByRoot.set(root, boundState);
  };

  sync();
  const stopScope = subscribeEditorDOMScope(view, sync);
  return () => {
    stopScope();
    detach();
  };
};

const initialState: NavigationFeedbackPluginState = { duration: 1600 };

export const NavigationFeedbackPlugin =
  /* @__PURE__ */
  withBuiltInShellAttacher(
    definePlugin('navigation', {
      dependencies: [DOMPlugin],
      initialState,
      api: ({ editor, store }) => {
        const getState = () => {
          const root = isModelEditor(editor) ? null : editor.api.dom.root();
          return root ? { root, state: feedbackByRoot.get(root) } : null;
        };

        return {
          /** Flash one live element in this mounted view without changing the document or selection. */
          flashTarget: ({
            key,
            attributes = {},
            duration = store.get('duration'),
          }: NavigationFlashTargetOptions) => {
            const entry = getState();
            if (!entry?.state) return false;
            const { root, state } = entry;
            const path = editor.read.nodes.path(key);
            if (
              !path ||
              !ElementApi.isElement(editor.read.nodes.get(path)?.[0])
            ) {
              return false;
            }
            if (!Number.isFinite(duration) || duration < 0) {
              throw new RangeError(
                'Flash duration must be a finite non-negative number.'
              );
            }
            if (state.timeout !== null) clearTimeout(state.timeout);
            state.pulse += 1;
            const { pulse } = state;
            const copied = Object.freeze({
              ...attributes,
              ...(attributes.style
                ? { style: Object.freeze({ ...attributes.style }) }
                : {}),
            });
            publishFeedback(
              state,
              Object.freeze({ key, attributes: copied, duration, pulse })
            );
            state.timeout = setTimeout(() => {
              if (
                feedbackByRoot.get(root) === state &&
                state.target?.pulse === pulse
              ) {
                clearFeedback(state);
              }
            }, duration);
            return true;
          },
          /** Clear this mounted view's feedback, returning whether a target was active. */
          clear: () => {
            const state = getState()?.state;
            if (!state) return false;
            const hadTarget = state.target !== null;
            clearFeedback(state);
            return hadTarget;
          },
        };
      },
    }),
    PLATE_SHELL_CAPABILITY.NAVIGATION_FEEDBACK,
    ({ editor, store }) => attachNavigationFeedbackPublisher(editor, store)
  );
