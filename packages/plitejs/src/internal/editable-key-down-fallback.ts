export type EditableKeyDownFallbackEvent = Readonly<{
  isDefaultPrevented: () => boolean;
  nativeEvent: KeyboardEvent;
  preventDefault: () => void;
}>;

export type EditableKeyDownFallbackHandler = (
  event: EditableKeyDownFallbackEvent
) => boolean | void;

const EDITABLE_KEY_DOWN_FALLBACKS = new WeakMap<
  Element,
  Set<EditableKeyDownFallbackHandler>
>();
const DISPATCHED_FALLBACK_EVENTS = new WeakMap<
  Element,
  WeakSet<KeyboardEvent>
>();

/**
 * Registers a view-scoped fallback invoked when neither editor shortcuts nor
 * an internal control/chrome widget handles a keydown inside `editableElement`.
 */
export const registerEditableKeyDownFallback = (
  editableElement: Element,
  handler: EditableKeyDownFallbackHandler
): (() => void) => {
  let handlers = EDITABLE_KEY_DOWN_FALLBACKS.get(editableElement);

  if (!handlers) {
    handlers = new Set();
    EDITABLE_KEY_DOWN_FALLBACKS.set(editableElement, handlers);
  }
  handlers.add(handler);

  return () => {
    const current = EDITABLE_KEY_DOWN_FALLBACKS.get(editableElement);

    if (!current) return;
    current.delete(handler);
    if (current.size === 0) {
      EDITABLE_KEY_DOWN_FALLBACKS.delete(editableElement);
    }
  };
};

export const runEditableKeyDownFallback = (
  editableElement: Element | null | undefined,
  event: EditableKeyDownFallbackEvent
): boolean => {
  if (!editableElement) return false;

  let dispatched = DISPATCHED_FALLBACK_EVENTS.get(editableElement);

  if (dispatched?.has(event.nativeEvent)) {
    return event.isDefaultPrevented() || event.nativeEvent.defaultPrevented;
  }

  const handlers = EDITABLE_KEY_DOWN_FALLBACKS.get(editableElement);

  if (!handlers || handlers.size === 0) return false;

  if (!dispatched) {
    dispatched = new WeakSet();
    DISPATCHED_FALLBACK_EVENTS.set(editableElement, dispatched);
  }
  dispatched.add(event.nativeEvent);

  for (const handler of [...handlers]) {
    if (event.isDefaultPrevented() || event.nativeEvent.defaultPrevented) {
      return true;
    }
    if (
      handler(event) === true ||
      event.isDefaultPrevented() ||
      event.nativeEvent.defaultPrevented
    ) {
      return true;
    }
  }

  return event.isDefaultPrevented() || event.nativeEvent.defaultPrevented;
};
