'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  GitBranchIcon,
  LockIcon,
  PackageIcon,
  PlayIcon,
  SearchIcon,
  ShieldCheckIcon,
  TerminalIcon,
  WrenchIcon,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  type AccountLocale,
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  type CatalogEntitlement,
  PRO_SKILLS,
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
  getBusinessAllModulesInstallCommand,
  getBusinessModuleInstallCommand,
  getBusinessSkillSyncCommand,
  getCatalogAccess,
  getComponentsJsonSnippet,
  getPlateVerifyCommand,
  getProSkillSyncCommand,
  getProSliceInstallCommand,
  getProSliceSyncCommand,
} from './account-catalog';
import {
  PRO_SKILL_DESC_CN,
  PRO_SLICE_COPY_CN,
  PRO_TEMPLATE_DESC_CN,
} from './account-catalog-cn';

const CATEGORY_LABELS: Record<
  AccountLocale,
  Record<ProSliceCategory, string>
> = {
  cn: {
    collaboration: '协作与同步',
    governance: '审批与合规',
    publishing: '发布与导出',
    workspace: '工作区与移动',
  },
  en: {
    collaboration: 'Collab & Sync',
    governance: 'Governance',
    publishing: 'Publishing',
    workspace: 'Workspace',
  },
};

const COPY = {
  cn: {
    allCategories: '全部',
    businessLockedFounding:
      'Founding Plus 用户升级 Business 享 8 折（20% 忠诚折扣）。',
    businessDocs: 'Business 文档',
    businessLockedHint: `升级至 Business 方案以解锁服务端安全策略内核、零网络合规 PDF Worker、${BUSINESS_CANARY_COUNT} 项安全金丝雀测试及 plate verify CI。`,
    businessTab: 'Business 模块',
    businessVerifyDescription: `在你的 CI 运行器中执行形式化模型检查与 ${BUSINESS_CANARY_COUNT} 项安全金丝雀测试（零客户 PII 离开你的环境）。`,
    businessVerifyTitle: 'plate verify CI 运行器',
    componentsJsonHide: '隐藏 components.json',
    componentsJsonShow: '查看 components.json',
    copied: '已复制',
    copyAllBusiness: `复制全部 ${BUSINESS_MODULES.length} 个模块`,
    copyAllSkills: `复制同步全部 ${PRO_SKILLS.length} 项技能`,
    copyCommand: '复制命令',
    copyConfig: '复制 components.json',
    demo: '演示',
    depsLabel: '依赖',
    docs: '文档',
    filterPlaceholder: `筛选 ${PRO_SLICES.length} 个模块（如 collab-do、deck）...`,
    flagshipHeading: '旗舰模板',
    freeCatalogHint: `当前为免费方案。升级至 Pro 或 Business 后，可在此一键复制全部 ${PRO_SLICES.length} 个 @plate-pro/* 模块、${PRO_SKILLS.length} 项部署/升级技能与服务端安全模块的安装命令。`,
    github: 'GitHub',
    githubMirrorNote: '已加入 plate-plus GitHub 组织的成员也可直接运行：',
    heading: '已解锁资源目录',
    liveDemo: '在线演示',
    lockedBadge: '需要 Business',
    noMatches: '没有匹配的模块。',
    proDocs: 'Pro 文档',
    proSkillsTab: 'Pro 技能',
    proSlicesTab: '模板与 @plate-pro/* 模块',
    slicesHeading: 'Pro 模块',
    syncCommandLabel: '3-way 增量同步命令',
    templateAvailable: '已可用',
    unlockedCountSuffix: '项已解锁',
    upgradeCta: '查看方案与升级',
  },
  en: {
    allCategories: 'All',
    businessLockedFounding:
      'Founding Plus holders receive a 20% loyalty discount when upgrading to Business.',
    businessDocs: 'Business docs',
    businessLockedHint: `Upgrade to Business to unlock the server security policy kernel, zero-network Compliance PDF worker, ${BUSINESS_CANARY_COUNT} must-fail security canaries, and plate verify CI.`,
    businessTab: 'Business',
    businessVerifyDescription: `Run formal model checks and the ${BUSINESS_CANARY_COUNT} must-fail security canaries inside your own CI runner with zero customer PII leaving your infrastructure.`,
    businessVerifyTitle: 'plate verify CI runner',
    componentsJsonHide: 'Hide components.json',
    componentsJsonShow: 'Show components.json',
    copied: 'Copied',
    copyAllBusiness: `Copy install all ${BUSINESS_MODULES.length} modules`,
    copyAllSkills: `Copy sync all ${PRO_SKILLS.length} skills`,
    copyCommand: 'Copy',
    copyConfig: 'Copy components.json',
    demo: 'Demo',
    depsLabel: 'Deps',
    docs: 'Docs',
    filterPlaceholder: `Filter ${PRO_SLICES.length} modules (e.g. collab-do, deck)...`,
    flagshipHeading: 'Flagship templates',
    freeCatalogHint: `Your account is on the Free (MIT) tier. Upgrade to Pro or Business to unlock 1-click install commands for all ${PRO_SLICES.length} @plate-pro/* modules, ${PRO_SKILLS.length} Pro skills, and Business security modules.`,
    github: 'GitHub',
    githubMirrorNote: 'Members in the plate-plus GitHub org can also run:',
    heading: 'Unlocked catalog',
    liveDemo: 'Live demo',
    lockedBadge: 'Business plan',
    noMatches: 'No modules match that filter.',
    proDocs: 'Pro docs',
    proSkillsTab: 'Pro skills',
    proSlicesTab: 'Templates & modules',
    slicesHeading: 'Pro modules',
    syncCommandLabel: '3-way upgrade sync',
    templateAvailable: 'Available now',
    unlockedCountSuffix: 'unlocked',
    upgradeCta: 'View plans',
  },
} as const;

function CopyButton({
  className,
  copiedLabel,
  label,
  size = 'sm',
  text,
  variant = 'outline',
}: {
  copiedLabel: string;
  label: string;
  text: string;
  className?: string;
  size?: 'sm' | 'xs';
  variant?: 'ghost' | 'outline' | 'secondary';
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <Button
      className={cn('shrink-0', className)}
      onClick={(event) => {
        event.stopPropagation();
        copyToClipboard(text);
      }}
      size={size}
      type="button"
      variant={variant}
    >
      {isCopied ? (
        <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
      <span>{isCopied ? copiedLabel : label}</span>
    </Button>
  );
}

export function CodeToken({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
      {children}
    </code>
  );
}

export function CopyableCommandBar({
  className,
  command,
  copiedLabel,
  copyLabel,
}: {
  command: string;
  copiedLabel: string;
  copyLabel: string;
  className?: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <div
      className={cn(
        'flex w-full min-w-0 items-center rounded-md border bg-muted/40 transition-colors hover:border-foreground/25',
        className
      )}
    >
      <code
        className="min-w-0 flex-1 overflow-x-auto mask-r-from-[calc(100%-2.5rem)] mask-r-to-transparent py-2 pr-8 pl-3 font-mono text-xs leading-relaxed whitespace-pre text-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        title={command}
      >
        {command}
      </code>
      <div className="shrink-0 border-l px-1 py-1">
        <Button
          aria-label={isCopied ? copiedLabel : copyLabel}
          className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground pointer-coarse:h-8"
          onClick={(event) => {
            event.stopPropagation();
            copyToClipboard(command);
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          {isCopied ? (
            <>
              <CheckIcon className="size-3.5 text-emerald-600 sm:size-3 dark:text-emerald-400" />
              <span className="max-sm:sr-only">{copiedLabel}</span>
            </>
          ) : (
            <>
              <CopyIcon className="size-3.5 sm:size-3" />
              <span className="max-sm:sr-only">{copyLabel}</span>
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

export function UnlockedCatalog({
  apiUrl,
  entitlement,
  locale,
  pricingPath,
}: {
  apiUrl: string;
  entitlement: CatalogEntitlement;
  locale: AccountLocale;
  pricingPath: Route;
}) {
  const t = COPY[locale];
  const categoryLabels = CATEGORY_LABELS[locale];
  const access = getCatalogAccess(entitlement);

  const [query, setQuery] = React.useState('');
  const [selectedCategory, setSelectedCategory] = React.useState<
    'all' | ProSliceCategory
  >('all');
  const [expandedSlice, setExpandedSlice] = React.useState<string | null>(null);
  const [showComponentsJson, setShowComponentsJson] = React.useState(false);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredSlices = React.useMemo(
    () =>
      PRO_SLICES.filter((slice) => {
        if (selectedCategory !== 'all' && slice.category !== selectedCategory) {
          return false;
        }
        if (!normalizedQuery) return true;

        const cnSlice =
          locale === 'cn' ? PRO_SLICE_COPY_CN[slice.name] : undefined;

        return (
          slice.name.toLowerCase().includes(normalizedQuery) ||
          slice.title.toLowerCase().includes(normalizedQuery) ||
          slice.description.toLowerCase().includes(normalizedQuery) ||
          Boolean(
            cnSlice &&
            (cnSlice.title.toLowerCase().includes(normalizedQuery) ||
              cnSlice.description.toLowerCase().includes(normalizedQuery))
          )
        );
      }),
    [locale, normalizedQuery, selectedCategory]
  );

  const componentsJsonSnippet = React.useMemo(
    () => getComponentsJsonSnippet(apiUrl, access.hasBusiness),
    [access.hasBusiness, apiUrl]
  );

  if (!access.hasPro && !access.hasBusiness && !access.hasVerifyCi) {
    return (
      <section
        className="rounded-xl border bg-card p-6 max-sm:rounded-none max-sm:border-0 max-sm:border-t max-sm:bg-transparent max-sm:px-0 max-sm:pt-6 max-sm:pb-0 max-sm:shadow-none"
        data-slot="unlocked-catalog"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <PackageIcon className="size-4 text-muted-foreground" />
              <h2 className="text-base font-semibold tracking-tight">
                {t.heading}
              </h2>
            </div>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              {t.freeCatalogHint}
            </p>
          </div>
          <Button asChild className="shrink-0" size="sm" variant="outline">
            <Link href={pricingPath}>
              {t.upgradeCta}
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section
      className="rounded-xl border bg-card p-6 max-sm:rounded-none max-sm:border-0 max-sm:border-t max-sm:bg-transparent max-sm:px-0 max-sm:pt-6 max-sm:pb-0 max-sm:shadow-none"
      data-slot="unlocked-catalog"
      id="unlocked-catalog"
    >
      <div className="grid gap-y-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-x-4">
        <div className="flex flex-wrap items-center gap-2">
          <PackageIcon className="size-4 text-muted-foreground" />
          <h2 className="text-base font-semibold tracking-tight">
            {t.heading}
          </h2>
          <Badge variant="secondary">
            {access.unlockedCount} {t.unlockedCountSuffix}
          </Badge>
        </div>

        <div className="order-3 grid grid-cols-1 gap-2 sm:order-2 sm:flex sm:shrink-0 sm:flex-wrap sm:items-center">
          <Button
            className="px-2.5"
            onClick={() => setShowComponentsJson((prev) => !prev)}
            size="sm"
            type="button"
            variant="outline"
          >
            <ChevronDownIcon
              className={cn(
                'size-3.5 transition-transform',
                showComponentsJson && 'rotate-180'
              )}
            />
            {showComponentsJson ? t.componentsJsonHide : t.componentsJsonShow}
          </Button>
          <CopyButton
            className="px-2.5"
            copiedLabel={t.copied}
            label={t.copyConfig}
            text={componentsJsonSnippet}
          />
        </div>

        <div className="order-2 sm:order-3 sm:col-span-2">
          <p className="text-sm leading-relaxed text-muted-foreground">
            {locale === 'cn' ? (
              <>
                先在下方生成组织 API 密钥并写入{' '}
                <CodeToken>.env.local</CodeToken> 的{' '}
                <CodeToken>PLATE_API_KEY</CodeToken>，将注册表配置添加到{' '}
                <CodeToken>components.json</CodeToken>
                ，然后点击任意已解锁项目一键复制安装命令。
              </>
            ) : (
              <>
                Set <CodeToken>PLATE_API_KEY</CodeToken> in{' '}
                <CodeToken>.env.local</CodeToken> from Org API keys below, add
                the registry config to <CodeToken>components.json</CodeToken>,
                and click any unlocked item to copy its install command.
              </>
            )}
          </p>
          <div
            className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs"
            data-slot="catalog-docs-links"
          >
            <Link
              className="inline-flex items-center gap-1 font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              href={hrefWithLocale('/docs/pro', locale)}
            >
              <BookOpenIcon className="size-3.5" />
              {t.proDocs}
            </Link>
            <Link
              className="inline-flex items-center gap-1 font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              href={hrefWithLocale('/docs/business', locale)}
            >
              <ShieldCheckIcon className="size-3.5" />
              {t.businessDocs}
            </Link>
          </div>
        </div>
      </div>

      {showComponentsJson && (
        <div className="mt-4 overflow-hidden rounded-lg border bg-muted/40">
          <pre className="overflow-x-auto mask-r-from-[calc(100%-2.5rem)] mask-r-to-transparent py-3.5 pr-10 pl-3.5 font-mono text-xs text-foreground">
            <code>{componentsJsonSnippet}</code>
          </pre>
        </div>
      )}

      <Tabs className="mt-5" defaultValue="pro-slices">
        <TabsList className="w-full max-w-full flex-nowrap justify-between gap-0.5 overflow-x-auto bg-muted/60 p-1 [scrollbar-width:none] sm:w-fit sm:justify-start sm:gap-1 [&::-webkit-scrollbar]:hidden">
          <TabsTrigger
            className="flex-none shrink-0 gap-1 px-1.5 text-xs tracking-tight sm:gap-1.5 sm:px-2 sm:tracking-normal"
            value="pro-slices"
          >
            <PackageIcon className="hidden size-3.5 sm:block" />
            <span>{t.proSlicesTab}</span>
            <span className="text-muted-foreground tabular-nums">
              {PRO_TEMPLATES.length + PRO_SLICES.length}
            </span>
          </TabsTrigger>
          <TabsTrigger
            className="flex-none shrink-0 gap-1 px-1.5 text-xs tracking-tight sm:gap-1.5 sm:px-2 sm:tracking-normal"
            value="pro-skills"
          >
            <WrenchIcon className="hidden size-3.5 sm:block" />
            <span>{t.proSkillsTab}</span>
            <span className="text-muted-foreground tabular-nums">
              {PRO_SKILLS.length}
            </span>
          </TabsTrigger>
          <TabsTrigger
            className="flex-none shrink-0 gap-1 px-1.5 text-xs tracking-tight sm:gap-1.5 sm:px-2 sm:tracking-normal"
            value="business"
          >
            {access.hasBusiness || access.hasVerifyCi ? (
              <ShieldCheckIcon className="hidden size-3.5 sm:block" />
            ) : (
              <LockIcon className="size-3 text-muted-foreground sm:size-3.5" />
            )}
            <span>{t.businessTab}</span>
            <span className="text-muted-foreground tabular-nums">
              {BUSINESS_MODULES.length + BUSINESS_SKILLS.length + 1}
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent className="mt-4 space-y-3" value="pro-slices">
          <section
            aria-labelledby="catalog-templates-heading"
            className="space-y-2.5"
            data-slot="catalog-templates"
          >
            <h3
              className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
              id="catalog-templates-heading"
            >
              {t.flagshipHeading}
            </h3>
            <div className="divide-y rounded-lg border">
              {PRO_TEMPLATES.map((template) => (
                <div
                  key={template.name}
                  className="flex flex-col gap-2.5 p-3.5"
                  data-slot="catalog-template-card"
                  data-state={template.availability}
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">
                          {template.title}
                        </span>
                        <Badge
                          className="h-5 px-1.5 text-xs font-normal"
                          variant="secondary"
                        >
                          {t.templateAvailable}
                        </Badge>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:pt-0.5">
                        {template.demoHref && (
                          <a
                            className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                            href={template.demoHref}
                            rel="noreferrer"
                            target="_blank"
                          >
                            <PlayIcon className="size-3" />
                            {t.liveDemo}
                            <ArrowUpRightIcon className="size-3" />
                          </a>
                        )}
                        <a
                          className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                          href={template.repoUrl}
                          rel="noreferrer"
                          target="_blank"
                        >
                          <GitBranchIcon className="size-3" />
                          {t.github}
                          <ArrowUpRightIcon className="size-3" />
                        </a>
                        <Link
                          className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                          href={hrefWithLocale(template.docsHref, locale)}
                        >
                          <BookOpenIcon className="size-3" />
                          {t.docs}
                        </Link>
                      </div>
                    </div>
                    <p className="max-w-2xl text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                      {locale === 'cn'
                        ? PRO_TEMPLATE_DESC_CN[template.name]
                        : template.description}
                    </p>
                  </div>
                  <CopyableCommandBar
                    command={template.cloneCommand}
                    copiedLabel={t.copied}
                    copyLabel={t.copyCommand}
                  />
                </div>
              ))}
            </div>
          </section>

          <h3 className="pt-2 font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase">
            {t.slicesHeading}
          </h3>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={t.filterPlaceholder}
                className="h-8 pl-8 text-xs pointer-coarse:h-9 pointer-coarse:text-base"
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t.filterPlaceholder}
                value={query}
              />
            </div>
            <div className="flex flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(
                [
                  'all',
                  'collaboration',
                  'governance',
                  'publishing',
                  'workspace',
                ] as const
              ).map((category) => (
                <Button
                  key={category}
                  aria-pressed={selectedCategory === category}
                  className="h-7 shrink-0 px-2.5 text-xs pointer-coarse:h-9"
                  onClick={() => setSelectedCategory(category)}
                  size="sm"
                  type="button"
                  variant={
                    selectedCategory === category ? 'secondary' : 'ghost'
                  }
                >
                  {category === 'all'
                    ? t.allCategories
                    : categoryLabels[category]}
                </Button>
              ))}
            </div>
          </div>

          {filteredSlices.length === 0 ? (
            <div className="rounded-lg border bg-muted/20 p-6 text-center text-sm text-muted-foreground">
              {t.noMatches}
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {filteredSlices.map((slice) => {
                const isExpanded = expandedSlice === slice.name;
                const installCmd = getProSliceInstallCommand(slice.name);
                const syncCmd = getProSliceSyncCommand(slice.name);
                const cnSlice =
                  locale === 'cn' ? PRO_SLICE_COPY_CN[slice.name] : undefined;
                const title = cnSlice ? cnSlice.title : slice.title;
                const description = cnSlice
                  ? cnSlice.description
                  : slice.description;

                return (
                  <div
                    key={slice.name}
                    className="p-3.5 transition-colors hover:bg-muted/20 data-[state=open]:bg-muted/30 data-[state=open]:hover:bg-muted/35"
                    data-slot="catalog-slice-row"
                    data-state={isExpanded ? 'open' : 'closed'}
                  >
                    <div className="flex flex-col gap-2.5">
                      <div className="flex flex-col gap-1.5">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                          <button
                            aria-expanded={isExpanded}
                            className="flex min-w-0 flex-1 cursor-pointer items-start justify-between gap-2 text-left"
                            onClick={() =>
                              setExpandedSlice(isExpanded ? null : slice.name)
                            }
                            type="button"
                          >
                            <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="text-sm font-semibold text-foreground">
                                  {title}
                                </span>
                                <Badge
                                  className="h-5 px-1.5 text-xs font-normal"
                                  variant="outline"
                                >
                                  {categoryLabels[slice.category]}
                                </Badge>
                              </div>
                              <code className="font-mono text-xs text-muted-foreground">
                                @plate-pro/{slice.name}
                              </code>
                            </div>
                            <ChevronDownIcon
                              aria-hidden
                              className={cn(
                                'mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform sm:hidden',
                                isExpanded && 'rotate-180 text-foreground'
                              )}
                            />
                          </button>

                          <div className="flex shrink-0 items-center gap-3 sm:pt-0.5">
                            {'demoHref' in slice && slice.demoHref && (
                              <Link
                                className="inline-flex items-center gap-0.5 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                                data-slot="catalog-slice-demo-link"
                                href={hrefWithLocale(slice.demoHref, locale)}
                              >
                                {t.demo}
                                <ArrowUpRightIcon className="size-3" />
                              </Link>
                            )}
                            <Link
                              className="inline-flex items-center gap-0.5 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                              data-slot="catalog-slice-docs-link"
                              href={hrefWithLocale(slice.docHref, locale)}
                            >
                              {t.docs}
                              <ArrowUpRightIcon className="size-3" />
                            </Link>
                            <button
                              aria-expanded={isExpanded}
                              aria-label={title}
                              className="hidden cursor-pointer text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
                              onClick={() =>
                                setExpandedSlice(isExpanded ? null : slice.name)
                              }
                              type="button"
                            >
                              <ChevronDownIcon
                                aria-hidden
                                className={cn(
                                  'size-4 transition-transform',
                                  isExpanded && 'rotate-180 text-foreground'
                                )}
                              />
                            </button>
                          </div>
                        </div>
                        <p className="max-w-2xl text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                          {description}
                        </p>
                      </div>

                      <CopyableCommandBar
                        command={installCmd}
                        copiedLabel={t.copied}
                        copyLabel={t.copyCommand}
                      />
                    </div>

                    {isExpanded && (
                      <div className="mt-3 flex flex-col gap-2 border-t pt-3 text-xs">
                        {slice.registryDependencies.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                            <span>{t.depsLabel}:</span>
                            {slice.registryDependencies.map((dep) => (
                              <code
                                key={dep}
                                className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground"
                              >
                                {dep}
                              </code>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-col gap-1.5">
                          <span className="text-muted-foreground">
                            {t.syncCommandLabel}:
                          </span>
                          <CopyableCommandBar
                            command={syncCmd}
                            copiedLabel={t.copied}
                            copyLabel={t.copyCommand}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent className="mt-4 space-y-3" value="pro-skills">
          <div className="rounded-lg border bg-muted/30 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <TerminalIcon className="size-3.5 text-muted-foreground" />
              <span>{t.copyAllSkills}</span>
            </div>
            <CopyableCommandBar
              className="mt-2 bg-background"
              command={getProSkillSyncCommand(apiUrl)}
              copiedLabel={t.copied}
              copyLabel={t.copyCommand}
            />
          </div>

          <div className="divide-y rounded-lg border">
            {PRO_SKILLS.map((skill) => {
              const skillCmd = getProSkillSyncCommand(apiUrl, skill.name);

              return (
                <div
                  key={skill.name}
                  className="flex flex-col gap-2.5 p-3.5"
                  data-slot="catalog-skill-row"
                >
                  <div className="min-w-0">
                    <div className="flex flex-col items-start gap-0.5">
                      <span className="text-sm font-semibold text-foreground">
                        {skill.title}
                      </span>
                      <code className="font-mono text-xs text-muted-foreground">
                        {skill.name}
                      </code>
                    </div>
                    <p className="mt-1.5 max-w-2xl text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                      {locale === 'cn'
                        ? PRO_SKILL_DESC_CN[skill.name]
                        : skill.description}
                    </p>
                  </div>
                  <CopyableCommandBar
                    command={skillCmd}
                    copiedLabel={t.copied}
                    copyLabel={t.copyCommand}
                  />
                </div>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3 text-xs text-muted-foreground">
            <span>{t.githubMirrorNote}</span>
            <CopyableCommandBar
              command="npx skills add plate-plus/pro-skills -y"
              copiedLabel={t.copied}
              copyLabel={t.copyCommand}
            />
          </div>
        </TabsContent>

        <TabsContent className="mt-4 space-y-3" value="business">
          {access.hasBusiness || access.hasVerifyCi ? (
            <>
              {access.hasBusiness && (
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <ShieldCheckIcon className="size-3.5 text-muted-foreground" />
                    <span>{t.copyAllBusiness}</span>
                  </div>
                  <CopyableCommandBar
                    className="mt-2 bg-background"
                    command={getBusinessAllModulesInstallCommand()}
                    copiedLabel={t.copied}
                    copyLabel={t.copyCommand}
                  />
                </div>
              )}

              <div className="divide-y rounded-lg border">
                {access.hasBusiness &&
                  BUSINESS_MODULES.map((mod) => (
                    <div
                      key={mod.name}
                      className="flex flex-col gap-2.5 p-3.5"
                      data-slot="catalog-business-row"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-col items-start gap-0.5">
                          <span className="text-sm font-semibold text-foreground">
                            {mod.title}
                          </span>
                          <code className="font-mono text-xs text-muted-foreground">
                            @plate-business/{mod.name}
                          </code>
                        </div>
                        <p className="mt-1.5 max-w-2xl text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                          {mod.description}
                        </p>
                      </div>
                      <CopyableCommandBar
                        command={getBusinessModuleInstallCommand(mod.name)}
                        copiedLabel={t.copied}
                        copyLabel={t.copyCommand}
                      />
                    </div>
                  ))}

                {access.hasBusiness &&
                  BUSINESS_SKILLS.map((skill) => (
                    <div
                      key={skill.name}
                      className="flex flex-col gap-2.5 p-3.5"
                      data-slot="catalog-business-row"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-col items-start gap-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">
                              {skill.title}
                            </span>
                            <Badge
                              className="h-5 px-1.5 text-xs font-normal"
                              variant="outline"
                            >
                              Skill
                            </Badge>
                          </div>
                          <code className="font-mono text-xs text-muted-foreground">
                            {skill.name}
                          </code>
                        </div>
                        <p className="mt-1.5 max-w-2xl text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                          {skill.description}
                        </p>
                      </div>
                      <CopyableCommandBar
                        command={getBusinessSkillSyncCommand(apiUrl)}
                        copiedLabel={t.copied}
                        copyLabel={t.copyCommand}
                      />
                    </div>
                  ))}

                {access.hasVerifyCi && (
                  <div
                    className="flex flex-col gap-2.5 p-3.5"
                    data-slot="catalog-business-row"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-col items-start gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {t.businessVerifyTitle}
                          </span>
                          <Badge
                            className="h-5 px-1.5 text-xs font-normal"
                            variant="outline"
                          >
                            CI
                          </Badge>
                        </div>
                        <code className="font-mono text-xs text-muted-foreground">
                          plate verify
                        </code>
                      </div>
                      <p className="mt-1.5 max-w-2xl text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                        {t.businessVerifyDescription}
                      </p>
                    </div>
                    <CopyableCommandBar
                      command={getPlateVerifyCommand()}
                      copiedLabel={t.copied}
                      copyLabel={t.copyCommand}
                    />
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <p className="text-sm text-foreground">
                    {t.businessLockedHint}
                  </p>
                  {entitlement.isFoundingPlus && (
                    <p className="text-xs font-medium text-muted-foreground">
                      {t.businessLockedFounding}
                    </p>
                  )}
                </div>
                <Button
                  asChild
                  className="shrink-0"
                  size="sm"
                  variant="outline"
                >
                  <Link href={pricingPath}>
                    {t.upgradeCta}
                    <ArrowRightIcon className="size-3.5" />
                  </Link>
                </Button>
              </div>

              <div className="divide-y rounded-lg border opacity-75">
                {BUSINESS_MODULES.map((mod) => (
                  <div key={mod.name} className="flex flex-col gap-1.5 p-3.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                        <span className="text-sm font-semibold text-foreground">
                          {mod.title}
                        </span>
                        <code className="font-mono text-xs text-muted-foreground">
                          @plate-business/{mod.name}
                        </code>
                      </div>
                      <Badge className="w-fit shrink-0" variant="outline">
                        <LockIcon className="mr-1 size-3" />
                        {t.lockedBadge}
                      </Badge>
                    </div>
                    <p className="max-w-2xl text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                      {mod.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
