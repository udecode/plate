import type { Locator } from '@playwright/test';

import { BROWSER_HANDLE_KEY } from './constants';

export type RootInteractionState = {
  hasDOMSelection: boolean;
  hasSelectionHandle: boolean;
  hasUsableKeyboardFocus: boolean;
};

export const readRootInteractionState = async (
  root: Locator
): Promise<RootInteractionState> => {
  const result = await root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      const rootNode = element.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in rootNode
          ? rootNode.getSelection()
          : element.ownerDocument.getSelection();
      const hasDOMSelection = Boolean(
        selection?.anchorNode &&
        selection.focusNode &&
        element.contains(selection.anchorNode) &&
        element.contains(selection.focusNode)
      );
      const activeElement =
        'activeElement' in rootNode
          ? rootNode.activeElement
          : element.ownerDocument.activeElement;
      const hasUsableKeyboardFocus =
        activeElement === element ||
        (Boolean(activeElement) &&
          element.contains(activeElement) &&
          activeElement instanceof HTMLElement &&
          activeElement.isContentEditable);
      const handle = (element as Record<string, any>)[key];
      const hasSelectionHandle = Boolean(handle?.selectRange);

      return {
        hasDOMSelection,
        hasSelectionHandle,
        hasUsableKeyboardFocus,
      };
    },
    { key: BROWSER_HANDLE_KEY }
  );

  if (result && typeof result === 'object') {
    return result;
  }

  const truthy = Boolean(result);
  return {
    hasDOMSelection: truthy,
    hasSelectionHandle: truthy,
    hasUsableKeyboardFocus: truthy,
  };
};

export const hasDOMSelectionInRoot = async (root: Locator) =>
  root.evaluate((element: HTMLElement) => {
    const rootNode = element.getRootNode() as Document | ShadowRoot;
    const selection =
      'getSelection' in rootNode
        ? rootNode.getSelection()
        : element.ownerDocument.getSelection();

    if (!selection?.anchorNode || !selection.focusNode) {
      return false;
    }

    return (
      element.contains(selection.anchorNode) &&
      element.contains(selection.focusNode)
    );
  });

export const supportsRootScopedSelection = async (root: Locator) =>
  root.evaluate((element: HTMLElement) => {
    const rootNode = element.getRootNode() as Document | ShadowRoot;

    return (
      !(rootNode instanceof ShadowRoot) ||
      typeof (rootNode as { getSelection?: unknown }).getSelection ===
        'function'
    );
  });

export const hasUsableKeyboardFocus = async (root: Locator) =>
  root.evaluate((element: HTMLElement) => {
    const rootNode = element.getRootNode() as Document | ShadowRoot;
    const activeElement =
      'activeElement' in rootNode
        ? rootNode.activeElement
        : element.ownerDocument.activeElement;

    if (activeElement === element) {
      return true;
    }

    if (!activeElement || !element.contains(activeElement)) {
      return false;
    }

    return (
      activeElement instanceof HTMLElement && activeElement.isContentEditable
    );
  });
