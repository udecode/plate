import path from 'node:path';

import type { UnistNode } from '@/types/unist';

import { failInvariant } from './failInvariant';
import {
  getPlateRegistryState,
  getSeenKey,
  registryShadcn,
  resolveRegistryDependency,
  resolveRegistryEdge,
  shadcnItemsByName,
} from './rehype-registry-state';

export {
  fixImport,
  formatRegistryTargetPath,
  getRegistryItem,
} from './rehype-registry-item';
export {
  getRegistryDefinition,
  normalizeRegistryFilePath,
  resolveRegistrySourceFile,
} from './rehype-registry-state';

export function getNodeAttributeByName(node: UnistNode, name: string) {
  return node.attributes?.find((attribute) => attribute.name === name);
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
          existingNode.path = innerPath;
        } else {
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
