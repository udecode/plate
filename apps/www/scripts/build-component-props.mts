import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type * as TS from '@typescript/typescript6';

import {
  appRoot,
  COMPONENT_PROPS_CACHE_SCHEMA_VERSION,
  computeComponentPropsInputHash,
  metadataPath,
  outputPath,
  readFreshComponentPropsCache,
  repoRoot,
  writeComponentPropsCache,
} from './build-component-props/cache.mts';
import { extractFileExports } from './build-component-props/extract.mts';
import {
  type ComponentPropsManifest,
  type ExtractedComponentExport,
  type ExtractedDataAttribute,
  type ExtractedProp,
  hasComponentDocsPage,
  type RegistryMetadataFile,
} from './build-component-props/types.mts';
import { ensureRegistry } from './registry-cache.mjs';

export {
  COMPONENT_PROPS_CACHE_SCHEMA_VERSION,
  computeComponentPropsInputHash,
  readFreshComponentPropsCache,
  writeComponentPropsCache,
};
export type {
  ComponentPropsManifest,
  ExtractedComponentExport,
  ExtractedDataAttribute,
  ExtractedProp,
};

let ts!: typeof TS;

async function ensureTs() {
  if (!ts) {
    const mod = await import('@typescript/typescript6');
    ts = mod.default;
  }
  return ts;
}

const scriptPath = fileURLToPath(import.meta.url);

function buildManifest(): ComponentPropsManifest {
  if (!existsSync(metadataPath)) {
    ensureRegistry(appRoot, { onlyIfMissing: true, quiet: true });
  }
  const metadata = JSON.parse(
    readFileSync(metadataPath, 'utf-8')
  ) as RegistryMetadataFile;
  const items = (metadata.registries.base?.items ?? []).filter(
    hasComponentDocsPage
  );

  const components: Record<string, ExtractedComponentExport[]> = {};

  for (const item of items) {
    const tsxFiles = (item.files ?? [])
      .map((file) => file.path)
      .filter(
        (filePath): filePath is string =>
          typeof filePath === 'string' && filePath.endsWith('.tsx')
      )
      .map((filePath) => join(appRoot, 'src/registry', filePath));

    const exportsList: ExtractedComponentExport[] = [];
    for (const filePath of tsxFiles) {
      exportsList.push(...extractFileExports(ts, repoRoot, filePath));
    }

    if (exportsList.length > 0) {
      exportsList.sort((a, b) => a.name.localeCompare(b.name));
      components[item.name] = exportsList;
    }
  }

  const sortedComponents: Record<string, ExtractedComponentExport[]> = {};
  for (const key of Object.keys(components).sort()) {
    sortedComponents[key] = components[key];
  }

  return {
    components: sortedComponents,
    schemaVersion: 1,
  };
}

async function main(argv = process.argv.slice(2)) {
  const args = new Set(argv);
  const force = args.has('--force');

  if (!existsSync(metadataPath)) {
    ensureRegistry(appRoot, { onlyIfMissing: true, quiet: true });
  }

  const inputSha256 = computeComponentPropsInputHash();
  if (!force) {
    const cached = readFreshComponentPropsCache({ inputSha256 });
    if (cached) {
      console.info(
        `Component props manifest is up to date (${cached.componentCount} components).`
      );
      return;
    }
  }

  await ensureTs();
  const manifest = buildManifest();
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  const componentCount = Object.keys(manifest.components).length;

  let existing: string | null = null;
  try {
    existing = readFileSync(outputPath, 'utf-8');
  } catch {
    existing = null;
  }

  if (existing !== serialized) {
    mkdirSync(dirname(outputPath), { recursive: true });
    const tempOutputPath = `${outputPath}.${process.pid}.tmp`;
    writeFileSync(tempOutputPath, serialized, 'utf-8');
    renameSync(tempOutputPath, outputPath);
  }

  writeComponentPropsCache({ componentCount, inputSha256 });

  if (args.has('--check')) {
    console.info(
      `Component props manifest is up to date (${componentCount} components).`
    );
  } else {
    console.info(
      `Wrote ${relative(repoRoot, outputPath)} (${componentCount} components).`
    );
  }
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(scriptPath);
  } catch {
    return resolve(process.argv[1]) === scriptPath;
  }
};

if (isMain()) {
  await main();
}
