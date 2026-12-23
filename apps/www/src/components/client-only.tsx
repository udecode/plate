'use client';

import type * as React from 'react';

import { useMounted } from '@/registry/hooks/use-mounted';

export function ClientOnly({ children }: { children: React.ReactNode }) {
  const mounted = useMounted();

  if (!mounted) return null;

  return children;
}
