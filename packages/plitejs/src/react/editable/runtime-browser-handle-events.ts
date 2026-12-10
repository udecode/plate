import type { Range } from '../..';
import type { EditableViewportScrollAlign } from '../components/editable';
import type { attachPliteBrowserHandle } from './browser-handle';
import type { EditableDOMRuntime } from './editable-dom-runtime';

// A static import would keep the handle in every production bundle.
let attachBrowserHandle: typeof attachPliteBrowserHandle | null = null;

export const registerBrowserHandle = (
  attach: typeof attachPliteBrowserHandle
) => {
  attachBrowserHandle = attach;
};

export const connectRuntimeBrowserHandle = (
  runtime: EditableDOMRuntime,
  forceRender: () => void,
  flushPendingNativeTextInput: (() => void) | undefined,
  isViewportBackedSelection: (selection: Range | null) => boolean,
  getScrollPathIntoView: () =>
    | ((
        path: Range['anchor']['path'],
        align?: EditableViewportScrollAlign
      ) => boolean)
    | undefined
) => {
  if (!attachBrowserHandle) return () => {};
  const {
    browserHandleNextId,
    browserHandleRangeAnchors,
    domPhaseScheduler,
    editor,
    inputController,
    rootRef,
    setExplicitViewportBackedSelection,
  } = runtime;
  const attach = attachBrowserHandle;
  let detach: (() => void) | undefined;
  const sync = (element: HTMLDivElement | null) => {
    detach?.();
    detach = undefined;
    if (!element) return;
    detach = attach({
      browserHandleNextId,
      browserHandleRangeAnchors,
      domPhaseScheduler,
      editor,
      element,
      inputController,
      forceRender,
      flushPendingNativeTextInput,
      isViewportBackedSelection,
      dispatchHistory: runtime.dispatchHistory.bind(runtime),
      scrollPathIntoView: (path, align) =>
        getScrollPathIntoView()?.(path, align) ?? false,
      setExplicitViewportBackedSelection,
    });
  };

  sync(rootRef.current);
  const unsub = runtime.subscribeRootChange(sync);

  return () => {
    unsub();
    detach?.();
    detach = undefined;
  };
};
