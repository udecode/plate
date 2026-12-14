import { closestShadowAware } from '../../../dom';
import { getViewPresentation } from '../../../facade';
import { useOptionalPlateTarget } from '../../internal/plate-context';
import { useOptionalEditorContext } from '../../internal/plite-components';
import {
  type GlobalHistoryShortcutRule,
  useGlobalHistoryShortcuts as usePliteGlobalHistoryShortcuts,
  type UseGlobalHistoryShortcutsOptions as UsePliteGlobalHistoryShortcutsOptions,
} from '../../plite-react';
import { hasOpenBlockingOverlay } from '../../utils/shortcuts';

export type {
  GlobalHistoryShortcutContext,
  GlobalHistoryShortcutRule,
  GlobalHistoryTarget,
  UseGlobalHistoryShortcutsOptions,
} from '../../plite-react';

const isShadowRoot = (node: Node | null | undefined): node is ShadowRoot =>
  Boolean(node && node.nodeType === 11 && 'host' in node);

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
  const hasExplicitEditor = options.editor !== undefined;
  const hasExplicitTarget = options.target !== undefined;
  const skipContext = hasExplicitTarget || hasExplicitEditor;
  const contextEditor = useOptionalPlateTarget(skipContext)?.editor ?? null;
  const around = useOptionalEditorContext();
  const followsRoot =
    contextEditor !== null &&
    around !== null &&
    getViewPresentation(contextEditor) === getViewPresentation(around);
  const overlayEditor = hasExplicitTarget
    ? null
    : hasExplicitEditor
      ? options.editor
      : (contextEditor ?? around);

  const resolvedBlockWhen: GlobalHistoryShortcutRule | undefined =
    allowInOverlay
      ? blockWhen
      : (context) => {
          if (hasOpenBlockingOverlay(context.targetElement, context.document)) {
            return true;
          }

          const mountedRoot = (
            context.rootElement ?? overlayEditor?.api?.dom?.root?.()
          )?.getRootNode();

          for (const root of new Set([
            options.targetDocument,
            context.targetElement?.getRootNode(),
            mountedRoot,
          ])) {
            if (
              isShadowRoot(root) &&
              hasOpenBlockingOverlay(context.targetElement, root)
            ) {
              return true;
            }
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
    ...(!skipContext && contextEditor && !followsRoot
      ? { editor: contextEditor }
      : {}),
  });
}
