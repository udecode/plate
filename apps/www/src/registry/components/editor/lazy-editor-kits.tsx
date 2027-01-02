'use client';

import {
  CalloutPlugin,
  DatePlugin,
  decoration,
  defineInputRule,
  definePlugin,
  deleteRange,
  DetailsPlugin,
  DetailsSummaryPlugin,
  domElementSpecFacet,
  type DOMPart,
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
import {
  EditorElement,
  nodeView,
  slotView,
  type EditorElementProps,
  type SlotProps,
  type WidgetProps,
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
  useContext,
  useEffect,
} from 'react';

import type { AiBlockRefreshProvider as RegistryAiBlockRefreshProvider } from '@/registry/components/editor/ai-block';
import {
  AI_BLOCK_TYPE,
  BaseAiBlockPlugin,
} from '@/registry/components/editor/ai-block-plugin';
import {
  DISCUSSION_BLOCK_CLASS,
  DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS,
  usesInlineTriggerWidget,
} from '@/registry/components/editor/discussion-shared';
import { PendingCommentFocusGuardProvider } from '@/registry/components/editor/discussion-store';
import { detailsSummaryView } from '@/registry/components/editor/heading';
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
  createFloatingToolbarGuard,
  createRetryableLoader,
  createTableActiveOverlayGuard,
  type LazyComponentLoader,
  lazyElement as createLazyElement,
  useLatch,
} from '@/registry/components/editor/lazy-kit-helpers';
import { createLazyMediaKit } from '@/registry/components/editor/media-lazy-kit';
import {
  tableCellDomSpec,
  tableDomSpec,
  tableRowDomSpec,
} from '@/registry/components/editor/table-spec';

import { lazyComponent } from './lazy-component';
import { MarkdownKit } from './markdown';

const EMOJI_QUERY_PATTERN = /^[\p{L}\p{N}_+\-:]$/u;
const EMOJI_SHORTCODE_RE = /(?:^|\s):([\p{L}\p{N}_+-]+):$/u;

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

export function createLazyStandardKits(lazyLoader: LazyComponentLoader) {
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

  const MediaKit = createLazyMediaKit(lazyLoader);

  const loadTableModule = createRetryableLoader(
    () => import('@/registry/components/editor/table')
  );
  const TableActiveOverlayGuard = createTableActiveOverlayGuard(
    () => loadTableModule().then((m) => ({ default: m.TableActiveOverlay })),
    lazyLoader
  );
  const TableKit = [
    TablePlugin.configure({ initialState: { defaultTableWidth: null } }),
    provide(domElementSpecFacet, {
      renderer: tableDomSpec,
      type: TablePlugin.key,
    }),
    slotView('afterEditable', TableActiveOverlayGuard),
    TableRowPlugin,
    provide(domElementSpecFacet, {
      renderer: tableRowDomSpec,
      type: TableRowPlugin.key,
    }),
    TableCellPlugin,
    provide(domElementSpecFacet, {
      renderer: tableCellDomSpec,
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
    detailsSummaryView,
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
  const LazyFloatingDiscussionRuntime = lazyComponent(
    async () => {
      const mod = await loadFloatingDiscussion();
      return { default: mod.FloatingDiscussionRuntime };
    },
    { lazy: lazyLoader }
  );
  const LazyDiscussionBlockTrigger = lazyComponent(
    async () => {
      const mod = await loadFloatingDiscussion();
      return { default: mod.DiscussionBlockTrigger };
    },
    { lazy: lazyLoader }
  );
  const DiscussionActiveContext = createContext(false);

  const LAZY_DISCUSSION_BLOCK_WIDGET_NAME = 'discussion-block';
  const LAZY_DISCUSSION_BLOCK_WIDGET_PREFIX = `${LAZY_DISCUSSION_BLOCK_WIDGET_NAME}:`;
  const LAZY_DISCUSSION_INLINE_WIDGET_NAME = 'discussion-inline';
  const LAZY_DISCUSSION_INLINE_WIDGET_PREFIX = `${LAZY_DISCUSSION_INLINE_WIDGET_NAME}:`;

  function LazyDiscussionInlineWidget({ widget }: WidgetProps) {
    const activated = useContext(DiscussionActiveContext);
    const blockKey = widget.slice(
      LAZY_DISCUSSION_INLINE_WIDGET_PREFIX.length
    ) as NodeKey;

    return activated ? (
      <LazyDiscussionBlockTrigger blockKey={blockKey} />
    ) : null;
  }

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
          {activated && <LazyDiscussionBlockTrigger blockKey={blockKey} />}
        </div>
      </div>
    );
  }

  const LazyDiscussionBlockPlugin = definePlugin({
    key: 'discussionBlock',
    build: () => [
      decoration({
        pluginKey: 'discussionBlock',
        nodes: (state, { editor, visible }) => {
          const hasComments =
            hasPlugin(editor, CommentsPlugin) &&
            (() => {
              const snap = commentsGetSnapshot(editor);
              return snap.threadIds.length > 0 || snap.pending !== null;
            })();
          const hasAuthored = hasPlugin(editor, AuthoredPlugin);
          if (!hasComments && !hasAuthored) return [];

          const seen = new Set<NodeKey>();
          const out: Array<readonly [NodeKey, DOMPart]> = [];
          for (const range of visible) {
            const { from, to, root } = ends(range);
            const size = state.doc.size(root);
            if (size <= 0) continue;
            const start = Math.max(0, Math.min(from, size));
            const end = Math.max(start, Math.min(to, size));
            if (start >= end) continue;
            for (const { key, node, size: width } of state.doc.blocks(
              span(start, end, root)
            )) {
              if (seen.has(key) || !isElementNode(node)) continue;
              seen.add(key);
              if (
                !hasComments &&
                !(hasAuthored && authoredReviewOf(editor, key).length > 0)
              ) {
                continue;
              }
              if (usesInlineTriggerWidget(state.schema, node)) {
                out.push([
                  key,
                  {
                    at: Math.max(0, width - 2),
                    key: `${LAZY_DISCUSSION_INLINE_WIDGET_PREFIX}${key}`,
                    kind: 'widget',
                  },
                ]);
              } else {
                out.push([
                  key,
                  {
                    at: 0,
                    block: true,
                    key: `${LAZY_DISCUSSION_BLOCK_WIDGET_PREFIX}${key}`,
                    kind: 'widget',
                  },
                ]);
              }
            }
          }
          return out;
        },
        observe: ({ editor, refresh }) => {
          const unsubs: Array<() => void> = [];
          if (hasPlugin(editor, CommentsPlugin)) {
            unsubs.push(commentsSubscribeSnapshot(editor, () => refresh([])));
          }
          if (hasPlugin(editor, AuthoredPlugin)) {
            unsubs.push(
              getPluginStore(editor, AuthoredPlugin.key).subscribe(() =>
                refresh([])
              )
            );
          }
          return () => {
            for (const unsub of unsubs) unsub();
          };
        },
      }),
      widgetView({
        component: LazyDiscussionInlineWidget,
        name: LAZY_DISCUSSION_INLINE_WIDGET_NAME,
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
        <LazyFloatingDiscussionRuntime {...slotProps} />
      </PendingCommentFocusGuardProvider>
    );
  }

  const FloatingDiscussionKit = [
    CommentsPlugin,
    LazyDiscussionBlockPlugin,
    slotView('afterEditable', FloatingDiscussionGuard),
    slotView('wrapRoot', DiscussionRootGuard),
  ];

  let loadedEmojiData: EmojiDataModule | null = null;
  const loadEmojiData = createRetryableLoader(() =>
    import('@/registry/lib/emoji-data').then((mod) => {
      loadedEmojiData = mod;
      return mod;
    })
  );

  const LazyEmojiComboboxResults = lazyComponent(
    async () => {
      const emojiData = await loadEmojiData();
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
    },
    {
      lazy: lazyLoader,
      fallback: () => (
        <InlineComboboxContent aria-busy="true">
          <InlineComboboxEmpty role="status">
            Loading emoji…
          </InlineComboboxEmpty>
        </InlineComboboxContent>
      ),
      failed: () => (
        <InlineComboboxContent>
          <InlineComboboxEmpty role="status">
            Emoji unavailable
          </InlineComboboxEmpty>
        </InlineComboboxContent>
      ),
    }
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

    return <LazyEmojiComboboxResults />;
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
  const LazyAiBlockElement = lazyComponent(
    async () => {
      const m = await import('@/registry/components/editor/ai-block');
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
    },
    {
      lazy: lazyLoader,
      fallback: ({ config: _config, ...props }) => (
        <EditorElement {...props} className="my-2 rounded-md border p-3">
          {props.children}
        </EditorElement>
      ),
    }
  );

  function AiBlockElementShell(props: EditorElementProps) {
    const config = useContext(AiBlockRefreshConfigContext);

    return <LazyAiBlockElement {...props} config={config} />;
  }

  const AiBlockKit = [
    AiBlockPlugin,
    nodeView({
      component: AiBlockElementShell,
      type: AI_BLOCK_TYPE,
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
