import type { Route } from 'next';
import type { LinkProps } from 'next/link';

const ABSOLUTE_HREF_REGEX = /^[a-z][a-z\d+\-.]*:/i;
// Release archives (/docs/releases/<major>) have no /cn route.
const CN_HOME_OR_DOCS_REGEX =
  /^\/(?:(?:docs(?!\/releases\/\d)|pricing|account)(?:[/?#]|$)|blocks(?:[?#]|$)|(?:[?#]|$))/;

export const hasCnPage = (href: string) => CN_HOME_OR_DOCS_REGEX.test(href);

export function hrefWithLocale(href: string, locale: string): Route;
export function hrefWithLocale(href: string, locale: string): string {
  if (locale !== 'cn' || !hasCnPage(href)) return href;

  return href === '/' ? '/cn' : `/cn${href}`;
}

export const toLinkHref = (href: string): LinkProps<string>['href'] => {
  if (ABSOLUTE_HREF_REGEX.test(href)) return new URL(href);
  if (href.startsWith('#')) return { hash: href.slice(1) };
  if (href.startsWith('?')) return { search: href.slice(1) };

  const hashIndex = href.indexOf('#');
  const withoutHash = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const hash = hashIndex === -1 ? undefined : href.slice(hashIndex + 1);
  const searchIndex = withoutHash.indexOf('?');
  const pathname =
    searchIndex === -1 ? withoutHash : withoutHash.slice(0, searchIndex);
  const search =
    searchIndex === -1 ? undefined : withoutHash.slice(searchIndex + 1);

  return {
    ...(hash ? { hash } : {}),
    pathname,
    ...(search ? { search } : {}),
  };
};
