import React from 'react';

import {
  createEditorView,
  type EditorBucketIndex,
  type EditorIndex,
  type EditorKeyedIndex,
  type EditorRuntimeCarrier,
  type EditorStateField,
  getCarriedRootEditor,
  getSpeculativeLane,
  getSpeculativeLanes,
  getStateFieldEqualityFn,
  type NamedRootKey,
  readOptionalRuntimeRootEditorLookup,
  type RootKey,
  type SpeculativeLaneSnapshot,
  subscribeSpeculativeLanes,
} from '../../../facade';
import type { Editor } from '../../editor';
import {
  outsideEveryProvider,
  PlateModelContext,
  PlatePickedContext,
  PlateScopeContext,
  underController,
  usePickedRoot,
  usePlateScope,
  usePlateTarget,
  useTargetViewState,
} from '../../internal/plate-context';
import {
  type AnchorGeometry,
  type EditorSelectorDependency,
  type LineBoxAnchors,
  type LineBoxAnchorTarget,
  type NodeAnchorTarget,
  type RangeAnchorGeometry,
  type RangeAnchorTarget,
  type RangeGeometry,
  type RangeGeometrySource,
  ReactUpdatePolicy,
  type StateFieldSetter,
  type UseAnchorGeometryOptions,
  type UseRangeGeometryOptions,
  type UseRootEditorOptions,
  type UseStateFieldValueOptions,
  usePliteAnchorGeometry,
  usePliteAnchorGeometryFrame,
  usePliteLineBoxAnchors,
  usePliteLineBoxAnchorsFrame,
  usePliteRangeAnchorGeometry,
  usePliteRangeAnchorGeometryFrame,
  usePliteRangeGeometry,
  usePliteRegisterAnchor,
} from '../../plite-react';
import { useEditorSelector } from './useEditorSelector';

const PROVIDER_ROOT_EDITORS = new WeakMap<
  Editor,
  { entries: Map<string, WeakRef<Editor>>; nextPruneSize: number }
>();

const getProviderRootEditor = (
  editor: Editor,
  root?: NamedRootKey,
  readOnly?: boolean
): Editor => {
  let cache = PROVIDER_ROOT_EDITORS.get(editor);

  if (!cache) {
    cache = { entries: new Map(), nextPruneSize: 16 };
    PROVIDER_ROOT_EDITORS.set(editor, cache);
  }

  if (cache.entries.size >= cache.nextPruneSize) {
    for (const [entryKey, ref] of cache.entries) {
      if (!ref.deref()) cache.entries.delete(entryKey);
    }
    cache.nextPruneSize = Math.max(16, cache.entries.size * 2);
  }

  const key = `${readOnly === true}\u0000${root ?? 'main'}`;
  const existing = cache.entries.get(key)?.deref();

  if (existing) return existing;

  const view = createEditorView(editor, {
    readOnly,
    root,
  }) as unknown as Editor;

  cache.entries.set(key, new WeakRef(view));

  return view;
};

/** Get the editor selected by the nearest EditorRoot, EditorController, or EditorProvider. */
export function useEditor(): Editor {
  if (arguments.length > 0) {
    throw new Error(
      'useEditor() takes no arguments. Call useCreateEditor(options, deps) to create an editor.'
    );
  }
  const editor = useOptionalEditor();
  if (!editor) throw new Error('useEditor() requires an active Plate editor.');
  return editor;
}

/** Get the complete document editor owned by the nearest EditorRoot. */
export function useModelEditor(): Editor {
  const editor = (usePickedRoot()?.model ?? React.use(PlateModelContext))
    ?.editor;
  if (!editor) {
    throw new Error('useModelEditor() requires an active EditorRoot.');
  }
  return editor;
}

/** Get the provider's selected editor, or null when no editor is available. */
export function useOptionalEditor(): Editor | null {
  if (arguments.length > 0) {
    throw new Error(
      'useOptionalEditor() takes no arguments. Call useCreateEditor(options, deps) to create an editor.'
    );
  }
  return usePlateTarget()?.editor ?? null;
}

/** Return a command-capable Plate editor for one root under the active EditorRoot, EditorController, or EditorProvider. */
export function useRootEditor<const TRoot extends RootKey = RootKey>(
  root?: NamedRootKey<TRoot>,
  options?: UseRootEditorOptions
): Editor {
  if (root === 'main') {
    throw new Error('Omit root to create an editor for the primary document.');
  }

  const rawScope = React.use(PlateScopeContext);

  if (rawScope === underController) {
    const picked = React.use(PlatePickedContext);
    if (!picked) {
      throw new Error('useRootEditor() requires an active Plate editor.');
    }

    return (
      getCarriedRootEditor(picked.rootView, root, options?.readOnly) ??
      getProviderRootEditor(picked.rootView, root, options?.readOnly)
    );
  }

  if (rawScope.fromProvider) {
    const target = rawScope.getSnapshot();
    if (!target) {
      throw new Error('useRootEditor() requires an active Plate editor.');
    }

    return (
      getCarriedRootEditor(target.editor, root, options?.readOnly) ??
      getProviderRootEditor(target.editor, root, options?.readOnly)
    );
  }

  const runtimeRootEditor = readOptionalRuntimeRootEditorLookup();

  if (runtimeRootEditor) {
    return runtimeRootEditor(root, options?.readOnly) as unknown as Editor;
  }

  throw new Error('useRootEditor() requires an active Plate editor.');
}

/** Whether the selected command view is currently focused. */
export const useEditorFocused = (): boolean =>
  useTargetViewState(usePlateTarget(), 'focused', false);

/** Whether the selected command view is composing text. */
export const useEditorComposing = (): boolean =>
  useTargetViewState(usePlateTarget(), 'composing', false);

/** Whether the selected command view rejects editing, including after unmount. */
export const useEditorReadOnly = (): boolean =>
  useTargetViewState(
    usePlateTarget(),
    'readOnly',
    usePlateScope() !== outsideEveryProvider
  );

/** Get the selected Plate container ref; its value is null before mount. */
export function useEditorContainerRef(): React.RefObject<HTMLDivElement | null> {
  const target = usePlateTarget();
  const emptyRef = React.useRef<HTMLDivElement>(null);
  return target?.containerRef ?? emptyRef;
}

/** Get the selected view's `EditorContent` ref; its value is null before mount. */
export function useEditableRef(): React.RefObject<HTMLElement | null> {
  const target = usePlateTarget();
  const emptyRef = React.useRef<HTMLElement>(null);
  return target?.editableRef ?? emptyRef;
}

/** Subscribe to one demand-driven `defineIndex` value on the selected Plate editor. */
export function useEditorIndex<TValue>(index: EditorIndex<TValue>): TValue;
export function useEditorIndex<TKey extends string | number, TValue>(
  index: EditorKeyedIndex<TKey, TValue>,
  key: NoInfer<TKey>
): TValue;
export function useEditorIndex<TKey extends string | number>(
  index: EditorBucketIndex<TKey>,
  key: NoInfer<TKey>
): readonly string[];
export function useEditorIndex(
  index:
    | EditorBucketIndex<string | number>
    | EditorIndex
    | EditorKeyedIndex<string | number>,
  key?: string | number
): unknown {
  const dependsOn = (
    index.kind === 'singleton' ? index : { index, key }
  ) as EditorSelectorDependency;

  return useEditorSelector(
    (editor) => {
      if (index.kind === 'singleton') {
        return editor.read.index(index);
      }
      if (key === undefined) {
        throw new TypeError(
          `Reading ${index.kind} index "${index.name}" requires a key.`
        );
      }

      return index.kind === 'keyed'
        ? editor.read.index(index, key)
        : editor.read.index(index, key);
    },
    {
      dependsOn,
      equalityFn: Object.is,
    }
  );
}

/** Subscribe to one `defineStateField` value on the selected Plate editor. */
export function useStateFieldValue<TValue>(
  field: EditorStateField<TValue>,
  options: UseStateFieldValueOptions<TValue> = {}
): TValue {
  return useEditorSelector<TValue>((editor) => editor.read.getField(field), {
    ...options,
    dependsOn: field,
    equalityFn: options.equalityFn ?? getStateFieldEqualityFn(field),
  });
}

/** Create a setter for one `defineStateField` value on the selected Plate editor. */
export function useSetStateField<TValue>(
  field: EditorStateField<TValue>
): StateFieldSetter<TValue> {
  const editor = useEditor();

  return React.useCallback<StateFieldSetter<TValue>>(
    (value, policy) => {
      editor.update(
        policy
          ? {
              ...policy,
              tags: [
                ...(policy.tags === undefined
                  ? []
                  : typeof policy.tags === 'string'
                    ? [policy.tags]
                    : policy.tags),
                ...ReactUpdatePolicy.preserveSelection.tags,
              ],
            }
          : ReactUpdatePolicy.preserveSelection,
        (tx) => {
          tx.setField(field, value);
        }
      );
    },
    [editor, field]
  );
}

const EMPTY_SPECULATIVE_LANES: readonly SpeculativeLaneSnapshot[] =
  Object.freeze([]);
const NOOP_SPECULATIVE_SUBSCRIBE = () => () => {};

/** Subscribe to all visible speculative lanes on the active or given Plate editor. */
export function useSpeculativeLanes(
  editor?: EditorRuntimeCarrier
): readonly SpeculativeLaneSnapshot[] {
  const contextEditor = useOptionalEditor();
  const target = editor ?? contextEditor;

  const subscribe = React.useCallback(
    (onStoreChange: () => void) =>
      target ? subscribeSpeculativeLanes(target, onStoreChange) : () => {},
    [target]
  );

  const getSnapshot = React.useCallback(
    () => (target ? getSpeculativeLanes(target) : EMPTY_SPECULATIVE_LANES),
    [target]
  );

  return React.useSyncExternalStore(
    target ? subscribe : NOOP_SPECULATIVE_SUBSCRIBE,
    getSnapshot,
    getSnapshot
  );
}

/** Subscribe to one speculative lane by id on the active or given Plate editor. */
export function useSpeculativeLane(
  id: string,
  editor?: EditorRuntimeCarrier
): SpeculativeLaneSnapshot | null {
  const lanes = useSpeculativeLanes(editor);
  const contextEditor = useOptionalEditor();
  const target = editor ?? contextEditor;

  return React.useMemo(() => {
    for (const lane of lanes) {
      if (lane.id === id) return lane;
    }

    return target ? getSpeculativeLane(target, id) : null;
  }, [id, lanes, target]);
}

/**
 * Subscribe a Plate React component to layout-stable and scale-normalized
 * bounding-box geometry for a node, path anchor, element, or named toolbar
 * target under the active (or given) Plate editor.
 */
export function useAnchorGeometry(
  target: NodeAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): AnchorGeometry | null {
  const plateTarget = usePlateTarget();
  const editor = options?.editor ?? plateTarget?.editor ?? undefined;
  const editableRef =
    options?.editableRef ??
    (options?.editor ? undefined : plateTarget?.editableRef);
  const containerRef = options?.containerRef;
  const epsilon = options?.epsilon;
  const resolvedOptions = React.useMemo<UseAnchorGeometryOptions>(
    () => ({
      containerRef,
      editableRef,
      editor,
      epsilon,
    }),
    [containerRef, editableRef, editor, epsilon]
  );

  return usePliteAnchorGeometry(target, resolvedOptions);
}

/**
 * Subscribe imperatively to layout-stable anchor geometry under the active (or
 * given) Plate editor without triggering React re-renders.
 */
export function useAnchorGeometryFrame(
  target: NodeAnchorTarget | null,
  onGeometry: (geometry: AnchorGeometry | null) => void,
  options?: UseAnchorGeometryOptions
): () => AnchorGeometry | null {
  const plateTarget = usePlateTarget();
  const editor = options?.editor ?? plateTarget?.editor ?? undefined;
  const editableRef =
    options?.editableRef ??
    (options?.editor ? undefined : plateTarget?.editableRef);
  const containerRef = options?.containerRef;
  const epsilon = options?.epsilon;
  const resolvedOptions = React.useMemo<UseAnchorGeometryOptions>(
    () => ({
      containerRef,
      editableRef,
      editor,
      epsilon,
    }),
    [containerRef, editableRef, editor, epsilon]
  );

  return usePliteAnchorGeometryFrame(target, onGeometry, resolvedOptions);
}

/**
 * Return a ref callback that registers a toolbar button or chrome element under
 * a named anchor id scoped to the active (or given) Plate editor.
 */
export function useRegisterAnchor(
  id: string,
  editor?: EditorRuntimeCarrier
): (element: HTMLElement | null) => void {
  const contextEditor = useOptionalEditor();

  return usePliteRegisterAnchor(id, editor ?? contextEditor ?? undefined);
}

/**
 * Subscribe a Plate React component to shared viewport and clipped
 * `RangeGeometry` for one reactive range source inside one mounted Editable.
 */
export function useRangeGeometry(
  source: RangeGeometrySource | null,
  options: UseRangeGeometryOptions
): RangeGeometry | null {
  const plateTarget = usePlateTarget();
  const editor =
    options.editor === null
      ? null
      : (options.editor ?? plateTarget?.editor ?? null);

  return usePliteRangeGeometry(source, {
    editableRef: options.editableRef,
    editor,
  });
}

/**
 * Subscribe a Plate React component to batched single-frame (`requestMeasure`)
 * scale-normalized geometry for a `Range`, live `Anchor<Range>`, or
 * serializable `TextQuoteAnchor` under the active (or given) Plate editor.
 */
export function useRangeAnchorGeometry(
  target: RangeAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): RangeAnchorGeometry | null {
  const plateTarget = usePlateTarget();
  const editor = options?.editor ?? plateTarget?.editor ?? undefined;
  const editableRef =
    options?.editableRef ??
    (options?.editor ? undefined : plateTarget?.editableRef);
  const containerRef = options?.containerRef;
  const epsilon = options?.epsilon;
  const resolvedOptions = React.useMemo<UseAnchorGeometryOptions>(
    () => ({
      containerRef,
      editableRef,
      editor,
      epsilon,
    }),
    [containerRef, editableRef, editor, epsilon]
  );

  return usePliteRangeAnchorGeometry(target, resolvedOptions);
}

/**
 * Subscribe imperatively to batched single-frame `RangeAnchorGeometry` under
 * the active (or given) Plate editor without triggering React re-renders.
 */
export function useRangeAnchorGeometryFrame(
  target: RangeAnchorTarget | null,
  onGeometry: (geometry: RangeAnchorGeometry | null) => void,
  options?: UseAnchorGeometryOptions
): () => RangeAnchorGeometry | null {
  const plateTarget = usePlateTarget();
  const editor = options?.editor ?? plateTarget?.editor ?? undefined;
  const editableRef =
    options?.editableRef ??
    (options?.editor ? undefined : plateTarget?.editableRef);
  const containerRef = options?.containerRef;
  const epsilon = options?.epsilon;
  const resolvedOptions = React.useMemo<UseAnchorGeometryOptions>(
    () => ({
      containerRef,
      editableRef,
      editor,
      epsilon,
    }),
    [containerRef, editableRef, editor, epsilon]
  );

  return usePliteRangeAnchorGeometryFrame(target, onGeometry, resolvedOptions);
}

/**
 * Subscribe a Plate React component to batched single-frame (`requestMeasure`)
 * visual line-box geometry for an AST block target under the active (or given)
 * Plate editor.
 */
export function useLineBoxAnchors(
  target: LineBoxAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): LineBoxAnchors | null {
  const plateTarget = usePlateTarget();
  const editor = options?.editor ?? plateTarget?.editor ?? undefined;
  const editableRef =
    options?.editableRef ??
    (options?.editor ? undefined : plateTarget?.editableRef);
  const containerRef = options?.containerRef;
  const epsilon = options?.epsilon;
  const resolvedOptions = React.useMemo<UseAnchorGeometryOptions>(
    () => ({
      containerRef,
      editableRef,
      editor,
      epsilon,
    }),
    [containerRef, editableRef, editor, epsilon]
  );

  return usePliteLineBoxAnchors(target, resolvedOptions);
}

/**
 * Subscribe imperatively to batched single-frame `LineBoxAnchors` under the
 * active (or given) Plate editor without triggering React re-renders.
 */
export function useLineBoxAnchorsFrame(
  target: LineBoxAnchorTarget | null,
  onLines: (snapshot: LineBoxAnchors | null) => void,
  options?: UseAnchorGeometryOptions
): () => LineBoxAnchors | null {
  const plateTarget = usePlateTarget();
  const editor = options?.editor ?? plateTarget?.editor ?? undefined;
  const editableRef =
    options?.editableRef ??
    (options?.editor ? undefined : plateTarget?.editableRef);
  const containerRef = options?.containerRef;
  const epsilon = options?.epsilon;
  const resolvedOptions = React.useMemo<UseAnchorGeometryOptions>(
    () => ({
      containerRef,
      editableRef,
      editor,
      epsilon,
    }),
    [containerRef, editableRef, editor, epsilon]
  );

  return usePliteLineBoxAnchorsFrame(target, onLines, resolvedOptions);
}
