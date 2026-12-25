import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  type RegistryItem,
  type RegistryItemFile,
  registryItemSchema,
} from 'shadcn/schema';

import {
  getPlateRegistryState,
  getRegistryDefinition,
  getSeenKey,
  normalizeRegistryFilePath,
  resolveRegistryDependency,
  resolveRegistryEdge,
  resolveRegistrySourceFile,
  shadcnItemsByName,
} from './rehype-registry-state';

const REGISTRY_TARGET_ALIAS_PREFIX = /^@(?=(?:components|hooks|lib|ui)\/)/;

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

export function formatRegistryTargetPath(target: string) {
  return target.replace(REGISTRY_TARGET_ALIAS_PREFIX, '');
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

  files = fixFilePaths(files);

  const parsed = registryItemSchema.safeParse({
    ...result.data,
    files,
  });

  if (!parsed.success) {
    console.error(parsed.error.message);

    return null;
  }

  return parsed.data;
}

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

  if (!isShadcn && dependency.isShadcn) {
    return [];
  }

  const item = dependency.isShadcn
    ? shadcnItemsByName.get(itemName)
    : getPlateRegistryState().itemsByName.get(itemName);

  if (!item) return [];

  const allFiles = [...(item.files ?? [])].map((file) => {
    const filePath = typeof file === 'string' ? file : file.path;
    const normalizedPath = filePath.startsWith('src/registry/')
      ? filePath
      : `src/registry/${filePath}`;

    return typeof file === 'string'
      ? { path: normalizedPath }
      : { ...file, path: normalizedPath };
  });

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

  return Array.from(
    new Map(allFiles.map((file) => [file.path, file])).values()
  );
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

  const firstFilePath = files[0].path;
  const firstFilePathDir = path.dirname(firstFilePath);

  return files.map((file) => ({
    ...file,
    path: path.relative(firstFilePathDir, file.path),
    target: getFileTarget(file),
  }));
}
