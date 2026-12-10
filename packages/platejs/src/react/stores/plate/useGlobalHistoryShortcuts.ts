import { closestShadowAware } from '../../../dom';
import { getViewPresentation } from '../../../facade';
import { useOptionalEditorContext } from '../../internal/plite-components';
import {
  type GlobalHistoryShortcutRule,
  useGlobalHistoryShortcuts as usePliteGlobalHistoryShortcuts,
  type UseGlobalHistoryShortcutsOptions as UsePliteGlobalHistoryShortcutsOptions,
} from '../../plite-react';
import { hasOpenBlockingOverlay } from '../../utils/shortcuts';
import { useOptionalEditor } from './useEditor';

export type {
  GlobalHistoryShortcutContext,
  GlobalHistoryShortcutRule,
  UseGlobalHistoryShortcutsOptions,
} from '../../plite-react';

/**
 * Bind document- or ShadowRoot-level `Mod+Z` / `Mod+Shift+Z` (`Ctrl+Y`)
 * history shortcuts for the active Plate editor while respecting
 * `ForeignSurface` boundaries, native form controls, nested editable hosts,
 * Radix/ARIA blocking overlays, IME composition, read-only views, and Shadow
 * DOM / iframe `ownerDocument` isolation.
 */
export function useGlobalHistoryShortcuts(
  options: UsePliteGlobalHistoryShortcutsOptions = {}
): void {
  const { allowInOverlay = false, blockWhen, ...rest } = options;
  const editor = useOptionalEditor();
  const around = useOptionalEditorContext();
  const followsRoot =
    editor !== null &&
    around !== null &&
    getViewPresentation(editor) === getViewPresentation(around);

  const resolvedBlockWhen: GlobalHistoryShortcutRule | undefined =
    allowInOverlay
      ? blockWhen
      : (context) => {
          if (hasOpenBlockingOverlay(context.target, context.document)) {
            return true;
          }
          if (!blockWhen) return false;
          if (typeof blockWhen === 'function') return blockWhen(context);

          return Boolean(
            context.targetElement &&
            closestShadowAware(context.targetElement, blockWhen)
          );
        };

  usePliteGlobalHistoryShortcuts({
    ...rest,
    allowInOverlay,
    blockWhen: resolvedBlockWhen,
    ...(options.editor === undefined && editor && !followsRoot
      ? { editor }
      : {}),
  });
}
