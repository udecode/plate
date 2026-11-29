/** Return the CSS class used to mark Plate plugin-rendered nodes in HTML. */
export function getPluginNodeClass(type: string): string;
export function getPluginNodeClass(type?: string): string | undefined;
export function getPluginNodeClass(type?: string) {
  return type ? `editor-${type}` : undefined;
}
