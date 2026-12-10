import type {
  DOMApi as RuntimeDomApi,
  DOMClipboardApi,
  ScrollIntoViewOptions,
} from '../../../dom/plite-dom.internal';
import {
  createEditorView,
  type EditorUpdateTransaction,
  type Editor as RuntimeEditor,
  getEditorRuntimeOwner,
  type Path,
  PathApi,
  type Point,
  SelectionApi,
  setDOMClipboardFormatKey,
  type TxDeclaredMethod,
  txLocate,
} from '../../../facade';
import { markLazyApiSafePlugin } from '../../../internal/utils/mergePlugins';
import { omitUndefined } from '../../../internal/utils/valueEqual';
import { definePlugin } from '../../plugin';
import { getPlateClipboardFormatKey } from './clipboardFormatKey.internal';
import { plateDOMPlugin } from './plateDOMPlugin.internal';

const AUTO_SCROLL = new WeakMap<object, boolean>();

const AUTO_SCROLL_FIRST_TARGET = new WeakMap<object, ScrollIntoViewTarget>();

const getAutoScrollOwner = (editor: RuntimeEditor) => {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return editor;
  }
};

export type AutoScrollChangeKind = 'properties' | 'structure' | 'text';

export type AutoScrollChangesMap = Partial<
  Record<AutoScrollChangeKind, boolean>
>;

export type ScrollIntoViewTarget = Path | Point;

export type AutoScrollOptions = {
  mode?: ScrollMode;
  changes?: AutoScrollChangesMap;
  scrollOptions?: ScrollIntoViewOptions;
};

export type AutoScrollApi = {
  isAutoScrolling: () => boolean;
};

export type DomPluginState = {
  /** Choose the first or last matching change as the scroll target. */
  scrollMode: ScrollMode;
  /** Change map; true enables scrolling for that canonical change kind. */
  scrollChanges: AutoScrollChangesMap;
  /** Options passed to scrollIntoView. */
  scrollOptions: ScrollIntoViewOptions;
};

export type AutoScrollUpdate<TTx extends object = {}> = (
  tx: EditorUpdateTransaction & TTx
) => void;

export type DomPluginUpdate = {
  autoScroll: TxDeclaredMethod<
    (fn: AutoScrollUpdate, options?: AutoScrollOptions) => void
  >;
};

export type DomApi = AutoScrollApi &
  RuntimeDomApi & {
    clipboard: DOMClipboardApi;
  };

/** Mode for picking a target when multiple enabled changes are present. */
export type ScrollMode = 'first' | 'last';

const initialState: DomPluginState = {
  scrollMode: 'last',
  scrollChanges: {
    structure: true,
    text: true,
  },
  scrollOptions: {
    scrollMode: 'if-needed',
  },
};

/**
 * Plate DOM installs the editor DOM bridge for base editors, then adds
 * Plate-owned auto-scroll state and transaction ergonomics.
 */
export const DOMPlugin = markLazyApiSafePlugin(
  definePlugin('dom', {
    api: ({ editor }): AutoScrollApi => ({
      isAutoScrolling: () =>
        AUTO_SCROLL.get(getAutoScrollOwner(editor)) ?? false,
    }),
    initialState,
    on: {
      transactionChange({
        changed,
        editor,
        selectionAfter,
        selectionAfterRoot,
        store,
      }) {
        const owner = getAutoScrollOwner(editor);

        if (AUTO_SCROLL.get(owner) !== true) return;

        const { scrollMode, scrollChanges = {}, scrollOptions } = store.get();
        const propertiesChanged = changed.has('properties', selectionAfterRoot);
        const structureChanged = changed.has('structure', selectionAfterRoot);
        const textChanged = changed.has('text', selectionAfterRoot);

        if (
          !(
            (structureChanged && scrollChanges.structure) ||
            (textChanged && scrollChanges.text) ||
            (propertiesChanged && scrollChanges.properties)
          )
        ) {
          return;
        }

        const shouldScrollNode =
          (structureChanged && scrollChanges.structure) ||
          (propertiesChanged && scrollChanges.properties);
        const changedPaths = changed.paths(selectionAfterRoot);
        const shallowPaths = shouldScrollNode
          ? changedPaths.filter(
              (path, index, paths) =>
                !paths.some(
                  (candidate, candidateIndex) =>
                    candidateIndex !== index &&
                    candidate.length < path.length &&
                    candidate.every(
                      (part, partIndex) => part === path[partIndex]
                    )
                )
            )
          : [];
        const changedPath =
          scrollMode === 'first' ? shallowPaths[0] : shallowPaths.at(-1);
        const selectionTarget = SelectionApi.isText(selectionAfter)
          ? selectionAfter.focus
          : undefined;
        const selectionTouchesChange =
          selectionTarget &&
          changedPaths.some((path) =>
            PathApi.equals(path, selectionTarget.path)
          );
        const deepestPaths = textChanged
          ? changedPaths.filter(
              (path, index, paths) =>
                !paths.some(
                  (candidate, candidateIndex) =>
                    candidateIndex !== index &&
                    candidate.length > path.length &&
                    path.every(
                      (part, partIndex) => part === candidate[partIndex]
                    )
                )
            )
          : [];
        const changedTextPath =
          scrollMode === 'first' ? deepestPaths[0] : deepestPaths.at(-1);
        const rootPathTarget = (
          path: readonly number[],
          isTextLeaf: boolean
        ): ScrollIntoViewTarget => {
          if (!selectionAfterRoot || selectionAfterRoot === 'main') {
            return [...path];
          }
          if (isTextLeaf) {
            return { offset: 0, path: [...path], root: selectionAfterRoot };
          }

          const rootPoint = createEditorView(editor, {
            root: selectionAfterRoot,
          }).read.points.start([...path]);

          return rootPoint
            ? { ...rootPoint, root: selectionAfterRoot }
            : [...path];
        };
        const changeTarget: ScrollIntoViewTarget | undefined = changedPath
          ? rootPathTarget(changedPath, false)
          : selectionTouchesChange
            ? selectionTarget
            : changedTextPath
              ? rootPathTarget(changedTextPath, true)
              : selectionTarget;

        if (!changeTarget) return;

        const target =
          scrollMode === 'first'
            ? (AUTO_SCROLL_FIRST_TARGET.get(owner) ?? changeTarget)
            : changeTarget;

        if (scrollMode === 'first' && !AUTO_SCROLL_FIRST_TARGET.has(owner)) {
          AUTO_SCROLL_FIRST_TARGET.set(owner, target);
        }

        editor.api.dom.scrollIntoView(target, scrollOptions);
      },
    },
    update: ({ editor, store, tx }): DomPluginUpdate => ({
      autoScroll: txLocate(false, (fn, options) => {
        const owner = getAutoScrollOwner(editor);
        const previousState = store.get();
        const prevAutoScroll = AUTO_SCROLL.get(owner) ?? false;
        const prevFirstTarget = AUTO_SCROLL_FIRST_TARGET.get(owner);

        if (options) {
          const scrollOptions =
            typeof options.scrollOptions === 'object' && options.scrollOptions
              ? {
                  ...(typeof previousState.scrollOptions === 'object'
                    ? previousState.scrollOptions
                    : {}),
                  ...omitUndefined(options.scrollOptions),
                }
              : (options.scrollOptions ?? previousState.scrollOptions);

          store.set({
            ...previousState,
            scrollChanges: {
              ...previousState.scrollChanges,
              ...omitUndefined(options.changes ?? {}),
            },
            scrollOptions,
            ...(options.mode === undefined ? {} : { scrollMode: options.mode }),
          });
        }

        AUTO_SCROLL.set(owner, true);

        try {
          fn(tx);
        } finally {
          AUTO_SCROLL.set(owner, prevAutoScroll);
          if (prevFirstTarget) {
            AUTO_SCROLL_FIRST_TARGET.set(owner, prevFirstTarget);
          } else {
            AUTO_SCROLL_FIRST_TARGET.delete(owner);
          }
          store.set(previousState);
        }
      }),
    }),
  })
    .extend(plateDOMPlugin)
    .extend({
      activate({ editor }) {
        const clipboardFormatKey = getPlateClipboardFormatKey(editor);

        if (clipboardFormatKey) {
          setDOMClipboardFormatKey(editor, clipboardFormatKey);
        }
      },
    })
);
