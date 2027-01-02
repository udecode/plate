import { PLATE_SITE_URL } from './pricing';

export const PLATE_REGISTRY_NAMESPACE = '@plate';

const plateRegistryOrigin =
  process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/u, '') ||
  PLATE_SITE_URL;

export const plateRegistryDirectory = [
  {
    name: PLATE_REGISTRY_NAMESPACE,
    homepage: plateRegistryOrigin,
    url: `${plateRegistryOrigin}/r/{style}/{name}.json`,
    description: 'AI-powered rich text editor for React.',
  },
] as const;
