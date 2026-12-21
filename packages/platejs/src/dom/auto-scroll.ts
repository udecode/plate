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
  let selection = initialSelection;
  let first: Path | Point | undefined;
  for (const step of steps) {
    const target = scrollTarget(step, selection, options.scrollChanges);
    if (target) {
      first ??= target;
      editor
        .plugin(DOMPlugin)
        .api.scrollIntoView(
          options.scrollMode === 'first' ? first : target,
          options.scrollOptions
        );
    }
    selection =
      step.kind === 'setSelection' ? step.next : mapSelection(selection, step);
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
      state,
    }: PluginContext<Record<string, never>, typeof initialState>) => ({
      isAutoScrolling: () => state.get().active,
      scrollIntoView: (
        target: Path | Point,
        options?: MountScrollIntoViewOptions
      ) => editor.api.dom.scrollIntoView(target, options),
      autoScroll: (
        tx: Transaction,
        fn: (tx: Transaction) => void,
        options: AutoScrollOptions = {}
      ) => {
        const previous = state.get();
        const start = tx.steps.length;
        const selection = tx.selection();
        try {
          state.set({
            active: true,
            scrollChanges: { ...previous.scrollChanges, ...options.changes },
            scrollMode: options.mode ?? previous.scrollMode,
            scrollOptions:
              typeof options.scrollOptions === 'boolean'
                ? options.scrollOptions
                : { scrollMode: 'if-needed', ...options.scrollOptions },
          });
          fn(tx);
          scrollChanges(editor, tx.steps.slice(start), selection, state.get());
        } finally {
          state.set(previous);
        }
      },
    }),
  });
