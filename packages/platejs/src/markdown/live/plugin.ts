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
import {
  deleteLiveMarker,
  indentLive,
  insertLiveBreak,
  moveLiveLine,
} from './commands';
import {
  observeLiveMarkdownDecorations,
  readBlockDecorations,
} from './decorations';
import {
  hasExplicitMode,
  isLiveMarkdownCodeContext,
  isLiveView,
  LIVE_KEY,
  liveMarkdownGetMode,
  type LiveMarkdownMode,
  type LiveMarkdownOptions,
  type LiveMarkdownReveal,
  liveMarkdownSetMode,
  type LiveMarkdownSyntaxOptions,
  type LiveMarkdownViewState,
  observeReadLock,
  syncReadLock,
  unlock,
} from './state';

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

const DEFAULTS: LiveMarkdownOptions = {
  commands: true,
  defaultMode: 'live',
  reveal: 'token',
  syntax: { highlight: true, math: true, wikilink: true },
};

const arrowKey = (keys: string, direction: -1 | 1, isExtending = false) => ({
  handler: ({ editor, event }: { editor: Editor; event?: unknown }) =>
    moveLiveLine(editor, direction, isExtending, event),
  keys,
});

const COMMANDS =
  /*#__PURE__*/
  [
    /*#__PURE__*/
    keymap(LIVE_KEY, {
      indent: {
        handler: ({ editor }) => indentLive(editor, false),
        keys: 'tab',
      },
      outdent: {
        handler: ({ editor }) => indentLive(editor, true),
        keys: 'shift+tab',
      },
      tableArrowDown:
        /*#__PURE__*/
        arrowKey('arrowdown', 1),
      tableArrowUp:
        /*#__PURE__*/
        arrowKey('arrowup', -1),
      tableShiftArrowDown:
        /*#__PURE__*/
        arrowKey('shift+arrowdown', 1, true),
      tableShiftArrowUp:
        /*#__PURE__*/
        arrowKey('shift+arrowup', -1, true),
    }),
    /*#__PURE__*/
    override(InsertBreak, ({ input, next, tx }) =>
      insertLiveBreak(tx, input, next)
    ),
    /*#__PURE__*/
    override(Delete, ({ input, next, tx }) =>
      deleteLiveMarker(tx, input, next)
    ),
  ];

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
        key: LIVE_KEY,
      }),
      provide(lifecycleFacet, {
        key: LIVE_KEY,
        mount: ({ editor }) => {
          const store = getPluginViewStore<LiveMarkdownViewState>(
            editor,
            LIVE_KEY
          );
          const mode = hasExplicitMode(editor)
            ? liveMarkdownGetMode(editor)
            : (options.defaultMode ?? store.get('mode'));

          if (store.get('mode') !== mode) store.set({ mode });
          // Only a view locks itself. The document stays open for the others.
          if (!isLiveView(editor)) return () => unlock(editor);
          syncReadLock(editor, mode);
          const stopStore = store.subscribe(() => {
            syncReadLock(editor, liveMarkdownGetMode(editor));
          });
          const stopLock = observeReadLock(editor);

          return () => {
            stopStore();
            stopLock();
            unlock(editor);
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
          }) => readBlockDecorations(editor, entry, isStatic),
          static: true,
        },
        pluginKey: LIVE_KEY,
      }),
      ...(options.commands === false ? [] : COMMANDS),
    ],
    key: LIVE_KEY,
    options: DEFAULTS,
  });
