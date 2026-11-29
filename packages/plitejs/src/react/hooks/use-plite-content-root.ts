import type { Element, NamedRootKey } from '../..';
import { useEditorContext } from './use-editor-context';
import { useOptionalElement } from './use-element';
import { useChildRoot } from './use-plite-child-root';

/**
 * Resolve and validate a schema-owned child content root without binding root chrome.
 */
export function useDeclaredContentRoot(
  element?: Element | null,
  slotOverride?: string
): NamedRootKey {
  const editor = useEditorContext();
  const contextElement = useOptionalElement();
  const targetElement = element ?? contextElement;
  const declaredSlots = targetElement
    ? editor.read((state) =>
        Object.keys(
          state.schema.element(targetElement.type)?.contentRoots ?? {}
        )
      )
    : [];
  const slot =
    slotOverride ?? (declaredSlots.length === 1 ? declaredSlots[0] : undefined);

  if (!slot || !declaredSlots.includes(slot)) {
    throw new Error(
      'A declared contentRoots slot is required; pass slot when the element declares more than one.'
    );
  }

  return useChildRoot(targetElement, slot);
}
