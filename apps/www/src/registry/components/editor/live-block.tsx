'use client';

import type { StateModel } from '@json-render/core';
import { JSONUIProvider, Renderer } from '@json-render/react';
import {
  LockIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserIcon,
  UsersIcon,
} from 'lucide-react';
import {
  contributionFacet,
  facet,
  hasPlugin,
  recordGet,
  removeNode,
  setProps,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredReviewOf,
  authoredView,
} from 'platejs/authored';
import {
  LIVE_BLOCK_COMPUTED_FUNCTIONS,
  normalizeLiveBlockSpec,
  sanitizeExplainerBindings,
} from 'platejs/labs/explainer';
import { useIsLocked } from 'platejs/lock/react';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils';

import {
  ignoreNavigation,
  liveBlockDefinition,
  liveBlockRegistry,
} from './live-block-registry';
import {
  BaseLiveBlockPlugin,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  type LiveBlockSpec,
  sanitizeLiveBlockSpec,
} from './live-block-schema';
import {
  allowRemoteMediaUrl,
  LIVE_BLOCK_DIFF_TONES,
} from './live-block-shared';
import {
  applyLiveBlockSpecStreamLine,
  createLiveBlockJsonlStream,
  createLiveBlockStore,
  createLiveBlockSurfaceStore,
  type LiveBlockPatch,
  LiveBlockRuntimeContext,
  type LiveBlockStore,
  type LiveBlockStoreOptions,
} from './live-block-store';
import { readDocumentWorkbook } from './records-workbook';

export {
  applyLiveBlockSpecStreamLine,
  createLiveBlockJsonlStream,
  createLiveBlockStore,
  type LiveBlockStore,
  type LiveBlockStoreOptions,
};

/** Render a sanitized `LiveBlockSpec` backed by a caller-owned state store. */
export function LiveBlockSurface({
  onPatches,
  spec,
  state,
}: {
  onPatches: (patches: readonly LiveBlockPatch[]) => void;
  spec: LiveBlockSpec;
  state: StateModel;
}) {
  const [surface] = React.useState(() =>
    createLiveBlockSurfaceStore(state, onPatches)
  );
  const { store } = surface;

  React.useLayoutEffect(() => {
    surface.sync(state, onPatches);
  }, [onPatches, state, surface]);

  const handlers = React.useMemo(
    () => liveBlockDefinition.handlers(() => store.setState, store.getSnapshot),
    [store]
  );
  const runtime = React.useMemo(
    () => ({
      canEdit: true,
      editor: null,
      inDiffView: false,
      inert: false,
      store,
    }),
    [store]
  );

  return (
    <div className="@container/live-block" data-slot="live-block-surface">
      <LiveBlockRuntimeContext.Provider value={runtime}>
        <JSONUIProvider
          key={store.key}
          functions={LIVE_BLOCK_COMPUTED_FUNCTIONS}
          handlers={handlers}
          navigate={ignoreNavigation}
          registry={liveBlockRegistry}
          store={store}
        >
          <Renderer registry={liveBlockRegistry} spec={spec} />
        </JSONUIProvider>
      </LiveBlockRuntimeContext.Provider>
    </div>
  );
}

const pillClass =
  'inline-flex h-6 items-center gap-1 rounded-full border bg-muted/60 px-2 text-[11px] font-medium text-muted-foreground';

/** Interactive `liveBlock` element rendered from its sanitized spec. */
export function LiveBlockElement(props: EditorElementProps) {
  const { editor, element, nodeKey } = props;
  const readOnly = useEditorReadOnly();
  const locked = useIsLocked(nodeKey);
  const proposing = useEditorSelector((current) => {
    if (!hasPlugin(current, AuthoredPlugin)) return false;

    const view = authoredView(current);

    return 'intent' in view && view.intent === 'propose';
  }, {});
  const pending = useEditorSelector(
    (current) =>
      hasPlugin(current, AuthoredPlugin) &&
      authoredReviewOf(current, nodeKey).some((change) =>
        change.parts.some(
          (part) => part.kind === 'insert' && part.node === nodeKey
        )
      ),
    {}
  );

  const attrs = props as unknown as Record<string, unknown>;
  const diffMetaResolver = facet(editor, contributionFacet).find(
    (entry) => entry.id === 'diff.blockMeta'
  )?.value as
    | ((
        currentEditor: EditorElementProps['editor'],
        currentElement: EditorElementProps['element'],
        currentNodeKey: EditorElementProps['nodeKey']
      ) => Readonly<{
        diffChangeKind?: 'delete' | 'edit' | 'insert' | null;
        diffChangeSummary?: string | null;
        diffSide?: 'after' | 'before' | null;
        inDiffView?: boolean;
      }> | null)
    | undefined;
  const diffMeta = diffMetaResolver?.(editor, element, nodeKey) ?? null;
  const rawDiffKind =
    attrs['data-diff-change-kind'] ?? diffMeta?.diffChangeKind;
  const diffChangeKind =
    rawDiffKind === 'insert' ||
    rawDiffKind === 'delete' ||
    rawDiffKind === 'edit'
      ? rawDiffKind
      : null;
  const rawDiffSummary =
    attrs['data-diff-change-summary'] ?? diffMeta?.diffChangeSummary;
  const diffChangeSummary =
    typeof rawDiffSummary === 'string' && rawDiffSummary.length > 0
      ? rawDiffSummary
      : null;
  const rawDiffSide = attrs['data-diff-side'] ?? diffMeta?.diffSide;
  const diffSide =
    rawDiffSide === 'before' || rawDiffSide === 'after' ? rawDiffSide : null;
  const inDiffView =
    attrs['data-diff-view'] === 'true' ||
    diffMeta?.inDiffView === true ||
    diffChangeKind !== null;

  const blockId = typeof element.id === 'string' ? element.id : '';
  const stateMode = element.stateMode === 'local' ? 'local' : 'document';
  const stateVersion =
    typeof element.stateVersion === 'number' ? element.stateVersion : 1;
  const scope = locked || stateMode === 'local' ? 'session' : 'document';
  const mode =
    pending || inDiffView ? 'inert' : readOnly || proposing ? 'local' : 'write';
  const canEdit = mode === 'write';
  const recordSet =
    scope === 'session'
      ? liveBlockSessionStateSet.name
      : liveBlockDocStateSet.name;

  // Accepted-preview shows the original document, so bindings read that view.
  const authoredMode = useEditorSelector((current) => {
    const view = hasPlugin(current, AuthoredPlugin)
      ? authoredView(current)
      : null;

    return view && 'preview' in view && view.preview === 'accepted'
      ? 'original'
      : 'accepted';
  }, {});
  const bindings = React.useMemo(
    () => sanitizeExplainerBindings(element.bindings),
    [element.bindings]
  );
  const bound = bindings.length > 0;

  // Re-render and notify json-render's external store when this block's record
  // changes through undo, redo, or a peer.
  const liveRecord = useEditorSelector(
    (current) => recordGet(current, recordSet, blockId),
    {
      dependsOn: 'document',
    }
  );
  // Only bound blocks pay for the workbook: it changes on every table edit.
  const workbook = useEditorSelector(
    (current) => (bound ? readDocumentWorkbook(current, authoredMode) : null),
    { dependsOn: 'document' }
  );

  const spec = React.useMemo(() => {
    const sanitized = sanitizeLiveBlockSpec(element.spec, {
      allowRemoteMediaUrl,
    });

    return sanitized ? normalizeLiveBlockSpec(sanitized) : null;
  }, [element.spec]);
  const store = React.useMemo(
    () =>
      createLiveBlockStore({
        authoredMode,
        baseState: spec?.state,
        bindings,
        blockId,
        editor,
        mode,
        scope,
        stateVersion,
      }),
    [authoredMode, bindings, blockId, editor, mode, scope, spec, stateVersion]
  );

  React.useLayoutEffect(() => {
    store.notify();
  }, [liveRecord, store, workbook]);
  const hasWhatIf = React.useSyncExternalStore(
    store.subscribe,
    store.hasWhatIfOverrides,
    () => false
  );
  const handlers = React.useMemo(
    () => liveBlockDefinition.handlers(() => store.setState, store.getSnapshot),
    [store]
  );
  const runtime = React.useMemo(
    () => ({
      canEdit: mode === 'write',
      editor,
      inDiffView,
      inert: mode === 'inert',
      store,
    }),
    [editor, inDiffView, mode, store]
  );
  const title =
    spec?.title ||
    (typeof element.title === 'string' && element.title) ||
    'Live block';
  const diffToneKey = diffChangeKind
    ? diffChangeKind === 'insert'
      ? 'insert'
      : diffChangeKind === 'delete'
        ? 'delete'
        : diffSide === 'before'
          ? 'delete'
          : diffSide === 'after'
            ? 'insert'
            : 'edit'
    : null;
  const diffTone = diffToneKey ? LIVE_BLOCK_DIFF_TONES[diffToneKey] : null;
  const headerMetaTextClass = diffTone
    ? 'text-foreground/80'
    : 'text-muted-foreground';
  const diffLabel =
    diffChangeKind === 'insert'
      ? 'Added'
      : diffChangeKind === 'delete'
        ? 'Removed'
        : diffChangeKind === 'edit'
          ? 'Edited'
          : null;

  return (
    <EditorElement
      {...props}
      data-diff-live-block="true"
      data-editor-node="element"
      data-editor-void="true"
      className="group/selected my-3 rounded-xl [--editor-block-radius:var(--radius-xl)]"
    >
      <div
        aria-disabled={(pending && !inDiffView) || undefined}
        className={cn(
          'group/live-block @container/live-block relative overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow group-data-[editor-selection-mode~=node]/selected:ring-2 group-data-[editor-selection-mode~=node]/selected:ring-ring/40',
          diffTone?.card,
          diffChangeKind === 'delete' && 'opacity-85',
          pending && !inDiffView && 'pointer-events-none opacity-80'
        )}
        contentEditable={false}
        data-diff-change-kind={diffChangeKind ?? undefined}
        data-diff-tone={diffToneKey ?? undefined}
        data-live-block-id={blockId || undefined}
        data-live-block-mode={stateMode}
        data-slot="live-block"
        data-state={pending && !inDiffView ? 'pending' : mode}
      >
        {diffTone ? (
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-y-0 left-0 w-[3px]',
              diffTone.bar
            )}
            data-slot="live-block-diff-bar"
          />
        ) : null}
        <div
          className={cn(
            'flex flex-col gap-0 border-b px-3 pt-1.5 pb-2.5 sm:px-4 md:gap-0.5 md:py-2.5',
            diffTone?.header
          )}
          data-slot="live-block-diff-header"
        >
          <div className="flex items-center justify-between gap-2">
            <div
              className="min-w-0 truncate text-sm font-semibold"
              data-slot="live-block-title"
            >
              {title}
            </div>
            <div
              className="flex shrink-0 items-center gap-0.5"
              data-slot="live-block-header-actions"
            >
              {hasWhatIf ? (
                <Button
                  className="extend-touch-target h-9 gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 text-xs text-amber-700 hover:bg-amber-500/20 md:h-6 md:px-2 dark:text-amber-300"
                  size="xs"
                  title="These values are a local what-if scenario. The document is unchanged."
                  type="button"
                  variant="ghost"
                  onClick={store.resetWhatIf}
                >
                  <RotateCcwIcon className="size-3" />
                  Reset scenario
                </Button>
              ) : null}
              {pending && !diffChangeKind ? (
                <span className={pillClass}>Pending suggestion</span>
              ) : locked ? (
                <span className={pillClass}>
                  <LockIcon className="size-3" />
                  Locked · Personal
                </span>
              ) : canEdit ? (
                <Button
                  aria-label={
                    stateMode === 'document' ? 'Collaborative' : 'Personal'
                  }
                  className="extend-touch-target h-9 gap-1 rounded-full px-2 text-[11px] text-muted-foreground md:h-6"
                  size="xs"
                  title={
                    stateMode === 'document'
                      ? 'Everyone sees the same values. Switch to keep changes on this device.'
                      : 'Changes stay on this device. Switch to share them.'
                  }
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    editor.update((tx) =>
                      setProps(tx, nodeKey, {
                        stateMode:
                          stateMode === 'document' ? 'local' : 'document',
                      })
                    )
                  }
                >
                  {stateMode === 'document' ? (
                    <UsersIcon className="size-3" />
                  ) : (
                    <UserIcon className="size-3" />
                  )}
                  {stateMode === 'document' ? (
                    <span>
                      Collab
                      <span className="hidden @[340px]/live-block:inline">
                        orative
                      </span>
                    </span>
                  ) : (
                    <span>Personal</span>
                  )}
                </Button>
              ) : (
                <span
                  aria-label={
                    !inDiffView && readOnly && mode === 'local'
                      ? 'What-if'
                      : stateMode === 'document'
                        ? 'Collaborative'
                        : 'Personal'
                  }
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px]',
                    headerMetaTextClass
                  )}
                  title={
                    !inDiffView && readOnly && mode === 'local'
                      ? 'What-if mode: changes stay local and leave the document unchanged.'
                      : undefined
                  }
                >
                  {!inDiffView && readOnly && mode === 'local' ? (
                    <>
                      <UserIcon className="size-3" />
                      <span>What-if</span>
                    </>
                  ) : (
                    <>
                      {stateMode === 'document' ? (
                        <UsersIcon className="size-3" />
                      ) : (
                        <UserIcon className="size-3" />
                      )}
                      {stateMode === 'document' ? (
                        <span>
                          Collab
                          <span className="hidden @[340px]/live-block:inline">
                            orative
                          </span>
                        </span>
                      ) : (
                        <span>Personal</span>
                      )}
                    </>
                  )}
                </span>
              )}
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    aria-label="How this block stays safe"
                    className={cn(
                      'extend-touch-target size-9 rounded-full md:size-6',
                      headerMetaTextClass
                    )}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <ShieldCheckIcon className="size-3.5" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 p-3 text-xs">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold">
                    <ShieldCheckIcon className="size-3.5 text-foreground" />
                    CSP-safe
                  </div>
                  <p className="text-muted-foreground">
                    Rendered from a sanitized JSON spec: allowlisted components,
                    checked URLs, and no scripts or eval. Values save to the
                    document, so undo and collaboration just work.
                  </p>
                </PopoverContent>
              </Popover>
              {canEdit && !locked ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      aria-label="Block actions"
                      className="extend-touch-target size-9 rounded-full text-muted-foreground md:size-6"
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <MoreHorizontalIcon className="size-3.5" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-40 p-1">
                    <button
                      aria-label="Remove block"
                      className="extend-touch-target flex min-h-9 w-full items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-destructive transition-colors hover:bg-accent md:min-h-0"
                      type="button"
                      onClick={() =>
                        editor.update((tx) => removeNode(tx, nodeKey))
                      }
                    >
                      <Trash2Icon className="size-3.5" />
                      Remove block
                    </button>
                  </PopoverContent>
                </Popover>
              ) : null}
            </div>
          </div>
          {spec?.subtitle && !inDiffView ? (
            <div className={cn('text-xs text-pretty', headerMetaTextClass)}>
              {spec.subtitle}
            </div>
          ) : null}
          {diffTone && diffLabel ? (
            <div
              className="mt-1 flex flex-wrap items-center gap-1.5"
              data-slot="live-block-diff-status"
            >
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium',
                  diffTone.badge
                )}
                data-slot="live-block-diff-badge"
              >
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 shrink-0 rounded-full', diffTone.dot)}
                  data-slot="live-block-diff-dot"
                />
                {diffLabel}
              </span>
              {diffChangeSummary ? (
                <span
                  className="inline-flex max-w-full items-center rounded-md border border-border/75 bg-background/85 px-1.5 py-0.5 text-[11px] leading-4 font-medium break-words text-foreground"
                  data-slot="live-block-diff-summary"
                  title={diffChangeSummary}
                >
                  {diffChangeSummary}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="p-3 sm:p-4">
          {spec ? (
            <LiveBlockRuntimeContext.Provider value={runtime}>
              <JSONUIProvider
                key={store.key}
                functions={LIVE_BLOCK_COMPUTED_FUNCTIONS}
                handlers={handlers}
                navigate={ignoreNavigation}
                registry={liveBlockRegistry}
                store={store}
              >
                <Renderer registry={liveBlockRegistry} spec={spec} />
              </JSONUIProvider>
            </LiveBlockRuntimeContext.Provider>
          ) : (
            <p className="text-xs text-muted-foreground">
              This block’s spec did not validate, so nothing renders.
            </p>
          )}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

/** React descriptor for `liveBlock`, rendered by `LiveBlockElement`. */
export const LiveBlockPlugin = [
  BaseLiveBlockPlugin,
  nodeView({
    component: LiveBlockElement,
    type: BaseLiveBlockPlugin.key,
  }),
];

export const LiveBlockKit = [LiveBlockPlugin];
