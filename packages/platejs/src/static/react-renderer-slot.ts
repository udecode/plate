type StaticReactMarkupRenderer = (element: unknown) => Promise<string> | string;

let staticReactMarkupRenderer: StaticReactMarkupRenderer | null = null;

export function getStaticReactMarkupRenderer(): StaticReactMarkupRenderer | null {
  return staticReactMarkupRenderer;
}

export function setStaticReactMarkupRenderer(
  renderer: StaticReactMarkupRenderer
): void {
  staticReactMarkupRenderer = renderer;
}
