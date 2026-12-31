'use client';

import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import {
  deleteRange,
  ends,
  mentionInsert,
  select,
  span,
  type Span,
} from 'platejs';
import type { PromptEditorItem } from 'platejs/agent/prompt';
import { type ComboboxCompletion, useEditor } from 'platejs/react';
import * as React from 'react';

import { matchParameterizedCommand } from './command-arguments';
import {
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from './inline-combobox';
import {
  DEFAULT_SEARCH_TIMEOUT_MS,
  EMPTY_COMMANDS,
  EMPTY_ITEMS,
  EMPTY_SOURCES,
  type PromptCommand,
  PromptEditorRuntimeContext,
} from './prompt-editor-types';
import { usePromptAsyncSearch } from './use-prompt-async-search';

export function PromptEditorOptions({
  activeSourceRef,
  drillSourceRef,
  drillState,
  queryRef,
  setDrillState,
}: {
  activeSourceRef: React.RefObject<string | null>;
  drillSourceRef: React.RefObject<((sourceId: string) => void) | null>;
  drillState: { anchorKey: string; sourceId: string } | null;
  queryRef: React.RefObject<string>;
  setDrillState: React.Dispatch<
    React.SetStateAction<{ anchorKey: string; sourceId: string } | null>
  >;
}) {
  const editor = useEditor();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const items = runtime?.items ?? EMPTY_ITEMS;
  const sources = runtime?.sources ?? EMPTY_SOURCES;
  const searchTimeoutMs = runtime?.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const hasMatch = Boolean(match);
  const anchorKey = match
    ? `${ends(match.range).root ?? ''}:${match.range.anchor.pos}`
    : '';
  const activeSourceId =
    drillState && drillState.anchorKey === anchorKey
      ? drillState.sourceId
      : null;

  React.useLayoutEffect(() => {
    activeSourceRef.current = activeSourceId;
    queryRef.current = query;
  }, [activeSourceId, activeSourceRef, query, queryRef]);

  React.useEffect(() => {
    if (!hasMatch) setDrillState(null);
  }, [hasMatch, setDrillState]);

  const { combinedItems, isSearching } = usePromptAsyncSearch({
    activeSourceId,
    query,
    recordResolvedItems: runtime?.recordResolvedItems,
    searchTimeoutMs,
    sources,
    staticItems: items,
  });

  const clearPostTriggerQuery = React.useCallback(() => {
    if (!match || !match.query) return;

    const { root } = ends(match.range);
    const startPos = Math.min(match.range.anchor.pos, match.range.focus.pos);
    const endPos = Math.max(match.range.anchor.pos, match.range.focus.pos);
    const queryStartPos = startPos + match.trigger.length;

    editor.update(
      (tx) => {
        deleteRange(tx, span(queryStartPos, endPos, root));
        select(tx, span(queryStartPos, queryStartPos, root));
      },
      { save: false }
    );
  }, [editor, match]);

  React.useLayoutEffect(() => {
    drillSourceRef.current = (sourceId: string) => {
      clearPostTriggerQuery();
      setDrillState({ anchorKey, sourceId });
    };

    return () => {
      drillSourceRef.current = null;
    };
  }, [anchorKey, clearPostTriggerQuery, drillSourceRef, setDrillState]);

  const options = React.useMemo(
    () =>
      rankOptions(
        combinedItems.map((item) => ({
          ...item,
          keywords: [
            item.ref,
            ...(item.description && item.description !== item.ref
              ? [item.description]
              : []),
            ...(item.group ? [item.group] : []),
            ...(item.keywords ?? []),
          ],
        })),
        query
      ).slice(0, 50),
    [combinedItems, query]
  );

  const activeSource = activeSourceId
    ? sources.find((source) => source.id === activeSourceId)
    : undefined;
  const showSourcePicker =
    !activeSource && sources.length > 1 && query.trim().length === 0;

  const groupedOptions = React.useMemo(() => {
    const hasGroups = options.some((item) => Boolean(item.group));

    if (!hasGroups || query.trim().length > 0 || activeSource) {
      return [{ group: undefined, items: options }];
    }

    const map = new Map<string, PromptEditorItem[]>();

    for (const item of options) {
      const key = item.group ?? '';
      const bucket = map.get(key) ?? [];

      bucket.push(item);
      map.set(key, bucket);
    }

    return Array.from(map.entries()).map(([group, groupItems]) => ({
      group: group || undefined,
      items: groupItems,
    }));
  }, [activeSource, options, query]);

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  return (
    <InlineComboboxContent
      aria-busy={isSearching || undefined}
      className="my-1.5"
      placement={comboboxPlacement}
    >
      {activeSource ? (
        <div
          className="flex items-center gap-1 border-b px-2 py-1.5 text-xs"
          data-slot="prompt-source-breadcrumb"
        >
          <button
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            type="button"
            onClick={() => setDrillState(null)}
          >
            <ChevronLeftIcon className="size-3.5 rtl:rotate-180" />
            All sources
          </button>
          <span className="text-muted-foreground">/</span>
          <span className="font-medium text-foreground">
            {activeSource.label}
          </span>
        </div>
      ) : null}

      <InlineComboboxEmpty role={isSearching ? 'status' : undefined}>
        {isSearching ? 'Searching…' : 'No results'}
      </InlineComboboxEmpty>

      {showSourcePicker ? (
        <InlineComboboxGroup>
          <InlineComboboxGroupLabel>Sources</InlineComboboxGroupLabel>
          {sources.map((source) => (
            <InlineComboboxItem
              key={`source:${source.id}`}
              complete={false}
              data-source-id={source.id}
              value={`source:${source.id}`}
              onClick={() => {
                clearPostTriggerQuery();
                setDrillState({ anchorKey, sourceId: source.id });
              }}
            >
              {source.icon ? (
                <span className="me-2 shrink-0 text-muted-foreground">
                  {source.icon}
                </span>
              ) : null}
              <span className="truncate">{source.label}</span>
              <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground rtl:rotate-180" />
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      ) : null}

      {groupedOptions.map(({ group, items: groupItems }) => (
        <InlineComboboxGroup key={group ?? 'items'}>
          {group ? (
            <InlineComboboxGroupLabel>{group}</InlineComboboxGroupLabel>
          ) : null}
          {groupItems.map((item) => (
            <InlineComboboxItem
              key={item.ref}
              className="h-auto flex-col items-start gap-0 py-1"
              onSelect={(tx) => {
                mentionInsert(
                  tx,
                  {
                    ...(item.kind ? { kind: item.kind } : {}),
                    label: item.label,
                    ref: item.ref,
                  },
                  { trailingSpace: true }
                );
              }}
            >
              <span className="max-w-full truncate">{item.label}</span>
              {item.description ? (
                <span className="max-w-full truncate text-xs text-muted-foreground max-sm:hidden">
                  {item.description}
                </span>
              ) : null}
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      ))}
    </InlineComboboxContent>
  );
}

export function PromptRefOptions() {
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const refSources = runtime?.refSources ?? EMPTY_SOURCES;
  const searchTimeoutMs = runtime?.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const query = useInlineComboboxQuery();

  const { combinedItems, isSearching } = usePromptAsyncSearch({
    query,
    recordResolvedItems: runtime?.recordResolvedItems,
    searchTimeoutMs,
    sources: refSources,
  });

  const options = React.useMemo(
    () =>
      rankOptions(
        combinedItems.map((item) => {
          const colonIdx = item.ref.indexOf(':');
          const refId = colonIdx > 0 ? item.ref.slice(colonIdx + 1) : '';

          return {
            ...item,
            keywords: [
              item.ref,
              ...(refId ? [refId] : []),
              ...(item.description && item.description !== item.ref
                ? [item.description]
                : []),
              ...(item.group ? [item.group] : []),
              ...(item.keywords ?? []),
            ],
          };
        }),
        query
      ).slice(0, 40),
    [combinedItems, query]
  );

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  // Never set `aria-busy` while 0 options match so pressing Enter on a literal
  // `#heading` or unmatched ref query is never swallowed during async search.
  return (
    <InlineComboboxContent
      aria-busy={isSearching && options.length > 0 ? true : undefined}
      className="my-1.5"
      placement={comboboxPlacement}
    >
      <InlineComboboxEmpty role={isSearching ? 'status' : undefined}>
        {isSearching ? 'Searching…' : 'No matching references'}
      </InlineComboboxEmpty>
      <InlineComboboxGroup>
        {options.map((item) => (
          <InlineComboboxItem
            key={item.ref}
            className="h-auto flex-col items-start gap-0 py-1"
            onSelect={(tx) => {
              mentionInsert(
                tx,
                {
                  kind: 'ref',
                  label: item.label,
                  ref: item.ref,
                },
                { trailingSpace: true }
              );
            }}
          >
            <span className="max-w-full truncate">#{item.label}</span>
            {item.description ? (
              <span className="max-w-full truncate text-xs text-muted-foreground">
                {item.description}
              </span>
            ) : null}
          </InlineComboboxItem>
        ))}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

export function PromptCommandOptions({
  createCommandSelect,
  onOpenParameterized,
}: {
  createCommandSelect: (command: PromptCommand) => ComboboxCompletion;
  onOpenParameterized: (
    command: PromptCommand,
    matchRange: Span,
    inlineArg: string
  ) => void;
}) {
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const commands = runtime?.commands ?? EMPTY_COMMANDS;
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();

  const { inlineArg, matched } = React.useMemo(() => {
    const ranked = rankOptions(
      commands.map((command) => ({
        ...command,
        keywords: [command.name, ...(command.keywords ?? [])],
      })),
      query
    );

    if (ranked.length > 0) return { inlineArg: '', matched: ranked };

    const paramMatch = matchParameterizedCommand(query, commands);

    if (paramMatch) {
      return {
        inlineArg: paramMatch.inlineArg,
        matched: [paramMatch.command],
      };
    }

    return { inlineArg: '', matched: EMPTY_COMMANDS };
  }, [commands, query]);

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  return (
    <InlineComboboxContent
      className="my-1.5 w-[min(22rem,calc(100vw-2rem))]"
      placement={comboboxPlacement}
    >
      <InlineComboboxEmpty>No commands</InlineComboboxEmpty>
      <InlineComboboxGroup>
        {matched.map((command) => {
          const hasArgs = Boolean(command.arguments?.length);

          return (
            <InlineComboboxItem
              key={command.name}
              className="h-auto items-start gap-2 py-1.5"
              complete={!hasArgs}
              focusEditor={!hasArgs}
              onClick={
                hasArgs
                  ? () => {
                      if (!match) return;
                      const { range } = match;
                      const resolvedInlineArg =
                        inlineArg ||
                        (matchParameterizedCommand(query, [command])
                          ?.inlineArg ??
                          '');

                      dismiss();
                      onOpenParameterized(command, range, resolvedInlineArg);
                    }
                  : undefined
              }
              onSelect={hasArgs ? undefined : createCommandSelect(command)}
            >
              {command.icon ? (
                <span className="mt-0.5 shrink-0 text-muted-foreground">
                  {command.icon}
                </span>
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{command.label}</span>
                  {command.arguments && command.arguments.length > 0 ? (
                    <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                      {command.arguments.map((arg) => arg.name).join(' · ')}
                    </span>
                  ) : null}
                </div>
                {command.description ? (
                  <div className="text-xs leading-snug whitespace-normal text-muted-foreground">
                    {command.description}
                  </div>
                ) : null}
              </div>
              {command.shortcut ? (
                <span
                  aria-hidden="true"
                  className="ms-auto shrink-0 font-mono text-xs text-muted-foreground"
                >
                  {command.shortcut}
                </span>
              ) : null}
            </InlineComboboxItem>
          );
        })}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}
