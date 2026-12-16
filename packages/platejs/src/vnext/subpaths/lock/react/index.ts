import { useState } from 'react';

import { BaseLockPlugin, type LockLocation } from '../../../features/lock';
import { toReactPlugin } from '../../react';

export const LockPlugin = toReactPlugin(BaseLockPlugin);

export function useIsLocked(_at?: LockLocation | null): boolean {
  return useState(false)[0];
}

export function useIsOwnLocked(_at?: LockLocation | null): boolean {
  return useState(false)[0];
}
