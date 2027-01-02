import { fileURLToPath } from 'node:url';

import { type Registry, registrySchema } from 'shadcn/schema';

import {
  PLATE_DEFAULT_REGISTRY_BASE,
  PLATE_REGISTRY_BASES,
  type PlateRegistryBase,
} from '../src/lib/plate-registry-styles';
import { createPlateRegistry } from '../src/registry/registry';
import { REGISTRY_HOMEPAGE } from './registry-build-targets.mts';
import {
  toPublicRegistryDependencySpecifier,
  toRegistryDependencySpecifier,
} from './registry-dependencies.mts';
import {
  createDeriveRegistryDependenciesCache,
  deriveRegistryDependencies,
} from './registry-package-dependencies.mts';
import {
  assertBuyerCompatViolations,
  checkNormalizedAndPublicRegistry,
  createBuyerCompatViolations,
} from './registry-source/check-buyer-compat.mts';
import { checkRegistryColorsAndDocs } from './registry-source/check-colors.mts';
import { checkRegistryStructureAndTargets } from './registry-source/check-structure.mts';
import {
  createRegistrySourceContext,
  PLATE_PUBLIC_REGISTRY_BASE_URL,
} from './registry-source/context.mts';
import { verifyVendoredShadcn } from './vendored-shadcn.mts';

const sourceRoot = fileURLToPath(new URL('../src/registry', import.meta.url));
const deriveCache = createDeriveRegistryDependenciesCache();
const sourceRegistries = Object.fromEntries(
  PLATE_REGISTRY_BASES.map((base) => [
    base,
    deriveRegistryDependencies(
      createPlateRegistry(REGISTRY_HOMEPAGE, { base }),
      { cache: deriveCache, sourceRoot }
    ),
  ])
) as Record<PlateRegistryBase, Registry>;

const sourceRegistry = sourceRegistries[PLATE_DEFAULT_REGISTRY_BASE];
const normalizedRegistry = registrySchema.parse({
  ...sourceRegistry,
  items: sourceRegistry.items.map((item) => ({
    ...item,
    registryDependencies: item.registryDependencies?.map(
      toRegistryDependencySpecifier
    ),
  })),
});
const publicRegistry = registrySchema.parse({
  ...sourceRegistry,
  items: sourceRegistry.items.map((item) => ({
    ...item,
    registryDependencies: item.registryDependencies?.map((dependency) =>
      toPublicRegistryDependencySpecifier(
        dependency,
        PLATE_PUBLIC_REGISTRY_BASE_URL
      )
    ),
  })),
});

const ctx = createRegistrySourceContext({
  deriveCache,
  normalizedRegistry,
  publicRegistry,
  sourceRegistries,
  sourceRoot,
});

await verifyVendoredShadcn();

checkRegistryStructureAndTargets(ctx);

const buyerCompatViolations = createBuyerCompatViolations();
checkNormalizedAndPublicRegistry(ctx, buyerCompatViolations);

await checkRegistryColorsAndDocs(ctx, buyerCompatViolations, {
  skipDocs: process.argv.includes('--skip-docs'),
});

assertBuyerCompatViolations(buyerCompatViolations);

console.info('Registry source check passed.');
