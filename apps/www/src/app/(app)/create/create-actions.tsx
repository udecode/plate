'use client';

import { MenuIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import * as React from 'react';
import { decodePreset } from 'shadcn/preset';

import {
  getPlateCreateOptions,
  type PlateCreateConfig,
  PLATE_DEFAULT_CREATE_CONFIG,
} from '@/lib/plate-create';
import {
  type CreateShortcutAction,
  getCreateShortcut,
} from '@/lib/plate-create-shortcuts';

import {
  Picker,
  PickerContent,
  PickerGroup,
  PickerItem,
  PickerSeparator,
  PickerShortcut,
  PickerTrigger,
} from './picker';

export type { CreateShortcutAction };
export { OpenPreset, ResetDialog } from './create-dialogs';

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

const APPLE_PLATFORM_REGEX = /Mac|iPhone|iPad|iPod/;
const emptySubscribe = () => () => {};

function useIsMac() {
  return React.useSyncExternalStore(
    emptySubscribe,
    () => APPLE_PLATFORM_REGEX.test(navigator.platform || navigator.userAgent),
    () => false
  );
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
    const action = getCreateShortcut(event);

    // The site-wide ThemeShortcut already toggles this frame on D, and a second
    // toggle for the same key press would switch the theme straight back.
    if (!action || action === 'toggle-theme') return;

    event.preventDefault();
    runAction(action);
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
      <PickerTrigger className="flex h-7 w-auto items-center gap-1.5 rounded-md bg-transparent px-2 py-0 text-xs font-medium text-foreground/80 ring-0 hover:bg-foreground/10 hover:text-foreground data-open:bg-accent data-open:text-accent-foreground">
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
