import type { Registry } from 'shadcn/schema';

/** What the popovers, toolbars and command menus of the editor share. */
export const registrySurfaces: Registry['items'] = [
  {
    description:
      'The commands that act on blocks, which the block menu, the floating toolbar and the phone toolbar list and run.',
    files: [
      {
        path: 'components/editor/block-commands.tsx',
        type: 'registry:component',
      },
    ],
    name: 'block-commands',
    title: 'Block Commands',
    type: 'registry:component',
  },
  {
    description: 'Provider-neutral anchored floating content for Plate UI.',
    files: [
      {
        path: 'components/editor/floating-popover.tsx',
        type: 'registry:component',
      },
    ],
    name: 'floating-popover',
    title: 'Floating Popover',
    type: 'registry:component',
  },
  {
    description:
      'Reads the soft keyboard and touch gestures for toolbars and popovers on phones.',
    files: [
      {
        path: 'components/editor/keyboard-bar.tsx',
        type: 'registry:component',
      },
    ],
    name: 'keyboard-bar',
    title: 'Keyboard Bar',
    type: 'registry:component',
  },
  {
    description:
      'Places popovers and menus beside an anchor, inside the right container and top layer, without a positioning library.',
    files: [
      {
        path: 'components/editor/overlay-host.tsx',
        type: 'registry:component',
      },
    ],
    name: 'overlay-host',
    title: 'Overlay Host',
    type: 'registry:component',
  },
  {
    description:
      'Keeps a toolbar open while one of its overlays, such as a menu, is open or closing.',
    files: [
      {
        path: 'components/editor/toolbar-overlay.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/toolbar-group.tsx',
        type: 'registry:component',
      },
    ],
    name: 'toolbar-overlay',
    title: 'Toolbar Overlay',
    type: 'registry:component',
  },
];
