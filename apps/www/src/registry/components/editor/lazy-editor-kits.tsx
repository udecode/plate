'use client';

import {
  defineInputRule,
  matchDelimitedInline,
  textDelete,
  textInsert,
  editOnlyFacet,
  inputRuleFacet,
  provide,
  slotFacet,
  getPluginStore,
  hasPlugin,
  decorationFacet,
} from 'platejs';
import { useAuthoredGroups } from 'platejs/authored/react';
import { CalloutPlugin } from 'platejs/callout';
import {
  CommentsPlugin,
  useActiveCommentIds,
  useOpenCommentThreadIds,
  usePendingComment,
} from 'platejs/comments/react';
import { DatePlugin } from 'platejs/date';
import { DetailsPlugin, DetailsSummaryPlugin } from 'platejs/details';
import { MarkdownPlugin } from 'platejs/markdown';
import { MathRules, EquationPlugin, InlineEquationPlugin } from 'platejs/math';
import {
  ImageRules,
  MediaEmbedRules,
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
} from 'platejs/media';
import {
  definePlugin,
  type EditableSiblingProps,
  EditorElement,
  type EditorElementProps,
  type RenderNodeWrapperDescriptor,
  type RenderNodeWrapperProps,
  useEditor,
  usePath,
  type WrapRootProps,
  nodeView,
} from 'platejs/react';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import {
  type ComponentProps,
  type ComponentType,
  createContext,
  type PropsWithChildren,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
} from 'react';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/bidi';
import remarkCjkFriendly from 'remark-cjk-friendly/bidi';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

import type { AiBlockRefreshProvider as RegistryAiBlockRefreshProvider } from '@/registry/components/editor/ai-block';
import { BaseAiBlockPlugin } from '@/registry/components/editor/ai-block-plugin';
import {
  DISCUSSION_BLOCK_CLASS,
  DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS,
} from '@/registry/components/editor/discussion-shared';
import { PendingCommentFocusGuardProvider } from '@/registry/components/editor/discussion-store';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxItem,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from '@/registry/components/editor/inline-combobox';
import {
  barFallback,
  boxFallback,
  COMMENT_DECORATION_ATTRIBUTES,
  createFloatingToolbarGuard,
  createRetryableLoader,
  createTableActiveOverlayGuard,
  type LazyComponentLoader,
  lazyElement as createLazyElement,
  useLatch,
} from '@/registry/components/editor/lazy-kit-helpers';
import { MediaPreviewPlugin } from '@/registry/components/editor/media-preview-dialog';
import { MediaUrlPlugin } from '@/registry/components/editor/media-url-dialog';

const BASE_REMARK_PLUGINS = [
  remarkMath,
  remarkGfm,
  remarkCjkFriendly,
  remarkCjkFriendlyGfmStrikethrough,
] as const;

const EMOJI_QUERY_PATTERN = /^[\p{L}\p{N}_+\-:]$/u;
const EMOJI_SHORTCODE_PATTERN = /^[\p{L}\p{N}_+-]+$/u;

const CALLOUT_FALLBACK_VARIANT_CLASS: Record<string, string> = {
  caution:
    'border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950/50',
  error:
    'border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950/50',
  important:
    'border border-violet-200 bg-violet-50 dark:border-violet-800 dark:bg-violet-950/50',
  info: 'border border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950/50',
  note: 'border border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950/50',
  success:
    'border border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-950/50',
  tip: 'border border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-950/50',
  warning:
    'border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/50',
};

const CALLOUT_FALLBACK_EMOJI_FONT =
  '"Apple Color Emoji", "Segoe UI Emoji", NotoColorEmoji, "Noto Color Emoji", "Segoe UI Symbol", "Android Emoji", EmojiSymbols';

function CalloutFallback(props: EditorElementProps<typeof CalloutPlugin>) {
  const { element } = props;
  const variantClass =
    typeof element.variant === 'string'
      ? CALLOUT_FALLBACK_VARIANT_CLASS[element.variant]
      : undefined;

  return (
    <EditorElement
      {...props}
      className={`my-2 rounded-md p-4 ps-3 ${variantClass ?? 'bg-muted'}`}
      style={{ backgroundColor: element.backgroundColor }}
    >
      <div className="flex w-full items-start gap-[0.625em]">
        <div
          className="mt-1 flex h-[1lh] w-[1.5em] shrink-0 items-center justify-center select-none"
          contentEditable={false}
        >
          <span
            className="inline-flex items-center justify-center text-[1.125em] leading-none"
            style={{ fontFamily: CALLOUT_FALLBACK_EMOJI_FONT }}
          >
            {element.icon || (variantClass ? null : '💡')}
          </span>
        </div>
        <div className="not-prose min-w-0 flex-1 pe-6">
          <div className="[&_h1:first-child]:mt-0! [&_h2:first-child]:mt-0! [&_h3:first-child]:mt-0! [&_h4:first-child]:mt-0! [&_h5:first-child]:mt-0! [&_h6:first-child]:mt-0! [&>*:first-child]:mt-0! [&>[data-widget-content]>*:first-child]:mt-0!">
            {props.children}
          </div>
        </div>
      </div>
    </EditorElement>
  );
}

type EmojiDataModule = typeof import('@/registry/lib/emoji-data');
type AiBlockRefreshConfig = Omit<
  ComponentProps<typeof RegistryAiBlockRefreshProvider>,
  'children'
>;

export function createLazyStandardKits<
  const TRemarkPluginName extends string = 'remarkEmojiLoader',
>(
  lazyLoader: LazyComponentLoader,
  options?: { remarkEmojiPluginName?: TRemarkPluginName }
) {
  const lazyEl = <P extends EditorElementProps<any>>(
    load: () => Promise<{ default: ComponentType<P> }>,
    fallback: (props: P) => ReactNode
  ) => createLazyElement(load, fallback, lazyLoader);

  const loadMathModule = createRetryableLoader(
    () => import('@/registry/components/editor/math')
  );
  const MathKit = [
    InlineEquationPlugin.configure({
      inputRules: [MathRules.markdown({ variant: '$' })],
    }),
    nodeView({
      component: lazyEl<EditorElementProps<typeof InlineEquationPlugin>>(
        () =>
          loadMathModule().then((m) => ({ default: m.InlineEquationElement })),
        (props) => (
          <EditorElement {...props} as="span" className="inline-block px-1">
            {props.children}
          </EditorElement>
        )
      ),
      hydrate: 'eager',
      type: InlineEquationPlugin.key,
    }),
    EquationPlugin.configure({
      inputRules: [MathRules.markdown({ on: 'break', variant: '$$' })],
    }),
    nodeView({
      component: lazyEl<EditorElementProps<typeof EquationPlugin>>(
        () => loadMathModule().then((m) => ({ default: m.EquationElement })),
        barFallback('my-1', 'h-10 rounded-sm bg-muted/40')
      ),
      hydrate: 'eager',
      type: EquationPlugin.key,
    }),
  ];

  const MediaKit = [
    ImagePlugin.configure({
      inputRules: [ImageRules.autoImage({ variant: 'paste' })],
    }),
    nodeView({
      component: lazyEl<EditorElementProps<typeof ImagePlugin>>(
        () =>
          import('@/registry/components/editor/media-image').then((m) => ({
            default: m.ImageElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40')
      ),
      hydrate: 'eager',
      type: ImagePlugin.key,
    }),
    MediaPreviewPlugin,
    MediaUrlPlugin,
    MediaEmbedPlugin.configure({
      inputRules: [MediaEmbedRules.autoEmbed({ variant: 'paste' })],
    }),
    nodeView({
      component: lazyEl<EditorElementProps<typeof MediaEmbedPlugin>>(
        () =>
          import('@/registry/components/editor/media-embed').then((m) => ({
            default: m.MediaEmbedElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40')
      ),
      hydrate: 'eager',
      type: MediaEmbedPlugin.key,
    }),
    VideoPlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof VideoPlugin>>(
        () =>
          import('@/registry/components/editor/media-video').then((m) => ({
            default: m.VideoElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40')
      ),
      hydrate: 'eager',
      type: VideoPlugin.key,
    }),
    AudioPlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof AudioPlugin>>(
        () =>
          import('@/registry/components/editor/media-audio').then((m) => ({
            default: m.AudioElement,
          })),
        barFallback('py-2', 'h-12 rounded-sm bg-muted/40')
      ),
      hydrate: 'eager',
      type: AudioPlugin.key,
    }),
    FilePlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof FilePlugin>>(
        () =>
          import('@/registry/components/editor/media-file').then((m) => ({
            default: m.FileElement,
          })),
        barFallback('py-1', 'h-10 rounded-sm bg-muted/40')
      ),
      hydrate: 'eager',
      type: FilePlugin.key,
    }),
  ];

  const loadTableModule = createRetryableLoader(
    () => import('@/registry/components/editor/table')
  );
  const TableActiveOverlayGuard = createTableActiveOverlayGuard(
    () => loadTableModule().then((m) => ({ default: m.TableActiveOverlay })),
    lazyLoader
  );
  const TableKit = [
    TablePlugin.configure({ initialState: { defaultTableWidth: null } }),
    nodeView({
      component: lazyEl<EditorElementProps<typeof TablePlugin>>(
        () => loadTableModule().then((m) => ({ default: m.TableElement })),
        (props) => (
          <EditorElement {...props} className="my-2 overflow-x-auto">
            <table className="w-full border-collapse">
              <tbody>{props.children}</tbody>
            </table>
          </EditorElement>
        )
      ),
      hydrate: 'eager',
      type: TablePlugin.key,
    }),
    provide(slotFacet, {
      component: TableActiveOverlayGuard,
      name: 'afterEditable',
      pluginKey: TablePlugin.key,
    }),
    TableRowPlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof TableRowPlugin>>(
        () => loadTableModule().then((m) => ({ default: m.TableRowElement })),
        (props) => (
          <EditorElement {...props} as="tr">
            {props.children}
          </EditorElement>
        )
      ),
      hydrate: 'eager',
      type: TableRowPlugin.key,
    }),
    TableCellPlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof TableCellPlugin>>(
        () => loadTableModule().then((m) => ({ default: m.TableCellElement })),
        (props) => (
          <EditorElement {...props} as="td" className="border p-2">
            {props.children}
          </EditorElement>
        )
      ),
      hydrate: 'eager',
      type: TableCellPlugin.key,
    }),
  ];

  const CalloutKit = [
    CalloutPlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof CalloutPlugin>>(
        () =>
          import('@/registry/components/editor/callout').then((m) => ({
            default: m.CalloutElement,
          })),
        CalloutFallback
      ),
      hydrate: 'eager',
      type: CalloutPlugin.key,
    }),
  ];

  const DateKit = [
    DatePlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof DatePlugin>>(
        () =>
          import('@/registry/components/editor/date').then((m) => ({
            default: m.DateElement,
          })),
        (props) => (
          <EditorElement
            {...props}
            as="span"
            className="inline-block rounded-sm bg-muted px-1 text-muted-foreground"
          >
            {props.element.value || 'Date'}
            {props.children}
          </EditorElement>
        )
      ),
      hydrate: 'eager',
      type: DatePlugin.key,
    }),
  ];

  const loadDetailsModule = createRetryableLoader(
    () => import('@/registry/components/editor/details')
  );
  const DetailsKit = [
    DetailsSummaryPlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof DetailsSummaryPlugin>>(
        () =>
          loadDetailsModule().then((m) => ({
            default: m.DetailsSummaryElement,
          })),
        boxFallback('font-medium')
      ),
      hydrate: 'eager',
      type: DetailsSummaryPlugin.key,
    }),
    DetailsPlugin,
    nodeView({
      component: lazyEl<EditorElementProps<typeof DetailsPlugin>>(
        () => loadDetailsModule().then((m) => ({ default: m.DetailsElement })),
        boxFallback('my-1 pl-6')
      ),
      hydrate: 'eager',
      type: DetailsPlugin.key,
    }),
  ] as const;

  const FloatingToolbarGuard = createFloatingToolbarGuard(
    () =>
      import('@/registry/components/editor/floating-toolbar-buttons').then(
        (m) => ({
          default: m.FloatingToolbarSlot as ComponentType,
        })
      ),
    lazyLoader
  );
  const FloatingToolbarKit = [
    definePlugin({
      key: 'floatingToolbar',
      build() {
        return [
          provide(slotFacet, {
            component: FloatingToolbarGuard,
            name: 'caret',
            pluginKey: 'floatingToolbar',
          }),
        ];
      },
    }),
  ] as const;

  const loadFloatingDiscussion = createRetryableLoader(
    () => import('@/registry/components/editor/floating-discussion')
  );
  const LazyFloatingDiscussionRuntime = lazyLoader(() =>
    loadFloatingDiscussion().then((m) => ({
      default: m.FloatingDiscussionRuntime,
    }))
  );
  const LazyDiscussionBlockTrigger = lazyLoader(() =>
    loadFloatingDiscussion().then((m) => ({
      default: m.DiscussionBlockTrigger,
    }))
  );
  const DiscussionActiveContext = createContext(false);

  function DiscussionRootGuard({ children }: WrapRootProps) {
    const openThreadIds = useOpenCommentThreadIds();
    const activeCommentIds = useActiveCommentIds();
    const pending = usePendingComment();
    const authoredGroups = useAuthoredGroups();
    const hasItems =
      openThreadIds.length > 0 ||
      activeCommentIds.length > 0 ||
      Boolean(pending) ||
      authoredGroups.length > 0;
    const activated = useLatch(hasItems);

    return (
      <DiscussionActiveContext.Provider value={activated}>
        {children}
      </DiscussionActiveContext.Provider>
    );
  }

  function DiscussionBlockTriggerSlot({
    editor,
  }: {
    editor: RenderNodeWrapperProps<typeof CommentsPlugin>['editor'];
  }) {
    const path = usePath();
    const blockKey = editor.key(path);

    if (!blockKey) return null;

    return (
      <Suspense fallback={null}>
        <LazyDiscussionBlockTrigger blockKey={blockKey} />
      </Suspense>
    );
  }

  function DiscussionBlock({
    children,
    editor,
  }: RenderNodeWrapperProps<typeof CommentsPlugin>) {
    const activated = useContext(DiscussionActiveContext);

    return (
      <div className={DISCUSSION_BLOCK_CLASS} data-slot="discussion-block">
        <div className="w-full min-w-0">{children}</div>
        <div
          className={DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS}
          contentEditable={false}
        >
          {activated && <DiscussionBlockTriggerSlot editor={editor} />}
        </div>
      </div>
    );
  }

  const DiscussionBlockSlot: RenderNodeWrapperDescriptor<
    typeof CommentsPlugin
  > = {
    component: DiscussionBlock,
    match: ({ renderPath }) => renderPath.length === 1,
  };

  function FloatingDiscussionGuard({ editableRef }: EditableSiblingProps) {
    const activated = useContext(DiscussionActiveContext);

    if (!activated) return null;

    return (
      <PendingCommentFocusGuardProvider editableRef={editableRef}>
        <Suspense fallback={null}>
          <LazyFloatingDiscussionRuntime editableRef={editableRef} />
        </Suspense>
      </PendingCommentFocusGuardProvider>
    );
  }

  const FloatingDiscussionKit = [
    CommentsPlugin,
    provide(decorationFacet, {
      decorate: { attributes: COMMENT_DECORATION_ATTRIBUTES },
      pluginKey: CommentsPlugin.key,
    }),
    provide(slotFacet, {
      component: FloatingDiscussionGuard,
      name: 'afterEditable',
      pluginKey: CommentsPlugin.key,
    }),
    provide(slotFacet, {
      component: DiscussionBlockSlot,
      name: 'wrapNode',
      pluginKey: CommentsPlugin.key,
    }),
    provide(slotFacet, {
      component: DiscussionRootGuard,
      name: 'wrapRoot',
      pluginKey: CommentsPlugin.key,
    }),
  ];

  function LazyRemarkEmojiLoader({ children }: WrapRootProps) {
    const editor = useEditor();

    useEffect(() => {
      let cancelled = false;
      const load = () => {
        import('remark-emoji')
          .then((mod) => {
            if (cancelled) return;
            if (!hasPlugin(editor, MarkdownPlugin)) return;
            if (
              getPluginStore(editor, MarkdownPlugin)
                .get()
                .remarkPlugins.includes(mod.default)
            ) {
              return;
            }
            getPluginStore(editor, MarkdownPlugin).set((prev) => ({
              ...prev,
              remarkPlugins: [...prev.remarkPlugins, mod.default],
            }));
          })
          .catch(() => {});
      };
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        const idleId = window.requestIdleCallback(load, { timeout: 2500 });

        return () => {
          cancelled = true;
          window.cancelIdleCallback(idleId);
        };
      }

      const timeoutId = setTimeout(load, 1500);

      return () => {
        cancelled = true;
        clearTimeout(timeoutId);
      };
    }, [editor]);

    return <>{children}</>;
  }

  const MarkdownKit = [
    MarkdownPlugin.configure({
      initialState: { remarkPlugins: [...BASE_REMARK_PLUGINS] },
    }),
    definePlugin({
      key: options?.remarkEmojiPluginName ?? 'remarkEmojiLoader',
      build() {
        return [
          provide(slotFacet, {
            component: LazyRemarkEmojiLoader,
            name: 'wrapRoot',
            pluginKey: options?.remarkEmojiPluginName ?? 'remarkEmojiLoader',
          }),
        ];
      },
    }),
  ];

  let loadedEmojiData: EmojiDataModule | null = null;
  const loadEmojiData = createRetryableLoader(() =>
    import('@/registry/lib/emoji-data').then((mod) => {
      loadedEmojiData = mod;
      return mod;
    })
  );

  const LazyEmojiComboboxResults = lazyLoader(() =>
    loadEmojiData().then((emojiData) => {
      const EmojiComboboxResults = () => {
        const match = useInlineComboboxMatch();
        const query = useInlineComboboxQuery();
        const { results, status } = emojiData.useEmojiSearch(
          match ? query : null
        );
        const busy = query.length > 0 && status === 'loading';

        return (
          <InlineComboboxContent aria-busy={busy || undefined}>
            <InlineComboboxEmpty
              role={status === 'loading' ? 'status' : undefined}
            >
              {status === 'loading'
                ? 'Loading emoji…'
                : status === 'failed'
                  ? 'Emoji unavailable'
                  : 'No results'}
            </InlineComboboxEmpty>

            <InlineComboboxGroup>
              {results.map((emoji) => (
                <InlineComboboxItem
                  className="gap-2"
                  key={emoji.emoji}
                  onClick={() => {
                    emojiData.recordFrequentEmoji({
                      emoji: emoji.emoji,
                      label: emoji.label,
                      shortcode: emoji.shortcodes[0],
                    });
                  }}
                  onSelect={(tx) => {
                    textInsert(tx, emoji.emoji);
                  }}
                >
                  <span className="shrink-0">{emoji.emoji}</span>
                  <span className="truncate">{emoji.label}</span>
                  {emoji.shortcodes[0] ? (
                    <span className="ms-auto shrink-0 font-mono text-xs text-muted-foreground">
                      :{emoji.shortcodes[0]}:
                    </span>
                  ) : null}
                </InlineComboboxItem>
              ))}
            </InlineComboboxGroup>
          </InlineComboboxContent>
        );
      };

      return { default: EmojiComboboxResults };
    })
  );

  const lazyEmojiShortcodeRule = defineInputRule({
    target: 'insertText',
    trigger: ':',
    resolve: (context) => {
      const match = matchDelimitedInline(context, {
        boundaryRe: /\s/,
        close: ':',
        open: ':',
        requireClosingDelimiter: false,
      });
      if (!match || !EMOJI_SHORTCODE_PATTERN.test(match.content)) {
        return undefined;
      }
      if (!loadedEmojiData) {
        void loadEmojiData().catch(() => {});
        return undefined;
      }
      const emoji = loadedEmojiData.findExactShortcodeEmoji(match.content);
      return emoji ? { deleteRange: match.deleteRange, emoji } : undefined;
    },
    apply: ({ tx }, match) => {
      textDelete(tx, { at: match.deleteRange });
      textInsert(tx, match.emoji.emoji);
      loadedEmojiData?.recordFrequentEmoji(match.emoji);
      return undefined;
    },
  });

  function LazyEmojiComboboxBody() {
    const match = useInlineComboboxMatch();

    useEffect(() => {
      if (match) {
        void loadEmojiData().catch(() => {});
      }
    }, [match]);

    if (!match) return null;

    return (
      <Suspense
        fallback={
          <InlineComboboxContent aria-busy="true">
            <InlineComboboxEmpty role="status">
              Loading emoji…
            </InlineComboboxEmpty>
          </InlineComboboxContent>
        }
      >
        <LazyEmojiComboboxResults />
      </Suspense>
    );
  }

  function EmojiComboboxGuard({ editableRef }: EditableSiblingProps) {
    return (
      <InlineCombobox
        editableRef={editableRef}
        queryPattern={EMOJI_QUERY_PATTERN}
        trigger=":"
      >
        <LazyEmojiComboboxBody />
      </InlineCombobox>
    );
  }

  const EmojiKit = [
    definePlugin({
      key: 'emoji',
      build() {
        return [
          provide(editOnlyFacet, { key: 'emoji', policy: true }),
          provide(inputRuleFacet, lazyEmojiShortcodeRule),
          provide(slotFacet, {
            component: EmojiComboboxGuard,
            name: 'afterEditable',
            pluginKey: 'emoji',
          }),
        ];
      },
    }),
  ];

  const AiBlockRefreshConfigContext = createContext<AiBlockRefreshConfig>({});

  function AiBlockRefreshProvider({
    children,
    ...config
  }: PropsWithChildren<AiBlockRefreshConfig>) {
    return (
      <AiBlockRefreshConfigContext.Provider value={config}>
        {children}
      </AiBlockRefreshConfigContext.Provider>
    );
  }

  const AiBlockPlugin = BaseAiBlockPlugin;
  const LazyAiBlockElement = lazyLoader(() =>
    import('@/registry/components/editor/ai-block').then((m) => {
      const AiBlockWithProvider = ({
        config,
        ...props
      }: EditorElementProps<typeof AiBlockPlugin> & {
        config: AiBlockRefreshConfig;
      }) => (
        <m.AiBlockRefreshProvider {...config}>
          <m.AiBlockElement {...props} />
        </m.AiBlockRefreshProvider>
      );

      return { default: AiBlockWithProvider };
    })
  );

  function AiBlockElementShell(
    props: EditorElementProps<typeof AiBlockPlugin>
  ) {
    const config = useContext(AiBlockRefreshConfigContext);

    return (
      <Suspense
        fallback={
          <EditorElement {...props} className="my-2 rounded-md border p-3">
            {props.children}
          </EditorElement>
        }
      >
        <LazyAiBlockElement {...props} config={config} />
      </Suspense>
    );
  }

  const AiBlockKit = [
    AiBlockPlugin,
    nodeView({
      component: AiBlockElementShell,
      hydrate: 'eager',
      type: AiBlockPlugin.key,
    }),
  ] as const;

  return {
    AiBlockKit,
    AiBlockRefreshProvider,
    CalloutKit,
    DateKit,
    DetailsKit,
    EmojiKit,
    FloatingDiscussionKit,
    FloatingToolbarKit,
    MarkdownKit,
    MathKit,
    MediaKit,
    TableActiveOverlayGuard,
    TableKit,
  };
}
