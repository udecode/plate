'use client';

import React from 'react';

import type { Editor } from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  getEditableElement,
  mountedOf,
  resolveCaretRect,
  resolveRangeRect,
} from '../../dom';
import { canonicalJson } from '../../internal/engine-kit';
import { useEditor, useOptionalEditor } from '../../react';
import {
  type AIContextRecordProvider,
  type AIVisibilityLens,
  createEditorAgent,
  type EditorAgent,
  type EditorAgentAccess,
  type EditorAgentOptions,
  type EditorAgentPresence,
  type EditorBlockToolAdapter,
  type LocalEditorAgent,
  registerEditorTools as registerHeadlessEditorTools,
  type RegisterEditorToolsOptions,
  type WebMCPProducerContext,
} from '../plugin';
import type { MutationBudget } from '../plugin/aiDraftRuntime.internal';
import {
  bindConfinedSuggestAgent,
  readConfinedSuggestAgent,
} from '../plugin/editorAgentDispatcher.internal';
import {
  bindInkImageRenderer,
  getEditorInkImageRenderer,
} from '../plugin/inkRuntime.internal';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

type ViewportRect = Readonly<{
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
}>;

type VisibleRangeGeometry = Readonly<{
  boundingRect: ViewportRect;
  focusRect: ViewportRect | null;
  rects: readonly ViewportRect[];
}>;

type RangeGeometry = Readonly<{
  boundingRect: ViewportRect;
  clipRect: ViewportRect | null;
  focusRect: ViewportRect;
  rects: readonly ViewportRect[];
  visible: VisibleRangeGeometry | null;
}>;

const createViewportRect = (
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect =>
  Object.freeze({
    bottom,
    height: Math.max(0, bottom - top),
    left,
    right,
    top,
    width: Math.max(0, right - left),
  });

const toViewportRect = (rect: DOMRectReadOnly): ViewportRect =>
  createViewportRect(rect.left, rect.top, rect.right, rect.bottom);

const cutViewportRect = (
  rect: ViewportRect,
  clip: ViewportRect
): ViewportRect | null => {
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);
  if (right < left || bottom < top) return null;
  return createViewportRect(left, top, right, bottom);
};

const unionViewportRects = (
  rects: readonly ViewportRect[]
): ViewportRect | null => {
  if (rects.length === 0) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    const { bottom: rBottom, left: rLeft, right: rRight, top: rTop } = r;
    if (rLeft < left) left = rLeft;
    if (rTop < top) top = rTop;
    if (rRight > right) right = rRight;
    if (rBottom > bottom) bottom = rBottom;
  }
  return createViewportRect(left, top, right, bottom);
};

const readElementClipRect = (el: HTMLElement): ViewportRect | null => {
  const win = el.ownerDocument?.defaultView;
  let clip: ViewportRect | null = null;
  if (win && win.innerWidth > 0 && win.innerHeight > 0) {
    clip = createViewportRect(0, 0, win.innerWidth, win.innerHeight);
  }
  let cur: HTMLElement | null = el;
  while (cur) {
    const style = win?.getComputedStyle?.(cur);
    const clipsX =
      style && style.overflowX !== 'visible' && style.overflowX !== '';
    const clipsY =
      style && style.overflowY !== 'visible' && style.overflowY !== '';
    if (cur === el || clipsX || clipsY) {
      const box = toViewportRect(cur.getBoundingClientRect());
      if (box.width > 0 || box.height > 0) {
        clip = clip ? cutViewportRect(clip, box) : box;
        if (!clip) return null;
      }
    }
    cur = cur.parentElement;
  }
  return clip ?? toViewportRect(el.getBoundingClientRect());
};

const isWebMCPProducerContext = (
  value: unknown
): value is WebMCPProducerContext =>
  typeof value === 'object' &&
  value !== null &&
  'registerTool' in value &&
  typeof (value as { registerTool?: unknown }).registerTool === 'function';

function resolveDefaultBrowserModelContext(): WebMCPProducerContext | null {
  if (typeof document !== 'undefined') {
    const docContext: unknown = Reflect.get(document, 'modelContext');
    if (isWebMCPProducerContext(docContext)) return docContext;
  }
  if (typeof navigator !== 'undefined') {
    const navContext: unknown = Reflect.get(navigator, 'modelContext');
    if (isWebMCPProducerContext(navContext)) return navContext;
  }
  return null;
}

/** Browser-aware WebMCP tool registration resolving document/navigator modelContext when omitted. */
export const registerEditorTools = (
  agent: EditorAgent,
  options: RegisterEditorToolsOptions
): (() => void) =>
  registerHeadlessEditorTools(agent, {
    ...options,
    modelContext:
      options.modelContext === undefined
        ? resolveDefaultBrowserModelContext()
        : options.modelContext,
  });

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
  budget?: MutationBudget;
  comments?: boolean;
  editorId?: string;
  hasAllow: boolean;
  hasIdempotencyStore: boolean;
  hasOnTrace: boolean;
  ink?: boolean;
  lens?: AIVisibilityLens;
  prefix?: string;
  recordProviderKinds: string;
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

    let proxyRecordProviders: readonly AIContextRecordProvider[] | undefined;

    if (config.recordProviderKinds) {
      const kinds = JSON.parse(config.recordProviderKinds) as readonly string[];
      proxyRecordProviders = Object.freeze(
        kinds.map((kind, index) => {
          const provider: AIContextRecordProvider = Object.freeze({
            extract: (ctx) => {
              const current = latestOptions?.recordProviders?.[index];
              return current?.extract ? current.extract(ctx) : null;
            },
            kind,
            resolve: (refs, ctx) => {
              const current = latestOptions?.recordProviders?.[index];
              return current?.resolve ? current.resolve(refs, ctx) : [];
            },
          });

          return provider;
        })
      );
    }

    const innerOptions: EditorAgentOptions = {
      ...(config.access !== undefined ? { access: config.access } : {}),
      ...(config.hasAllow
        ? {
            allow: (call, ctx) => {
              if (!latestOptions) return false;

              return latestOptions.allow
                ? latestOptions.allow(call, ctx)
                : true;
            },
          }
        : {}),
      allowRemoteMediaUrl: (url) =>
        latestOptions?.allowRemoteMediaUrl
          ? latestOptions.allowRemoteMediaUrl(url)
          : false,
      authorId: config.authorId,
      ...(proxyBlocks !== undefined ? { blocks: proxyBlocks } : {}),
      ...(config.budget !== undefined ? { budget: config.budget } : {}),
      ...(config.comments !== undefined ? { comments: config.comments } : {}),
      ...(config.editorId !== undefined ? { editorId: config.editorId } : {}),
      ...(config.lens !== undefined ? { lens: config.lens } : {}),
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
      ...(proxyRecordProviders !== undefined
        ? { recordProviders: proxyRecordProviders }
        : {}),
    };

    if (config.ink) {
      bindInkImageRenderer(innerOptions, async (passages, renderOptions) => {
        const render = getEditorInkImageRenderer(editor);

        if (!render) {
          return passages.map(() => null);
        }

        return render(passages, renderOptions);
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

  const agent: LocalEditorAgent = Object.freeze({
    access: inner.access,
    authorId: inner.authorId,
    comments: inner.comments,
    commitBranch: (branch, commitOptions) =>
      inner.commitBranch(branch, commitOptions),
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
    executeSync: (name, input) => inner.executeSync(name, input),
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
 * Keeps callback options (`allow`, `allowRemoteMediaUrl`, and
 * `idempotencyStore`) fresh without recreating the agent on re-render,
 * and disposes the agent on unmount or identity option change.
 */
export function useEditorAgent(options: EditorAgentOptions): LocalEditorAgent {
  const editor = useEditor();
  const {
    access,
    authorId,
    budget,
    comments,
    editorId,
    ink,
    lens,
    prefix,
    recordProviders,
  } = options;
  const hasAllow = options.allow !== undefined;
  const hasIdempotencyStore = options.idempotencyStore !== undefined;
  const hasOnTrace = options.onTrace !== undefined;
  const blockFingerprint = fingerprintBlockAdapters(options.blocks).fingerprint;
  const budgetFingerprint = budget !== undefined ? canonicalJson(budget) : '';
  const recordProviderKinds = recordProviders?.length
    ? JSON.stringify(recordProviders.map((provider) => provider.kind))
    : '';

  const handle = React.useMemo(
    () =>
      createManagedEditorAgent(editor, {
        access,
        authorId,
        blockFingerprint,
        ...(budgetFingerprint
          ? { budget: JSON.parse(budgetFingerprint) as MutationBudget }
          : {}),
        comments,
        editorId,
        hasAllow,
        hasIdempotencyStore,
        hasOnTrace,
        ink,
        lens,
        prefix,
        recordProviderKinds,
      }),
    [
      access,
      authorId,
      blockFingerprint,
      budgetFingerprint,
      comments,
      editor,
      editorId,
      hasAllow,
      hasIdempotencyStore,
      hasOnTrace,
      ink,
      lens,
      prefix,
      recordProviderKinds,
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

/**
 * Resolve live DOM viewport and clipped geometry for an `EditorAgent`'s
 * ephemeral presence selection inside one mounted Editable.
 */
const attachCaretObservers = (
  el: HTMLElement,
  editor: Editor | null,
  measure: () => void
): (() => void) => {
  const doc = el.ownerDocument;
  const win = doc?.defaultView;
  const cleanups: Array<() => void> = [];

  const ResizeObs = win?.ResizeObserver;
  if (ResizeObs) {
    const ro = new ResizeObs(measure);
    ro.observe(el);
    cleanups.push(() => ro.disconnect());
  }
  const MutationObs = win?.MutationObserver;
  if (MutationObs) {
    const mo = new MutationObs(measure);
    mo.observe(el, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    cleanups.push(() => mo.disconnect());
  }
  if (doc) {
    doc.addEventListener('scroll', measure, true);
    cleanups.push(() => doc.removeEventListener('scroll', measure, true));
  }
  if (win) {
    win.addEventListener('resize', measure);
    cleanups.push(() => win.removeEventListener('resize', measure));
  }
  if (editor) {
    cleanups.push(editor.subscribe(measure));
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
};

/** Tracks viewport range geometry for the active editor agent caret. */
export function useEditorAgentCaretGeometry(
  agent: EditorAgent | null | undefined,
  options: Readonly<{
    editableRef: React.RefObject<HTMLElement | null>;
    editor?: Editor | null;
  }>
): RangeGeometry | null {
  const optionalEditor = useOptionalEditor();
  const editor =
    options.editor === null ? null : (options.editor ?? optionalEditor);
  const { editableRef } = options;
  const presence = useEditorAgentPresence(agent);
  const [geometry, setGeometry] = React.useState<RangeGeometry | null>(null);

  useIsomorphicLayoutEffect(() => {
    const el =
      editableRef.current ?? (editor ? getEditableElement(editor) : null);
    const selection = presence?.selection ?? null;
    if (!el || !selection) {
      setGeometry(null);
      return undefined;
    }

    const measure = () => {
      const clipRect = readElementClipRect(el);
      let rects: ViewportRect[] = [];
      let focusRect: ViewportRect | null = null;

      if (editor) {
        const mounted = mountedOf(editor, { root: selectionRoot(selection) });
        if (mounted) {
          const rawClientRects = mounted.view
            .rects(selection)
            .map(toViewportRect)
            .filter((r) => r.width > 0 || r.height > 0);
          if (rawClientRects.length > 0) {
            rects = rawClientRects;
          }
        }
        const rangeBox = resolveRangeRect(editor, selection);
        if (rects.length === 0 && rangeBox) {
          rects = [toViewportRect(rangeBox)];
        }
        const focusBox = resolveCaretRect(editor, selection.focus);
        if (focusBox) {
          focusRect = toViewportRect(focusBox);
        } else if (rects.length > 0) {
          focusRect = rects.at(-1) ?? null;
        }
      }

      if (!focusRect) {
        const elBox = toViewportRect(el.getBoundingClientRect());
        focusRect = createViewportRect(
          elBox.left,
          elBox.top,
          elBox.left + 2,
          elBox.top + 18
        );
        rects = [elBox];
      }

      const boundingRect = unionViewportRects(rects) ?? focusRect;
      const visibleRects = clipRect
        ? rects
            .map((r) => cutViewportRect(r, clipRect))
            .filter((r): r is ViewportRect => r !== null)
        : [];
      const visibleFocusRect = clipRect
        ? cutViewportRect(focusRect, clipRect)
        : null;
      const visibleBounding =
        unionViewportRects(visibleRects) ?? visibleFocusRect;
      const visible = visibleBounding
        ? Object.freeze({
            boundingRect: visibleBounding,
            focusRect: visibleFocusRect,
            rects: Object.freeze(visibleRects),
          })
        : null;

      setGeometry(
        Object.freeze({
          boundingRect,
          clipRect,
          focusRect,
          rects: Object.freeze(rects),
          visible,
        })
      );
    };

    measure();
    return attachCaretObservers(el, editor, measure);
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
