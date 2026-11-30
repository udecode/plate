'use client';

import React from 'react';

import {
  type Editor,
  useEditor,
  useIsomorphicLayoutEffect,
} from '../../react/core';
import { InkPlugin } from '../../react/features/ink';
import {
  type EditorAgent,
  type EditorAgentOptions,
  createEditorAgent,
} from '../lib/editorAgent';
import { bindInkImageRenderer } from '../lib/inkRuntime.internal';
import {
  type RegisterEditorToolsOptions,
  registerEditorTools,
} from '../lib/registerEditorTools';

/** Options for mounting a WebMCP tool registration via `useWebMCP`. */
export type UseWebMCPOptions = RegisterEditorToolsOptions &
  Readonly<{ enabled?: boolean }>;

type AgentHandleConfig = Readonly<{
  authorId: string;
  comments?: boolean;
  debug?: boolean;
  editorId?: string;
  hasIdempotencyStore: boolean;
  ink?: boolean;
  isAllowAllFilter: boolean;
  prefix?: string;
}>;

const createManagedEditorAgent = (
  editor: Editor,
  config: AgentHandleConfig
) => {
  let latestOptions: EditorAgentOptions | null = null;
  let explicitlyDisposed = false;
  let innerDisposed = false;

  const createInner = () => {
    const innerOptions: EditorAgentOptions = {
      allow: (call, ctx) => {
        if (!latestOptions) return false;

        return latestOptions.allow ? latestOptions.allow(call, ctx) : true;
      },
      allowRemoteMediaUrl: (url) =>
        latestOptions?.allowRemoteMediaUrl
          ? latestOptions.allowRemoteMediaUrl(url)
          : false,
      authorId: config.authorId,
      ...(config.comments !== undefined ? { comments: config.comments } : {}),
      ...(config.debug !== undefined ? { debug: config.debug } : {}),
      ...(config.editorId !== undefined ? { editorId: config.editorId } : {}),
      filter: config.isAllowAllFilter
        ? 'allow-all'
        : (ctx) => {
            if (!latestOptions) return false;

            return latestOptions.filter === 'allow-all'
              ? true
              : latestOptions.filter(ctx);
          },
      ...(config.hasIdempotencyStore
        ? {
            idempotencyStore: {
              get: (key) => latestOptions?.idempotencyStore?.get(key),
              set: (key, entry) =>
                latestOptions?.idempotencyStore?.set(key, entry),
            },
          }
        : {}),
      ...(config.ink !== undefined ? { ink: config.ink } : {}),
      ...(config.prefix !== undefined ? { prefix: config.prefix } : {}),
    };

    if (config.ink) {
      bindInkImageRenderer(innerOptions, async (passages, renderOptions) => {
        const ink = editor.plugin(InkPlugin);

        if (!ink.installed) {
          return passages.map(() => null);
        }

        return ink.api.images(passages, renderOptions);
      });
    }

    return createEditorAgent(editor, innerOptions);
  };

  let inner = createInner();

  const agent: EditorAgent = Object.freeze({
    authorId: inner.authorId,
    comments: inner.comments,
    debug: inner.debug,
    dispose: () => {
      explicitlyDisposed = true;
      innerDisposed = true;
      inner.dispose();
    },
    ...(inner.editorId !== undefined ? { editorId: inner.editorId } : {}),
    execute: (name, input, executeOptions) =>
      inner.execute(name, input, executeOptions),
    ink: inner.ink,
    prefix: inner.prefix,
    tools: inner.tools,
  });

  return {
    agent,
    disposeInner: () => {
      innerDisposed = true;
      inner.dispose();
    },
    ensureActive: () => {
      if (!explicitlyDisposed && innerDisposed) {
        inner = createInner();
        innerDisposed = false;
      }
    },
    setOptions: (next: EditorAgentOptions) => {
      latestOptions = next;
    },
  };
};

const areModelContextsEqual = (
  left: RegisterEditorToolsOptions['modelContext'],
  right: RegisterEditorToolsOptions['modelContext']
): boolean => {
  if (Object.is(left, right)) return true;
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    if (!Object.is(left[index], right[index])) return false;
  }

  return true;
};

/**
 * Create and memoize a headless `EditorAgent` bound to the active React editor.
 * Keeps callback options (`allow`, `allowRemoteMediaUrl`, `filter`, and
 * `idempotencyStore`) fresh without recreating the agent on re-render,
 * and disposes the agent on unmount or identity option change.
 */
export function useEditorAgent(options: EditorAgentOptions): EditorAgent {
  const editor = useEditor();
  const { authorId, comments, debug, editorId, ink, prefix } = options;
  const hasIdempotencyStore = options.idempotencyStore !== undefined;
  const isAllowAllFilter = options.filter === 'allow-all';

  const handle = React.useMemo(
    () =>
      createManagedEditorAgent(editor, {
        authorId,
        comments,
        debug,
        editorId,
        hasIdempotencyStore,
        ink,
        isAllowAllFilter,
        prefix,
      }),
    [
      authorId,
      comments,
      debug,
      editor,
      editorId,
      hasIdempotencyStore,
      ink,
      isAllowAllFilter,
      prefix,
    ]
  );

  useIsomorphicLayoutEffect(() => {
    handle.setOptions(options);
    handle.ensureActive();
  });

  React.useEffect(() => {
    handle.ensureActive();

    return () => {
      handle.disposeInner();
    };
  }, [handle]);

  return handle.agent;
}

/**
 * Register an `EditorAgent`'s tools with one or more WebMCP producer contexts
 * while mounted and `enabled !== false`, keeping `allow` and `onError` fresh
 * via ref and unregistering cleanly on unmount.
 */
export function useWebMCP(
  agent: EditorAgent | null | undefined,
  options: UseWebMCPOptions
): void {
  const { enabled = true, exposedTo, modelContext } = options;
  const callbacksRef = React.useRef({
    allow: options.allow,
    exposedTo,
    modelContext,
    onError: options.onError,
  });

  useIsomorphicLayoutEffect(() => {
    callbacksRef.current = {
      allow: options.allow,
      exposedTo,
      modelContext,
      onError: options.onError,
    };
  });

  const exposedToKey =
    exposedTo === undefined
      ? '__default__'
      : JSON.stringify([...new Set(exposedTo)].toSorted());

  const [modelContextVersion, setModelContextVersion] = React.useState(0);
  const stableModelContextRef = React.useRef(modelContext);

  useIsomorphicLayoutEffect(() => {
    if (!areModelContextsEqual(stableModelContextRef.current, modelContext)) {
      stableModelContextRef.current = modelContext;
      setModelContextVersion((version) => version + 1);
    }
  }, [modelContext]);

  React.useEffect(() => {
    if (!agent || !enabled) return undefined;

    const currentExposedTo = callbacksRef.current.exposedTo;
    const currentModelContext = stableModelContextRef.current;

    try {
      return registerEditorTools(agent, {
        allow: (call, ctx) => callbacksRef.current.allow(call, ctx),
        ...(currentExposedTo !== undefined
          ? { exposedTo: currentExposedTo }
          : {}),
        ...(currentModelContext !== undefined
          ? { modelContext: currentModelContext }
          : {}),
        onError: (error) => {
          callbacksRef.current.onError?.(error);
        },
      });
    } catch (error) {
      if (callbacksRef.current.onError) {
        callbacksRef.current.onError(error);

        return undefined;
      }

      throw error;
    }
  }, [agent, enabled, exposedToKey, modelContextVersion]);
}
