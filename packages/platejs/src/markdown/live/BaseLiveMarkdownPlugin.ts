import {
  decorationFacet,
  definePlugin,
  Delete,
  type Descendant,
  type Editor,
  getPluginViewStore,
  InsertBreak,
  keymap,
  lifecycleFacet,
  override,
  type Path,
  pluginStoreFacet,
  provide,
} from '../../core';
import { resolveEditorFromTarget } from '../../core/tx-internal';
import {
  handleLiveMarkdownBackspace,
  handleLiveMarkdownInsertBreak,
  handleLiveMarkdownTab,
} from './commands.internal';
import {
  observeLiveMarkdownDecorations,
  readBlockDecorations,
} from './decorations.internal';
import { isLiveMarkdownCodeContext } from './doc-cache.internal';
import { handleLiveMarkdownVerticalArrow } from './table-commands.internal';
import type {
  LiveMarkdownMode,
  LiveMarkdownOptions,
  LiveMarkdownReveal,
  LiveMarkdownSyntaxOptions,
  LiveMarkdownViewState,
} from './types.internal';
import {
  hasExplicitMode,
  liveMarkdownGetMode,
  liveMarkdownSetMode,
  observeLiveMarkdownReadLock,
  parentViewOf,
  releaseOwnedViewing,
  syncLiveMarkdownReadMode,
} from './view-state.internal';

export {
  isLiveMarkdownCodeContext,
  liveMarkdownGetMode,
  type LiveMarkdownMode,
  type LiveMarkdownOptions,
  type LiveMarkdownReveal,
  liveMarkdownSetMode,
  type LiveMarkdownSyntaxOptions,
  type LiveMarkdownViewState,
};

const defaultLiveMarkdownOptions: LiveMarkdownOptions = {
  commands: true,
  defaultMode: 'live',
  reveal: 'token',
  syntax: { highlight: true, math: true, wikilink: true },
};

const verticalArrowKey = (direction: -1 | 1, shift: boolean, keys: string) => ({
  handler: ({
    editor,
    event,
  }: {
    readonly editor: Editor;
    readonly event?: unknown;
  }) =>
    handleLiveMarkdownVerticalArrow(
      editor,
      direction,
      shift,
      liveMarkdownGetMode,
      event
    ),
  keys,
});

/**
 * Headless Bear 2 / Obsidian-style live Markdown preview plugin.
 *
 * Decorates plain-text Markdown paragraphs with inline replace and mark
 * decorations that hide syntax delimiters when the caret leaves a token and
 * reveal them on caret entry without mutating the document.
 */
export const LiveMarkdownPlugin =
  /*#__PURE__*/
  definePlugin({
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: (): LiveMarkdownViewState => ({ mode: 'live' }),
        initialViewState: (
          opts?: LiveMarkdownOptions
        ): LiveMarkdownViewState => ({
          mode: opts?.defaultMode ?? options.defaultMode ?? 'live',
        }),
        key: 'live_markdown',
      }),
      provide(lifecycleFacet, {
        key: 'live_markdown',
        mount: ({ editor }) => {
          const vs = getPluginViewStore<LiveMarkdownViewState>(
            editor,
            'live_markdown'
          );
          const initialMode = hasExplicitMode(editor)
            ? liveMarkdownGetMode(editor)
            : (options.defaultMode ?? vs.get('mode') ?? 'live');
          if (vs.get('mode') !== initialMode) vs.set({ mode: initialMode });
          const hasParent = Boolean(parentViewOf(editor));
          if (hasParent) syncLiveMarkdownReadMode(editor, initialMode);
          const stopView = vs.subscribe(() => {
            if (parentViewOf(editor)) {
              syncLiveMarkdownReadMode(editor, liveMarkdownGetMode(editor));
            }
          });
          const stopReadLock = hasParent
            ? observeLiveMarkdownReadLock(editor)
            : undefined;
          return () => {
            stopView();
            stopReadLock?.();
            releaseOwnedViewing(editor);
          };
        },
      }),
      provide(decorationFacet, {
        decorate: {
          observe: observeLiveMarkdownDecorations,
          read: ({
            editor,
            entry,
            static: isStatic,
          }: {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
            readonly static?: boolean;
          }) => readBlockDecorations(editor, entry, Boolean(isStatic)),
          static: true,
        },
        pluginKey: 'live_markdown',
      }),
      ...(options.commands === false
        ? []
        : [
            keymap('live_markdown', {
              indent: {
                handler: ({ editor }) =>
                  handleLiveMarkdownTab(editor, false, liveMarkdownGetMode),
                keys: 'tab',
              },
              outdent: {
                handler: ({ editor }) =>
                  handleLiveMarkdownTab(editor, true, liveMarkdownGetMode),
                keys: 'shift+tab',
              },
              tableArrowDown: verticalArrowKey(1, false, 'arrowdown'),
              tableArrowUp: verticalArrowKey(-1, false, 'arrowup'),
              tableShiftArrowDown: verticalArrowKey(1, true, 'shift+arrowdown'),
              tableShiftArrowUp: verticalArrowKey(-1, true, 'shift+arrowup'),
            }),
            override(InsertBreak, ({ next, tx }) =>
              handleLiveMarkdownInsertBreak(
                resolveEditorFromTarget(tx),
                tx,
                liveMarkdownGetMode
              )
                ? true
                : next()
            ),
            override(Delete, ({ input, next, tx }) =>
              handleLiveMarkdownBackspace(
                resolveEditorFromTarget(tx),
                tx,
                input,
                liveMarkdownGetMode
              )
                ? true
                : next()
            ),
          ]),
    ],
    key: 'live_markdown',
    options: defaultLiveMarkdownOptions,
  });
