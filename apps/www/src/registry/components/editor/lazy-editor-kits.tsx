'use client';

import {
  CalloutPlugin,
  DatePlugin,
  decorationFacet,
  defineInputRule,
  definePlugin,
  deleteRange,
  DetailsPlugin,
  DetailsSummaryPlugin,
  ends,
  EquationPlugin,
  getPluginStore,
  hasPlugin,
  InlineEquationPlugin,
  type InputRule,
  insertText,
  isElementNode,
  MathRules,
  type NodeKey,
  point,
  provide,
  span,
} from 'platejs';
import { AuthoredPlugin, authoredReviewOf } from 'platejs/authored';
import { useAuthoredChanges } from 'platejs/authored/react';
import {
  commentsGetSnapshot,
  commentsSubscribeSnapshot,
} from 'platejs/comments';
import {
  CommentsPlugin,
  useActiveCommentIds,
  useOpenCommentThreadIds,
  usePendingComment,
} from 'platejs/comments/react';
import { MarkdownPlugin } from 'platejs/markdown';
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
  EditorElement,
  nodeView,
  slotView,
  type EditorElementProps,
  type SlotProps,
  type WidgetProps,
  useEditor,
  widgetView,
} from 'platejs/react';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import * as React from 'react';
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

const EMOJI_QUERY_PATTERN = /^[\p{L}\p{N}_+\-:]$/u;
const EMOJI_SHORTCODE_RE = /(?:^|\s):([\p{L}\p{N}_+-]+):$/u;

const TypedMarkdownPlugin = MarkdownPlugin as typeof MarkdownPlugin & {
  readonly __store?: {
    syntax?: { emoji?: (name: string) => string | undefined };
  };
};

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

function CalloutFallback(props: EditorElementProps) {
  const { element } = props;
  const variantClass =
    typeof element.variant === 'string'
      ? CALLOUT_FALLBACK_VARIANT_CLASS[element.variant]
      : undefined;

  const backgroundColor =
    typeof element.backgroundColor === 'string'
      ? element.backgroundColor
      : undefined;
  const icon = typeof element.icon === 'string' ? element.icon : undefined;

  return (
    <EditorElement
      {...props}
      className={`my-2 rounded-md p-4 ps-3 ${variantClass ?? 'bg-muted'}`}
      style={backgroundColor ? { backgroundColor } : undefined}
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
            {icon || (variantClass ? null : '💡')}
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
  const TEmojiPluginName extends string = 'markdownEmojiLoader',
>(
  lazyLoader: LazyComponentLoader,
  options?: { markdownEmojiPluginName?: TEmojiPluginName }
) {
  const lazyEl = (
    load: () => Promise<{ default: ComponentType<never> }>,
    fallback: (props: EditorElementProps) => ReactNode
  ) =>
    createLazyElement(
      load as unknown as () => Promise<{
        default: ComponentType<EditorElementProps>;
      }>,
      fallback,
      lazyLoader
    );

  const loadMathModule = createRetryableLoader(
    () => import('@/registry/components/editor/math')
  );
  const MathKit = [
    InlineEquationPlugin.configure({
      inputRules: [MathRules.markdown({ variant: '$' })],
    }),
    nodeView({
      component: lazyEl(
        () =>
          loadMathModule().then((m) => ({ default: m.InlineEquationElement })),
        (props) => (
          <EditorElement {...props} as="span" className="inline-block px-1">
            {props.children}
          </EditorElement>
        )
      ),
      type: InlineEquationPlugin.key,
    }),
    EquationPlugin.configure({
      inputRules: [MathRules.markdown({ on: 'break', variant: '$$' })],
    }),
    nodeView({
      component: lazyEl(
        () => loadMathModule().then((m) => ({ default: m.EquationElement })),
        barFallback('my-1', 'h-10 rounded-sm bg-muted/40')
      ),
      type: EquationPlugin.key,
    }),
  ];

  const MediaKit = [
    ImagePlugin.configure({
      inputRules: [ImageRules.autoImage({ variant: 'paste' })],
    }),
    nodeView({
      component: lazyEl(
        () =>
          import('@/registry/components/editor/media-image').then((m) => ({
            default: m.ImageElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40')
      ),
      type: ImagePlugin.key,
    }),
    MediaPreviewPlugin,
    MediaUrlPlugin,
    VideoPlugin,
    nodeView({
      component: lazyEl(
        () =>
          import('@/registry/components/editor/media-video').then((m) => ({
            default: m.VideoElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40')
      ),
      type: VideoPlugin.key,
    }),
    AudioPlugin,
    nodeView({
      component: lazyEl(
        () =>
          import('@/registry/components/editor/media-audio').then((m) => ({
            default: m.AudioElement,
          })),
        barFallback('py-2', 'h-12 rounded-sm bg-muted/40')
      ),
      type: AudioPlugin.key,
    }),
    FilePlugin,
    nodeView({
      component: lazyEl(
        () =>
          import('@/registry/components/editor/media-file').then((m) => ({
            default: m.FileElement,
          })),
        barFallback('py-1', 'h-10 rounded-sm bg-muted/40')
      ),
      type: FilePlugin.key,
    }),
    MediaEmbedPlugin.configure({
      inputRules: [MediaEmbedRules.autoEmbed({ variant: 'paste' })],
    }),
    nodeView({
      component: lazyEl(
        () =>
          import('@/registry/components/editor/media-embed').then((m) => ({
            default: m.MediaEmbedElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40')
      ),
      type: MediaEmbedPlugin.key,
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
      component: lazyEl(
        () => loadTableModule().then((m) => ({ default: m.TableElement })),
        (props) => (
          <EditorElement {...props} className="my-2 overflow-x-auto">
            <table className="w-full border-collapse">
              <tbody>{props.children}</tbody>
            </table>
          </EditorElement>
        )
      ),
      type: TablePlugin.key,
    }),
    slotView('afterEditable', TableActiveOverlayGuard),
    TableRowPlugin,
    nodeView({
      component: lazyEl(
        () => loadTableModule().then((m) => ({ default: m.TableRowElement })),
        (props) => (
          <EditorElement {...props} as="tr">
            {props.children}
          </EditorElement>
        )
      ),
      type: TableRowPlugin.key,
    }),
    TableCellPlugin,
    nodeView({
      component: lazyEl(
        () => loadTableModule().then((m) => ({ default: m.TableCellElement })),
        (props) => (
          <EditorElement {...props} as="td" className="border p-2">
            {props.children}
          </EditorElement>
        )
      ),
      type: TableCellPlugin.key,
    }),
  ];

  const CalloutKit = [
    CalloutPlugin,
    nodeView({
      component: lazyEl(
        () =>
          import('@/registry/components/editor/callout').then((m) => ({
            default: m.CalloutElement,
          })),
        CalloutFallback
      ),
      type: CalloutPlugin.key,
    }),
  ];

  const DateKit = [
    DatePlugin,
    nodeView({
      component: lazyEl(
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
            {typeof props.element.value === 'string' && props.element.value
              ? props.element.value
              : 'Date'}
            {props.children}
          </EditorElement>
        )
      ),
      type: DatePlugin.key,
    }),
  ];

  const loadDetailsModule = createRetryableLoader(
    () => import('@/registry/components/editor/details')
  );
  const DetailsKit = [
    DetailsSummaryPlugin,
    nodeView({
      component: lazyEl(
        () =>
          loadDetailsModule().then((m) => ({
            default: m.DetailsSummaryElement,
          })),
        boxFallback('font-medium')
      ),
      type: DetailsSummaryPlugin.key,
    }),
    DetailsPlugin,
    nodeView({
      component: lazyEl(
        () => loadDetailsModule().then((m) => ({ default: m.DetailsElement })),
        boxFallback('my-1 pl-6')
      ),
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
        return [slotView('afterEditable', FloatingToolbarGuard)];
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

  const LAZY_DISCUSSION_BLOCK_WIDGET_NAME = 'discussion-block';
  const LAZY_DISCUSSION_BLOCK_WIDGET_PREFIX = `${LAZY_DISCUSSION_BLOCK_WIDGET_NAME}:`;

  function LazyDiscussionBlockWidget({ widget }: WidgetProps) {
    const activated = useContext(DiscussionActiveContext);
    const blockKey = widget.slice(
      LAZY_DISCUSSION_BLOCK_WIDGET_PREFIX.length
    ) as NodeKey;

    return (
      <div className={DISCUSSION_BLOCK_CLASS} data-slot="discussion-block">
        <div
          className={DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS}
          contentEditable={false}
        >
          {activated && (
            <Suspense fallback={null}>
              <LazyDiscussionBlockTrigger blockKey={blockKey} />
            </Suspense>
          )}
        </div>
      </div>
    );
  }

  const LazyDiscussionBlockPlugin = definePlugin({
    key: 'discussionBlock',
    build: () => [
      provide(decorationFacet, {
        decorate: ({ editor, state }) => {
          const hasComments =
            hasPlugin(editor, CommentsPlugin) &&
            (() => {
              const snap = commentsGetSnapshot(editor);
              return snap.threadIds.length > 0 || snap.pending !== null;
            })();
          const hasAuthored = hasPlugin(editor, AuthoredPlugin);
          if (!hasComments && !hasAuthored) return [];

          const out: Array<{
            readonly at: ReturnType<typeof point>;
            readonly block: true;
            readonly key: string;
            readonly kind: 'widget';
          }> = [];
          for (const root of [undefined, ...state.doc.roots()]) {
            const size = state.doc.size(root);
            if (size <= 0) continue;
            for (const [key, at, node] of state.doc.nodes(
              span(0, size, root)
            )) {
              if (!isElementNode(node)) continue;
              const loc = state.doc.path(at);
              if (!loc || loc.path.length !== 1) continue;
              if (
                !hasComments &&
                !(hasAuthored && authoredReviewOf(editor, key).length > 0)
              ) {
                continue;
              }
              out.push({
                at: point(at.pos, at.root),
                block: true,
                key: `${LAZY_DISCUSSION_BLOCK_WIDGET_PREFIX}${key}`,
                kind: 'widget',
              });
            }
          }
          return out;
        },
        observe: ({ editor, refresh }) => {
          const unsubs: Array<() => void> = [];
          if (hasPlugin(editor, CommentsPlugin)) {
            unsubs.push(commentsSubscribeSnapshot(editor, refresh));
          }
          if (hasPlugin(editor, AuthoredPlugin)) {
            unsubs.push(
              getPluginStore(editor, AuthoredPlugin.key).subscribe(refresh)
            );
          }
          return () => {
            for (const unsub of unsubs) unsub();
          };
        },
        pluginKey: 'discussionBlock',
      }),
      widgetView({
        component: LazyDiscussionBlockWidget,
        name: LAZY_DISCUSSION_BLOCK_WIDGET_NAME,
      }),
    ],
  });

  function DiscussionRootGuard({ children }: SlotProps) {
    const openThreadIds = useOpenCommentThreadIds();
    const activeCommentIds = useActiveCommentIds();
    const pending = usePendingComment();
    const authoredGroups = useAuthoredChanges();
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

  function FloatingDiscussionGuard(slotProps: SlotProps) {
    const { mounted } = slotProps;
    const editableRef = React.useMemo(
      () => ({
        current:
          typeof HTMLDivElement !== 'undefined' &&
          mounted?.host instanceof HTMLDivElement
            ? mounted.host
            : null,
      }),
      [mounted]
    );
    const activated = useContext(DiscussionActiveContext);

    if (!activated) return null;

    return (
      <PendingCommentFocusGuardProvider editableRef={editableRef}>
        <Suspense fallback={null}>
          <LazyFloatingDiscussionRuntime {...slotProps} />
        </Suspense>
      </PendingCommentFocusGuardProvider>
    );
  }

  const FloatingDiscussionKit = [
    CommentsPlugin.configure({
      decorate: { attributes: COMMENT_DECORATION_ATTRIBUTES },
    }),
    LazyDiscussionBlockPlugin,
    slotView('afterEditable', FloatingDiscussionGuard),
    slotView('wrapRoot', DiscussionRootGuard),
  ];

  const loadEmojiNames = createRetryableLoader(() => import('node-emoji'));

  function LazyMarkdownEmojiLoader({ children }: SlotProps) {
    const editor = useEditor();

    useEffect(() => {
      let cancelled = false;
      const load = () => {
        loadEmojiNames()
          .then(({ get: getEmoji }) => {
            if (cancelled) return;
            if (!hasPlugin(editor, MarkdownPlugin)) return;
            if (
              getPluginStore(editor, TypedMarkdownPlugin).get().syntax?.emoji
            ) {
              return;
            }
            getPluginStore(editor, TypedMarkdownPlugin).set((prev) => ({
              ...prev,
              syntax: { ...prev.syntax, emoji: getEmoji },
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
    MarkdownPlugin.configure({ syntax: { cjk: true, gfm: true, math: true } }),
    definePlugin({
      key: options?.markdownEmojiPluginName ?? 'markdownEmojiLoader',
      build() {
        return [slotView('wrapRoot', LazyMarkdownEmojiLoader)];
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
                    insertText(tx, emoji.emoji);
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

  const lazyEmojiShortcodeRule: InputRule = {
    match: EMOJI_SHORTCODE_RE,
    pluginKey: 'emoji',
    run: ({ match, range, tx }) => {
      const shortcode = match[1];
      if (!shortcode) return false;
      if (!loadedEmojiData) {
        void loadEmojiData().catch(() => {});
        return false;
      }
      const emoji = loadedEmojiData.findExactShortcodeEmoji(shortcode);
      if (!emoji) return false;
      const { to, root } = ends(range);
      deleteRange(tx, span(to - (shortcode.length + 2), to, root));
      insertText(tx, emoji.emoji);
      loadedEmojiData.recordFrequentEmoji(emoji);
      return true;
    },
  };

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

  function EmojiComboboxGuard({ mounted }: SlotProps) {
    const editableRef = React.useMemo(
      () => ({
        current:
          typeof HTMLDivElement !== 'undefined' &&
          mounted?.host instanceof HTMLDivElement
            ? mounted.host
            : null,
      }),
      [mounted]
    );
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
          defineInputRule(lazyEmojiShortcodeRule),
          slotView('afterEditable', EmojiComboboxGuard),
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
      }: EditorElementProps & {
        config: AiBlockRefreshConfig;
      }) => (
        <m.AiBlockRefreshProvider {...config}>
          <m.AiBlockElement {...props} />
        </m.AiBlockRefreshProvider>
      );

      return { default: AiBlockWithProvider };
    })
  );

  function AiBlockElementShell(props: EditorElementProps) {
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
