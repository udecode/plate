'use client';

import {
  ArrowUpRightIcon,
  CheckIcon,
  LockIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getTierCtaLabel } from '@/lib/pricing';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  type AccountLocale,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  type CatalogEntitlement,
  getCatalogAccess,
  PRO_SKILLS,
  PRO_SLICES,
} from './account-catalog';
import { PLATE_GITHUB_ORG, type TemplateSeatStatus } from './account-page-copy';
import {
  getBusinessItems,
  getModuleGroups,
  getSkillItems,
  PLATE_VERIFY_ITEM_ID,
} from './catalog-items';
import { CatalogRow, matches } from './catalog-primitives';
import { CatalogTemplateRows } from './catalog-template-rows';
import { CATALOG_TOTAL, type CatalogItem, COPY } from './unlocked-catalog-copy';

const TAB_TOTALS = {
  business: BUSINESS_MODULES.length + BUSINESS_SKILLS.length + 1,
  modules: PRO_SLICES.length,
  skills: PRO_SKILLS.length,
} as const;

type CatalogTab = keyof typeof TAB_TOTALS;

const CATALOG_TABS: readonly CatalogTab[] = ['modules', 'skills', 'business'];

export type { TemplateSeatStatus };

export function UnlockedCatalog({
  apiKeyCount,
  apiUrl,
  entitlement,
  githubUsername,
  isInvitingSeat = false,
  isLinkingGitHub = false,
  locale,
  onAddSelfSeat,
  onInstallCopied,
  onLinkGitHub,
  seatStatus,
}: {
  apiKeyCount: number;
  apiUrl: string;
  entitlement: CatalogEntitlement;
  githubUsername: string | null;
  locale: AccountLocale;
  seatStatus: TemplateSeatStatus;
  isInvitingSeat?: boolean;
  isLinkingGitHub?: boolean;
  onAddSelfSeat?: () => void;
  onInstallCopied?: () => void;
  onLinkGitHub?: () => void;
}) {
  const t = COPY[locale];
  const access = getCatalogAccess(entitlement);
  const businessUnlocked = access.hasBusiness || access.hasVerifyCi;
  const [activeTab, setActiveTab] = React.useState<CatalogTab>('modules');
  const [query, setQuery] = React.useState('');
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const normalizedQuery = query.trim().toLowerCase();

  const renderRows = (
    items: readonly CatalogItem[],
    tab: CatalogTab,
    isLocked: (item: CatalogItem) => boolean = () => false
  ) =>
    items
      .filter((item) => matches(item, normalizedQuery))
      .map((item) => {
        const key = `${tab}:${item.id}`;
        return (
          <CatalogRow
            key={key}
            expanded={expanded === key}
            item={item}
            locale={locale}
            locked={isLocked(item)}
            onCopied={onInstallCopied}
            onToggle={() => setExpanded(expanded === key ? null : key)}
            slot={tab === 'business' ? 'catalog-business-row' : undefined}
          />
        );
      });

  const visibleGroups = getModuleGroups(locale)
    .map((group) => ({ ...group, rows: renderRows(group.items, 'modules') }))
    .filter((group) => group.rows.length > 0);
  const visibleSkills = renderRows(getSkillItems(apiUrl, locale), 'skills');
  const visibleBusiness = renderRows(
    getBusinessItems(apiUrl, locale),
    'business',
    (item) =>
      item.id === PLATE_VERIFY_ITEM_ID
        ? !access.hasVerifyCi
        : !access.hasBusiness
  );
  const matchCounts: Record<CatalogTab, number> = {
    business: visibleBusiness.length,
    modules: visibleGroups.reduce((sum, group) => sum + group.rows.length, 0),
    skills: visibleSkills.length,
  };

  const emptyState = (
    <div className="space-y-2 p-4 text-center text-sm text-muted-foreground">
      <p>{t.noMatches}</p>
      {CATALOG_TABS.some((tab) => matchCounts[tab] > 0) && (
        <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
          <span>{t.matchesElsewhere}</span>
          {CATALOG_TABS.filter((tab) => matchCounts[tab] > 0).map((tab) => (
            <Button
              key={tab}
              onClick={() => setActiveTab(tab)}
              size="xs"
              type="button"
              variant="outline"
            >
              {`${t.tabNames[tab]} (${matchCounts[tab]}) →`}
            </Button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <section
      className="scroll-mt-20 rounded-xl border bg-card outline-none"
      data-slot="unlocked-catalog"
      id="unlocked-catalog"
      tabIndex={-1}
    >
      <div className="p-5 pb-4">
        <h2 className="text-base font-semibold tracking-tight">
          {t.quickInstall}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {t.quickInstallLead}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 pt-4 pb-3">
        <h3 className="text-xs font-medium text-muted-foreground">
          {t.templatesHeading}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {seatStatus === 'ready' && (
            <Badge variant="secondary">
              <CheckIcon className="text-emerald-600 dark:text-emerald-400" />
              {t.seatReady}
            </Badge>
          )}
          {seatStatus === 'invited-self' && (
            <>
              <Badge variant="secondary">{t.inviteSent}</Badge>
              <Button asChild size="xs" variant="outline">
                <a
                  href={`https://github.com/orgs/${PLATE_GITHUB_ORG}/invitation`}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t.acceptGitHubInvite}
                  <ArrowUpRightIcon aria-hidden className="size-3" />
                </a>
              </Button>
            </>
          )}
          {seatStatus === 'invited-team' && (
            <Badge variant="secondary">{t.inviteSent}</Badge>
          )}
          {seatStatus === 'pending-invite' && (
            <Badge variant="secondary">{t.invitePending}</Badge>
          )}
          {seatStatus === 'needs-github-link' && (
            <>
              <Badge variant="outline">{t.needsSeat}</Badge>
              {onLinkGitHub && (
                <Button
                  disabled={isLinkingGitHub}
                  onClick={onLinkGitHub}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {isLinkingGitHub ? t.linkingGitHub : t.linkGitHub}
                </Button>
              )}
            </>
          )}
          {seatStatus === 'needs-seat' && (
            <>
              <Badge variant="outline">{t.needsSeat}</Badge>
              {githubUsername && onAddSelfSeat ? (
                <Button
                  disabled={isInvitingSeat}
                  onClick={onAddSelfSeat}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {isInvitingSeat
                    ? t.invitingSeat
                    : `${t.addSelf}${githubUsername}`}
                </Button>
              ) : (
                <Button asChild size="xs" variant="outline">
                  <a href="#seats">{t.inviteDeveloper}</a>
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="px-5">
        <CatalogTemplateRows
          locale={locale}
          onInstallCopied={onInstallCopied}
        />
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t px-5 pt-4">
        <h3 className="text-xs font-medium text-muted-foreground">
          {t.registryCommandsHeading}
        </h3>
        {apiKeyCount > 0 ? (
          <Badge variant="secondary">
            <CheckIcon className="text-emerald-600 dark:text-emerald-400" />
            {t.keyReady}
          </Badge>
        ) : (
          <Badge asChild variant="outline">
            <a href="#keys">{t.needsKey}</a>
          </Badge>
        )}
      </div>

      <Tabs
        className="mt-3 gap-4 px-5"
        onValueChange={(value) => {
          const tab = CATALOG_TABS.find((id) => id === value);
          if (tab) setActiveTab(tab);
        }}
        value={activeTab}
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <TabsList className="w-full sm:w-fit">
            {CATALOG_TABS.map((tab) => (
              <TabsTrigger
                key={tab}
                className="gap-1 text-[13px] tabular-nums sm:px-3 sm:text-sm"
                value={tab}
              >
                {tab === 'business' && !businessUnlocked && (
                  <LockIcon className="size-3" />
                )}
                <span>
                  {t.tabNames[tab]} (
                  {normalizedQuery ? matchCounts[tab] : TAB_TOTALS[tab]})
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="relative sm:w-72">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t.filter}
              className="px-8.5 text-sm pointer-coarse:text-base"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  setQuery('');
                }
              }}
              placeholder={t.filter}
              value={query}
            />
            {query && (
              <button
                aria-label={t.clearFilter}
                className="absolute inset-y-0 right-0 flex w-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                onClick={() => setQuery('')}
                type="button"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        <TabsContent className="space-y-5" value="modules">
          {visibleGroups.map((group) => (
            <div key={group.id}>
              <h3 className="mb-2 flex justify-between gap-3 text-xs font-medium text-muted-foreground">
                {group.title}
                <span className="font-normal tabular-nums">
                  {group.rows.length}
                </span>
              </h3>
              <div className="rounded-lg border">{group.rows}</div>
            </div>
          ))}
          {visibleGroups.length === 0 && (
            <div className="rounded-lg border">{emptyState}</div>
          )}
        </TabsContent>

        <TabsContent value="skills">
          <div className="rounded-lg border">
            {visibleSkills.length > 0 ? visibleSkills : emptyState}
          </div>
        </TabsContent>

        <TabsContent className="space-y-3" value="business">
          {!businessUnlocked && (
            <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span>{t.businessLocked}</span>
              <Link
                className="shrink-0 font-medium hover:underline"
                href={hrefWithLocale('/pricing#business-deliverables', locale)}
              >
                {getTierCtaLabel('business', locale)} →
              </Link>
            </div>
          )}
          <div className="rounded-lg border">
            {visibleBusiness.length > 0 ? visibleBusiness : emptyState}
          </div>
        </TabsContent>
      </Tabs>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
        <span className="tabular-nums">
          {access.unlockedCount} {t.ofLabel} {CATALOG_TOTAL}
        </span>
        <div className="flex gap-4 *:hover:text-foreground">
          <Link href={hrefWithLocale('/docs/pro', locale)}>{t.proDocs}</Link>
          <Link href={hrefWithLocale('/docs/business', locale)}>
            {t.businessDocs}
          </Link>
        </div>
      </div>
    </section>
  );
}
