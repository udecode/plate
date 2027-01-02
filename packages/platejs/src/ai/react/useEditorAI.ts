'use client';

import {
  type RefObject,
  useCallback,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { type Editor, rangeOf, span } from '../../core';
import { elementOf } from '../../core/read';
import {
  type RangeGeometry,
  useEditor,
  useSelectionGeometry,
} from '../../react';
import { createEditorAI } from '../agent';
import type { AIActivityStore, EditorAI, EditorAIOptions } from '../types';
import {
  registerEditorTools,
  type RegisterEditorToolsOptions,
  type WebToolManager,
} from '../webmcp';

/** Reads a value of the last render from a callback. The function itself stays the same. */
export function useLatest<T>(value: T): () => T {
  const latest = useRef(value);
  // Before the layout effects of children, which can already call what reads this.
  useInsertionEffect(() => {
    latest.current = value;
  });
  const [read] = useState(() => () => latest.current);
  return read;
}

/** The agent of the editor. It stays the same until the lens, the author or the access changes. */
export function useEditorAI(options: EditorAIOptions): EditorAI {
  const editor = useEditor();
  const now = useLatest(options);
  const { access, authorId, lens } = options;
  const hasKeys = !!options.keys;
  const ai = useMemo(
    () =>
      createEditorAI(editor, {
        access,
        allow: (call, context) => now().allow?.(call, context) ?? true,
        allowMediaUrl: (url) => now().allowMediaUrl?.(url) ?? false,
        authorId,
        get blocks() {
          return now().blocks;
        },
        keys: hasKeys
          ? {
              get: (key) => now().keys?.get(key),
              set: (key, result) => now().keys?.set(key, result),
            }
          : undefined,
        lens,
        get limits() {
          return now().limits;
        },
        get only() {
          return now().only;
        },
        onTrace: (event) => now().onTrace?.(event),
        get tools() {
          return now().tools;
        },
      }),
    [access, authorId, editor, hasKeys, lens, now]
  );
  useEffect(() => () => ai.activity.set(null), [ai]);
  return ai;
}

const never = () => () => {};
const nothing = () => null;
/** Where to draw what an agent does now. Null when it is nowhere, or not on the page. */
export function useAICaret(
  activity: AIActivityStore | null,
  { editableRef }: Readonly<{ editableRef: RefObject<HTMLElement | null> }>
): RangeGeometry | null {
  const now = useSyncExternalStore(
    activity?.subscribe ?? never,
    activity?.get ?? nothing,
    nothing
  );
  const selection = now?.selection ?? null;
  const read = useCallback(
    (editor: Editor) => {
      if (selection?.kind !== 'node') return rangeOf(selection);
      const key = selection.keys.at(-1);
      const block = key === undefined ? null : elementOf(editor, key);
      return block && span(block.start, block.end, block.root);
    },
    [selection]
  );
  return useSelectionGeometry({ clipToScroll: true, editableRef, read });
}

const browserTools = (): WebToolManager | null =>
  (Reflect.get(window, 'toolManager') as WebToolManager | undefined) ?? null;

/** `enabled: false` takes the tools away. `toolManager` is `window.toolManager` when omitted. */
export type UseWebMCPOptions = Readonly<{ enabled?: boolean }> &
  RegisterEditorToolsOptions;
/** Offers the tools of an agent to the browser, as long as the component is there. */
export function useWebMCP(
  ai: EditorAI | null,
  options: UseWebMCPOptions
): void {
  const now = useLatest(options);
  const { enabled = true, prefix, toolManager } = options;
  useEffect(
    () =>
      ai && enabled
        ? registerEditorTools(ai, {
            allow: (call, context) => now().allow(call, context),
            onError: (error) => now().onError?.(error),
            prefix,
            toolManager:
              toolManager === undefined ? browserTools() : toolManager,
          })
        : undefined,
    [ai, enabled, now, prefix, toolManager]
  );
}
