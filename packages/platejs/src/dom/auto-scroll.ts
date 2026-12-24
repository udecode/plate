import {
  type Editor,
  mapSelection,
  type Path,
  pathEquals,
  type PluginContext,
  type Point,
  type Selection,
  type Step,
  type Transaction,
  scrollEditorIntoView,
} from '../core';
import { definePlugin } from '../core/define-plugin';
import type { MountScrollIntoViewOptions } from './mount-scroll';

interface AutoScrollOptions {
  readonly changes?: { readonly structure?: boolean; readonly text?: boolean };
  readonly mode?: 'first' | 'latest';
  readonly scrollOptions?: MountScrollIntoViewOptions;
}

const initialState = {
  active: false,
  scrollChanges: { structure: true, text: true },
  scrollMode: 'latest' as 'first' | 'latest',
  scrollOptions: { scrollMode: 'if-needed' } as MountScrollIntoViewOptions,
};

const scrollTarget = (
  step: Step,
  before: Selection | null,
  changes: typeof initialState.scrollChanges
): Path | Point | undefined => {
  if (step.kind === 'spliceChildren' && changes.structure) {
    const path = [...step.path, step.index];
    return step.root ? { path, offset: 0, root: step.root } : path;
  }
  if (step.kind !== 'spliceText' || !changes.text) return undefined;
  if (
    before?.kind === 'text' &&
    before.root === step.root &&
    pathEquals(before.focus.path, step.path) &&
    before.focus.offset === step.offset
  ) {
    return { ...before.focus, offset: step.offset + step.insert.length };
  }
  return step.root
    ? { path: step.path, offset: step.offset, root: step.root }
    : step.path;
};

function scrollChanges(
  editor: Editor,
  steps: readonly Step[],
  initialSelection: Selection | null,
  options: typeof initialState
) {
  const entry = editor.kit?.pluginsByKey?.get('autoScroll');
  const overrideScroll =
    entry && entry.handle !== DOMPlugin
      ? (
          editor._resolvePlugin('autoScroll', entry.handle).api as
            | {
                readonly scrollIntoView?: (
                  target: Path | Point,
                  opts?: MountScrollIntoViewOptions
                ) => void;
              }
            | undefined
        )?.scrollIntoView
      : undefined;
  let selection = initialSelection;
  let first: Path | Point | undefined;
  for (const step of steps) {
    const target = scrollTarget(step, selection, options.scrollChanges);
    if (target) {
      first ??= target;
      const resolvedTarget = options.scrollMode === 'first' ? first : target;
      if (overrideScroll) {
        overrideScroll(resolvedTarget, options.scrollOptions);
      } else {
        scrollEditorIntoView(editor, resolvedTarget, options.scrollOptions);
      }
    }
    selection =
      step.kind === 'setSelection' ? step.next : mapSelection(selection, step);
  }
}

/** Returns whether `editor` is currently inside a `domAutoScroll` scope. */
export function domIsAutoScrolling(editor: Editor): boolean {
  const portal = editor.plugin(DOMPlugin);
  return portal.installed ? portal.store.get().active : false;
}

/** Runs `fn(tx)` while automatically scrolling edited DOM targets into view. */
export function domAutoScroll(
  editor: Editor,
  tx: Transaction,
  fn: (tx: Transaction) => void,
  options: AutoScrollOptions = {}
): void {
  const portal = editor.plugin(DOMPlugin);
  const store = portal.installed ? portal.store : undefined;
  const previous = store ? store.get() : initialState;
  const start = tx.steps.length;
  const selection = tx.selection();
  const nextState = {
    active: true,
    scrollChanges: { ...previous.scrollChanges, ...options.changes },
    scrollMode: options.mode ?? previous.scrollMode,
    scrollOptions:
      typeof options.scrollOptions === 'boolean'
        ? options.scrollOptions
        : { scrollMode: 'if-needed' as const, ...options.scrollOptions },
  };
  try {
    store?.set(nextState);
    fn(tx);
    scrollChanges(
      editor,
      tx.steps.slice(start),
      selection,
      store ? store.get() : nextState
    );
  } finally {
    store?.set(previous);
  }
}

/** Scopes automatic scrolling to the edits made inside a transaction callback. */
export const DOMPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'autoScroll',
    initialState,
    api: ({
      editor,
    }: PluginContext<Record<string, never>, typeof initialState>) => ({
      isAutoScrolling: () => domIsAutoScrolling(editor),
      scrollIntoView: (
        target: Path | Point,
        options?: MountScrollIntoViewOptions
      ) => scrollEditorIntoView(editor, target, options),
      autoScroll: (
        tx: Transaction,
        fn: (tx: Transaction) => void,
        options: AutoScrollOptions = {}
      ) => domAutoScroll(editor, tx, fn, options),
    }),
  });
