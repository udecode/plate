'use client';

import React from 'react';

import {
  type Editor,
  type EditorDocumentValue,
  type RangeGeometry,
  type RangeRects,
  useEditor,
  useIsomorphicLayoutEffect,
  useOptionalEditor,
  type ViewportRect,
} from '../../react/core';
import { InkPlugin } from '../../react/features/ink';
import {
  type EditorAgent,
  type EditorAgentAccess,
  type EditorAgentOptions,
  type EditorAgentPresence,
  type EditorBlockToolAdapter,
  type EditorVisibilityFilter,
  type EditorVisibilityPredicate,
  createEditorAgent,
} from '../lib/editorAgent';
import { canonicalJson } from '../lib/editorAgentDispatcher.internal';
import { bindInkImageRenderer } from '../lib/inkRuntime.internal';
import {
  type RegisterEditorToolsOptions,
  registerEditorTools,
} from '../lib/registerEditorTools';
import {
  bindConfinedSuggestAgent,
  readConfinedSuggestAgent,
} from '../lib/webmcpConfinement.internal';

/** Options for mounting a WebMCP tool registration via `useWebMCP`. */
export type UseWebMCPOptions = RegisterEditorToolsOptions &
  Readonly<{ enabled?: boolean }>;

type BlockDescriptorEntry = Readonly<{
  description?: string;
  hasPatch: boolean;
  inputSchema: Readonly<Record<string, unknown>>;
}>;

type AgentHandleConfig = Readonly<{
  access?: EditorAgentAccess;
  authorId: string;
  blockFingerprint: string;
  comments?: boolean;
  debug?: boolean;
  editorId?: string;
  hasIdempotencyStore: boolean;
  hasOnTrace: boolean;
  ink?: boolean;
  isAllowAllFilter: boolean;
  prefix?: string;
}>;

const BLOCKS_FINGERPRINT_CACHE = new WeakMap<
  Readonly<Record<string, EditorBlockToolAdapter>>,
  Readonly<{
    descriptors: Readonly<Record<string, BlockDescriptorEntry>>;
    fingerprint: string;
  }>
>();

const fingerprintBlockAdapters = (
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>
): Readonly<{
  descriptors?: Readonly<Record<string, BlockDescriptorEntry>>;
  fingerprint: string;
}> => {
  if (!blocks) return { fingerprint: '' };

  const cached = BLOCKS_FINGERPRINT_CACHE.get(blocks);

  if (cached) return cached;

  const entries = Object.entries(blocks).toSorted(([left], [right]) =>
    left.localeCompare(right)
  );

  if (entries.length === 0) return { fingerprint: '' };

  const descriptors: Record<string, BlockDescriptorEntry> = {};

  for (const [blockType, adapter] of entries) {
    descriptors[blockType] = Object.freeze({
      ...(adapter.description !== undefined
        ? { description: adapter.description }
        : {}),
      hasPatch: typeof adapter.patch === 'function',
      inputSchema: adapter.inputSchema,
    });
  }

  const frozen = Object.freeze(descriptors);
  const result = Object.freeze({
    descriptors: frozen,
    fingerprint: canonicalJson(frozen),
  });

  BLOCKS_FINGERPRINT_CACHE.set(blocks, result);

  return result;
};

const createManagedEditorAgent = (
  editor: Editor,
  config: AgentHandleConfig
) => {
  let latestOptions: EditorAgentOptions | null = null;
  let explicitlyDisposed = false;
  let innerDisposed = false;
  const presenceListeners = new Set<() => void>();
  let unsubscribeInnerPresence: (() => void) | null = null;

  const notifyPresenceListeners = () => {
    for (const listener of [...presenceListeners]) {
      listener();
    }
  };

  const createInner = () => {
    let cachedSourceFilter: EditorVisibilityFilter | null = null;
    let cachedDocument: EditorDocumentValue | null = null;
    let cachedPredicate: EditorVisibilityPredicate | null = null;

    let proxyBlocks: Record<string, EditorBlockToolAdapter> | undefined;

    if (config.blockFingerprint) {
      const parsedDescriptors = JSON.parse(config.blockFingerprint) as Readonly<
        Record<string, BlockDescriptorEntry>
      >;
      proxyBlocks = {};
      for (const [blockType, descriptor] of Object.entries(parsedDescriptors)) {
        const patch: EditorBlockToolAdapter['patch'] = descriptor.hasPatch
          ? (currentNode, input, ctx) => {
              const current = latestOptions?.blocks?.[blockType];

              if (!current) return null;

              return current.patch
                ? current.patch(currentNode, input, ctx)
                : current.build(input, ctx);
            }
          : undefined;
        const adapter: EditorBlockToolAdapter = Object.freeze({
          build: (input, ctx) => {
            const current = latestOptions?.blocks?.[blockType];

            if (!current) return null;

            return current.build(input, ctx);
          },
          ...(descriptor.description !== undefined
            ? { description: descriptor.description }
            : {}),
          inputSchema: descriptor.inputSchema,
          ...(patch ? { patch } : {}),
          read: (element, ctx) => {
            const current = latestOptions?.blocks?.[blockType];

            return current?.read ? current.read(element, ctx) : null;
          },
        });

        proxyBlocks[blockType] = adapter;
      }
    }

    const innerOptions: EditorAgentOptions = {
      ...(config.access !== undefined ? { access: config.access } : {}),
      allow: (call, ctx) => {
        if (!latestOptions) return false;

        return latestOptions.allow ? latestOptions.allow(call, ctx) : true;
      },
      allowRemoteMediaUrl: (url) =>
        latestOptions?.allowRemoteMediaUrl
          ? latestOptions.allowRemoteMediaUrl(url)
          : false,
      authorId: config.authorId,
      ...(proxyBlocks !== undefined ? { blocks: proxyBlocks } : {}),
      ...(config.comments !== undefined ? { comments: config.comments } : {}),
      ...(config.debug !== undefined ? { debug: config.debug } : {}),
      ...(config.editorId !== undefined ? { editorId: config.editorId } : {}),
      filter: config.isAllowAllFilter
        ? 'allow-all'
        : {
            forDocument: (document) => (ctx) => {
              if (!latestOptions) return false;

              const current = latestOptions.filter;

              if (current === 'allow-all') return true;
              if (typeof current === 'function') return current(ctx);
              if (
                cachedSourceFilter !== current ||
                cachedDocument !== document ||
                !cachedPredicate
              ) {
                cachedSourceFilter = current;
                cachedDocument = document;
                cachedPredicate = current.forDocument(document);
              }

              return cachedPredicate(ctx);
            },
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
      ...(config.hasOnTrace
        ? {
            onTrace: (event) => {
              latestOptions?.onTrace?.(event);
            },
          }
        : {}),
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

  const attachInnerPresence = () => {
    unsubscribeInnerPresence?.();
    unsubscribeInnerPresence = inner.subscribePresence(notifyPresenceListeners);
  };

  attachInnerPresence();

  const agent: EditorAgent = Object.freeze({
    access: inner.access,
    authorId: inner.authorId,
    comments: inner.comments,
    debug: inner.debug,
    dispose: () => {
      explicitlyDisposed = true;
      innerDisposed = true;
      unsubscribeInnerPresence?.();
      unsubscribeInnerPresence = null;
      inner.dispose();
      notifyPresenceListeners();
    },
    ...(inner.editorId !== undefined ? { editorId: inner.editorId } : {}),
    execute: (name, input, executeOptions) =>
      inner.execute(name, input, executeOptions),
    ink: inner.ink,
    prefix: inner.prefix,
    presence: () => inner.presence(),
    setPresence: (presence) => inner.setPresence(presence),
    subscribePresence: (listener: () => void) => {
      presenceListeners.add(listener);

      return () => {
        presenceListeners.delete(listener);
      };
    },
    tools: inner.tools,
  });

  const initialConfined = readConfinedSuggestAgent(inner);

  if (initialConfined) {
    bindConfinedSuggestAgent(agent, {
      executeSuggest: (name, input, executeOptions) => {
        const currentConfined = readConfinedSuggestAgent(inner);

        if (currentConfined) {
          return currentConfined.executeSuggest(name, input, executeOptions);
        }

        return inner.execute(name, input, executeOptions);
      },
      tools: initialConfined.tools,
    });
  }

  return {
    agent,
    disposeInner: () => {
      innerDisposed = true;
      unsubscribeInnerPresence?.();
      unsubscribeInnerPresence = null;
      inner.dispose();
      notifyPresenceListeners();
    },
    ensureActive: () => {
      if (!explicitlyDisposed && innerDisposed) {
        inner = createInner();
        innerDisposed = false;
        attachInnerPresence();
        notifyPresenceListeners();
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
  const { access, authorId, comments, debug, editorId, ink, prefix } = options;
  const hasIdempotencyStore = options.idempotencyStore !== undefined;
  const hasOnTrace = options.onTrace !== undefined;
  const isAllowAllFilter = options.filter === 'allow-all';
  const blockFingerprint = fingerprintBlockAdapters(options.blocks).fingerprint;

  const handle = React.useMemo(
    () =>
      createManagedEditorAgent(editor, {
        access,
        authorId,
        blockFingerprint,
        comments,
        debug,
        editorId,
        hasIdempotencyStore,
        hasOnTrace,
        ink,
        isAllowAllFilter,
        prefix,
      }),
    [
      access,
      authorId,
      blockFingerprint,
      comments,
      debug,
      editor,
      editorId,
      hasIdempotencyStore,
      hasOnTrace,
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
 * Subscribe to the ephemeral live presence snapshot exposed by an `EditorAgent`.
 * Returns `null` when the agent is idle/cleared or not yet initialized.
 */
export function useEditorAgentPresence(
  agent: EditorAgent | null | undefined
): EditorAgentPresence | null {
  const subscribe = React.useCallback(
    (onStoreChange: () => void) =>
      agent ? agent.subscribePresence(onStoreChange) : () => {},
    [agent]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => (agent ? agent.presence() : null),
    () => null
  );
}

const toViewportRect = (
  rect: Readonly<{
    bottom: number;
    height: number;
    left: number;
    right: number;
    top: number;
    width: number;
  }>
): ViewportRect =>
  Object.freeze({
    bottom: rect.bottom,
    height: rect.height,
    left: rect.left,
    right: rect.right,
    top: rect.top,
    width: rect.width,
    x: rect.left,
    y: rect.top,
  });

const clipViewportRect = (
  rect: ViewportRect,
  clip: ViewportRect
): ViewportRect | null => {
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);

  if (right < left || bottom < top) return null;
  if (rect.width > 0 && right <= left) return null;
  if (rect.height > 0 && bottom <= top) return null;

  return toViewportRect({
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
  });
};

const sameViewportRect = (
  a: ViewportRect | null,
  b: ViewportRect | null
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom);

const sameRangeGeometry = (
  a: RangeGeometry | null,
  b: RangeGeometry | null
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    sameViewportRect(a.boundingRect, b.boundingRect) &&
    sameViewportRect(a.focusRect, b.focusRect) &&
    sameViewportRect(a.clipRect, b.clipRect) &&
    sameViewportRect(
      a.visible?.focusRect ?? null,
      b.visible?.focusRect ?? null
    ));

/**
 * Resolve live DOM viewport and clipped geometry for an `EditorAgent`'s
 * ephemeral presence selection inside one mounted Editable.
 */
export function useEditorAgentCaretGeometry(
  agent: EditorAgent | null | undefined,
  options: Readonly<{
    editableRef: React.RefObject<HTMLElement | null>;
    editor?: Editor | null;
  }>
): RangeGeometry | null {
  const optionalEditor = useOptionalEditor();
  const editor = options.editor ?? optionalEditor;
  const presence = useEditorAgentPresence(agent);
  const { editableRef } = options;
  const [geometry, setGeometry] = React.useState<RangeGeometry | null>(null);

  useIsomorphicLayoutEffect(() => {
    const editable = editableRef.current;
    const selection = presence?.selection ?? null;

    if (!editor || !editable || !selection) {
      setGeometry(null);

      return undefined;
    }

    const ownerWindow = editable.ownerDocument.defaultView ?? window;
    let rafId: number | null = null;

    const resolveClipRect = (): ViewportRect | null => {
      const rawEditable = editable.getBoundingClientRect();

      if (rawEditable.width <= 0 || rawEditable.height <= 0) return null;

      let clip = toViewportRect(rawEditable);
      let ancestor = editable.parentElement;

      while (ancestor) {
        const style = ownerWindow.getComputedStyle(ancestor);
        const clipsX =
          style.overflowX === 'auto' ||
          style.overflowX === 'scroll' ||
          style.overflowX === 'hidden' ||
          style.overflowX === 'clip';
        const clipsY =
          style.overflowY === 'auto' ||
          style.overflowY === 'scroll' ||
          style.overflowY === 'hidden' ||
          style.overflowY === 'clip';

        if (clipsX || clipsY) {
          const ancestorRect = ancestor.getBoundingClientRect();
          const next = clipViewportRect(
            clip,
            toViewportRect({
              bottom: clipsY ? ancestorRect.bottom : clip.bottom,
              height: clipsY ? ancestorRect.height : clip.height,
              left: clipsX ? ancestorRect.left : clip.left,
              right: clipsX ? ancestorRect.right : clip.right,
              top: clipsY ? ancestorRect.top : clip.top,
              width: clipsX ? ancestorRect.width : clip.width,
            })
          );

          if (!next) return null;
          clip = next;
        }

        ancestor = ancestor.parentElement;
      }

      return clip;
    };

    const measure = () => {
      const domApi = (
        editor.api as Readonly<{
          dom?: Readonly<{
            resolveRangeRect?: (range: typeof selection) => DOMRect | null;
          }>;
        }>
      ).dom;

      if (!domApi?.resolveRangeRect) {
        setGeometry(null);

        return;
      }

      const clipRect = resolveClipRect();

      if (!clipRect) {
        setGeometry(null);

        return;
      }

      const focusRange = { anchor: selection.focus, focus: selection.focus };
      const rawFocus = domApi.resolveRangeRect(focusRange);
      const rawBounding = domApi.resolveRangeRect(selection) ?? rawFocus;

      if (!rawBounding) {
        setGeometry(null);

        return;
      }

      const boundingRect = toViewportRect(rawBounding);
      const focusRect = rawFocus ? toViewportRect(rawFocus) : boundingRect;
      const clippedFocus = clipViewportRect(focusRect, clipRect);
      const clippedBounding = clipViewportRect(boundingRect, clipRect);
      const visibleBounding = clippedBounding ?? clippedFocus;
      const visible: RangeRects | null = visibleBounding
        ? Object.freeze({
            boundingRect: visibleBounding,
            focusRect: clippedFocus,
            rects: Object.freeze([visibleBounding]),
          })
        : null;

      const next: RangeGeometry = Object.freeze({
        boundingRect,
        clipRect,
        focusRect,
        rects: Object.freeze([boundingRect]),
        visible,
      });

      setGeometry((current) =>
        sameRangeGeometry(current, next) ? current : next
      );
    };

    const schedulePostPaintMeasure = () => {
      if (typeof ownerWindow.requestAnimationFrame !== 'function') {
        measure();

        return;
      }
      if (rafId !== null) return;
      rafId = ownerWindow.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };

    measure();
    const stopCommit = editor.subscribeCommit(schedulePostPaintMeasure);
    const resizeObserver =
      typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;

    resizeObserver?.observe(editable);
    ownerWindow.addEventListener('resize', measure);
    ownerWindow.addEventListener('scroll', measure, true);

    return () => {
      stopCommit();
      if (
        rafId !== null &&
        typeof ownerWindow.cancelAnimationFrame === 'function'
      ) {
        ownerWindow.cancelAnimationFrame(rafId);
        rafId = null;
      }
      resizeObserver?.disconnect();
      ownerWindow.removeEventListener('resize', measure);
      ownerWindow.removeEventListener('scroll', measure, true);
    };
  }, [editableRef, editor, presence]);

  return geometry;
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
