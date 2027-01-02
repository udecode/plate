import { PLATE_REGISTRY_NAMESPACE } from '@/lib/plate-registry-config';
import { PLATE_DEFAULT_REGISTRY_STYLE } from '@/lib/plate-registry-styles';

const absoluteUrlPattern = /^https?:\/\//;
const localRegistryUrl = `http://localhost:3000/rd/${PLATE_DEFAULT_REGISTRY_STYLE}/`;
const plateRegistrySpecifierPattern = /^@plate\/(.+)$/;

function getPlateRegistryItemName(item: string) {
  return item.match(plateRegistrySpecifierPattern)?.[1] ?? item;
}

export function getRegistryItemSpecifier(name: string) {
  const item = name.trim();

  if (
    item.startsWith('@') ||
    item.startsWith('/') ||
    item.startsWith('./') ||
    item.startsWith('../') ||
    absoluteUrlPattern.test(item)
  ) {
    return item;
  }

  return `${PLATE_REGISTRY_NAMESPACE}/${item}`;
}

export function getRegistryClipboardItemSpecifier(name: string) {
  const item = name.trim();

  if (process.env.NODE_ENV !== 'development') {
    return getRegistryItemSpecifier(item);
  }

  if (
    item.startsWith('/') ||
    item.startsWith('./') ||
    item.startsWith('../') ||
    absoluteUrlPattern.test(item)
  ) {
    return item;
  }

  const itemName = getPlateRegistryItemName(item);

  return `${localRegistryUrl}${itemName.endsWith('.json') ? itemName : `${itemName}.json`}`;
}

export function toShellPackageArguments(dependencies: readonly string[]) {
  return dependencies
    .map((dependency) =>
      /^[\w@/.-]+$/.test(dependency) ? dependency : `"${dependency}"`
    )
    .join(' ');
}

export type PackageManager = 'bun' | 'npm' | 'pnpm' | 'yarn';

const packageManagerRunners: Record<PackageManager, string> = {
  bun: 'bunx --bun',
  npm: 'npx',
  pnpm: 'pnpm dlx',
  yarn: 'yarn dlx',
};

export function getRegistryInstallCommand(
  name: string,
  packageManager: PackageManager = 'npm'
) {
  return `${packageManagerRunners[packageManager]} shadcn@latest add ${getRegistryItemSpecifier(name)}`;
}

export function getRegistryClipboardInstallCommand(name: string) {
  return `npx shadcn@latest add ${getRegistryClipboardItemSpecifier(name)}`;
}
