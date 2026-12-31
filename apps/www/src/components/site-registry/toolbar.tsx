'use client';

import * as React from 'react';

import type { PlateRegistryBase } from '@/lib/plate-registry-styles';
import * as RadixToolbar from '@/registry/bases/radix/toolbar';

import { useSiteRegistryProvider } from './provider';

type ToolbarModule = typeof RadixToolbar;

const loadedModules = new Map<PlateRegistryBase, ToolbarModule>([
  ['radix', RadixToolbar],
]);
const pendingLoads = new Map<PlateRegistryBase, Promise<ToolbarModule>>();
const moduleListeners = new Set<() => void>();

function notifyModuleListeners() {
  for (const listener of moduleListeners) listener();
}

function subscribeModules(listener: () => void) {
  moduleListeners.add(listener);
  return () => {
    moduleListeners.delete(listener);
  };
}

function ensureToolbarModule(provider: PlateRegistryBase): void {
  if (loadedModules.has(provider) || pendingLoads.has(provider)) return;

  const request = (
    provider === 'ui-sdk'
      ? import('@/registry/bases/ui-sdk/toolbar').then(
          (mod) => mod as unknown as ToolbarModule
        )
      : import('@/registry/bases/base/toolbar').then(
          (mod) => mod as unknown as ToolbarModule
        )
  ).then((mod) => {
    loadedModules.set(provider, mod);
    pendingLoads.delete(provider);
    notifyModuleListeners();
    return mod;
  });

  pendingLoads.set(provider, request);
}

const getDefaultToolbarModule = () => RadixToolbar;

function useToolbarModule(): ToolbarModule {
  const provider = useSiteRegistryProvider();
  const getSnapshot = React.useCallback(
    () => loadedModules.get(provider) ?? RadixToolbar,
    [provider]
  );

  React.useEffect(() => {
    ensureToolbarModule(provider);
  }, [provider]);

  return React.useSyncExternalStore(
    subscribeModules,
    getSnapshot,
    getDefaultToolbarModule
  );
}

export function Toolbar(props: React.ComponentProps<ToolbarModule['Toolbar']>) {
  const Component = useToolbarModule().Toolbar;

  return <Component {...props} />;
}

export function ToolbarButton(
  props: React.ComponentProps<ToolbarModule['ToolbarButton']>
) {
  const Component = useToolbarModule().ToolbarButton;

  return <Component {...props} />;
}

export function ToolbarSplitButton(
  props: React.ComponentProps<ToolbarModule['ToolbarSplitButton']>
) {
  const Component = useToolbarModule().ToolbarSplitButton;

  return <Component {...props} />;
}

export function ToolbarSplitButtonPrimary(
  props: React.ComponentProps<ToolbarModule['ToolbarSplitButtonPrimary']>
) {
  const Component = useToolbarModule().ToolbarSplitButtonPrimary;

  return <Component {...props} />;
}

export function ToolbarSplitButtonSecondary(
  props: React.ComponentProps<ToolbarModule['ToolbarSplitButtonSecondary']>
) {
  const Component = useToolbarModule().ToolbarSplitButtonSecondary;

  return <Component {...props} />;
}

export function ToolbarGroup(
  props: React.ComponentProps<ToolbarModule['ToolbarGroup']>
) {
  const Component = useToolbarModule().ToolbarGroup;

  return <Component {...props} />;
}

export function ToolbarInput(
  props: React.ComponentProps<ToolbarModule['ToolbarInput']>
) {
  const Component = useToolbarModule().ToolbarInput;

  return <Component {...props} />;
}

export function ToolbarMenuGroup(
  props: React.ComponentProps<ToolbarModule['ToolbarMenuGroup']>
) {
  const Component = useToolbarModule().ToolbarMenuGroup;

  return <Component {...props} />;
}
