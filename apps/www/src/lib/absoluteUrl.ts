import { resolveSiteUrl } from '@/config/site';

export function absoluteUrl(path: string) {
  const base =
    process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/u, '') ||
    resolveSiteUrl();

  return `${base}${path}`;
}
