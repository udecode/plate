import path from 'node:path';

import {
  PLATE_DEFAULT_REGISTRY_BASE,
  PLATE_REGISTRY_BASES,
  type PlateRegistryBase,
} from '@/lib/plate-registry-styles';

export const REGISTRY_HOMEPAGE = 'https://platejs.org';

export type RegistryDirectory = 'r' | 'rd';

export interface RegistryBuildTarget {
  base: PlateRegistryBase;
  kind: 'canonical' | 'provider-overlay';
  outputDir: string;
  registryFile: string;
}

export const REGISTRY_PUBLIC_TARGET = {
  baseUrl: `${REGISTRY_HOMEPAGE}/r`,
  directory: 'r' as const,
};

export function getRegistryBuildTargets(
  stageDir: string
): RegistryBuildTarget[] {
  return PLATE_REGISTRY_BASES.map((base) => ({
    base,
    kind:
      base === PLATE_DEFAULT_REGISTRY_BASE ? 'canonical' : 'provider-overlay',
    outputDir: path.join(stageDir, `raw/${base}`),
    registryFile: path.join(stageDir, `input/${base}.registry.json`),
  }));
}

export function getRegistryStageTargets(stageDir: string) {
  return {
    canonicalDir: path.join(stageDir, 'neutral/canonical'),
    metadataFile: path.join(
      stageDir,
      'src/__registry__/registry-metadata.json'
    ),
    overlayDir: path.join(stageDir, 'src/__registry__/overlays'),
    previewIndexFile: path.join(stageDir, 'src/__registry__/index.tsx'),
    publicDir: path.join(
      stageDir,
      `public/${REGISTRY_PUBLIC_TARGET.directory}`
    ),
  };
}
