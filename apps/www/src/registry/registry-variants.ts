import type { PlateRegistryBase } from '@/lib/plate-registry-styles';

type EditorRegistryVariant = {
  itemName: string;
};

const EDITOR_COMPONENT_TARGET_PREFIX = '@components/editor/';

export const EDITOR_REGISTRY_VARIANTS = new Map<string, EditorRegistryVariant>([
  [
    '@components/editor/command.tsx',
    {
      itemName: 'editor-command',
    },
  ],
  [
    '@components/editor/context-menu.tsx',
    {
      itemName: 'editor-context-menu',
    },
  ],
  [
    '@components/editor/date-calendar.tsx',
    {
      itemName: 'editor-date-calendar',
    },
  ],
  [
    '@components/editor/dialog.tsx',
    {
      itemName: 'editor-dialog',
    },
  ],
  [
    '@components/editor/dropdown-menu.tsx',
    {
      itemName: 'editor-dropdown-menu',
    },
  ],
  [
    '@components/editor/popover.tsx',
    {
      itemName: 'editor-popover',
    },
  ],
  [
    '@components/editor/sheet.tsx',
    {
      itemName: 'editor-sheet',
    },
  ],
  [
    '@components/editor/toolbar.tsx',
    {
      itemName: 'toolbar',
    },
  ],
  [
    '@components/editor/tooltip.tsx',
    {
      itemName: 'editor-tooltip',
    },
  ],
]);

export function getEditorRegistryVariantFileName(target: string) {
  if (!target.startsWith(EDITOR_COMPONENT_TARGET_PREFIX)) {
    throw new Error(`Invalid editor registry variant target: ${target}`);
  }

  const fileName = target.slice(EDITOR_COMPONENT_TARGET_PREFIX.length);

  if (!fileName || fileName.includes('/')) {
    throw new Error(`Invalid editor registry variant file: ${target}`);
  }

  return fileName;
}

export function getEditorRegistryVariantSourcePath(
  target: string,
  base: PlateRegistryBase
) {
  return `bases/${base}/${getEditorRegistryVariantFileName(target)}`;
}

export const PLATE_REGISTRY_VARIANT_ITEM_NAMES = new Set(
  [...EDITOR_REGISTRY_VARIANTS.values()].map((variant) => variant.itemName)
);
