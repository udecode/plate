'use client';

import React from 'react';

import type { ElementNode, PluginHandle } from '../../../core';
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
} from '../../../features/ai';
import type { MutationBudget } from '../../../features/ai/aiDraftRuntime.internal';
import { canonicalJson } from '../../../features/ai/editorAgentDispatcher.internal';
import {
  bindInkImageRenderer,
  type InkImageRenderer,
} from '../../../features/ai/inkRuntime.internal';
import {
  bindConfinedSuggestAgent,
  readConfinedSuggestAgent,
} from '../../../features/ai/webmcpConfinement.internal';
import {
  type Editor,
  type RangeGeometry,
  useEditor,
  useIsomorphicLayoutEffect,
  useOptionalEditor,
} from '../../react';

const INK_PLUGIN_HANDLE = {
  key: 'ink',
} as unknown as PluginHandle<
  'ink',
  Record<string, unknown>,
  ElementNode,
  Record<string, never>,
  Readonly<{ images: InkImageRenderer }>
>;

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

const registerEditorTools = (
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
type UseWebMCPOptions = RegisterEditorToolsOptions &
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
        const ink = editor.plugin(INK_PLUGIN_HANDLE);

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

type GeometryRect = Readonly<{
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
}>;

const toGeometryRect = (r: {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
}): GeometryRect => ({
  bottom: r.bottom,
  height: Math.max(0, r.height),
  left: r.left,
  right: r.right,
  top: r.top,
  width: Math.max(0, r.width),
});

const intersectRects = (
  a: GeometryRect,
  b: GeometryRect
): GeometryRect | null => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right < left || bottom < top) return null;
  if (right === left && a.width > 0 && b.width > 0) return null;
  if (bottom === top && a.height > 0 && b.height > 0) return null;
  return {
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
  };
};

const computeOverflowClipRect = (el: HTMLElement): GeometryRect => {
  const doc = el.ownerDocument;
  const win = doc?.defaultView;
  const vw = doc?.documentElement?.clientWidth || win?.innerWidth || 1024;
  const vh = doc?.documentElement?.clientHeight || win?.innerHeight || 768;
  let clip: GeometryRect = {
    bottom: vh,
    height: vh,
    left: 0,
    right: vw,
    top: 0,
    width: vw,
  };
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = win?.getComputedStyle?.(cur);
    const ox = style?.overflowX ?? cur.style?.overflowX ?? '';
    const oy = style?.overflowY ?? cur.style?.overflowY ?? '';
    const clipsX =
      ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip';
    const clipsY =
      oy === 'auto' || oy === 'scroll' || oy === 'hidden' || oy === 'clip';
    if (clipsX || clipsY) {
      const box = cur.getBoundingClientRect();
      const borderLeft = Number.parseFloat(style?.borderLeftWidth ?? '0') || 0;
      const borderTop = Number.parseFloat(style?.borderTopWidth ?? '0') || 0;
      const cw = cur.clientWidth > 0 ? cur.clientWidth : box.width;
      const ch = cur.clientHeight > 0 ? cur.clientHeight : box.height;
      const ancestorClip: GeometryRect = {
        bottom: clipsY ? box.top + borderTop + ch : clip.bottom,
        height: 0,
        left: clipsX ? box.left + borderLeft : clip.left,
        right: clipsX ? box.left + borderLeft + cw : clip.right,
        top: clipsY ? box.top + borderTop : clip.top,
        width: 0,
      };
      const next = intersectRects(clip, {
        ...ancestorClip,
        height: Math.max(0, ancestorClip.bottom - ancestorClip.top),
        width: Math.max(0, ancestorClip.right - ancestorClip.left),
      });
      if (next) clip = next;
    }
    cur = cur.parentElement;
  }
  return clip;
};

const locateDomPoint = (
  el: HTMLElement,
  point: Readonly<{ offset: number; path: readonly number[] }>
): { readonly node: Node; readonly offset: number } | null => {
  const blocks = el.querySelectorAll(
    '[data-editor-node="element"], [data-widget-key]'
  );
  const blockEl = blocks[point.path[0] ?? 0] as HTMLElement | undefined;
  if (!blockEl || !el.ownerDocument) return null;
  const walker = el.ownerDocument.createTreeWalker(blockEl, 4);
  let remaining = point.offset;
  let lastText: Node | null = null;
  for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
    const len = cur.textContent?.length ?? 0;
    if (remaining <= len) {
      return { node: cur, offset: Math.max(0, remaining) };
    }
    remaining -= len;
    lastText = cur;
  }
  if (lastText) {
    return { node: lastText, offset: lastText.textContent?.length ?? 0 };
  }
  return null;
};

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
  const editor =
    options.editor === null ? null : (options.editor ?? optionalEditor);
  const { editableRef } = options;
  const presence = useEditorAgentPresence(agent);
  const [geometry, setGeometry] = React.useState<RangeGeometry | null>(null);

  useIsomorphicLayoutEffect(() => {
    const el = editableRef.current;
    const selection = presence?.selection ?? null;
    if (!el || !selection) {
      setGeometry(null);
      return undefined;
    }

    const measure = () => {
      const clipRect = computeOverflowClipRect(el);
      const doc = el.ownerDocument;
      let rects: GeometryRect[] = [];
      let focusRect: GeometryRect | null = null;

      const domRange =
        (editor as any)?.api?.dom?.toDOMRange?.(selection) ??
        (editor as any)?.api?.dom?.resolveDOMRange?.(selection) ??
        null;

      let activeRange: globalThis.Range | null = domRange;
      if (
        !activeRange &&
        doc?.createRange &&
        'anchor' in selection &&
        'focus' in selection
      ) {
        const anchorLoc = locateDomPoint(el, selection.anchor);
        const focusLoc = locateDomPoint(el, selection.focus);
        if (anchorLoc && focusLoc) {
          const r = doc.createRange();
          try {
            r.setStart(anchorLoc.node, anchorLoc.offset);
            r.setEnd(focusLoc.node, focusLoc.offset);
            activeRange = r;
          } catch {
            // ignore
          }
        }
      }

      if (activeRange) {
        const rawClientRects = Array.from(activeRange.getClientRects())
          .map(toGeometryRect)
          .filter((r) => r.width > 0 || r.height > 0);
        const bounding = toGeometryRect(activeRange.getBoundingClientRect());
        rects = rawClientRects.length > 0 ? rawClientRects : [bounding];

        if (activeRange.collapsed) {
          focusRect = rawClientRects[0] ?? bounding;
        } else if (doc?.createRange) {
          const focusRange = doc.createRange();
          try {
            focusRange.setStart(
              activeRange.endContainer,
              activeRange.endOffset
            );
            focusRange.collapse(true);
            const focusClientRect = Array.from(focusRange.getClientRects())
              .map(toGeometryRect)
              .find((r) => r.width > 0 || r.height > 0);
            focusRect =
              focusClientRect ??
              toGeometryRect(focusRange.getBoundingClientRect());
          } catch {
            focusRect = bounding;
          }
        } else {
          focusRect = bounding;
        }
      }

      if (!focusRect) {
        const elBox = toGeometryRect(el.getBoundingClientRect());
        focusRect = {
          bottom: elBox.top + 18,
          height: 18,
          left: elBox.left,
          right: elBox.left + 2,
          top: elBox.top,
          width: 2,
        };
        rects = [elBox];
      }

      const visibleRects = rects
        .map((r) => intersectRects(r, clipRect))
        .filter((r): r is GeometryRect => r !== null);
      const visibleFocusRect = intersectRects(focusRect, clipRect);
      const visible =
        visibleRects.length > 0 || visibleFocusRect !== null
          ? { focusRect: visibleFocusRect, rects: visibleRects }
          : null;

      setGeometry({
        clipRect,
        focusRect,
        rects,
        visible,
      } as unknown as RangeGeometry);
    };

    measure();
    const win = el.ownerDocument?.defaultView;
    win?.addEventListener('scroll', measure, true);
    win?.addEventListener('resize', measure);
    return () => {
      win?.removeEventListener('scroll', measure, true);
      win?.removeEventListener('resize', measure);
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
