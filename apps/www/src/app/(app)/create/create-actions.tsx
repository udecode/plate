'use client';

import { MenuIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import * as React from 'react';
import { decodePreset, isPresetCode } from 'shadcn/preset';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { isEditableEventTarget } from '@/lib/is-editable-target';
import {
  getPlateCreateOptions,
  type PlateCreateConfig,
  PLATE_DEFAULT_CREATE_CONFIG,
} from '@/lib/plate-create';
import { cn } from '@/lib/utils';

import {
  Picker,
  PickerContent,
  PickerGroup,
  PickerItem,
  PickerSeparator,
  PickerShortcut,
  PickerTrigger,
} from './picker';

const PRESET_EXAMPLE = 'b2D0wqNxT';

export type CreateLockField = 'iconLibrary' | 'radius' | 'style' | 'theme';

const random = <T,>(values: readonly T[]) =>
  values[Math.floor(Math.random() * values.length)];

function shuffle(
  config: PlateCreateConfig,
  locked: ReadonlySet<CreateLockField>
): Partial<PlateCreateConfig> {
  const options = getPlateCreateOptions(config);
  // A theme named after a base color only fits that base color.
  const baseColor =
    locked.has('theme') &&
    options.baseColor.some((value) => value === config.theme)
      ? config.baseColor
      : random(options.baseColor);
  const style = locked.has('style')
    ? config.style
    : random(
        locked.has('radius')
          ? options.style.filter((value) =>
              getPlateCreateOptions({
                ...config,
                style: value,
              }).radius.includes(config.radius)
            )
          : options.style
      );
  const fitted = getPlateCreateOptions({ ...config, baseColor, style });

  return {
    baseColor,
    font: random(options.font),
    fontHeading: random(options.fontHeading),
    iconLibrary: locked.has('iconLibrary')
      ? config.iconLibrary
      : random(options.iconLibrary),
    menuAccent: random(options.menuAccent),
    menuColor: random(options.menuColor),
    radius: locked.has('radius') ? config.radius : random(fitted.radius),
    style,
    theme: locked.has('theme') ? config.theme : random(fitted.theme),
  };
}

const PRESET_IN_TEXT = /(?:--preset[\s=]+["']?|[?&]preset=)([A-Za-z0-9]+)/i;

function readPresetInput(value: string) {
  const input = value.trim();
  const preset = PRESET_IN_TEXT.exec(input)?.[1] ?? input;

  return isPresetCode(preset) ? preset : null;
}

export type CreateShortcutAction =
  | 'open-preset'
  | 'randomize'
  | 'redo'
  | 'reset'
  | 'toggle-theme'
  | 'undo';

const APPLE_PLATFORM_REGEX = /Mac|iPhone|iPad|iPod/;
const emptySubscribe = () => () => {};

function useIsMac() {
  return React.useSyncExternalStore(
    emptySubscribe,
    () => APPLE_PLATFORM_REGEX.test(navigator.platform || navigator.userAgent),
    () => false
  );
}

// These dialogs open from buttons, shortcuts and the site header rather than a
// Radix trigger, so Radix has no trigger to return focus to on close.
export function useRestoreFocus() {
  const opener = React.useRef<HTMLElement | null>(null);

  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      opener.current?.focus();
    },
    onOpenAutoFocus: () => {
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    },
  };
}

export function useCreateActions({
  config,
  locked,
  onPick,
  onRedo,
  onUndo,
  shortcutRef,
}: {
  config: PlateCreateConfig;
  locked: ReadonlySet<CreateLockField>;
  onPick: (patch: Partial<PlateCreateConfig>) => void;
  onRedo: () => void;
  onUndo: () => void;
  shortcutRef: React.RefObject<((action: CreateShortcutAction) => void) | null>;
}) {
  const { resolvedTheme, setTheme } = useTheme();
  const [presetOpen, setPresetOpen] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const randomize = () => onPick(shuffle(config, locked));
  const toggleTheme = () =>
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  const reset = () => {
    onPick(PLATE_DEFAULT_CREATE_CONFIG);
    setResetOpen(false);
  };
  const runAction = React.useEffectEvent((action: CreateShortcutAction) => {
    if (action === 'open-preset') {
      setPresetOpen(true);
    } else if (action === 'randomize') {
      randomize();
    } else if (action === 'toggle-theme') {
      toggleTheme();
    } else if (action === 'undo') {
      onUndo();
    } else if (action === 'redo') {
      onRedo();
    } else if (action === 'reset') {
      if (resetOpen) reset();
      else setResetOpen(true);
    }
  });
  const onKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (isEditableEventTarget(event) || typeof event.key !== 'string') return;

    const key = event.key.toLowerCase();

    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      if ((key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey)) {
        event.preventDefault();
        runAction('redo');
      } else if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        runAction('undo');
      }

      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (key === 'o' && !event.shiftKey) {
      runAction('open-preset');
    } else if (key === 'r' && !event.shiftKey) {
      runAction('randomize');
    } else if (key === 'r') {
      runAction('reset');
    } else {
      return;
    }
    event.preventDefault();
  });

  React.useEffect(() => {
    const down = (event: KeyboardEvent) => onKeyDown(event);

    shortcutRef.current = (action) => runAction(action);
    document.addEventListener('keydown', down);

    return () => {
      shortcutRef.current = null;
      document.removeEventListener('keydown', down);
    };
  }, [shortcutRef]);

  return {
    openPreset: (preset: string) => onPick(decodePreset(preset) ?? {}),
    presetOpen,
    randomize,
    reset,
    resetOpen,
    setPresetOpen,
    setResetOpen,
    toggleTheme,
  };
}

export function CreateMenu({
  canRedo,
  canUndo,
  onOpenPreset,
  onRandomize,
  onRedo,
  onReset,
  onToggleTheme,
  onUndo,
}: {
  canRedo: boolean;
  canUndo: boolean;
  onOpenPreset: () => void;
  onRandomize: () => void;
  onRedo: () => void;
  onReset: () => void;
  onToggleTheme: () => void;
  onUndo: () => void;
}) {
  const isMac = useIsMac();

  return (
    <Picker>
      <PickerTrigger className="flex h-7 w-auto items-center gap-1.5 rounded-md bg-transparent px-2 py-0 text-xs font-medium text-neutral-400 ring-0 hover:bg-white/[0.07] hover:text-white data-open:bg-white/10 data-open:text-white">
        Menu
        <MenuIcon aria-hidden="true" className="size-3.5" />
      </PickerTrigger>
      <PickerContent align="start" side="right">
        <PickerGroup>
          <PickerItem onSelect={onOpenPreset}>
            Open Preset... <PickerShortcut>O</PickerShortcut>
          </PickerItem>
          <PickerItem onSelect={onRandomize}>
            Shuffle <PickerShortcut>R</PickerShortcut>
          </PickerItem>
          <PickerItem onSelect={onToggleTheme}>
            Light/Dark <PickerShortcut>D</PickerShortcut>
          </PickerItem>
        </PickerGroup>
        <PickerSeparator />
        <PickerGroup>
          <PickerItem disabled={!canUndo} onSelect={onUndo}>
            Undo <PickerShortcut>{isMac ? '⌘Z' : 'Ctrl+Z'}</PickerShortcut>
          </PickerItem>
          <PickerItem disabled={!canRedo} onSelect={onRedo}>
            Redo{' '}
            <PickerShortcut>{isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z'}</PickerShortcut>
          </PickerItem>
          <PickerSeparator />
          <PickerItem onSelect={onReset}>
            Reset <PickerShortcut>⇧R</PickerShortcut>
          </PickerItem>
        </PickerGroup>
      </PickerContent>
    </Picker>
  );
}

export function OpenPreset({
  onOpen,
  onOpenChange,
  open,
}: {
  onOpen: (preset: string) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const [input, setInput] = React.useState('');
  const restoreFocus = useRestoreFocus();
  const preset = readPresetInput(input);
  const invalid = input.trim().length > 0 && preset === null;
  const extracted = preset !== null && preset !== input.trim();
  const changeOpen = (next: boolean) => {
    onOpenChange(next);
    if (!next) setInput('');
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent {...restoreFocus}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!preset) return;
            onOpen(preset);
            changeOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>Open Preset</DialogTitle>
            <DialogDescription>
              Paste a preset code, a create command, or a /create link to load a
              saved configuration.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <label className="sr-only" htmlFor="preset-code">
              Preset code
            </label>
            <Input
              aria-describedby="preset-code-hint"
              aria-invalid={invalid}
              autoCapitalize="none"
              autoCorrect="off"
              className="h-10 font-mono text-base md:h-8 md:text-sm"
              id="preset-code"
              onChange={(event) => setInput(event.target.value)}
              placeholder={`${PRESET_EXAMPLE} or --preset ${PRESET_EXAMPLE}`}
              spellCheck={false}
              value={input}
            />
            <p
              aria-live="polite"
              className={cn(
                'mt-2 min-h-4 text-xs',
                invalid ? 'text-destructive' : 'text-muted-foreground'
              )}
              id="preset-code-hint"
            >
              {invalid ? (
                'No preset code found. Codes look like b2D0wqNxT.'
              ) : extracted ? (
                <>
                  Found preset{' '}
                  <span className="font-mono text-foreground">{preset}</span>
                </>
              ) : (
                'Full commands and ?preset= links work too.'
              )}
            </p>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={!preset} type="submit">
              Open
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetDialog({
  onOpenChange,
  onReset,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  onReset: () => void;
  open: boolean;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Reset to defaults?</AlertDialogTitle>
          <AlertDialogDescription>
            This will reset all customization options to their default values.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onReset}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
