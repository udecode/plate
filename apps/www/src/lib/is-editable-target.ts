function isEditableElement(target: EventTarget | null): boolean {
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  return (
    (element instanceof HTMLElement && element.isContentEditable) ||
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  );
}

export function isEditableEventTarget(event: Event): boolean {
  const target = event.composedPath()[0] ?? event.target;

  return isEditableElement(target);
}
