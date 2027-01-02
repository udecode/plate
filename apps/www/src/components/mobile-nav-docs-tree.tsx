'use client';

import { ArrowLeftIcon, ArrowRightIcon, ChevronRightIcon } from 'lucide-react';
import type { Route } from 'next';
import Link, { type LinkProps } from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';

import { DocsLaneSwitcher } from '@/components/docs-lane-switcher';
import { ExperimentalBadge } from '@/components/experimental-badge';
import { LabelPill } from '@/components/label-pill';
import { getAccountNavLabel } from '@/lib/account-session';
import {
  getLocalizedNavTitle,
  getVisibleNavLabels,
  isAbsoluteHref,
  normalizeDocsHref,
} from '@/lib/docs-nav-helpers';
import {
  type DocsSidebar,
  entersNestedRoot,
  isDocsNavItemExpanded,
  selectDocsSidebar,
} from '@/lib/docs-sidebar';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

const FLATTEN_SECTIONS = new Set<string>();

function NavLabel({
  label,
  title,
}: {
  label: SidebarNavItem['label'];
  title?: string;
}) {
  const values = getVisibleNavLabels(label, title);

  if (values.length === 0) return null;

  return (
    <span className="ml-2 inline-flex gap-1 align-middle">
      {values.map((value) => (
        <LabelPill key={value} label={value} />
      ))}
    </span>
  );
}

export function MobileLink({
  children,
  className,
  href,
  onOpenChange,
  ...props
}: Omit<LinkProps<string>, 'href'> & {
  children: React.ReactNode;
  className?: string;
  href: Route;
  onOpenChange?: (open: boolean) => void;
  rel?: string;
  target?: string;
}) {
  const router = useRouter();
  const external = isAbsoluteHref(href);

  return (
    <Link
      className={cn('font-medium text-2xl', className)}
      onClick={(event) => {
        onOpenChange?.(false);

        if (external) return;

        event.preventDefault();
        router.push(href);
      }}
      href={href}
      {...props}
    >
      {children}
    </Link>
  );
}

export function MobileNavLink({
  active = false,
  alignMarkersRight = false,
  authenticated,
  className,
  expanded,
  item,
  locale,
  onOpenChange,
  opensRoot = false,
}: {
  authenticated: boolean;
  item: SidebarNavItem;
  locale: 'cn' | 'en';
  onOpenChange: (open: boolean) => void;
  active?: boolean;
  alignMarkersRight?: boolean;
  className?: string;
  expanded?: boolean;
  opensRoot?: boolean;
}) {
  if (item.disabled || !item.href) return null;

  const href = hrefWithLocale(item.href, locale);
  const external = item.external || isAbsoluteHref(href);
  const labelTitle =
    item.href === '/account'
      ? getAccountNavLabel(locale, authenticated)
      : getLocalizedNavTitle(item, locale);
  const labels = alignMarkersRight
    ? getVisibleNavLabels(item.label, labelTitle)
    : [];

  return (
    <MobileLink
      aria-current={active ? 'page' : undefined}
      className={className}
      onOpenChange={onOpenChange}
      href={href}
      rel={external ? 'noreferrer' : undefined}
      target={external ? '_blank' : undefined}
    >
      {alignMarkersRight ? (
        <>
          <span className="min-w-0 truncate">{labelTitle}</span>
          {item.experimental ? <ExperimentalBadge compact /> : null}
          {labels.length > 0 || expanded !== undefined || opensRoot ? (
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {labels.map((value) => (
                <LabelPill key={value} label={value} />
              ))}
              {expanded === undefined ? null : (
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    'size-3.5 text-muted-foreground/70 transition-transform',
                    expanded && 'rotate-90'
                  )}
                />
              )}
              {opensRoot ? (
                <ArrowRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              ) : null}
            </span>
          ) : null}
        </>
      ) : (
        <>
          {labelTitle}
          <NavLabel label={item.label} title={labelTitle} />
        </>
      )}
    </MobileLink>
  );
}

const DOCS_LINK_CLASS =
  'inline-flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-sm font-normal text-muted-foreground hover:text-foreground';

export function MobileNavDocsTree({
  authenticated,
  locale,
  onOpenChange,
  pathname,
  sidebar,
}: {
  authenticated: boolean;
  locale: 'cn' | 'en';
  onOpenChange: (open: boolean) => void;
  pathname: string;
  sidebar: DocsSidebar | undefined;
}) {
  const docsView = selectDocsSidebar(sidebar, pathname);
  const navTree = docsView.sections;
  const normalizedPathname = normalizeDocsHref(pathname);
  const showLaneSwitcher =
    Boolean(sidebar) &&
    !docsView.backLink &&
    (normalizedPathname === '/docs' || normalizedPathname.startsWith('/docs/'));
  const rootSidebar = docsView.backLink ? undefined : sidebar;

  const renderDocsLink = (
    item: SidebarNavItem,
    key: React.Key,
    expanded?: boolean
  ) => {
    const isActive = Boolean(
      item.href && normalizeDocsHref(item.href) === normalizedPathname
    );
    const opensRoot = Boolean(
      item.opensRoot || (item.href && entersNestedRoot(rootSidebar, item.href))
    );

    return (
      <MobileNavLink
        key={key}
        active={isActive}
        alignMarkersRight
        authenticated={authenticated}
        className={cn(
          DOCS_LINK_CLASS,
          isActive && 'bg-accent font-medium text-foreground'
        )}
        expanded={expanded}
        item={item}
        locale={locale}
        onOpenChange={onOpenChange}
        opensRoot={opensRoot}
      />
    );
  };

  return (
    <div className="flex flex-col gap-5">
      {docsView.backLink ? (
        <div className="flex flex-col gap-2">
          <MobileLink
            className="inline-flex min-h-8 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
            href={hrefWithLocale(docsView.backLink.href, locale)}
            onOpenChange={onOpenChange}
          >
            <ArrowLeftIcon className="size-3.5" />
            <span>
              {locale === 'cn'
                ? docsView.backLink.titleCn
                : docsView.backLink.title}
            </span>
          </MobileLink>
          {docsView.nested?.title ? (
            <div className="px-2 font-mono text-xs font-semibold tracking-[0.06em] text-foreground uppercase">
              {docsView.nested.title}
            </div>
          ) : null}
        </div>
      ) : showLaneSwitcher ? (
        <DocsLaneSwitcher
          lane={docsView.lane}
          locale={locale}
          size="lg"
          onNavigate={() => onOpenChange(false)}
        />
      ) : null}
      {navTree.map((section) => (
        <div
          key={section.title ?? section.items?.[0]?.href ?? 'section'}
          className="flex flex-col gap-1.5"
        >
          <div className="px-2 font-mono text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
            {getLocalizedNavTitle(section, locale)}
          </div>
          <div className="flex flex-col gap-0.5">
            {section.items?.map((item) => {
              const shouldFlatten =
                !item.title || FLATTEN_SECTIONS.has(item.title);
              const expanded = item.items?.length
                ? isDocsNavItemExpanded(item, pathname)
                : undefined;
              const showChildren =
                !shouldFlatten && (!item.href || Boolean(expanded));

              if (shouldFlatten && item.items?.length) {
                return item.items.map((nestedItem) =>
                  renderDocsLink(
                    nestedItem,
                    `${section.title}:${nestedItem.href ?? nestedItem.title}`
                  )
                );
              }

              return (
                <React.Fragment
                  key={`${section.title}:${item.href ?? item.title}`}
                >
                  {item.href ? (
                    renderDocsLink(item, item.href, expanded)
                  ) : (
                    <div className="px-2 py-1 text-xs font-medium text-foreground/80">
                      {getLocalizedNavTitle(item, locale)}
                    </div>
                  )}
                  {showChildren && item.items?.length ? (
                    <div className="ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-2">
                      {item.items.map((nestedItem) =>
                        renderDocsLink(
                          nestedItem,
                          nestedItem.href ?? nestedItem.title ?? 'item'
                        )
                      )}
                    </div>
                  ) : null}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
