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
  GlobalHistoryTarget,
  UseGlobalHistoryShortcutsOptions,
} from '../../plite-react';

const isShadowRoot = (node: Node | null | undefined): node is ShadowRoot =>
  Boolean(node && node.nodeType === 11 && 'host' in node);

const hasOverlayInShadowRoot = (
  targetElement: Element | null,
  root: Node | null | undefined
): boolean => isShadowRoot(root) && hasOpenBlockingOverlay(targetElement, root);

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
  const contextEditor = useOptionalEditor();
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

          if (
            hasOverlayInShadowRoot(
              context.targetElement,
              options.targetDocument
            )
          ) {
            return true;
          }

          const targetRoot = context.targetElement?.getRootNode();

          if (
            targetRoot !== options.targetDocument &&
            hasOverlayInShadowRoot(context.targetElement, targetRoot)
          ) {
            return true;
          }

          const mountedRoot = (
            context.rootElement ?? overlayEditor?.api?.dom?.root?.()
          )?.getRootNode();

          if (
            mountedRoot !== options.targetDocument &&
            mountedRoot !== targetRoot &&
            hasOverlayInShadowRoot(context.targetElement, mountedRoot)
          ) {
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
    ...(!hasExplicitTarget &&
    !hasExplicitEditor &&
    contextEditor &&
    !followsRoot
      ? { editor: contextEditor }
      : {}),
  });
}
