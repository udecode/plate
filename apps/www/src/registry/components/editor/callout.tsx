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
import { focusEditor, nodesUnset, selectionGet, SetNodes } from 'platejs';
import {
  type CalloutAction,
  type CalloutElement as CalloutNode,
  CalloutPlugin,
} from 'platejs/callout';
import {
  type EditorElementProps,
  EditorElement,
  useComposedRef,
  useEditorOverlay,
  useEditorReadOnly,
  useForeignSurface,
  nodeView,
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
import { observeResize } from '@/registry/lib/resize-observer';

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
    className:
      'border border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950/50',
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
    className:
      'border border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-950/50',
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
    className:
      'border border-violet-200 bg-violet-50 dark:border-violet-800 dark:bg-violet-950/50',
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
    className:
      'border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/50',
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
    className:
      'border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950/50',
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

const CALLOUT_ICON_SLOT_CLASS = cn(
  'mt-1 flex h-[1lh] w-[1.5em] shrink-0 items-center justify-center',
  'group-has-[[data-slot=callout-body]>[data-widget-content]>h1:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>[data-widget-content]>h1:first-child]/callout-row:h-10 group-has-[[data-slot=callout-body]>h1:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h1:first-child]/callout-row:h-10',
  'group-has-[[data-slot=callout-body]>[data-widget-content]>h2:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>[data-widget-content]>h2:first-child]/callout-row:h-8 group-has-[[data-slot=callout-body]>h2:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h2:first-child]/callout-row:h-8',
  'group-has-[[data-slot=callout-body]>[data-widget-content]>h3:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>[data-widget-content]>h3:first-child]/callout-row:h-7 group-has-[[data-slot=callout-body]>h3:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h3:first-child]/callout-row:h-7',
  'group-has-[[data-slot=callout-body]>[data-widget-content]>h4:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>[data-widget-content]>h4:first-child]/callout-row:h-7 group-has-[[data-slot=callout-body]>h4:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h4:first-child]/callout-row:h-7',
  'group-has-[[data-slot=callout-body]>[data-widget-content]>h5:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h5:first-child]/callout-row:mt-0',
  'group-has-[[data-slot=callout-body]>[data-widget-content]>h6:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h6:first-child]/callout-row:mt-0'
);

function firstLineExtent(container: HTMLElement) {
  const range = container.ownerDocument.createRange();
  const walker = container.ownerDocument.createTreeWalker(
    container,
    NodeFilter.SHOW_TEXT
  );
  let line: { bottom: number; top: number } | undefined;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;

    const chrome = node.parentElement?.closest(
      '[contenteditable="false"], [data-editor-prevent-deserialization]'
    );

    if (chrome && container.contains(chrome)) continue;

    range.selectNodeContents(node);

    for (const rect of range.getClientRects()) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (!line) {
        line = { bottom: rect.bottom, top: rect.top };
        continue;
      }
      const overlap =
        Math.min(line.bottom, rect.bottom) - Math.max(line.top, rect.top);

      if (overlap <= Math.min(line.bottom - line.top, rect.height) * 0.5) {
        return line;
      }

      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, rect.bottom);
    }
  }

  return line;
}

function alignCalloutIcon(body: HTMLDivElement, icon: HTMLDivElement) {
  const firstChild = body.firstElementChild;
  const firstBlock = firstChild?.hasAttribute('data-widget-content')
    ? firstChild.firstElementChild
    : firstChild;
  const line =
    firstBlock instanceof HTMLElement ? firstLineExtent(firstBlock) : undefined;

  if (!line) {
    icon.style.marginTop = '';
    return;
  }

  const bodyRect = body.getBoundingClientRect();
  const scale =
    bodyRect.height > 0 && body.offsetHeight > 0
      ? bodyRect.height / body.offsetHeight
      : 1;
  const firstLineCenterY =
    ((line.top + line.bottom) / 2 - bodyRect.top) / scale;
  const iconHeight = icon.offsetHeight;

  icon.style.marginTop =
    iconHeight > 0 ? `${Math.max(0, firstLineCenterY - iconHeight / 2)}px` : '';
}

/**
 * Centers the callout icon on child 0's first text line when child 0 is a
 * heading or carries a custom font-size mark, while respecting CSS transforms.
 */
function useCalloutFirstLineAlign(
  firstChild: CalloutNode['children'][number] | undefined
) {
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const iconRef = React.useRef<HTMLDivElement>(null);
  const firstChildType =
    firstChild && 'type' in firstChild ? String(firstChild.type) : '';
  const firstChildLevel =
    firstChild && 'level' in firstChild && typeof firstChild.level === 'number'
      ? firstChild.level
      : 0;

  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    const icon = iconRef.current;

    if (!body || !icon) return undefined;

    alignCalloutIcon(body, icon);

    return observeResize(body, () => alignCalloutIcon(body, icon));
  }, []);

  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    const icon = iconRef.current;

    if (!body || !icon) return;

    alignCalloutIcon(body, icon);
  }, [firstChildLevel, firstChildType]);

  return { bodyRef, iconRef };
}

export function CalloutElement(
  props: EditorElementProps<typeof CalloutPlugin>
) {
  const { editor, element } = props;
  const readOnly = useEditorReadOnly();
  const actionCtx = React.useContext(CalloutActionContext);
  const hideAuthorChrome = readOnly || actionCtx?.mode === 'run';
  const [addingAction, setAddingAction] = React.useState(false);
  const actionLabelInputRef = React.useRef<HTMLInputElement>(null);
  const { bodyRef, iconRef } = useCalloutFirstLineAlign(element.children[0]);
  const iconSurface = useForeignSurface({
    at: element,
    exitOnEscape: hideAuthorChrome ? false : 'block',
    onExit: () =>
      Boolean(iconRef.current?.querySelector('[aria-expanded="true"]')),
    undo: hideAuthorChrome
      ? undefined
      : { focusPolicy: 'preserve', mode: 'host' },
  });
  const setIconRef = useComposedRef(iconRef, iconSurface.attach);
  const variant = element.variant
    ? VARIANT_BY_NAME.get(element.variant)
    : undefined;
  const actions = element.actions ?? [];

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
      <div className="group/callout-row flex w-full items-start gap-[0.625em]">
        <div
          {...iconSurface.surfaceProps}
          ref={setIconRef}
          className={CALLOUT_ICON_SLOT_CLASS}
        >
          <CalloutIconPickerButton
            editor={editor}
            element={element}
            hideAuthorChrome={hideAuthorChrome}
            variant={variant}
          />
        </div>
        <div
          className={cn(
            'not-prose min-w-0 flex-1',
            !hideAuthorChrome && 'pe-6'
          )}
        >
          <div
            ref={bodyRef}
            data-slot="callout-body"
            className="[&_h1:first-child]:mt-0! [&_h2:first-child]:mt-0! [&_h3:first-child]:mt-0! [&_h4:first-child]:mt-0! [&_h5:first-child]:mt-0! [&_h6:first-child]:mt-0! [&>*:first-child]:mt-0! [&>[data-widget-content]>*:first-child]:mt-0!"
          >
            {props.children}
          </div>

          {(actions.length > 0 || addingAction) && (
            <CalloutActionsSection
              actionCtx={actionCtx}
              actions={actions}
              addingAction={addingAction}
              editor={editor}
              element={element}
              hideAuthorChrome={hideAuthorChrome}
              labelInputRef={actionLabelInputRef}
              setAddingAction={setAddingAction}
            />
          )}
        </div>
      </div>

      {!hideAuthorChrome && (
        <CalloutAppearanceMenu
          actionsCount={actions.length}
          editor={editor}
          element={element}
          onAddAction={() => setAddingAction(true)}
          onFocusActionInput={() => actionLabelInputRef.current?.focus()}
          variant={variant}
        />
      )}
    </EditorElement>
  );
}

function CalloutIconPickerButton({
  editor,
  element,
  hideAuthorChrome,
  variant,
}: {
  editor: EditorElementProps<typeof CalloutPlugin>['editor'];
  element: CalloutNode;
  hideAuthorChrome: boolean;
  variant: CalloutVariant | undefined;
}) {
  const [mounted, setMounted] = React.useState(false);

  const triggerButton = (
    <Button
      aria-label="Choose callout icon"
      disabled={hideAuthorChrome}
      size="icon"
      variant="ghost"
      className="size-[1.5em] shrink-0 p-0 text-[1em] leading-none select-none hover:bg-muted-foreground/15 disabled:opacity-100 in-data-[editor-overlay-open=true]:bg-transparent! in-data-[editor-overlay-open=true]:transition-none"
      style={{ fontFamily: EMOJI_FONT_FAMILY }}
      onClick={
        !mounted && !hideAuthorChrome ? () => setMounted(true) : undefined
      }
    >
      <span
        aria-hidden="true"
        className="inline-flex items-center justify-center text-[1.125em] leading-none"
      >
        {element.icon || (variant ? variant.icon : '💡')}
      </span>
    </Button>
  );

  if (!mounted || hideAuthorChrome) {
    return triggerButton;
  }

  return (
    <EmojiPicker
      defaultOpen
      onEmojiSelect={(icon) => {
        editor.update((tx) => {
          tx.run(SetNodes, { options: { at: element }, props: { icon } });
        });
      }}
    >
      {triggerButton}
    </EmojiPicker>
  );
}

function CalloutActionsSection({
  actionCtx,
  actions,
  addingAction,
  editor,
  element,
  hideAuthorChrome,
  labelInputRef,
  setAddingAction,
}: {
  actionCtx: CalloutActionContextValue | null;
  actions: readonly CalloutAction[];
  addingAction: boolean;
  editor: EditorElementProps<typeof CalloutPlugin>['editor'];
  element: CalloutNode;
  hideAuthorChrome: boolean;
  labelInputRef: React.RefObject<HTMLInputElement | null>;
  setAddingAction: (value: boolean) => void;
}) {
  const sectionRef = React.useRef<HTMLDivElement>(null);
  const [draftLabel, setDraftLabel] = React.useState('');
  const [draftKind, setDraftKind] = React.useState('workflow');
  const [draftConfirm, setDraftConfirm] = React.useState('');
  const [pendingConfirmId, setPendingConfirmId] = React.useState<string | null>(
    null
  );

  React.useEffect(() => {
    if (addingAction && !hideAuthorChrome) {
      labelInputRef.current?.focus();
    }
  }, [addingAction, hideAuthorChrome, labelInputRef]);

  const restoreActionFocus = (actionId: string) => {
    if (!hideAuthorChrome) {
      focusEditor(editor);
      return;
    }

    const section = sectionRef.current;
    if (!section) return;

    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(actionId)
        : actionId.replaceAll('"', '\\"');
    const actionBtn = section.querySelector<HTMLButtonElement>(
      `[data-action-id="${escaped}"] button:not(:disabled)`
    );

    if (actionBtn) {
      actionBtn.focus();
    } else {
      section.focus();
    }
  };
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
  const actionsSurface = useForeignSurface({
    at: element,
    exitOnEscape: hideAuthorChrome && !pendingConfirmAction ? false : 'block',
    onExit: () => {
      if (pendingConfirmAction) {
        const actionId = pendingConfirmAction.id;
        setPendingConfirmId(null);
        restoreActionFocus(actionId);
        return true;
      }
      if (addingAction) {
        setAddingAction(false);
        focusEditor(editor);
        return true;
      }
      return false;
    },
    undo: hideAuthorChrome
      ? undefined
      : { focusPolicy: 'preserve', mode: 'host' },
  });
  const setSectionRef = useComposedRef(sectionRef, actionsSurface.attach);

  const commitActions = (next: readonly CalloutAction[]): boolean => {
    try {
      if (next.length === 0) {
        editor.update((tx) => {
          nodesUnset(tx, 'actions', { at: element });
        });
        return true;
      }

      editor.update((tx) => {
        tx.run(SetNodes, {
          options: { at: element },
          props: { actions: next },
        });
      });
      return true;
    } catch {
      return false;
    }
  };

  const handleAddAction = (event: React.SyntheticEvent<HTMLFormElement>) => {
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
    focusEditor(editor);
  };

  const handleInvoke = (action: CalloutAction) => {
    if (!actionCtx?.onAction) return;
    const runtime = actionCtx.getActionState?.(calloutId, action);
    if (runtime?.disabled || runtime?.status === 'running') return;

    const needsConfirm = Boolean(action.confirm || runtime?.requireConfirm);
    if (needsConfirm) {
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
    restoreActionFocus(action.id);
    void actionCtx.onAction({ action, calloutId, element });
  };

  return (
    <div
      {...actionsSurface.surfaceProps}
      ref={setSectionRef}
      className="mt-3 flex flex-col gap-2 outline-none select-none"
      data-slot="callout-actions"
      tabIndex={-1}
    >
      {actions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {actions.map((action) => {
            const runtime = actionCtx?.getActionState?.(calloutId, action);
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
                      focusEditor(editor);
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
              runtime?.status === 'failed' || runtime?.status === 'denied'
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
              onClick={() => {
                const actionId = pendingConfirmAction.id;
                setPendingConfirmId(null);
                restoreActionFocus(actionId);
              }}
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
            ref={labelInputRef}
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
              onClick={() => {
                setAddingAction(false);
                focusEditor(editor);
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={
                !draftLabel.trim() || actions.length >= MAX_CALLOUT_ACTIONS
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
  );
}

function CalloutAppearanceMenu({
  actionsCount,
  editor,
  element,
  onAddAction,
  onFocusActionInput,
  variant,
}: {
  actionsCount: number;
  editor: EditorElementProps<typeof CalloutPlugin>['editor'];
  element: CalloutNode;
  onAddAction: () => void;
  onFocusActionInput: () => void;
  variant: CalloutVariant | undefined;
}) {
  const [open, setOpen] = React.useState(false);
  const picked = React.useRef(false);

  useEditorOverlay(open);
  const { attach: attachMenuSurface, surfaceProps: menuSurfaceProps } =
    useForeignSurface({
      at: element,
      exitOnEscape: open ? false : 'block',
      undo: { focusPolicy: 'preserve', mode: 'host' },
    });

  return (
    <div
      {...menuSurfaceProps}
      ref={attachMenuSurface}
      className={cn(
        'absolute end-1.5 top-1.5 transition-opacity select-none',
        open
          ? 'opacity-100'
          : 'opacity-0 group-focus-within/callout:opacity-100 group-hover/callout:opacity-100 in-data-[editor-overlay-open=true]:pointer-events-none in-data-[editor-overlay-open=true]:opacity-0! in-data-[editor-overlay-open=true]:transition-none'
      )}
    >
      {!open ? (
        <Button
          aria-expanded={false}
          aria-haspopup="menu"
          aria-label="Callout appearance"
          variant="ghost"
          className="size-6 p-1 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground"
          onClick={() => {
            picked.current = false;
            setOpen(true);
          }}
        >
          <PaletteIcon />
        </Button>
      ) : (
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
              if (!picked.current || !selectionGet(editor)) return;

              event.preventDefault();
              focusEditor(editor);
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
                  editor.update((tx) => {
                    tx.run(SetNodes, {
                      options: { at: element },
                      props: { variant: next.value },
                    });
                  });
                } else {
                  editor.update((tx) => {
                    nodesUnset(tx, 'variant', { at: element });
                  });
                }
              }}
            >
              <DropdownMenuRadioItem className="min-w-[160px]" value="default">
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
                editor.update((tx) => {
                  tx.run(SetNodes, {
                    options: { at: element },
                    props: { backgroundColor },
                  });
                });
                setOpen(false);
              }}
            />

            <DropdownMenuSeparator />
            <DropdownMenuItem
              finalFocus={onFocusActionInput}
              onSelect={() => {
                onAddAction();
                setOpen(false);
              }}
            >
              <PlusIcon />
              Add workflow action
            </DropdownMenuItem>

            {(element.icon || element.backgroundColor || actionsCount > 0) && (
              <DropdownMenuSeparator />
            )}
            {element.icon && (
              <DropdownMenuItem
                onSelect={() => {
                  picked.current = true;
                  editor.update((tx) => {
                    nodesUnset(tx, 'icon', { at: element });
                  });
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
                  editor.update((tx) => {
                    nodesUnset(tx, 'backgroundColor', {
                      at: element,
                    });
                  });
                }}
              >
                <RotateCcwIcon />
                Reset background
              </DropdownMenuItem>
            )}
            {actionsCount > 0 && (
              <DropdownMenuItem
                onSelect={() => {
                  picked.current = true;
                  editor.update((tx) => {
                    nodesUnset(tx, 'actions', { at: element });
                  });
                }}
              >
                <Trash2Icon />
                Clear workflow actions
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export const CalloutKit = [
  CalloutPlugin,
  nodeView({
    component: CalloutElement,
    hydrate: 'eager',
    type: CalloutPlugin.key,
  }),
];
