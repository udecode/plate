import type { Text } from '..';
import {
  canSkipRendererForRetainedTextFlow,
  hasDOMTextSyncRendererCapability,
} from '../internal/dom-text-sync';
import type { DecorationSlice } from './decoration-source';

export type DOMTextSyncOptOutReason =
  | 'empty-text'
  | 'decoration'
  | 'custom-leaf'
  | 'custom-text';

export type DOMTextSyncCapability =
  | {
      enabled: true;
      reason: null;
    }
  | {
      enabled: false;
      reason: DOMTextSyncOptOutReason;
    };

export { canSkipRendererForRetainedTextFlow };

export const getDOMTextSyncCapability = ({
  hasStructural = false,
  hasText,
  marks = {},
  decorations,
  renderLeaf,
  renderText,
}: {
  decorations: readonly DecorationSlice[];
  hasStructural?: boolean;
  hasText: boolean;
  marks?: Omit<Text, 'text'>;
  renderLeaf?: unknown;
  renderText?: unknown;
}): DOMTextSyncCapability => {
  if (!hasText) {
    return { enabled: false, reason: 'empty-text' };
  }

  if (renderLeaf && !hasDOMTextSyncRendererCapability(renderLeaf, { marks })) {
    return { enabled: false, reason: 'custom-leaf' };
  }

  if (renderText && !hasDOMTextSyncRendererCapability(renderText, { marks })) {
    return { enabled: false, reason: 'custom-text' };
  }

  if (hasStructural || decorations.length > 0) {
    return { enabled: false, reason: 'decoration' };
  }

  return { enabled: true, reason: null };
};
