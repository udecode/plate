export const DOCS_OWNERSHIP_LAYERS = [
  {
    href: '/docs/installation',
    layer: 'platejs',
    owns: 'Core editor runtime, React bindings, and editor APIs.',
    startHere: 'Installation',
  },
  {
    href: '/docs/plugins',
    layer: 'platejs/* subpaths',
    owns: 'Headless plugins for nodes, marks, serialization, collaboration, AI, and editor behavior.',
    startHere: 'Plugins',
  },
  {
    href: '/docs/plugins#ui-primitives',
    layer: 'Plate UI registry',
    owns: 'Copied UI components, kits, editor presets, and API routes installed via the shadcn CLI.',
    startHere: 'Components',
  },
  {
    href: '/docs/plugin-components',
    layer: 'Your app',
    owns: 'Copied component markup, styling, routing, persistence, and product rules.',
    startHere: 'Plugin Components',
  },
] as const;

export type DocsOwnershipLayer = (typeof DOCS_OWNERSHIP_LAYERS)[number];
