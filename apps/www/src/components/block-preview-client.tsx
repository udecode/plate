'use client';

import * as React from 'react';

import { Index } from '@/__registry__';
import { getDemoHost } from '@/components/demo-hosts';
import { getAppPreview } from '@/previews';
import { useMounted } from '@/registry/hooks/use-mounted';

export function BlockPreviewClient({
  defaultMode,
  defaultTab,
  id,
  name,
}: {
  defaultMode?: string;
  defaultTab?: string;
  id: string;
  name: string;
}) {
  const mounted = useMounted();

  if (!mounted) return null;

  const Component =
    getDemoHost(name) ??
    Index[name]?.component ??
    getAppPreview(name)?.component;

  if (!Component) return null;

  const props: Record<string, unknown> = { id };

  if (defaultTab) props.defaultTab = defaultTab;
  if (defaultMode) props.defaultMode = defaultMode;

  return React.createElement(Component, props);
}
