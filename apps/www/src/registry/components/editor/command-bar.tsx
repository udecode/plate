'use client';

import { ArrowLeftIcon, CheckIcon } from 'lucide-react';
import {
  type Anchor,
  definePlugin,
  ends,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  keymap,
  pluginStoreFacet,
  provide,
  rangeOf,
  select,
  selectionOf,
  span,
  type Span,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  isHotkey,
  resolveWindow,
} from 'platejs/dom';
import {
  slotView,
  type Editor,
  type SlotProps,
  useEditor,
  usePluginStore,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/registry/components/editor/command';
import { isEditorPreviewMode } from '@/registry/lib/editor-facets';

import { CommandArgumentForm } from './command-argument-popover';
import type { CommandArgument } from './command-arguments';
import type { MentionSourceItem } from './mention';
import {
  getAvailableSlashGroups,
  recordSlashColor,
  runSlashItem,
  type SlashMenuItem,
  SlashPlugin,
} from './slash';

export type CommandBarAction = {
  arguments?: readonly CommandArgument[];
  description?: string;
  group?: string;
  icon?: React.ReactNode | (() => React.ReactNode);
  id: string;
  keywords?: readonly string[];
  label: string;
  shortcut?: string;
  onRun: (args: Record<string, string>) => void;
};

/** Plugin-configured action whose icon is a render function so `initialState` stays data-only in React 19 dev mode. */
export type EditorCommandBarAction = Omit<CommandBarAction, 'icon'> & {
  icon?: () => React.ReactNode;
};

const renderCommandIcon = (icon?: React.ReactNode | (() => React.ReactNode)) =>
  typeof icon === 'function' ? icon() : icon;

const EMPTY_BAR_COMMANDS: readonly CommandBarAction[] = [];
const EMPTY_BAR_ITEMS: readonly MentionSourceItem[] = [];

const groupCommandBarActions = <T extends { group?: string }>(
  commands: readonly T[]
) => {
  const map = new Map<string, T[]>();

  for (const command of commands) {
    const group = command.group ?? 'Commands';
    const list = map.get(group) ?? [];

    list.push(command);
    map.set(group, list);
  }

  return Array.from(map.entries());
};

/**
 * Raycast-style standalone command palette (`Cmd+K` by default, bubble-phase
 * honoring `event.defaultPrevented` so editor shortcuts such as Link's `mod+k`
 * stay collision-free). Renders `<CommandArgumentForm>` as a sibling
 * replacement for `<Command>` so command navigation never hijacks form input keys.
 */
export function CommandBar({
  attachedRefs,
  commands = EMPTY_BAR_COMMANDS,
  description = 'Search commands and context items',
  items = EMPTY_BAR_ITEMS,
  open: controlledOpen,
  placeholder = 'Type a command or search…',
  shortcut = 'mod+k',
  title = 'Command Bar',
  onOpenChange,
  onSelectItem,
}: {
  /** Refs already attached to the draft; their items show an `Attached` badge. */
  attachedRefs?: ReadonlySet<string>;
  commands?: readonly CommandBarAction[];
  description?: string;
  /** Optional `@` context items offered for quick attachment from the palette. */
  items?: readonly MentionSourceItem[];
  open?: boolean;
  placeholder?: string;
  /** Global bubble-phase shortcut (`null` disables). Defaults to `'mod+k'`. */
  shortcut?: string | null;
  title?: string;
  onOpenChange?: (open: boolean) => void;
  onSelectItem?: (item: MentionSourceItem) => void;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const [pending, setPending] = React.useState<CommandBarAction | null>(null);

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!next) setPending(null);
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange]
  );

  React.useEffect(() => {
    if (!open || !pending) return undefined;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKeyEvent(event)) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      setPending(null);
    };

    window.addEventListener('keydown', handleEscape, true);

    return () => {
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [open, pending]);

  const onToggleShortcut = React.useEffectEvent(() => {
    setOpen(!open);
  });

  React.useEffect(() => {
    if (!shortcut) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.repeat ||
        event.defaultPrevented ||
        isComposingKeyEvent(event)
      ) {
        return;
      }
      if (!isHotkey(shortcut, event)) return;

      event.preventDefault();
      onToggleShortcut();
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [shortcut]);

  const groupedCommands = React.useMemo(
    () => groupCommandBarActions(commands),
    [commands]
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="overflow-hidden p-0 sm:max-w-lg"
        data-slot="command-bar-dialog"
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div
          onKeyDownCapture={(event) => {
            if (event.key === 'Escape' && pending) {
              event.preventDefault();
              event.stopPropagation();
              setPending(null);
            }
          }}
        >
          {pending?.arguments ? (
            <div className="p-4" data-slot="command-bar-arguments">
              <button
                className="mb-3 inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                type="button"
                onClick={() => setPending(null)}
              >
                <ArrowLeftIcon className="size-3.5" />
                Back to commands
              </button>
              <CommandArgumentForm
                key={pending.id}
                arguments={pending.arguments}
                description={pending.description}
                title={pending.label}
                onCancel={() => setPending(null)}
                onSubmit={(values) => {
                  const chosen = pending;

                  setOpen(false);
                  chosen.onRun(values);
                }}
              />
            </div>
          ) : (
            <Command>
              <CommandInput placeholder={placeholder} />
              <CommandEmpty>No results found.</CommandEmpty>
              <CommandList>
                {groupedCommands.map(([group, groupCommands]) => (
                  <CommandGroup key={group} heading={group}>
                    {groupCommands.map((command) => (
                      <CommandItem
                        key={command.id}
                        keywords={[
                          command.id,
                          ...(command.description ? [command.description] : []),
                          ...(command.keywords ?? []),
                        ]}
                        label={command.label}
                        value={`${command.label} ${command.id}`}
                        onSelect={() => {
                          if (command.arguments?.length) {
                            setPending(command);
                          } else {
                            setOpen(false);
                            command.onRun({});
                          }
                        }}
                      >
                        {command.icon ? (
                          <span className="shrink-0 text-muted-foreground">
                            {renderCommandIcon(command.icon)}
                          </span>
                        ) : null}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate">{command.label}</span>
                            {command.arguments?.length ? (
                              <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                                {command.arguments
                                  .map((arg) => arg.name)
                                  .join(' · ')}
                              </span>
                            ) : null}
                          </div>
                          {command.description ? (
                            <div className="truncate text-xs text-muted-foreground">
                              {command.description}
                            </div>
                          ) : null}
                        </div>
                        {command.shortcut ? (
                          <CommandShortcut>{command.shortcut}</CommandShortcut>
                        ) : null}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}

                {items.length > 0 && onSelectItem ? (
                  <CommandGroup heading="Attach context">
                    {items.map((item) => (
                      <CommandItem
                        key={item.ref}
                        keywords={[
                          item.ref,
                          ...(item.group ? [item.group] : []),
                          ...(item.description ? [item.description] : []),
                          ...(item.keywords ?? []),
                        ]}
                        label={item.label}
                        value={`${item.label} ${item.ref}`}
                        onSelect={() => {
                          setOpen(false);
                          onSelectItem(item);
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate">{item.label}</div>
                          {item.description ? (
                            <div className="truncate text-xs text-muted-foreground">
                              {item.description}
                            </div>
                          ) : null}
                        </div>
                        {attachedRefs?.has(item.ref) ? (
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-xs leading-none font-medium text-primary"
                            data-slot="command-attached"
                          >
                            <CheckIcon className="size-3 text-primary" />
                            Attached
                          </span>
                        ) : null}
                        {item.group ? (
                          <CommandShortcut>{item.group}</CommandShortcut>
                        ) : null}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}
              </CommandList>
            </Command>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type CommandBarRequest = {
  anchor: Anchor | null;
  host: HTMLElement | null;
};

const captureSelectionAnchor = (editor: Editor): Anchor | null => {
  const selRange = rangeOf(selectionOf(editor));

  return selRange ? editor.doc.anchor(selRange) : null;
};

const resolveSelectionAnchor = (
  editor: Editor,
  anchor: Anchor | null | undefined
): Span | null => {
  if (!anchor) return null;
  const mapping = editor.doc.locate(anchor);
  if (mapping.conflicts.length > 0 || mapping.pieces.length === 0) return null;
  const first = mapping.pieces[0];
  const last = mapping.pieces.at(-1) ?? first;
  return span(first.anchor.pos, last.focus.pos, ends(first).root);
};

export const EditorCommandBar = ({ mounted }: SlotProps) => {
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
  const editor = useEditor();
  const modelEditor = useEditor();
  const request = useViewStore(CommandBarPlugin, 'request');
  const open = useViewStore(
    CommandBarPlugin,
    (state) =>
      state.request !== null &&
      (state.request.host === null ||
        editableRef.current === state.request.host)
  );
  const extraCommands = usePluginStore(
    CommandBarPlugin,
    (state) => state.commands
  );
  const slashInstalled = hasPlugin(editor, SlashPlugin);

  React.useEffect(() => {
    const hostEl = editableRef.current;

    return () => {
      if (
        hostEl !== null &&
        hasPlugin(editor, CommandBarPlugin) &&
        getPluginViewStore(editor, CommandBarPlugin).get('request')?.host ===
          hostEl
      ) {
        closeCommandBar(editor);
      }
    };
  }, [editableRef, editor]);

  const [pendingSlash, setPendingSlash] = React.useState<SlashMenuItem | null>(
    null
  );
  const [pendingCustom, setPendingCustom] =
    React.useState<CommandBarAction | null>(null);
  const skipFocusRestoreRef = React.useRef(false);

  const closeDialog = React.useCallback(() => {
    const shouldFocus = !skipFocusRestoreRef.current;

    skipFocusRestoreRef.current = false;
    setPendingSlash(null);
    setPendingCustom(null);
    closeCommandBar(editor);

    if (shouldFocus) {
      requestAnimationFrame(() => {
        focusEditor(editor);
      });
    }
  }, [editor]);

  const slashGroups = React.useMemo(() => {
    if (!open) return [];

    const appItems = slashInstalled
      ? (getPluginStore(editor, SlashPlugin).get('items') as Parameters<
          typeof getAvailableSlashGroups
        >[1])
      : [];

    return getAvailableSlashGroups(editor, appItems);
  }, [editor, open, slashInstalled]);

  const mergedGroups = React.useMemo(() => {
    const extraByGroup = new Map(groupCommandBarActions(extraCommands));
    const result: Array<{
      extra: readonly EditorCommandBarAction[];
      group: string;
      slash: readonly SlashMenuItem[];
    }> = [];

    for (const { group, items } of slashGroups) {
      const matchingExtra = extraByGroup.get(group) ?? [];

      extraByGroup.delete(group);
      result.push({ extra: matchingExtra, group, slash: items });
    }

    for (const [group, items] of extraByGroup) {
      result.push({ extra: items, group, slash: [] });
    }

    return result;
  }, [extraCommands, slashGroups]);

  const restoreAnchorSelection = () => {
    const range = resolveSelectionAnchor(editor, request?.anchor);

    if (range && !editor.readOnly && !isEditorPreviewMode(editor)) {
      editor.update(
        (tx) => {
          select(tx, range);
        },
        { save: false }
      );
    }
  };

  const runItem = (item: SlashMenuItem, args?: Record<string, string>) =>
    editor.updateResult((tx) => {
      if (!runSlashItem(editor, tx, item, args)) tx.refuse('slash-refused');
    }).status !== 'refused';

  const hasPending = Boolean(pendingSlash || pendingCustom);

  React.useEffect(() => {
    if (!open || !hasPending) return undefined;

    const ownerWindow =
      resolveWindow(editor) ?? (typeof window === 'undefined' ? null : window);

    if (!ownerWindow) return undefined;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKeyEvent(event)) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      setPendingSlash(null);
      setPendingCustom(null);
    };

    ownerWindow.addEventListener('keydown', handleEscape, true);

    return () => {
      ownerWindow.removeEventListener('keydown', handleEscape, true);
    };
  }, [editor, hasPending, open]);

  if (!open) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeDialog();
      }}
    >
      <DialogContent
        className="overflow-hidden p-0 sm:max-w-lg"
        data-slot="editor-command-bar-dialog"
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Editor Command Bar</DialogTitle>
          <DialogDescription>
            Run document commands and insert blocks
          </DialogDescription>
        </DialogHeader>

        <div
          onKeyDownCapture={(event) => {
            if (event.key === 'Escape' && hasPending) {
              event.preventDefault();
              event.stopPropagation();
              setPendingSlash(null);
              setPendingCustom(null);
            }
          }}
        >
          {pendingSlash?.arguments ? (
            <div className="p-4" data-slot="command-bar-arguments">
              <button
                className="mb-3 inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                type="button"
                onClick={() => setPendingSlash(null)}
              >
                <ArrowLeftIcon className="size-3.5" />
                Back to commands
              </button>
              <CommandArgumentForm
                arguments={pendingSlash.arguments}
                description={pendingSlash.description}
                title={pendingSlash.label}
                onCancel={() => setPendingSlash(null)}
                onSubmit={(values) => {
                  const chosen = pendingSlash;

                  if (chosen.focusEditor === false) {
                    skipFocusRestoreRef.current = true;
                  }
                  restoreAnchorSelection();
                  closeDialog();
                  runItem(chosen, values);
                }}
              />
            </div>
          ) : pendingCustom?.arguments ? (
            <div className="p-4" data-slot="command-bar-arguments">
              <button
                className="mb-3 inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                type="button"
                onClick={() => setPendingCustom(null)}
              >
                <ArrowLeftIcon className="size-3.5" />
                Back to commands
              </button>
              <CommandArgumentForm
                arguments={pendingCustom.arguments}
                description={pendingCustom.description}
                title={pendingCustom.label}
                onCancel={() => setPendingCustom(null)}
                onSubmit={(values) => {
                  const chosen = pendingCustom;

                  restoreAnchorSelection();
                  closeDialog();
                  chosen.onRun(values);
                }}
              />
            </div>
          ) : (
            <Command>
              <CommandInput placeholder="Run an editor command…" />
              <CommandEmpty>No commands available.</CommandEmpty>
              <CommandList>
                {mergedGroups.map(({ extra, group, slash }) => (
                  <CommandGroup key={group} heading={group}>
                    {slash.map((item) => (
                      <CommandItem
                        key={`slash:${item.label}`}
                        keywords={[
                          group,
                          ...(item.description ? [item.description] : []),
                          ...(item.keywords ?? []),
                        ]}
                        label={item.label}
                        value={`${item.label} ${group}`}
                        onSelect={() => {
                          if (item.arguments?.length) {
                            setPendingSlash(item);

                            return;
                          }
                          if (item.focusEditor === false) {
                            skipFocusRestoreRef.current = true;
                          }
                          restoreAnchorSelection();
                          closeDialog();
                          if (item.onSelect) {
                            if (!runItem(item)) return;
                            recordSlashColor(editor, modelEditor, item);
                          }
                          if (!isEditorPreviewMode(editor)) {
                            item.onClick?.(editor);
                          }
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background text-muted-foreground shadow-2xs dark:bg-background/60 [&_svg:not([class*='size-'])]:size-3.5"
                          data-slot="command-item-icon"
                        >
                          {item.icon}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {group === 'Turn into' &&
                            item.label.startsWith('Turn into ') ? (
                              <span className="truncate">
                                <span className="sr-only">Turn into </span>
                                {item.label.slice('Turn into '.length)}
                              </span>
                            ) : (
                              <span className="truncate">{item.label}</span>
                            )}
                            {item.arguments?.length ? (
                              <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                                {item.arguments
                                  .map((arg) => arg.name)
                                  .join(' · ')}
                              </span>
                            ) : null}
                          </div>
                          {item.description ? (
                            <div className="truncate text-xs text-muted-foreground">
                              {item.description}
                            </div>
                          ) : null}
                        </div>
                        {item.shortcut ? (
                          <CommandShortcut>{item.shortcut}</CommandShortcut>
                        ) : null}
                      </CommandItem>
                    ))}
                    {extra.map((command) => {
                      const icon = renderCommandIcon(command.icon);

                      return (
                        <CommandItem
                          key={`command:${command.id}`}
                          keywords={[
                            group,
                            command.id,
                            ...(command.description
                              ? [command.description]
                              : []),
                            ...(command.keywords ?? []),
                          ]}
                          label={command.label}
                          value={`${command.label} ${command.id}`}
                          onSelect={() => {
                            if (command.arguments?.length) {
                              setPendingCustom(command);

                              return;
                            }
                            restoreAnchorSelection();
                            closeDialog();
                            command.onRun({});
                          }}
                        >
                          {icon != null && icon !== false ? (
                            <span
                              aria-hidden="true"
                              className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background text-muted-foreground shadow-2xs dark:bg-background/60 [&_svg:not([class*='size-'])]:size-3.5"
                              data-slot="command-item-icon"
                            >
                              {icon}
                            </span>
                          ) : null}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate">{command.label}</span>
                              {command.arguments?.length ? (
                                <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                                  {command.arguments
                                    .map((arg) => arg.name)
                                    .join(' · ')}
                                </span>
                              ) : null}
                            </div>
                            {command.description ? (
                              <div className="truncate text-xs text-muted-foreground">
                                {command.description}
                              </div>
                            ) : null}
                          </div>
                          {command.shortcut ? (
                            <CommandShortcut>
                              {command.shortcut}
                            </CommandShortcut>
                          ) : null}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ))}
              </CommandList>
            </Command>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

/** Closes the command bar in `editor`'s active view. */
export function closeCommandBar(editor: Editor): void {
  if (!hasPlugin(editor, CommandBarPlugin)) return;
  const viewStore = getPluginViewStore(editor, CommandBarPlugin);
  viewStore?.set({ request: null });
}

/** Opens the command bar in `editor`'s active view. */
export function openCommandBar(editor: Editor): void {
  if (editor.readOnly) return;
  if (!hasPlugin(editor, CommandBarPlugin)) return;
  const viewStore = getPluginViewStore(editor, CommandBarPlugin);
  viewStore?.set({
    request: {
      anchor: captureSelectionAnchor(editor),
      host: getEditableElement(editor),
    },
  });
}

/** Toggles the command bar in `editor`'s active view. */
export function toggleCommandBar(editor: Editor): void {
  if (!hasPlugin(editor, CommandBarPlugin)) return;
  const viewStore = getPluginViewStore(editor, CommandBarPlugin);
  if (viewStore?.get('request')) {
    closeCommandBar(editor);
  } else {
    openCommandBar(editor);
  }
}

/**
 * Document-level command palette plugin defaulting to `mod+shift+k` so
 * `LinkPlugin`'s `mod+k` stays collision-free. Stores its open request and
 * selection anchor in `initialViewState` so each mounted view stays isolated.
 */
export const CommandBarPlugin = definePlugin({
  key: 'commandBar',
  build: () => [
    provide(pluginStoreFacet, {
      initialState: {
        commands: [] as readonly EditorCommandBarAction[],
      },
      initialViewState: (): { request: CommandBarRequest | null } => ({
        request: null,
      }),
      key: 'commandBar',
    }),
    slotView('afterEditable', EditorCommandBar),
    keymap('commandBar', {
      open: {
        handler: ({ editor }) => {
          toggleCommandBar(editor);
        },
        keys: 'mod+shift+k',
      },
    }),
  ],
});

export const CommandBarKit = [CommandBarPlugin];
