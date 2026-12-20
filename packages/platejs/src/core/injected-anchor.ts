// Raw HTML and arbitrary DOM specs must never grant themselves an id.
export const injectedAnchors = new WeakMap<object, string>();
