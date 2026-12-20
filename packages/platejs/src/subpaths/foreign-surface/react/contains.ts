export function nsContainsShadowAware(
  ancestor: Node,
  descendant: Node | null
): boolean {
  let current: Node | null = descendant;
  while (current) {
    if (current === ancestor) return true;
    if (current.parentNode) {
      current = current.parentNode;
    } else if ('host' in current) {
      current = (current as ShadowRoot).host;
    } else {
      return false;
    }
  }
  return false;
}
