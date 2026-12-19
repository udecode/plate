const editableKeyDownHandlers = new WeakMap<
  HTMLElement,
  (event: KeyboardEvent) => void
>();

export function registerEditableKeyDownHandler(
  editable: HTMLElement,
  handler: (event: KeyboardEvent) => void
): () => void {
  editableKeyDownHandlers.set(editable, handler);
  return () => {
    if (editableKeyDownHandlers.get(editable) === handler) {
      editableKeyDownHandlers.delete(editable);
    }
  };
}

export function runEditableKeyDownHandler(
  editable: HTMLElement,
  event: KeyboardEvent
): void {
  editableKeyDownHandlers.get(editable)?.(event);
}
