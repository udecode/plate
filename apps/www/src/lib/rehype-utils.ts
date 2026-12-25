import { existsSync, promises as fs, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  type Registry,
  type RegistryItem,
  type RegistryItemFile,
  registryItemSchema,
} from 'shadcn/schema';

import type { UnistNode } from '@/types/unist';

import registryShadcnData from '../../registry-shadcn.json';
import { failInvariant } from './failInvariant';
import {
  PLATE_DEFAULT_REGISTRY_BASE,
  type PlateRegistryBase,
} from './plate-registry-styles';

type RegistryMetadataFile = {
  generation: string;
  registries: Record<PlateRegistryBase, Registry>;
};

const registryShadcn = registryShadcnData as unknown as Registry;

const PLATE_REGISTRY_NAMESPACE = '@plate/';
const SHADCN_REGISTRY_NAMESPACE = '@shadcn/';
const shadcnRegistryNames = new Set(
  registryShadcn.items.map((item) => item.name)
);
const shadcnItemsByName = new Map(
  registryShadcn.items.map((item) => [item.name, item])
);

let cachedPlateRegistry: {
  itemsByName: Map<string, RegistryItem>;
  mtimeMs: number;
  names: Set<string>;
  path: string;
  registry: Registry;
} | null = null;

function resolveRegistryMetadataPath() {
  const appPath = path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'src/__registry__/registry-metadata.json'
  );
  if (
    existsSync(
      /* turbopackIgnore: true */
      appPath
    )
  ) {
    return appPath;
  }

  const repoPath = path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'apps/www/src/__registry__/registry-metadata.json'
  );
  if (
    existsSync(
      /* turbopackIgnore: true */
      repoPath
    )
  ) {
    return repoPath;
  }

  return appPath;
}

function readRegistryMetadataMtime(metadataPath: string) {
  try {
    return statSync(
      /* turbopackIgnore: true */
      metadataPath
    ).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        `Registry metadata not found at ${metadataPath}. Run pnpm --filter www build:registry.`,
        { cause: error }
      );
    }
    throw error;
  }
}

function getPlateRegistryState() {
  if (
    cachedPlateRegistry &&
    process.env.NEXT_PHASE === 'phase-production-build'
  ) {
    return cachedPlateRegistry;
  }

  const metadataPath = resolveRegistryMetadataPath();
  const mtimeMs = readRegistryMetadataMtime(metadataPath);

  if (
    cachedPlateRegistry &&
    cachedPlateRegistry.path === metadataPath &&
    cachedPlateRegistry.mtimeMs === mtimeMs
  ) {
    return cachedPlateRegistry;
  }

  const parsed = JSON.parse(
    readFileSync(
      /* turbopackIgnore: true */
      metadataPath,
      'utf-8'
    )
  ) as RegistryMetadataFile;
  const registry = parsed.registries[PLATE_DEFAULT_REGISTRY_BASE];

  cachedPlateRegistry = {
    itemsByName: new Map(registry.items.map((item) => [item.name, item])),
    mtimeMs,
    names: new Set(registry.items.map((item) => item.name)),
    path: metadataPath,
    registry,
  };

  return cachedPlateRegistry;
}

function resolveRegistryDependency(name: string, isShadcnContext?: boolean) {
  if (name.startsWith(PLATE_REGISTRY_NAMESPACE)) {
    return {
      isShadcn: false,
      name: name.slice(PLATE_REGISTRY_NAMESPACE.length),
    };
  }

  if (name.startsWith(SHADCN_REGISTRY_NAMESPACE)) {
    return {
      isShadcn: true,
      name: name.slice(SHADCN_REGISTRY_NAMESPACE.length),
    };
  }

  if (isShadcnContext) {
    return { isShadcn: true, name };
  }

  if (getPlateRegistryState().names.has(name)) {
    return { isShadcn: false, name };
  }

  if (shadcnRegistryNames.has(name)) {
    return { isShadcn: true, name };
  }

  return { isShadcn: false, name };
}

// A dependency list holds `@plate/<name>` for a Plate item and a bare name for
// a shadcn item; check-registry-source rejects a bare name shadcn lacks.
function resolveRegistryEdge(edge: string) {
  if (edge.startsWith(PLATE_REGISTRY_NAMESPACE)) {
    return {
      isShadcn: false,
      name: edge.slice(PLATE_REGISTRY_NAMESPACE.length),
    };
  }

  return {
    isShadcn: true,
    name: edge.startsWith(SHADCN_REGISTRY_NAMESPACE)
      ? edge.slice(SHADCN_REGISTRY_NAMESPACE.length)
      : edge,
  };
}

function getSeenKey(name: string, isShadcn?: boolean) {
  return `${isShadcn ? 'shadcn' : 'plate'}:${name}`;
}

export function fixImport(content: string) {
  const direct = content
    .replaceAll('@/registry/components/', '@/components/')
    .replaceAll('@/registry/hooks/', '@/hooks/')
    .replaceAll('@/registry/lib/', '@/lib/');
  const regex =
    /@\/(.+?)\/((?:.*?\/)?(?:components|ui|hooks|lib|example))\/([\w-]+)/g;

  const replacement = (
    match: string,
    _path: string,
    type: string,
    component: string
  ) => {
    if (type.endsWith('components') || type.endsWith('example')) {
      return `@/components/${component}`;
    }
    if (type.endsWith('ui')) {
      return `@/components/ui/${component}`;
    }
    if (type.endsWith('hooks')) {
      return `@/hooks/${component}`;
    }
    if (type.endsWith('lib')) {
      return `@/lib/${component}`;
    }

    return match;
  };

  return direct.replaceAll(regex, replacement);
}

export function getNodeAttributeByName(node: UnistNode, name: string) {
  return node.attributes?.find((attribute) => attribute.name === name);
}

export function normalizeRegistryFilePath(filePath: string) {
  return filePath.startsWith('src/registry/')
    ? filePath
    : `src/registry/${filePath}`;
}

export function getRegistryDefinition(name: string, isShadcn?: boolean) {
  return isShadcn
    ? shadcnItemsByName.get(name)
    : getPlateRegistryState().itemsByName.get(name);
}

export function getAllFiles(
  name: string,
  seen = new Set<string>(),
  isShadcn?: boolean
) {
  const dependency = resolveRegistryDependency(name, isShadcn);
  const itemName = dependency.name;
  const seenKey = getSeenKey(itemName, dependency.isShadcn);

  if (seen.has(seenKey)) return [];

  seen.add(seenKey);

  const component: any = dependency.isShadcn
    ? shadcnItemsByName.get(itemName)
    : getPlateRegistryState().itemsByName.get(itemName);

  if (!component) {
    throw new Error(`File ${itemName} not found`);
  }

  const files: string[] = [
    ...(component.files ?? []),
    ...(component.registryDependencies ?? []).flatMap((dep: any) => {
      const childDependency = resolveRegistryEdge(dep);

      return getAllFiles(
        childDependency.name,
        seen,
        childDependency.isShadcn
      ).filter(Boolean);
    }),
  ];

  const uniqueFiles = Array.from(new Set(files));

  return processFiles(uniqueFiles);
}

function processFiles(
  files: Array<{ path: string; file?: string } | string>
): Array<{
  file: string;
  language: string;
  name: string;
  type: string;
}> {
  return files.map((fileOrObj) => {
    const file =
      typeof fileOrObj === 'string'
        ? fileOrObj
        : (fileOrObj.path ?? fileOrObj.file);

    return {
      file,
      language: path.extname(file).slice(1),
      name: path.basename(file),
      type: getFileType(file),
    };
  });
}

function getFileType(file: string): string {
  if (file.includes('components/')) {
    return 'components';
  }
  if (file.includes('ui/')) {
    return 'ui';
  }
  if (file.includes('hooks/')) {
    return 'hooks';
  }
  if (file.includes('lib/')) {
    return 'lib';
  }
  if (file.includes('example/')) {
    return 'example';
  }

  return 'unknown';
}

export function getAllDependencies(
  name: string,
  seen = new Set<string>(),
  isShadcn?: boolean
): string[] {
  const dependency = resolveRegistryDependency(name, isShadcn);
  const registryTarget = dependency.isShadcn
    ? registryShadcn
    : getPlateRegistryState().registry;
  const itemName = dependency.name;
  const seenKey = getSeenKey(itemName, dependency.isShadcn);

  if (seen.has(seenKey)) return [];

  seen.add(seenKey);

  const component = dependency.isShadcn
    ? shadcnItemsByName.get(itemName)
    : getPlateRegistryState().itemsByName.get(itemName);

  if (!component) {
    throw new Error(
      `Dependency ${itemName} not found from ${registryTarget.name}`
    );
  }

  const deps = [
    ...(component.dependencies ?? []),
    ...(component.registryDependencies ?? []).flatMap((dep) => {
      const childDependency = resolveRegistryEdge(dep);

      return getAllDependencies(
        childDependency.name,
        seen,
        childDependency.isShadcn
      );
    }),
  ];

  return Array.from(new Set(deps));
}

export async function getRegistryItem(
  name: string,
  prefetch = false
): Promise<RegistryItem | null> {
  const item = getRegistryDefinition(name);

  if (!item) {
    return null;
  }

  const registryItem = {
    ...item,
    files: item.files?.map((file: unknown) =>
      typeof file === 'string' ? { path: file } : file
    ),
  };

  // Fail early before doing expensive file operations.
  const result = registryItemSchema.safeParse(registryItem);

  if (!result.success) {
    return null;
  }

  let files: typeof result.data.files = [];
  const seen = new Set<string>();
  const firstFilePath = result.data.files?.[0]?.path
    ? normalizeRegistryFilePath(result.data.files[0].path)
    : undefined;

  // Get all files including dependencies
  const allFiles = await getAllItemFiles(name, seen);

  for (const file of allFiles) {
    const relativePath = path.relative(process.cwd(), file.path);

    const content =
      !prefetch || file.path === firstFilePath
        ? await getFileContent(file as any)
        : undefined;

    files.push({
      ...file,
      content,
      path: relativePath,
    } as any);
  }

  // Get meta.
  // Assume the first file is the main file.
  // const meta = await getFileMeta(files[0].path);

  // Fix file paths.
  files = fixFilePaths(files);

  const parsed = registryItemSchema.safeParse({
    ...result.data,
    files,
    // meta,
  });

  if (!parsed.success) {
    console.error(parsed.error.message);

    return null;
  }

  return parsed.data;
}

// New helper function to get all files including dependencies
async function getAllItemFiles(
  name: string,
  seen = new Set<string>(),
  isShadcn?: boolean
): Promise<Array<{ path: string; type?: string }>> {
  const dependency = resolveRegistryDependency(name, isShadcn);
  const itemName = dependency.name;
  const seenKey = getSeenKey(itemName, dependency.isShadcn);

  if (seen.has(seenKey)) return [];

  seen.add(seenKey);

  // Skip shadcn files unless explicitly requested
  if (!isShadcn && dependency.isShadcn) {
    return [];
  }

  const item = dependency.isShadcn
    ? shadcnItemsByName.get(itemName)
    : getPlateRegistryState().itemsByName.get(itemName);

  if (!item) return [];

  const allFiles = [...(item.files ?? [])].map((file) => {
    const filePath = typeof file === 'string' ? file : file.path;
    // Ensure path starts with src/registry/
    const normalizedPath = filePath.startsWith('src/registry/')
      ? filePath
      : `src/registry/${filePath}`;

    return typeof file === 'string'
      ? { path: normalizedPath }
      : { ...file, path: normalizedPath };
  });

  // Recursively get files from dependencies
  for (const dep of item.registryDependencies ?? []) {
    const childDependency = resolveRegistryEdge(dep);

    if (!dependency.isShadcn && childDependency.isShadcn) {
      continue;
    }

    const depFiles = await getAllItemFiles(
      childDependency.name,
      seen,
      childDependency.isShadcn
    );

    if (depFiles.length > 0) {
      allFiles.push(...depFiles);
    }
  }

  // Remove duplicates based on path
  const uniqueFiles = Array.from(
    new Map(allFiles.map((file) => [file.path, file])).values()
  );

  return uniqueFiles;
}

export function resolveRegistrySourceFile(appRoot: string, filePath: string) {
  const relativePath = filePath.replace(/^src\/registry\//, '');

  if (
    path.isAbsolute(relativePath) ||
    relativePath.split(/[\\/]/).includes('..')
  ) {
    throw new Error(`Invalid registry file path: ${filePath}`);
  }

  return path.join(appRoot, 'src/registry', relativePath);
}

async function getFileContent(file: RegistryItemFile) {
  const filePath = resolveRegistrySourceFile(
    /* turbopackIgnore: true */
    process.cwd(),
    file.path
  );

  // Next config explicitly traces this subtree for every runtime consumer.
  const raw = await fs.readFile(
    /* turbopackIgnore: true */
    filePath,
    'utf-8'
  );

  return fixImport(raw);
}

const REGISTRY_TARGET_ALIAS_PREFIX = /^@(?=(?:components|hooks|lib|ui)\/)/;

export function formatRegistryTargetPath(target: string) {
  return target.replace(REGISTRY_TARGET_ALIAS_PREFIX, '');
}

function getFileTarget(file: RegistryItemFile) {
  let { target } = file;

  if (!target || target === '') {
    const fileName = file.path.split('/').pop();

    if (file.type === 'registry:component') {
      target = file.path.replace('src/registry/', '');
    }
    if (file.type === 'registry:block' || file.type === 'registry:example') {
      target = `components/${fileName}`;
    }
    if (file.type === 'registry:ui') {
      target = `components/ui/${fileName}`;
    }
    if (file.type === 'registry:hook') {
      target = `hooks/${fileName}`;
    }
    if (file.type === 'registry:lib') {
      target = `lib/${fileName}`;
    }
  }

  return formatRegistryTargetPath(target ?? '');
}

function fixFilePaths(files: RegistryItem['files']) {
  if (!files?.length) {
    return [];
  }

  // Resolve all paths relative to the first file's directory.
  const firstFilePath = files[0].path;
  const firstFilePathDir = path.dirname(firstFilePath);

  return files.map((file) => ({
    ...file,
    path: path.relative(firstFilePathDir, file.path),
    target: getFileTarget(file),
  }));
}

export type FileTree = {
  name: string;
  children?: FileTree[];
  path?: string;
};

export function createFileTreeForRegistryItemFiles(
  files?: Array<{ path: string; target?: string }>
) {
  if (!files) {
    return null;
  }

  const root: FileTree[] = [];

  for (const file of files) {
    const innerPath = file.target ?? file.path;
    const parts = innerPath.split('/');
    let currentLevel = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      let existingNode: FileTree | undefined;

      for (const node of currentLevel) {
        if (node.name === part) {
          existingNode = node;
          break;
        }
      }

      if (existingNode) {
        if (isFile) {
          // Update existing file node with full path
          existingNode.path = innerPath;
        } else {
          // Move to next level in the tree
          currentLevel =
            existingNode.children ??
            failInvariant('Expected value to be defined');
        }
      } else {
        const newNode: FileTree = isFile
          ? { name: part, path: innerPath }
          : { children: [], name: part };

        currentLevel.push(newNode);

        if (!isFile) {
          currentLevel =
            newNode.children ?? failInvariant('Expected value to be defined');
        }
      }
    }
  }

  return root;
}
