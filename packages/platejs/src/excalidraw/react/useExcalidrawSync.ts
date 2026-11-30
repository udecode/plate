import type { ImportedDataState } from '@excalidraw/excalidraw/data/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from '@excalidraw/excalidraw/types';
import * as React from 'react';
import { flushSync } from 'react-dom';

import { useEditor, useElement } from '../../react/core';
import { ExcalidrawPlugin } from './ExcalidrawPlugin';

const hashText = (hash: number, text: string): number => {
  let next = hash;
  for (let i = 0; i < text.length; i += 1) {
    next = (Math.imul(next, 31) + text.charCodeAt(i)) | 0;
  }
  return next;
};

const hashNumber = (hash: number, value: number): number =>
  (Math.imul(hash, 31) + (value | 0)) | 0;

const sceneFingerprint = (
  elements: readonly ExcalidrawElement[],
  state: Partial<AppState>,
  files: BinaryFiles,
  serializeAsJSON: (typeof import('@excalidraw/excalidraw'))['serializeAsJSON']
): string => {
  let hash = hashNumber(5381, elements.length);
  for (const el of elements) {
    hash = hashText(hash, el.id);
    hash = hashNumber(hash, el.version);
    hash = hashNumber(hash, el.versionNonce);
    hash = hashNumber(hash, el.isDeleted ? 1 : 0);
    if (!el.isDeleted && 'fileId' in el && el.fileId) {
      const file = files[el.fileId];
      if (file) {
        hash = hashText(hash, file.id);
        hash = hashText(hash, file.mimeType);
        hash = hashNumber(hash, file.created);
        const url = file.dataURL;
        hash = hashNumber(hash, url.length);
        hash = hashText(hash, url.slice(0, 32));
        const mid = url.length >> 1;
        hash = hashText(hash, url.slice(mid, mid + 32));
        hash = hashText(hash, url.slice(-32));
        if ('version' in file && typeof file.version === 'number') {
          hash = hashNumber(hash, file.version);
        }
      } else {
        hash = hashNumber(hash, -1);
      }
    }
  }
  const appStateKey = serializeAsJSON([], state, {}, 'local');
  return `${elements.length}:${hash >>> 0}:${appStateKey}`;
};

/**
 * Synchronizes the current Excalidraw node with a mounted canvas and keeps
 * Excalidraw's cached canvas offset aligned after outer scroll changes. Supply
 * the lazily loaded Excalidraw namespace and its imperative API. Document
 * changes replace the canvas scene without a save echo and clear obsolete
 * canvas undo. Excalidraw's serializer filters transient state and retains
 * referenced files.
 */
export function useExcalidrawSync({
  api,
  excalidraw,
}: {
  api: Pick<
    ExcalidrawImperativeAPI,
    | 'addFiles'
    | 'getAppState'
    | 'history'
    | 'onChange'
    | 'refresh'
    | 'updateScene'
  > | null;
  excalidraw: Pick<
    typeof import('@excalidraw/excalidraw'),
    'restoreAppState' | 'restoreElements' | 'serializeAsJSON'
  > | null;
}): void {
  const editor = useEditor();
  const element = useElement(ExcalidrawPlugin);
  const key = editor.key(element);
  const synchronize = React.useRef<(() => void) | null>(null);

  React.useLayoutEffect(() => {
    if (!api || !excalidraw || !key) return undefined;
    let active = true;
    let applying = false;
    let source: typeof element.data;
    let canvasJSON: string | undefined;
    let lastFingerprint: string | undefined;
    const current = () =>
      editor.read.nodes.get(key, { type: ExcalidrawPlugin });
    const sync = (force = false) => {
      const entry = current();
      if (!active || applying || !entry || api.getAppState().isLoading) return;
      if (!force && canvasJSON !== undefined && source === entry[0].data) {
        return;
      }
      source = entry[0].data;
      const data = structuredClone(source);
      const elements = excalidraw.restoreElements(
        data?.elements as ImportedDataState['elements'],
        null
      );
      const appState = excalidraw.restoreAppState(data?.state, null);
      const files = (data?.files ?? {}) as BinaryFiles;
      canvasJSON = excalidraw.serializeAsJSON(
        elements,
        appState,
        files,
        'local'
      );
      lastFingerprint = undefined;
      const serialized = JSON.parse(canvasJSON) as ImportedDataState;
      applying = true;
      try {
        const fileList = Object.values(files);
        if (fileList.length > 0) {
          api.addFiles(fileList);
        }
        api.history.clear();
        api.updateScene({
          elements,
          appState: { ...api.getAppState(), ...serialized.appState },
          captureUpdate: 'NEVER',
        });
      } finally {
        applying = false;
      }
    };
    synchronize.current = sync;
    // Excalidraw writes an open label's text back to its element when the label
    // closes, and its API cannot close one. Closing it with Escape before the
    // canvas shows a document change lets onChange re-project instead of save.
    const release = editor.subscribeCommit(() => {
      if (applying || !api.getAppState().editingTextElement) return;
      if (current()?.[0].data === source) return;
      editor.api.dom
        .resolveDOMNode(key)
        ?.querySelector('textarea.excalidraw-wysiwyg')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    const unsubscribe = api.onChange((elements, state, files) => {
      if (!active || applying || state.isLoading) return;
      const entry = current();
      if (!entry) return;
      if (canvasJSON === undefined || source !== entry[0].data) {
        sync();
        return;
      }
      if (editor.read.view.isReadOnly()) return;
      const nextFingerprint = sceneFingerprint(
        elements,
        state,
        files,
        excalidraw.serializeAsJSON
      );
      if (nextFingerprint === lastFingerprint) return;
      const nextJSON = excalidraw.serializeAsJSON(
        elements,
        state,
        files,
        'local'
      );
      if (nextJSON === canvasJSON) {
        lastFingerprint = nextFingerprint;
        return;
      }
      const serialized = JSON.parse(nextJSON) as {
        appState: NonNullable<typeof element.data>['state'];
        elements: NonNullable<typeof element.data>['elements'];
        files: NonNullable<typeof element.data>['files'];
      };
      const data = {
        elements: serialized.elements,
        state: serialized.appState,
        files: serialized.files,
      };
      const previousSource = source;
      applying = true;
      try {
        editor.update.nodes.set({ data }, { at: entry[1] });
      } finally {
        applying = false;
      }
      const nextSource = current()?.[0].data;
      if (nextSource === previousSource) {
        sync(true);
        return;
      }
      canvasJSON = nextJSON;
      lastFingerprint = nextFingerprint;
      source = nextSource;
    });
    sync();
    return () => {
      active = false;
      synchronize.current = null;
      release();
      unsubscribe();
    };
  }, [api, editor, excalidraw, key]);

  // Excalidraw caches its screen offset and rereads it only on resize and,
  // debounced, on scroll of the one container it found scrollable at mount, so
  // any other scroll misplaces pointer input. A capture listener refreshes the
  // offset in flushSync, because React may defer a plain update past
  // Excalidraw's own handler in the same event, such as in a shadow root.
  React.useEffect(() => {
    if (!api || !key) return undefined;
    const container = editor.api.dom.resolveDOMNode(key);
    if (!container) return undefined;
    const onInput = () => {
      const rect = container
        .querySelector('.excalidraw')
        ?.getBoundingClientRect();
      const { offsetLeft, offsetTop } = api.getAppState();
      if (rect && (rect.left !== offsetLeft || rect.top !== offsetTop)) {
        flushSync(api.refresh);
      }
    };
    const listeners = new AbortController();
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'drop']) {
      container.addEventListener(type, onInput, {
        capture: true,
        signal: listeners.signal,
      });
    }
    return () => listeners.abort();
  }, [api, editor, key]);

  React.useLayoutEffect(() => {
    synchronize.current?.();
  }, [element.data]);
}
