import {
  type CompositionEvent as ReactCompositionEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  type NodeKey,
  type NodeTarget,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
} from '..';
import {
  closestShadowAware,
  containsShadowAware,
  createSyncEpoch,
  type ForeignSurfaceExitDirection,
  type ForeignSurfaceScrollTarget,
  type ForeignSurfaceUndo,
  getActiveElement,
  isComposingKeyEvent,
  isDOMElement,
  isDOMNode,
  registerForeignSurface,
  type SyncEpoch,
} from '../dom';
import {
  isElementIntersectingScrollViewport,
  registerNestedEditorSurface,
  resolveWritingAxesInRoot,
} from '../dom/internal';
import {
  asShadowElement,
  findForeignContentEditable,
  getShadowRootOf,
} from '../internal/shadow-dom';
import { ElementContext, ElementNodeKeyContext } from './context';
import type { EditableDOMRuntime } from './editable/editable-dom-runtime';
import { getHistoryDirectionFromNativeEvent } from './editable/history-keyboard';
import { isTextFieldTarget } from './editable/input-controller';
import { resolveEditableEventTarget } from './editable/interaction-owner';
import { getSnapshot } from './editable/runtime-editor-api';
import { dispatchForeignUndo } from './foreign-surface-undo';
import { focusPliteEditable } from './hooks/focus-plite-editable';
import { EditableDOMRuntimeContext } from './hooks/use-claim-editable-dom-commit';
import { useIsomorphicLayoutEffect } from './hooks/use-isomorphic-layout-effect';
import type { ReactRuntimeEditor } from './plugin/react-editor';

/** Options for `useForeignSurface`. */
export type UseForeignSurfaceOptions = Readonly<{
  /** Optional host document target anchoring edge exit (`'backward' | 'forward' | 'block'`). */
  at?: NodeTarget;
  /** Exit surface on unprevented non-composing Escape (default `'block'`). */
  exitOnEscape?: 'block' | 'forward' | false;
  /** Custom edge-exit handler; returning `true` overrides default host exit. */
  onExit?: (direction: ForeignSurfaceExitDirection) => boolean | void;
  /** Shadow-DOM-aware focus transition notification. */
  onFocusChange?: (focused: boolean, relatedTarget: EventTarget | null) => void;
  /** Optional two-phase scroll-into-view target resolver. */
  resolveScrollTarget?: (
    target: Path | Point | Range
  ) => ForeignSurfaceScrollTarget | null;
  /** Explicit Document or closed ShadowRoot hosted by or enclosing this surface. */
  root?: Document | ShadowRoot;
  /** Return `true` to keep `event` inside this surface; `false` to yield to enclosing editor. */
  shouldCaptureEvent?: (event: Event) => boolean;
  /** Return `true` to ignore a descendant DOM mutation inside this surface. */
  shouldIgnoreMutation?: (mutation: MutationRecord) => boolean;
  /** Explicit #14 undo participation (`'local'` or `'host'`). */
  undo?: ForeignSurfaceUndo;
}>;

/** Props returned on `ForeignSurfaceHandle.surfaceProps`. */
export type ForeignSurfaceProps = Readonly<{
  contentEditable: false;
  'data-editor-foreign-surface': '';
  onBlurCapture: React.FocusEventHandler<HTMLElement>;
  onCompositionEndCapture: React.CompositionEventHandler<HTMLElement>;
  onCompositionStartCapture: React.CompositionEventHandler<HTMLElement>;
  onKeyDown: React.KeyboardEventHandler<HTMLElement>;
}>;

/** Handle returned by `useForeignSurface`. */
export type ForeignSurfaceHandle = Readonly<{
  /** Ref callback attaching this surface host element (React Compiler safe). */
  attach: (node: HTMLElement | null) => void;
  /** Move selection and focus cleanly out of the surface into the enclosing editor. */
  exit: (direction: ForeignSurfaceExitDirection) => boolean;
  /** Manually update foreign IME composition state (auto-cleared on blur/disconnect/unmount). */
  setComposing: (composing: boolean) => void;
  /** Stable surface DOM and React event props to spread onto the foreign host element. */
  surfaceProps: ForeignSurfaceProps;
  /** Canonical-revision + local-token minimal-diff echo guard. */
  syncEpoch: SyncEpoch;
}>;

/** Policy for an independent nested `<EditorRoot nested={...}>` physically inside a parent `<EditorContent>`. */
export type NestedEditorOptions = Readonly<{
  /** Exit physically-contained nested editor on unprevented Escape (default `false`). */
  exitOnEscape?: 'block' | 'forward' | false;
  /** Exit on collapsed edge arrow at document start/end (default `false`). */
  exitOnEdge?: boolean;
  /** Exit on unprevented Tab/Shift+Tab (default `false`). */
  exitOnTab?: boolean;
  /** Custom exit handler; returning `true` overrides default parent exit. */
  onExit?: (direction: ForeignSurfaceExitDirection) => boolean | void;
  /** Return `true` to keep `event` inside the child editor; `false` to yield to parent. */
  shouldCaptureEvent?: (event: Event) => boolean;
  /** Undo routing mode: `'local'` (default, child `#14` stack) or `'host'` (parent `#14` stack). */
  undo?: 'host' | 'local';
}>;

/** Internal parent binding carried on `PliteViewContextValue` for independent nested editors. */
export type NestedEditorHostBinding = Readonly<{
  hostNodeKey: NodeKey | null;
  options: NestedEditorOptions | undefined;
  parentRuntime: EditableDOMRuntime;
}>;

const HANDLED_UNDO_EVENTS = new WeakSet<Event>();

const resolveDeepSurfaceTarget = (
  host: HTMLElement,
  target: EventTarget | null
): EventTarget | null => {
  // Closed shadow roots retarget keyboard/beforeinput events to their shadow
  // host; pierce registered closed roots via `getActiveElement` so native
  // inputs inside closed shadow trees keep their own undo/editing behavior.
  if (isDOMElement(target) && getShadowRootOf(target) !== null) {
    const active = getActiveElement(host.ownerDocument);

    if (active && active !== target && containsShadowAware(target, active)) {
      return active;
    }
  }

  return target;
};

const isNativeOrMenuControl = (
  host: HTMLElement,
  target: EventTarget | null
): boolean => {
  const deepTarget = resolveDeepSurfaceTarget(host, target);

  if (!deepTarget) return false;
  if (isTextFieldTarget(deepTarget)) return true;
  if (findForeignContentEditable(host, deepTarget) !== null) return true;
  const element = asShadowElement(deepTarget);

  return Boolean(element && closestShadowAware(element, '[role="menu"]'));
};

const resolveAnchorPath = (
  runtime: EditableDOMRuntime,
  at: NodeTarget | undefined,
  fallbackNodeKey: NodeKey | null
): Path | null => {
  const { editor } = runtime;

  if (at !== undefined) {
    if (PathApi.isPath(at)) {
      return editor.read.nodes.get(at) ? at : null;
    }
    try {
      return editor.read.nodes.path(at) ?? null;
    } catch {
      return null;
    }
  }
  if (fallbackNodeKey) {
    try {
      return editor.read.nodes.path(fallbackNodeKey) ?? null;
    } catch {
      return null;
    }
  }

  return null;
};

const resolveAnchorNodeKey = (
  runtime: EditableDOMRuntime | null,
  at: NodeTarget | undefined,
  fallbackNodeKey: NodeKey | null
): NodeKey | undefined => {
  if (!runtime) return fallbackNodeKey ?? undefined;
  if (at !== undefined) {
    const path = resolveAnchorPath(runtime, at, null);

    if (path) {
      const key = getSnapshot(runtime.editor).index.keyAt(path);

      if (key) return key;
    }
  }

  return fallbackNodeKey ?? undefined;
};

const findAdjacentEditableTarget = (
  editor: ReactRuntimeEditor,
  path: Path,
  direction: 'backward' | 'forward'
): { point: Point } | { voidPath: Path } | null => {
  let cursor = path;
  let firstVoidPath: Path | null = null;

  for (let step = 0; step < 64; step += 1) {
    const point =
      direction === 'backward'
        ? editor.read.points.before(cursor)
        : editor.read.points.after(cursor);

    if (!point) break;

    const voidEntry = editor.read.nodes.void({ at: point.path });

    if (!voidEntry) {
      return { point };
    }
    const [, voidPath] = voidEntry;

    if (PathApi.equals(voidPath, cursor)) break;
    firstVoidPath ??= voidPath;
    cursor = voidPath;
  }

  return firstVoidPath ? { voidPath: firstVoidPath } : null;
};

const exitSurfaceToRuntime = (
  runtime: EditableDOMRuntime | null,
  at: NodeTarget | undefined,
  fallbackNodeKey: NodeKey | null,
  direction: ForeignSurfaceExitDirection,
  onExit?: (direction: ForeignSurfaceExitDirection) => boolean | void,
  host?: HTMLElement | null
): boolean => {
  if (onExit?.(direction) === true) {
    return true;
  }
  if (!runtime) return false;

  const path = resolveAnchorPath(runtime, at, fallbackNodeKey);

  if (!path) return false;

  const { editor } = runtime;
  const surfaceElement =
    host ??
    (() => {
      const node = editor.read.nodes.get(path)?.[0];

      return node ? editor.api.dom.resolveDOMNode(node) : null;
    })();
  const surfaceIntersectsViewport = Boolean(
    surfaceElement && isElementIntersectingScrollViewport(surfaceElement)
  );
  let moved = false;
  let preserveScroll = false;

  editor.update((tx) => {
    if (direction === 'block') {
      if (surfaceIntersectsViewport) {
        tx.tags.add('skip-scroll-into-view');
        preserveScroll = true;
      }
      tx.selection.set(SelectionApi.nodes([path], { mode: 'block' }));
      moved = true;
      return;
    }

    const adjacent = findAdjacentEditableTarget(editor, path, direction);

    if (adjacent && 'point' in adjacent) {
      tx.selection.set({ anchor: adjacent.point, focus: adjacent.point });
      moved = true;
      return;
    }
    if (adjacent && 'voidPath' in adjacent) {
      tx.selection.set(
        SelectionApi.nodes([adjacent.voidPath], { mode: 'block' })
      );
      moved = true;
      return;
    }

    if (surfaceIntersectsViewport) {
      tx.tags.add('skip-scroll-into-view');
      preserveScroll = true;
    }
    tx.selection.set(SelectionApi.nodes([path], { mode: 'block' }));
    moved = true;
  });

  if (moved) {
    focusPliteEditable(
      editor,
      preserveScroll ? { preventScroll: true } : undefined
    );
  }

  return moved;
};

/**
 * Register a `contentEditable={false}` interactive foreign island with its
 * enclosing editor runtime for event/mutation isolation, Shadow DOM,
 * `#14` undo routing, `#26` foreign IME propagation, `syncEpoch` echo guarding,
 * and trap-free `#38` keyboard exit.
 */
export const useForeignSurface = (
  options?: UseForeignSurfaceOptions
): ForeignSurfaceHandle => {
  const runtime = useContext(EditableDOMRuntimeContext);
  const inheritedElementContext = useContext(ElementContext);
  const inheritedNodeKey =
    useContext(ElementNodeKeyContext) ??
    inheritedElementContext?.nodeKey ??
    null;
  const [hostElement, setHostElement] = useState<HTMLElement | null>(null);
  const hostRef = useRef<HTMLElement | null>(null);
  const disposeRef = useRef<(() => void) | null>(null);
  const composingRef = useRef(false);
  const optionsRef = useRef(options);

  useIsomorphicLayoutEffect(() => {
    optionsRef.current = options;
  });

  const syncEpoch = useMemo(() => createSyncEpoch(), []);

  const setComposing = useCallback((composing: boolean) => {
    composingRef.current = composing;
  }, []);

  const resolvedNodeKey = resolveAnchorNodeKey(
    runtime,
    options?.at,
    inheritedNodeKey
  );

  useIsomorphicLayoutEffect(() => {
    if (!hostElement) return undefined;

    const onBeforeInput = (event: Event) => {
      if (composingRef.current) return;
      const currentUndo = optionsRef.current?.undo;

      if (!currentUndo) return;
      const ownerRoot = runtime?.rootElement ?? null;

      if (ownerRoot && !containsShadowAware(ownerRoot, hostElement)) return;
      const inputEvent = event as InputEvent;
      const direction =
        inputEvent.inputType === 'historyUndo'
          ? 'undo'
          : inputEvent.inputType === 'historyRedo'
            ? 'redo'
            : null;

      if (!direction) return;
      if (event.defaultPrevented || HANDLED_UNDO_EVENTS.has(event)) return;
      const target =
        (typeof event.composedPath === 'function'
          ? event.composedPath()[0]
          : null) ?? event.target;

      if (!isDOMNode(target) || !containsShadowAware(hostElement, target)) {
        return;
      }
      if (isNativeOrMenuControl(hostElement, target)) return;

      HANDLED_UNDO_EVENTS.add(event);
      if (dispatchForeignUndo(runtime, currentUndo, direction)) {
        // native-override: route widget beforeinput historyUndo/historyRedo to configured undo owner
        event.preventDefault();
        event.stopPropagation();
      }
    };

    hostElement.addEventListener('beforeinput', onBeforeInput);

    return () => {
      hostElement.removeEventListener('beforeinput', onBeforeInput);
    };
  }, [hostElement, runtime]);

  const syncRegistration = useCallback(
    (ownerRoot: HTMLElement | null) => {
      disposeRef.current?.();
      disposeRef.current = null;
      const host = hostRef.current;

      // Require physical DOM containment inside `ownerRoot` so portaled widgets
      // stay independent and never drive the background editor.
      if (
        !host ||
        !ownerRoot ||
        host === ownerRoot ||
        !containsShadowAware(ownerRoot, host)
      ) {
        return;
      }

      const currentOptions = optionsRef.current;

      disposeRef.current = registerForeignSurface({
        host,
        isComposing: () => composingRef.current,
        nodeKey: resolvedNodeKey,
        onFocusChange: (focused, relatedTarget) => {
          if (!focused) composingRef.current = false;
          optionsRef.current?.onFocusChange?.(focused, relatedTarget);
        },
        ownerRoot,
        resolveScrollTarget: (target) =>
          optionsRef.current?.resolveScrollTarget?.(target) ?? null,
        root: currentOptions?.root,
        shouldCaptureEvent: (event) =>
          optionsRef.current?.shouldCaptureEvent
            ? optionsRef.current.shouldCaptureEvent(event)
            : true,
        shouldIgnoreMutation: (mutation) =>
          optionsRef.current?.shouldIgnoreMutation
            ? optionsRef.current.shouldIgnoreMutation(mutation)
            : true,
        undo: () => optionsRef.current?.undo,
      });
    },
    [resolvedNodeKey]
  );

  useIsomorphicLayoutEffect(() => {
    if (!runtime || !hostElement) return undefined;

    syncRegistration(runtime.rootElement);
    const unsubscribe = runtime.subscribeRootChange((nextRoot) => {
      syncRegistration(nextRoot);
    });

    return () => {
      unsubscribe();
      composingRef.current = false;
      disposeRef.current?.();
      disposeRef.current = null;
    };
  }, [hostElement, runtime, syncRegistration, options?.root]);

  useIsomorphicLayoutEffect(() => {
    if (runtime?.readOnly) {
      composingRef.current = false;
    }
  }, [runtime?.readOnly]);

  const attach = useCallback((node: HTMLElement | null) => {
    if (hostRef.current === node) return;
    composingRef.current = false;
    hostRef.current = node;
    setHostElement(node);
  }, []);

  const exit = useCallback(
    (direction: ForeignSurfaceExitDirection): boolean => {
      composingRef.current = false;

      return exitSurfaceToRuntime(
        runtime,
        optionsRef.current?.at,
        inheritedNodeKey,
        direction,
        optionsRef.current?.onExit,
        hostRef.current
      );
    },
    [inheritedNodeKey, runtime]
  );

  const surfaceProps = useMemo<ForeignSurfaceProps>(
    () => ({
      contentEditable: false as const,
      'data-editor-foreign-surface': '' as const,
      onBlurCapture: (event: ReactFocusEvent<HTMLElement>) => {
        const host = hostRef.current ?? event.currentTarget;
        const related = event.relatedTarget;

        if (!isDOMNode(related) || !containsShadowAware(host, related)) {
          composingRef.current = false;
        }
      },
      onCompositionEndCapture: (event: ReactCompositionEvent<HTMLElement>) => {
        const host = hostRef.current ?? event.currentTarget;
        const { target } = resolveEditableEventTarget(event, host);

        if (isDOMNode(target) && containsShadowAware(host, target)) {
          composingRef.current = false;
        }
      },
      onCompositionStartCapture: (
        event: ReactCompositionEvent<HTMLElement>
      ) => {
        const host = hostRef.current ?? event.currentTarget;
        const { target } = resolveEditableEventTarget(event, host);

        if (isDOMNode(target) && containsShadowAware(host, target)) {
          composingRef.current = true;
        }
      },
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
        const host = hostRef.current ?? event.currentTarget;
        const ownerRoot = runtime?.rootElement ?? null;

        // Ignore portaled surfaces outside `ownerRoot` as well as React portal
        // bubbles whose DOM target lies outside `host`.
        if (ownerRoot && !containsShadowAware(ownerRoot, host)) {
          return;
        }
        const { target } = resolveEditableEventTarget(event, host);

        if (!isDOMNode(target) || !containsShadowAware(host, target)) {
          return;
        }

        if (
          event.defaultPrevented ||
          composingRef.current ||
          isComposingKeyEvent(event)
        ) {
          return;
        }

        const currentOptions = optionsRef.current;

        if (currentOptions?.undo && !isNativeOrMenuControl(host, target)) {
          const direction = getHistoryDirectionFromNativeEvent(
            event.nativeEvent
          );

          if (direction && !HANDLED_UNDO_EVENTS.has(event.nativeEvent)) {
            HANDLED_UNDO_EVENTS.add(event.nativeEvent);
            if (dispatchForeignUndo(runtime, currentOptions.undo, direction)) {
              // native-override: route widget Mod+Z/Mod+Shift+Z directly to configured undo owner
              event.preventDefault();
              event.stopPropagation();
              return;
            }
          }
        }

        const escapeMode = currentOptions?.exitOnEscape ?? 'block';

        if (
          escapeMode !== false &&
          event.key === 'Escape' &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !isNativeOrMenuControl(host, target) &&
          exit(escapeMode)
        ) {
          // native-override: Escape exits registered widget back into enclosing editor selection
          event.preventDefault();
          event.stopPropagation();
        }
      },
    }),
    [exit, runtime]
  );

  return {
    attach,
    exit,
    setComposing,
    surfaceProps,
    syncEpoch,
  };
};

const isCollapsedAtChildEdge = (
  editor: ReactRuntimeEditor,
  direction: 'backward' | 'forward'
): boolean => {
  const selection = editor.read.selection();

  if (
    !selection ||
    !RangeApi.isRange(selection) ||
    !RangeApi.isCollapsed(selection)
  ) {
    return false;
  }
  const edge =
    direction === 'backward'
      ? editor.read.points.start([])
      : editor.read.points.end([]);

  return Boolean(edge && PointApi.equals(selection.focus, edge));
};

const resolveEdgeArrowDirection = (
  root: HTMLElement,
  key: string
): 'backward' | 'forward' | null => {
  const { blockAxis, blockForwardSign, inlineAxis, inlineForwardSign } =
    resolveWritingAxesInRoot(root);

  const inlineForward =
    inlineAxis === 'x'
      ? inlineForwardSign === 1
        ? 'ArrowRight'
        : 'ArrowLeft'
      : inlineForwardSign === 1
        ? 'ArrowDown'
        : 'ArrowUp';
  const inlineBackward =
    inlineAxis === 'x'
      ? inlineForwardSign === 1
        ? 'ArrowLeft'
        : 'ArrowRight'
      : inlineForwardSign === 1
        ? 'ArrowUp'
        : 'ArrowDown';
  const blockForward =
    blockAxis === 'y'
      ? blockForwardSign === 1
        ? 'ArrowDown'
        : 'ArrowUp'
      : blockForwardSign === 1
        ? 'ArrowRight'
        : 'ArrowLeft';
  const blockBackward =
    blockAxis === 'y'
      ? blockForwardSign === 1
        ? 'ArrowUp'
        : 'ArrowDown'
      : blockForwardSign === 1
        ? 'ArrowLeft'
        : 'ArrowRight';

  if (key === inlineBackward || key === blockBackward) return 'backward';
  if (key === inlineForward || key === blockForward) return 'forward';

  return null;
};

/**
 * Internal hook wiring an independent child `<Editable>` onto its enclosing
 * parent `EditableDOMRuntime` when physically DOM-contained.
 */
const dispatchNestedHostUndo = (
  parentRuntime: EditableDOMRuntime,
  direction: 'redo' | 'undo'
) => {
  if (!parentRuntime.readOnly) {
    parentRuntime.dispatchHistory(
      direction,
      'preserve',
      undefined,
      'check',
      'view'
    );
  }
};

export const createNestedEditorSurfaceController = ({
  childEditor,
  childRuntime,
  getReadOnly,
}: Readonly<{
  childEditor: ReactRuntimeEditor;
  childRuntime: EditableDOMRuntime;
  getReadOnly: () => boolean;
}>) => {
  let currentNestedHost: NestedEditorHostBinding | null | undefined = null;
  let unsubParent: (() => void) | null = null;
  let unsubChild: (() => void) | null = null;
  let disposeSurface: (() => void) | null = null;
  let boundChildRoot: HTMLElement | null = null;
  let boundParentRuntime: EditableDOMRuntime | null = null;
  let boundHostNodeKey: NodeKey | null | undefined = undefined;

  const onBeforeInputCapture = (event: Event) => {
    const current = currentNestedHost;

    if (!current || current.options?.undo !== 'host') return;
    if (childRuntime.readOnly || childRuntime.state.isComposing) return;
    const inputEvent = event as InputEvent;
    const direction =
      inputEvent.inputType === 'historyUndo'
        ? 'undo'
        : inputEvent.inputType === 'historyRedo'
          ? 'redo'
          : null;

    if (!direction) return;
    if (event.defaultPrevented || HANDLED_UNDO_EVENTS.has(event)) return;
    const target =
      (typeof event.composedPath === 'function'
        ? event.composedPath()[0]
        : null) ?? event.target;

    if (
      !boundChildRoot ||
      !isDOMNode(target) ||
      !containsShadowAware(boundChildRoot, target)
    ) {
      return;
    }
    if (isTextFieldTarget(target)) return;

    HANDLED_UNDO_EVENTS.add(event);
    dispatchNestedHostUndo(current.parentRuntime, direction);
    // native-override: route nested editor beforeinput historyUndo/historyRedo to parent when undo is host
    event.preventDefault();
    event.stopPropagation();
  };

  const detachChildRoot = () => {
    if (boundChildRoot) {
      boundChildRoot.removeEventListener(
        'beforeinput',
        onBeforeInputCapture,
        true
      );
      boundChildRoot = null;
    }
    disposeSurface?.();
    disposeSurface = null;
  };

  const detachHost = () => {
    unsubParent?.();
    unsubParent = null;
    unsubChild?.();
    unsubChild = null;
    detachChildRoot();
    boundParentRuntime = null;
    boundHostNodeKey = undefined;
  };

  const syncNestedHost = (
    nestedHost: NestedEditorHostBinding | null | undefined
  ) => {
    currentNestedHost = nestedHost;
    const nextParent = nestedHost?.parentRuntime ?? null;
    const nextKey = nestedHost?.hostNodeKey;

    if (nextParent === boundParentRuntime && nextKey === boundHostNodeKey) {
      return;
    }

    detachHost();
    if (!nestedHost || !nextParent) return;

    boundParentRuntime = nextParent;
    boundHostNodeKey = nextKey;

    const syncRoots = (
      parentRoot: HTMLElement | null,
      childRoot: HTMLElement | null
    ) => {
      detachChildRoot();
      if (
        !parentRoot ||
        !childRoot ||
        parentRoot === childRoot ||
        !containsShadowAware(parentRoot, childRoot)
      ) {
        return;
      }

      boundChildRoot = childRoot;
      childRoot.addEventListener('beforeinput', onBeforeInputCapture, true);
      disposeSurface = registerNestedEditorSurface({
        host: childRoot,
        isComposing: () => childRuntime.state.isComposing,
        nodeKey: nextKey ?? undefined,
        ownerRoot: parentRoot,
        shouldCaptureEvent: (event) =>
          currentNestedHost?.options?.shouldCaptureEvent
            ? currentNestedHost.options.shouldCaptureEvent(event)
            : true,
        undo: () =>
          currentNestedHost?.options?.undo === 'host'
            ? { focusPolicy: 'preserve', mode: 'host' }
            : undefined,
      });
    };

    syncRoots(nextParent.rootElement, childRuntime.rootElement);
    unsubParent = nextParent.subscribeRootChange((nextParentRoot) => {
      syncRoots(nextParentRoot, childRuntime.rootElement);
    });
    unsubChild = childRuntime.subscribeRootChange((nextChildRoot) => {
      syncRoots(nextParent.rootElement, nextChildRoot);
    });
  };

  const handleNestedBeforeKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>
  ): boolean => {
    const current = currentNestedHost;

    if (!current) return false;
    const { hostNodeKey, options, parentRuntime } = current;
    const parentRoot = parentRuntime.rootElement;
    const childRoot = childRuntime.rootElement;

    if (
      !parentRoot ||
      !childRoot ||
      !containsShadowAware(parentRoot, childRoot)
    ) {
      return false;
    }
    if (
      event.isDefaultPrevented() ||
      event.nativeEvent.defaultPrevented ||
      childRuntime.state.isComposing ||
      isComposingKeyEvent(event)
    ) {
      return false;
    }

    const { target } = resolveEditableEventTarget(event, childRoot);

    if (isDOMNode(target) && !containsShadowAware(childRoot, target)) {
      return false;
    }

    if (
      options?.undo === 'host' &&
      !getReadOnly() &&
      !isTextFieldTarget(target)
    ) {
      const direction = getHistoryDirectionFromNativeEvent(event.nativeEvent);

      if (direction && !HANDLED_UNDO_EVENTS.has(event.nativeEvent)) {
        HANDLED_UNDO_EVENTS.add(event.nativeEvent);
        dispatchNestedHostUndo(parentRuntime, direction);
        // native-override: route nested editor undo/redo to parent #14 history before child history handler runs
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
    }

    if (
      options?.exitOnEdge &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      const edgeDirection = resolveEdgeArrowDirection(childRoot, event.key);

      if (
        edgeDirection &&
        isCollapsedAtChildEdge(childEditor, edgeDirection) &&
        exitSurfaceToRuntime(
          parentRuntime,
          undefined,
          hostNodeKey,
          edgeDirection,
          options.onExit,
          childRoot
        )
      ) {
        // native-override: opt-in nested editor edge arrow exits across boundary before child caret handler swallows it
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
    }

    return false;
  };

  const handleNestedAfterKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>
  ) => {
    const current = currentNestedHost;

    if (!current) return;
    const { hostNodeKey, options, parentRuntime } = current;
    const parentRoot = parentRuntime.rootElement;
    const childRoot = childRuntime.rootElement;

    if (
      !parentRoot ||
      !childRoot ||
      !containsShadowAware(parentRoot, childRoot)
    ) {
      return;
    }
    if (
      event.isDefaultPrevented() ||
      event.nativeEvent.defaultPrevented ||
      childRuntime.state.isComposing ||
      isComposingKeyEvent(event)
    ) {
      return;
    }

    const { target } = resolveEditableEventTarget(event, childRoot);

    if (isDOMNode(target) && !containsShadowAware(childRoot, target)) {
      return;
    }

    const exitMode = options?.exitOnEscape ?? false;

    if (
      exitMode !== false &&
      event.key === 'Escape' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      exitSurfaceToRuntime(
        parentRuntime,
        undefined,
        hostNodeKey,
        exitMode,
        options?.onExit,
        childRoot
      )
    ) {
      // native-override: opt-in nested editor Escape exits back to enclosing parent block
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (
      options?.exitOnTab &&
      event.key === 'Tab' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      const direction: ForeignSurfaceExitDirection = event.shiftKey
        ? 'backward'
        : 'forward';

      if (
        exitSurfaceToRuntime(
          parentRuntime,
          undefined,
          hostNodeKey,
          direction,
          options.onExit,
          childRoot
        )
      ) {
        // native-override: opt-in nested editor Tab moves selection into enclosing parent editor
        event.preventDefault();
        event.stopPropagation();
      }
    }
  };

  return {
    dispose: detachHost,
    handleNestedAfterKeyDown,
    handleNestedBeforeKeyDown,
    syncNestedHost,
  };
};
