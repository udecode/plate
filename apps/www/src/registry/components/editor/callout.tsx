'use client';

import { cn } from 'cn';
import {
  BanIcon,
  CheckIcon,
  CircleIcon,
  LightbulbIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  PaletteIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  StickyNoteIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type {
  CalloutAction,
  CalloutElement as CalloutNode,
} from 'platejs/callout';
import { CalloutPlugin } from 'platejs/callout/react';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';

import { EmojiPicker } from './emoji-picker';
import {
  ColorDropdownMenuItems,
  DEFAULT_BACKGROUND_COLORS,
} from './font-color-toolbar-button';

const EMOJI_FONT_FAMILY =
  '"Apple Color Emoji", "Segoe UI Emoji", NotoColorEmoji, "Noto Color Emoji", "Segoe UI Symbol", "Android Emoji", EmojiSymbols';

/** Runtime presentation state for a single workflow callout action button. */
export type CalloutActionRuntimeState = Readonly<{
  confirmMessage?: string;
  disabled?: boolean;
  disabledReason?: string;
  message?: string;
  requireConfirm?: boolean;
  status?: 'completed' | 'denied' | 'failed' | 'idle' | 'running';
}>;

/** Payload passed when a user invokes a workflow callout action button. */
export type CalloutActionInvocation = Readonly<{
  action: CalloutAction;
  calloutId: string;
  element: CalloutNode;
}>;

/** Callback invoked when an enabled workflow callout action is confirmed and triggered. */
export type CalloutActionHandler = (
  invocation: CalloutActionInvocation
) => Promise<void> | void;

type CalloutActionContextValue = Readonly<{
  getActionState?: (
    calloutId: string,
    action: CalloutAction
  ) => CalloutActionRuntimeState | undefined;
  mode?: 'author' | 'run';
  onAction?: CalloutActionHandler;
}>;

const CalloutActionContext =
  React.createContext<CalloutActionContextValue | null>(null);

/** Connects clickable workflow callout action buttons to a host or run-view controller. */
export function CalloutActionProvider({
  children,
  getActionState,
  mode,
  onAction,
}: Readonly<{
  children: React.ReactNode;
  getActionState?: CalloutActionContextValue['getActionState'];
  mode?: 'author' | 'run';
  onAction?: CalloutActionHandler;
}>) {
  const value = React.useMemo<CalloutActionContextValue>(
    () => ({ getActionState, mode, onAction }),
    [getActionState, mode, onAction]
  );

  return (
    <CalloutActionContext.Provider value={value}>
      {children}
    </CalloutActionContext.Provider>
  );
}

type CalloutVariant = {
  className: string;
  icon: React.ReactNode;
  label: string;
  menuIcon: React.ReactNode;
  value: 'caution' | 'important' | 'note' | 'tip' | 'warning';
};

const CALLOUT_VARIANTS: readonly CalloutVariant[] = [
  {
    className: 'border border-blue-500/20 bg-blue-500/10',
    icon: (
      <StickyNoteIcon
        aria-hidden
        className="size-[1em] text-blue-600 dark:text-blue-400"
      />
    ),
    label: 'Note',
    menuIcon: <StickyNoteIcon className="text-blue-600 dark:text-blue-400" />,
    value: 'note',
  },
  {
    className: 'border border-green-500/20 bg-green-500/10',
    icon: (
      <LightbulbIcon
        aria-hidden
        className="size-[1em] text-green-600 dark:text-green-400"
      />
    ),
    label: 'Tip',
    menuIcon: <LightbulbIcon className="text-green-600 dark:text-green-400" />,
    value: 'tip',
  },
  {
    className: 'border border-violet-500/20 bg-violet-500/10',
    icon: (
      <MessageSquareTextIcon
        aria-hidden
        className="size-[1em] text-violet-600 dark:text-violet-400"
      />
    ),
    label: 'Important',
    menuIcon: (
      <MessageSquareTextIcon className="text-violet-600 dark:text-violet-400" />
    ),
    value: 'important',
  },
  {
    className: 'border border-amber-500/20 bg-amber-500/10',
    icon: (
      <TriangleAlertIcon
        aria-hidden
        className="size-[1em] text-amber-600 dark:text-amber-400"
      />
    ),
    label: 'Warning',
    menuIcon: (
      <TriangleAlertIcon className="text-amber-600 dark:text-amber-400" />
    ),
    value: 'warning',
  },
  {
    className: 'border border-red-500/20 bg-red-500/10',
    icon: (
      <BanIcon
        aria-hidden
        className="size-[1em] text-red-600 dark:text-red-400"
      />
    ),
    label: 'Caution',
    menuIcon: <BanIcon className="text-red-600 dark:text-red-400" />,
    value: 'caution',
  },
];

// `info`, `success` and `error` are common aliases outside GFM alerts.
const VARIANT_BY_NAME = new Map<string, CalloutVariant>([
  ...CALLOUT_VARIANTS.map((variant) => [variant.value, variant] as const),
  ['info', CALLOUT_VARIANTS[0]],
  ['success', CALLOUT_VARIANTS[1]],
  ['error', CALLOUT_VARIANTS[4]],
]);

const MAX_CALLOUT_ACTIONS = 16;
const MAX_ACTION_LABEL_LEN = 120;
const MAX_ACTION_KIND_LEN = 64;
const MAX_ACTION_CONFIRM_LEN = 500;

const slugifyActionId = (label: string, existing: readonly CalloutAction[]) => {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'action';
  const taken = new Set(existing.map((item) => item.id.trim()));

  if (!taken.has(base)) return base;

  for (let i = 2; i <= 99; i += 1) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }

  return `${base}-${Date.now().toString(36)}`;
};

export function CalloutElement(
  props: EditorElementProps<typeof CalloutPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const actionCtx = React.useContext(CalloutActionContext);
  const hideAuthorChrome = readOnly || actionCtx?.mode === 'run';
  const [open, setOpen] = React.useState(false);
  const [addingAction, setAddingAction] = React.useState(false);
  const [draftLabel, setDraftLabel] = React.useState('');
  const [draftKind, setDraftKind] = React.useState('workflow');
  const [draftConfirm, setDraftConfirm] = React.useState('');
  const [pendingConfirmId, setPendingConfirmId] = React.useState<string | null>(
    null
  );
  const picked = React.useRef(false);
  const variant = element.variant
    ? VARIANT_BY_NAME.get(element.variant)
    : undefined;
  const actions = element.actions ?? [];
  const calloutId = element.id ?? '';
  const pendingConfirmAction = pendingConfirmId
    ? actions.find((item) => item.id === pendingConfirmId)
    : undefined;
  const pendingConfirmRuntime = pendingConfirmAction
    ? actionCtx?.getActionState?.(calloutId, pendingConfirmAction)
    : undefined;
  const pendingConfirmDisabled = Boolean(
    pendingConfirmRuntime?.disabled ||
    pendingConfirmRuntime?.status === 'running' ||
    !actionCtx?.onAction
  );

  const commitActions = (next: readonly CalloutAction[]): boolean => {
    try {
      if (next.length === 0) {
        editor.update.nodes.unset('actions', { at: element });
        return true;
      }

      editor.update.nodes.set({ actions: next }, { at: element });
      return true;
    } catch {
      return false;
    }
  };

  const handleAddAction = (event: React.FormEvent) => {
    event.preventDefault();
    if (actions.length >= MAX_CALLOUT_ACTIONS) return;
    const label = draftLabel.trim().slice(0, MAX_ACTION_LABEL_LEN);
    if (!label) return;

    const kind = draftKind.trim().slice(0, MAX_ACTION_KIND_LEN);
    const confirm = draftConfirm.trim().slice(0, MAX_ACTION_CONFIRM_LEN);
    const nextAction: CalloutAction = {
      ...(confirm ? { confirm } : {}),
      id: slugifyActionId(label, actions),
      ...(kind ? { kind } : {}),
      label,
    };

    if (!commitActions([...actions, nextAction])) return;
    setDraftLabel('');
    setDraftConfirm('');
    setAddingAction(false);
  };

  const handleInvoke = (action: CalloutAction) => {
    if (!actionCtx?.onAction) return;
    const runtime = actionCtx.getActionState?.(calloutId, action);
    if (runtime?.disabled || runtime?.status === 'running') return;

    const needsConfirm = Boolean(action.confirm || runtime?.requireConfirm);
    if (needsConfirm) {
      // Opening or re-clicking the trigger button only shows/keeps the inline prompt;
      // only the explicit Confirm button dispatches.
      setPendingConfirmId(action.id);
      return;
    }

    setPendingConfirmId(null);
    void actionCtx.onAction({ action, calloutId, element });
  };

  const handleConfirm = (action: CalloutAction) => {
    if (!actionCtx?.onAction) return;
    const runtime = actionCtx.getActionState?.(calloutId, action);
    if (runtime?.disabled || runtime?.status === 'running') return;

    setPendingConfirmId(null);
    void actionCtx.onAction({ action, calloutId, element });
  };

  return (
    <EditorElement
      {...props}
      className={cn(
        'group/callout relative my-2 rounded-md p-4 ps-3',
        variant ? variant.className : 'bg-muted'
      )}
      style={{
        backgroundColor: element.backgroundColor,
      }}
      attributes={{
        ...props.attributes,
        'data-editor-open-context-menu': true,
      }}
    >
      <div className="flex w-full items-start gap-[0.625em]">
        <div className="mt-1 flex h-[1lh] shrink-0 items-center justify-center">
          <EmojiPicker
            onEmojiSelect={(icon) => {
              if (hideAuthorChrome) return;
              editor.update.nodes.set({ icon }, { at: element });
            }}
          >
            <Button
              aria-label="Choose callout icon"
              disabled={hideAuthorChrome}
              size="icon-sm"
              variant="ghost"
              className="size-[1.5em] shrink-0 p-0 text-[1.125em] leading-none select-none hover:bg-muted-foreground/15 disabled:opacity-100"
              style={{ fontFamily: EMOJI_FONT_FAMILY }}
              contentEditable={false}
            >
              <span
                aria-hidden="true"
                className="inline-flex items-center justify-center leading-none"
              >
                {element.icon || (variant ? variant.icon : '💡')}
              </span>
            </Button>
          </EmojiPicker>
        </div>
        <div
          className={cn(
            'not-prose min-w-0 flex-1',
            !hideAuthorChrome && 'pe-6'
          )}
        >
          {props.children}

          {(actions.length > 0 || addingAction) && (
            <div
              className="mt-3 flex flex-col gap-2 select-none"
              contentEditable={false}
              data-slot="callout-actions"
            >
              {actions.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {actions.map((action) => {
                    const runtime = actionCtx?.getActionState?.(
                      calloutId,
                      action
                    );
                    const status = runtime?.status ?? 'idle';
                    const isRunning = status === 'running';
                    const isDisabled =
                      isRunning ||
                      Boolean(runtime?.disabled) ||
                      (actionCtx?.mode === 'run' && !actionCtx.onAction);

                    return (
                      <div
                        key={action.id}
                        className="inline-flex items-center gap-1"
                        data-action-id={action.id}
                        data-slot="callout-action"
                        data-state={status}
                      >
                        <Button
                          aria-disabled={isDisabled || undefined}
                          disabled={isDisabled}
                          size="sm"
                          title={runtime?.disabledReason ?? runtime?.message}
                          type="button"
                          variant={
                            status === 'completed'
                              ? 'outline'
                              : action.confirm
                                ? 'default'
                                : 'secondary'
                          }
                          className="h-7 gap-1.5 text-xs"
                          onClick={(event) => {
                            event.preventDefault();
                            handleInvoke(action);
                          }}
                          onMouseDown={(event) => {
                            if (!hideAuthorChrome) {
                              event.preventDefault();
                            }
                          }}
                        >
                          {status === 'running' ? (
                            <Loader2Icon className="size-3.5 animate-spin" />
                          ) : status === 'completed' ? (
                            <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : status === 'failed' || status === 'denied' ? (
                            <TriangleAlertIcon className="size-3.5 text-destructive" />
                          ) : (
                            <PlayIcon className="size-3" />
                          )}
                          <span>{action.label}</span>
                        </Button>

                        {!hideAuthorChrome && (
                          <Button
                            aria-label={`Remove ${action.label}`}
                            className="size-6 p-0 text-muted-foreground hover:text-destructive"
                            size="icon"
                            type="button"
                            variant="ghost"
                            onClick={(event) => {
                              event.preventDefault();
                              commitActions(
                                actions.filter((item) => item.id !== action.id)
                              );
                            }}
                            onMouseDown={(event) => {
                              event.preventDefault();
                            }}
                          >
                            <Trash2Icon className="size-3" />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {actions.map((action) => {
                const runtime = actionCtx?.getActionState?.(calloutId, action);
                const note = runtime?.disabledReason ?? runtime?.message;

                if (!note) return null;

                return (
                  <p
                    key={`${action.id}-note`}
                    className={cn(
                      'text-xs',
                      runtime?.status === 'failed' ||
                        runtime?.status === 'denied'
                        ? 'text-destructive'
                        : 'text-muted-foreground'
                    )}
                    role="status"
                  >
                    <span className="font-medium">{action.label}:</span> {note}
                  </p>
                );
              })}

              {pendingConfirmAction && (
                <div
                  aria-label={`Confirm ${pendingConfirmAction.label}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background/95 px-3 py-2 text-xs shadow-xs"
                  data-slot="callout-action-confirm"
                  role="alert"
                >
                  <span className="text-foreground">
                    {pendingConfirmAction.confirm ??
                      pendingConfirmRuntime?.confirmMessage ??
                      `Confirm "${pendingConfirmAction.label}"?`}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => setPendingConfirmId(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      disabled={pendingConfirmDisabled}
                      size="sm"
                      type="button"
                      variant="default"
                      className="h-6 px-2 text-xs"
                      onClick={() => handleConfirm(pendingConfirmAction)}
                    >
                      Confirm
                    </Button>
                  </div>
                </div>
              )}

              {addingAction && !hideAuthorChrome && (
                <form
                  className="flex flex-wrap items-center gap-2 rounded-md border bg-background/95 p-2 text-xs"
                  data-slot="callout-action-editor"
                  onSubmit={handleAddAction}
                >
                  <input
                    aria-label="Action label"
                    className="h-7 min-w-36 flex-1 rounded border bg-background px-2 text-xs"
                    maxLength={MAX_ACTION_LABEL_LEN}
                    placeholder="Button label (e.g. Trigger rollback)"
                    value={draftLabel}
                    onChange={(event) => setDraftLabel(event.target.value)}
                  />
                  <input
                    aria-label="Action kind"
                    className="h-7 w-28 rounded border bg-background px-2 text-xs"
                    maxLength={MAX_ACTION_KIND_LEN}
                    placeholder="Kind"
                    value={draftKind}
                    onChange={(event) => setDraftKind(event.target.value)}
                  />
                  <input
                    aria-label="Confirmation prompt"
                    className="h-7 min-w-44 flex-1 rounded border bg-background px-2 text-xs"
                    maxLength={MAX_ACTION_CONFIRM_LEN}
                    placeholder="Optional confirm prompt"
                    value={draftConfirm}
                    onChange={(event) => setDraftConfirm(event.target.value)}
                  />
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() => setAddingAction(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      disabled={
                        !draftLabel.trim() ||
                        actions.length >= MAX_CALLOUT_ACTIONS
                      }
                      size="sm"
                      type="submit"
                      className="h-7 px-2 text-xs"
                    >
                      Add
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      {!hideAuthorChrome && (
        <div
          className={cn(
            'absolute end-1.5 top-1.5 opacity-0 transition-opacity select-none group-focus-within/callout:opacity-100 group-hover/callout:opacity-100',
            open && 'opacity-100'
          )}
          contentEditable={false}
        >
          <DropdownMenu
            open={open}
            onOpenChange={(next) => {
              if (next) picked.current = false;
              setOpen(next);
            }}
            modal={false}
          >
            <DropdownMenuTrigger>
              <Button
                aria-label="Callout appearance"
                variant="ghost"
                className="size-6 p-1 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground"
              >
                <PaletteIcon />
              </Button>
            </DropdownMenuTrigger>

            <DropdownMenuContent
              className="min-w-0"
              align="end"
              onFinalFocus={(event) => {
                if (!picked.current || !editor.read.selection()) return;

                event.preventDefault();
                editor.api.dom.focus();
              }}
            >
              <DropdownMenuRadioGroup
                value={variant?.value ?? 'default'}
                onValueChange={(value) => {
                  picked.current = true;
                  const next = CALLOUT_VARIANTS.find(
                    (item) => item.value === value
                  );

                  if (next) {
                    editor.update.nodes.set(
                      { variant: next.value },
                      { at: element }
                    );
                  } else {
                    editor.update.nodes.unset('variant', { at: element });
                  }
                }}
              >
                <DropdownMenuRadioItem
                  className="min-w-[160px]"
                  value="default"
                >
                  <CircleIcon />
                  Default
                </DropdownMenuRadioItem>
                {CALLOUT_VARIANTS.map((item) => (
                  <DropdownMenuRadioItem
                    key={item.value}
                    className="min-w-[160px]"
                    value={item.value}
                  >
                    {item.menuIcon}
                    {item.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>

              <DropdownMenuSeparator />
              <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground select-none">
                Background
              </div>
              <ColorDropdownMenuItems
                className="px-2 pb-1"
                color={element.backgroundColor}
                colors={DEFAULT_BACKGROUND_COLORS}
                label="Background"
                updateColor={(backgroundColor) => {
                  picked.current = true;
                  editor.update.nodes.set({ backgroundColor }, { at: element });
                  setOpen(false);
                }}
              />

              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  picked.current = true;
                  setAddingAction(true);
                  setOpen(false);
                }}
              >
                <PlusIcon />
                Add workflow action
              </DropdownMenuItem>

              {(element.icon ||
                element.backgroundColor ||
                actions.length > 0) && <DropdownMenuSeparator />}
              {element.icon && (
                <DropdownMenuItem
                  onSelect={() => {
                    picked.current = true;
                    editor.update.nodes.unset('icon', { at: element });
                  }}
                >
                  <RotateCcwIcon />
                  Reset icon
                </DropdownMenuItem>
              )}
              {element.backgroundColor && (
                <DropdownMenuItem
                  onSelect={() => {
                    picked.current = true;
                    editor.update.nodes.unset('backgroundColor', {
                      at: element,
                    });
                  }}
                >
                  <RotateCcwIcon />
                  Reset background
                </DropdownMenuItem>
              )}
              {actions.length > 0 && (
                <DropdownMenuItem
                  onSelect={() => {
                    picked.current = true;
                    editor.update.nodes.unset('actions', { at: element });
                  }}
                >
                  <Trash2Icon />
                  Clear workflow actions
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </EditorElement>
  );
}

export const CalloutKit = [
  CalloutPlugin.configure({ component: CalloutElement }),
];
