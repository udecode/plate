import type { Registry, RegistryItem } from 'shadcn/schema';

import {
  PLATE_DEFAULT_REGISTRY_BASE,
  type PlateRegistryBase,
  PLATE_REGISTRY_BASES,
} from '@/lib/plate-registry-styles';

import { registryBlocks } from './registry-blocks';
import { registryComponents } from './registry-components';
import { registryEditor } from './registry-editor';
import { registryExamples } from './registry-examples';
import { registryHooks } from './registry-hooks';
import { registryLib } from './registry-lib';
import { registryStyles } from './registry-styles';
import {
  EDITOR_REGISTRY_VARIANTS,
  getEditorRegistryVariantSourcePath,
} from './registry-variants';
import { registryVerticals } from './registry-verticals';

const REGISTRY_HOMEPAGE = 'https://platejs.org';
const EDITOR_COMPONENT_PATH_SEGMENT = 'components/editor/';
const EDITOR_COMPONENT_TARGET_PREFIX = '@components/editor/';
const EXAMPLE_PATH_PREFIX = 'examples/';
const EXAMPLE_TARGET_PREFIX = '@components/';

export { PLATE_DEFAULT_REGISTRY_BASE, PLATE_REGISTRY_BASES };
export type { PlateRegistryBase };

function getDefaultComponentTarget(filePath: string) {
  const segmentIndex = filePath.indexOf(EDITOR_COMPONENT_PATH_SEGMENT);

  if (segmentIndex !== -1) {
    return `${EDITOR_COMPONENT_TARGET_PREFIX}${filePath.slice(
      segmentIndex + EDITOR_COMPONENT_PATH_SEGMENT.length
    )}`;
  }

  if (filePath.startsWith(EXAMPLE_PATH_PREFIX)) {
    return `${EXAMPLE_TARGET_PREFIX}${filePath.slice(EXAMPLE_PATH_PREFIX.length)}`;
  }

  return null;
}

function withDefaultComponentTargets(
  items: Registry['items']
): Registry['items'] {
  return items.map((item) => ({
    ...item,
    files: item.files?.map((file) => {
      const target = getDefaultComponentTarget(file.path);

      if (file.target || !target) {
        return file;
      }

      return {
        ...file,
        target,
      };
    }),
  }));
}

function withEditorBase(
  items: Registry['items'],
  base: PlateRegistryBase
): Registry['items'] {
  return items.map((item) => {
    const files = item.files?.map((file) => {
      const { target } = file;

      if (!target) return file;

      const variant = EDITOR_REGISTRY_VARIANTS.get(target);

      if (!variant) return file;

      return {
        ...file,
        path: getEditorRegistryVariantSourcePath(target, base),
      };
    });

    return { ...item, files };
  });
}

export const registryInit: RegistryItem[] = [
  {
    dependencies: ['platejs'],
    description: 'Install Plate package',
    devDependencies: [],
    files: [],
    name: 'plate',
    registryDependencies: [],
    type: 'registry:lib',
  },
  {
    css: {
      '@layer ui-sdk': {},
    },
    cssVars: {
      theme: {
        'color-editor-primary': 'var(--editor-primary, var(--primary))',
      },
    },
    description: 'Install Plate package and the editor color token',
    devDependencies: [],
    files: [],
    name: 'plate-ui',
    registryDependencies: ['@plate/plate'],
    type: 'registry:lib',
  },
];

export function createPlateRegistryItems({
  base = PLATE_DEFAULT_REGISTRY_BASE,
}: {
  base?: PlateRegistryBase;
} = {}): Registry['items'] {
  return withEditorBase(
    withDefaultComponentTargets([
      ...registryInit,
      ...registryEditor,
      ...registryComponents,
      ...registryVerticals,
      ...registryBlocks,
      ...registryLib,
      ...registryStyles,
      ...registryHooks,
      ...registryExamples,
    ]),
    base
  );
}

export function createPlateRegistry(
  homepage = REGISTRY_HOMEPAGE,
  options?: { base?: PlateRegistryBase }
): Registry {
  return {
    homepage,
    items: createPlateRegistryItems(options),
    name: 'plate',
  };
}
