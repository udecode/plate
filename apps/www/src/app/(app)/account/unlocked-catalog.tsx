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
import { PRO_SKILL_DESC_CN, PRO_SLICE_COPY_CN } from './account-catalog-cn';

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
    filterPlaceholder: `筛选 ${PRO_SLICES.length} 个 @plate-pro/* 模块（例如 collab-do、deck）...`,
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
    slicesHeading: '@plate-pro/* 模块',
    subtitle:
      '先在下方生成组织 API 密钥并写入 .env.local 的 PLATE_API_KEY，然后点击任意模块或技能一键复制安装命令。',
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
    filterPlaceholder: `Filter ${PRO_SLICES.length} @plate-pro/* modules (e.g. collab-do, deck)...`,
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
    slicesHeading: '@plate-pro/* modules',
    subtitle:
      'Set PLATE_API_KEY in .env.local from Org API keys below, add the registry config to components.json, and click any unlocked item to copy its install command.',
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

function CopyableCommandBar({
  command,
  copiedLabel,
  copyLabel,
}: {
  command: string;
  copiedLabel: string;
  copyLabel: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <button
      className="group flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-left transition-colors outline-none hover:border-foreground/25 hover:bg-muted/70 focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-9"
      onClick={(event) => {
        event.stopPropagation();
        copyToClipboard(command);
      }}
      title={command}
      type="button"
    >
      <code className="min-w-0 flex-1 truncate pr-2 font-mono text-xs text-foreground">
        {command}
      </code>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground group-hover:text-foreground">
        {isCopied ? (
          <>
            <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
            {copiedLabel}
          </>
        ) : (
          <>
            <CopyIcon className="size-3" />
            {copyLabel}
          </>
        )}
      </span>
    </button>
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
        className="rounded-xl border bg-card p-6"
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
      className="rounded-xl border bg-card p-6"
      data-slot="unlocked-catalog"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <PackageIcon className="size-4 text-muted-foreground" />
            <h2 className="text-base font-semibold tracking-tight">
              {t.heading}
            </h2>
            <Badge variant="secondary">
              {access.unlockedCount} {t.unlockedCountSuffix}
            </Badge>
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t.subtitle}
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

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            onClick={() => setShowComponentsJson((prev) => !prev)}
            size="sm"
            type="button"
            variant="ghost"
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
            copiedLabel={t.copied}
            label={t.copyConfig}
            text={componentsJsonSnippet}
          />
        </div>
      </div>

      {showComponentsJson && (
        <pre className="mt-4 overflow-x-auto rounded-lg border bg-muted/40 p-3.5 font-mono text-xs text-foreground">
          <code>{componentsJsonSnippet}</code>
        </pre>
      )}

      <Tabs className="mt-5" defaultValue="pro-slices">
        <TabsList className="h-auto flex-wrap justify-start gap-1 bg-muted/60 p-1">
          <TabsTrigger className="gap-1.5 text-xs" value="pro-slices">
            <PackageIcon className="size-3.5" />
            <span>{t.proSlicesTab}</span>
            <span className="text-muted-foreground tabular-nums">
              {PRO_TEMPLATES.length + PRO_SLICES.length}
            </span>
          </TabsTrigger>
          <TabsTrigger className="gap-1.5 text-xs" value="pro-skills">
            <WrenchIcon className="size-3.5" />
            <span>{t.proSkillsTab}</span>
            <span className="text-muted-foreground tabular-nums">
              {PRO_SKILLS.length}
            </span>
          </TabsTrigger>
          <TabsTrigger className="gap-1.5 text-xs" value="business">
            {access.hasBusiness || access.hasVerifyCi ? (
              <ShieldCheckIcon className="size-3.5" />
            ) : (
              <LockIcon className="size-3.5 text-muted-foreground" />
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
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {PRO_TEMPLATES.map((template) => (
                <div
                  key={template.name}
                  className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-4"
                  data-slot="catalog-template-card"
                  data-state={template.availability}
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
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
                    <p className="mt-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                      {template.description}
                    </p>
                  </div>
                  <div className="mt-auto flex flex-col gap-2">
                    <CopyableCommandBar
                      command={template.cloneCommand}
                      copiedLabel={t.copied}
                      copyLabel={t.copyCommand}
                    />
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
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
            <div className="flex flex-wrap items-center gap-1">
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
                  className="h-7 px-2.5 text-xs pointer-coarse:h-9"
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
                    className="p-3.5 transition-colors hover:bg-muted/20"
                    data-slot="catalog-slice-row"
                    data-state={isExpanded ? 'open' : 'closed'}
                  >
                    <div className="flex flex-col gap-2.5 lg:flex-row lg:items-start lg:justify-between">
                      <button
                        aria-expanded={isExpanded}
                        className="min-w-0 flex-1 cursor-pointer text-left"
                        onClick={() =>
                          setExpandedSlice(isExpanded ? null : slice.name)
                        }
                        type="button"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                            @plate-pro/{slice.name}
                          </code>
                          <span className="text-sm font-medium text-foreground">
                            {title}
                          </span>
                          <Badge
                            className="h-5 px-1.5 text-xs font-normal"
                            variant="outline"
                          >
                            {categoryLabels[slice.category]}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                          {description}
                        </p>
                      </button>

                      <div className="flex shrink-0 flex-col gap-1.5 lg:w-80">
                        <CopyableCommandBar
                          command={installCmd}
                          copiedLabel={t.copied}
                          copyLabel={t.copyCommand}
                        />
                        <div className="flex justify-end gap-3">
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
                        </div>
                      </div>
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
                        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                          <span className="shrink-0 text-muted-foreground">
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
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <TerminalIcon className="size-3.5 text-muted-foreground" />
                <span>{t.copyAllSkills}</span>
              </div>
              <code className="mt-1 block truncate font-mono text-xs text-muted-foreground">
                {getProSkillSyncCommand(apiUrl)}
              </code>
            </div>
            <CopyButton
              copiedLabel={t.copied}
              label={t.copyCommand}
              text={getProSkillSyncCommand(apiUrl)}
            />
          </div>

          <div className="divide-y rounded-lg border">
            {PRO_SKILLS.map((skill) => {
              const skillCmd = getProSkillSyncCommand(apiUrl, skill.name);

              return (
                <div
                  key={skill.name}
                  className="flex flex-col gap-2.5 p-3.5 lg:flex-row lg:items-center lg:justify-between"
                  data-slot="catalog-skill-row"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                        {skill.name}
                      </code>
                      <span className="text-sm font-medium text-foreground">
                        {skill.title}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                      {locale === 'cn'
                        ? PRO_SKILL_DESC_CN[skill.name]
                        : skill.description}
                    </p>
                  </div>
                  <div className="shrink-0 lg:w-80">
                    <CopyableCommandBar
                      command={skillCmd}
                      copiedLabel={t.copied}
                      copyLabel={t.copyCommand}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <span>{t.githubMirrorNote}</span>
            <div className="sm:w-72">
              <CopyableCommandBar
                command="npx skills add plate-plus/pro-skills -y"
                copiedLabel={t.copied}
                copyLabel={t.copyCommand}
              />
            </div>
          </div>
        </TabsContent>

        <TabsContent className="mt-4 space-y-3" value="business">
          {access.hasBusiness || access.hasVerifyCi ? (
            <>
              {access.hasBusiness && (
                <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <ShieldCheckIcon className="size-3.5 text-muted-foreground" />
                      <span>{t.copyAllBusiness}</span>
                    </div>
                    <code className="mt-1 block truncate font-mono text-xs text-muted-foreground">
                      {getBusinessAllModulesInstallCommand()}
                    </code>
                  </div>
                  <CopyButton
                    copiedLabel={t.copied}
                    label={t.copyCommand}
                    text={getBusinessAllModulesInstallCommand()}
                  />
                </div>
              )}

              <div className="divide-y rounded-lg border">
                {access.hasBusiness &&
                  BUSINESS_MODULES.map((mod) => (
                    <div
                      key={mod.name}
                      className="flex flex-col gap-2.5 p-3.5 lg:flex-row lg:items-center lg:justify-between"
                      data-slot="catalog-business-row"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                            @plate-business/{mod.name}
                          </code>
                          <span className="text-sm font-medium text-foreground">
                            {mod.title}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                          {mod.description}
                        </p>
                      </div>
                      <div className="shrink-0 lg:w-80">
                        <CopyableCommandBar
                          command={getBusinessModuleInstallCommand(mod.name)}
                          copiedLabel={t.copied}
                          copyLabel={t.copyCommand}
                        />
                      </div>
                    </div>
                  ))}

                {access.hasBusiness &&
                  BUSINESS_SKILLS.map((skill) => (
                    <div
                      key={skill.name}
                      className="flex flex-col gap-2.5 p-3.5 lg:flex-row lg:items-center lg:justify-between"
                      data-slot="catalog-business-row"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                            {skill.name}
                          </code>
                          <span className="text-sm font-medium text-foreground">
                            {skill.title}
                          </span>
                          <Badge
                            className="h-5 px-1.5 text-xs font-normal"
                            variant="outline"
                          >
                            Skill
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                          {skill.description}
                        </p>
                      </div>
                      <div className="shrink-0 lg:w-80">
                        <CopyableCommandBar
                          command={getBusinessSkillSyncCommand(apiUrl)}
                          copiedLabel={t.copied}
                          copyLabel={t.copyCommand}
                        />
                      </div>
                    </div>
                  ))}

                {access.hasVerifyCi && (
                  <div
                    className="flex flex-col gap-2.5 p-3.5 lg:flex-row lg:items-center lg:justify-between"
                    data-slot="catalog-business-row"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                          plate verify
                        </code>
                        <span className="text-sm font-medium text-foreground">
                          {t.businessVerifyTitle}
                        </span>
                        <Badge
                          className="h-5 px-1.5 text-xs font-normal"
                          variant="outline"
                        >
                          CI
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                        {t.businessVerifyDescription}
                      </p>
                    </div>
                    <div className="shrink-0 lg:w-80">
                      <CopyableCommandBar
                        command={getPlateVerifyCommand()}
                        copiedLabel={t.copied}
                        copyLabel={t.copyCommand}
                      />
                    </div>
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
                  <div
                    key={mod.name}
                    className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground/85">
                          @plate-business/{mod.name}
                        </code>
                        <span className="text-sm font-medium text-foreground">
                          {mod.title}
                        </span>
                      </div>
                      <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
                        {mod.description}
                      </p>
                    </div>
                    <Badge className="w-fit shrink-0" variant="outline">
                      <LockIcon className="mr-1 size-3" />
                      {t.lockedBadge}
                    </Badge>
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
