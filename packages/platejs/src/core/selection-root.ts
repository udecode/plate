import { failErr } from './plugin-utils';
import type { Range, RootKey } from './tree-api';
import type { Selection } from './types';

export function explicitRootOf(at: unknown): string | undefined {
  return at &&
    typeof at === 'object' &&
    'root' in at &&
    typeof at.root === 'string'
    ? at.root
    : undefined;
}

export function resolveSelectionRoot(
  range: Selection | Range | null | undefined
): RootKey | undefined {
  if (!range) return undefined;
  const directRoot = explicitRootOf(range);
  if (!('anchor' in range) || !('focus' in range)) return directRoot;
  const { anchor, focus } = range;
  const aRoot = explicitRootOf(anchor);
  const fRoot = explicitRootOf(focus);
  if (aRoot !== undefined && fRoot !== undefined && aRoot !== fRoot) {
    failErr(`Range spans two roots ("${aRoot}" and "${fRoot}")`);
  }
  return aRoot ?? fRoot ?? directRoot;
}

export function trySelectionRoot(range: Selection | Range | null | undefined) {
  try {
    return resolveSelectionRoot(range);
  } catch {
    return undefined;
  }
}
