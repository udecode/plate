'use client';

import {
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  LockIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  getTierCheckoutHref,
  PRICING_CHECKOUT_FLAGS,
  PRO_OUTCOME_BUCKETS,
} from '@/lib/pricing';
import { TEMPLATE_DEMOS } from '@/lib/template-demos';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  type AccountLocale,
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  type CatalogEntitlement,
  getBusinessModuleInstallCommand,
  getBusinessSkillSyncCommand,
  getCatalogAccess,
  getPlateVerifyCommand,
  getProSkillSyncCommand,
  getProSliceInstallCommand,
  getProSliceSyncCommand,
  PRO_SKILLS,
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceItem,
} from './account-catalog';
import {
  BUSINESS_MODULE_COPY_CN,
  BUSINESS_SKILL_COPY_CN,
  PRO_SKILL_DESC_CN,
  PRO_SLICE_COPY_CN,
  PRO_TEMPLATE_DESC_CN,
} from './account-catalog-cn';

type CatalogItem = {
  command: string;
  description: string;
  id: string;
  label: string;
  summary: string;
  deps?: readonly string[];
  docHref?: string;
  syncCommand?: string;
};

const CATALOG_TOTAL =
  PRO_TEMPLATES.length +
  PRO_SLICES.length +
  PRO_SKILLS.length +
  BUSINESS_MODULES.length +
  BUSINESS_SKILLS.length +
  1;

const SLICE_BY_NAME = new Map<string, ProSliceItem>(
  PRO_SLICES.map((slice) => [slice.name, slice])
);

export const PRO_CTA_LABEL: Record<AccountLocale, string> = {
  cn: PRICING_CHECKOUT_FLAGS.proStripeHandoff ? '开通 Pro' : '获取 Pro',
  en: PRICING_CHECKOUT_FLAGS.proStripeHandoff ? 'Start Pro' : 'Get Pro',
};

const BUSINESS_CTA_LABEL: Record<AccountLocale, string> = {
  cn: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
    ? '开通 Business'
    : '获取 Business',
  en: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
    ? 'Start Business'
    : 'Get Business',
};

const COPY = {
  cn: {
    businessDocs: 'Business 文档',
    businessLocked: `升级至 Business 以解锁 ${BUSINESS_MODULES.length} 个安全模块、${BUSINESS_CANARY_COUNT} 项必败安全金丝雀与 plate verify CI。`,
    businessTab: `Business (${BUSINESS_MODULES.length} + CI)`,
    businessTabMatch: (count: number) => `Business (${count})`,
    clearFilter: '清除筛选',
    compare: '比较方案',
    copied: '已复制',
    copy: '复制',
    demo: '演示',
    docs: '文档',
    filter: '按名称或关键词筛选',
    foundingNote:
      'Plate Plus 买家：使用购买时的 GitHub 账号登录即可恢复 Founding Plus。',
    keyReady: '密钥就绪',
    matchesElsewhere: '其他标签页有匹配项：',
    modulesTab: `模块 (${PRO_SLICES.length})`,
    modulesTabMatch: (count: number) => `模块 (${count})`,
    needsKey: '需要密钥',
    noMatches: '没有匹配项。',
    ofLabel: '项已解锁，共',
    popular: '热门',
    proDocs: 'Pro 文档',
    quickInstall: '快速安装',
    quickInstallLead:
      '克隆模板或复制任意模块。命令会读取 .env.local 中的 PLATE_API_KEY。',
    requires: '依赖',
    skillsTab: `技能 (${PRO_SKILLS.length})`,
    skillsTabMatch: (count: number) => `技能 (${count})`,
    sync: '增量同步',
    templateKinds: {
      agent: 'AI 智能体应用',
      paper: '分页文档',
      space: '协作工作区',
    },
    upgradeBusiness: [
      'Pro 的全部内容',
      `${BUSINESS_MODULES.length} 个安全模块 + plate verify CI`,
      `${BUSINESS_CANARY_COUNT} 项必败金丝雀，零 PII 离开你的环境`,
    ],
    upgradeHeading: '解锁组织密钥、模板与模块',
    upgradeLead:
      '选择方案后，即可在此签发 API 密钥并邀请开发者加入 plate-plus。',
    upgradePro: [
      `${PRO_TEMPLATES.length} 个旗舰模板：Space、Paper、Agent`,
      `${PRO_SLICES.length} 个 @plate-pro 模块 + ${PRO_SKILLS.length} 项部署技能`,
      '组织 API 密钥，不限开发者人数',
    ],
    verifyDescription: `在你的 CI 中运行基于属性的编辑器模糊测试、对抗性安全探测与 ${BUSINESS_CANARY_COUNT} 项可用安全检查，零客户 PII 离开你的环境。`,
    verifyTitle: 'plate verify CI 运行器',
    zeroPii: '零 PII',
  },
  en: {
    businessDocs: 'Business docs',
    businessLocked: `Upgrade to Business to unlock ${BUSINESS_MODULES.length} security modules, ${BUSINESS_CANARY_COUNT} must-fail canaries, and plate verify CI.`,
    businessTab: `Business (${BUSINESS_MODULES.length} + skill + CI)`,
    businessTabMatch: (count: number) => `Business (${count})`,
    clearFilter: 'Clear filter',
    compare: 'Compare plans',
    copied: 'Copied',
    copy: 'Copy',
    demo: 'Demo',
    docs: 'Docs',
    filter: 'Filter by name or keyword',
    foundingNote:
      'Plate Plus buyer? Sign in with the GitHub account you paid with to restore Founding Plus.',
    keyReady: 'Key ready',
    matchesElsewhere: 'Matches in other tabs:',
    modulesTab: `Modules (${PRO_SLICES.length})`,
    modulesTabMatch: (count: number) => `Modules (${count})`,
    needsKey: 'Needs a key',
    noMatches: 'Nothing matches that filter.',
    ofLabel: 'unlocked of',
    popular: 'Popular',
    proDocs: 'Pro docs',
    quickInstall: 'Quick install',
    quickInstallLead:
      'Clone a template or copy any module. Commands read PLATE_API_KEY from .env.local.',
    requires: 'Requires',
    skillsTab: `Skills (${PRO_SKILLS.length})`,
    skillsTabMatch: (count: number) => `Skills (${count})`,
    sync: 'Upgrade sync',
    templateKinds: {
      agent: 'AI agent app',
      paper: 'Paginated documents',
      space: 'Collaborative workspace',
    },
    upgradeBusiness: [
      'Everything in Pro',
      `${BUSINESS_MODULES.length} security modules + plate verify CI`,
      `${BUSINESS_CANARY_COUNT} must-fail canaries; zero PII leaves your infra`,
    ],
    upgradeHeading: 'Unlock org keys, templates, and modules',
    upgradeLead:
      'Pick a plan to issue API keys here and invite your developers to plate-plus.',
    upgradePro: [
      `${PRO_TEMPLATES.length} flagship templates: Space, Paper, Agent`,
      `${PRO_SLICES.length} @plate-pro/* modules + ${PRO_SKILLS.length} deploy & upgrade skills`,
      'Org API keys, unlimited developers',
    ],
    verifyDescription: `Run property-based editor fuzzing, adversarial breach probes, and up to ${BUSINESS_CANARY_COUNT} available security checks in your own CI with zero customer PII leaving your infrastructure.`,
    verifyTitle: 'plate verify CI runner',
    zeroPii: 'Zero PII',
  },
} as const;

export function CopyButton({
  className,
  copiedLabel,
  label,
  onCopied,
  size = 'sm',
  text,
  variant = 'outline',
}: {
  copiedLabel: string;
  label: string;
  text: string;
  className?: string;
  onCopied?: () => void;
  size?: 'sm' | 'xs';
  variant?: 'default' | 'ghost' | 'outline';
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <Button
      className={cn('shrink-0', className)}
      onClick={(event) => {
        event.stopPropagation();
        copyToClipboard(text);
        onCopied?.();
      }}
      size={size}
      type="button"
      variant={variant}
    >
      {isCopied ? <CheckIcon className="text-emerald-600" /> : <CopyIcon />}
      {isCopied ? copiedLabel : label}
    </Button>
  );
}

export function CommandBar({
  className,
  command,
  copiedLabel,
  copyLabel,
  onCopied,
}: {
  command: string;
  copiedLabel: string;
  copyLabel: string;
  className?: string;
  onCopied?: () => void;
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 items-center rounded-md border bg-muted/40',
        className
      )}
    >
      <code
        className="min-w-0 flex-1 [scrollbar-width:none] overflow-x-auto px-3 py-1.5 font-mono text-xs break-all whitespace-normal sm:break-normal sm:whitespace-pre"
        title={command}
      >
        {command}
      </code>
      <div className="flex shrink-0 items-center self-stretch border-l px-1">
        <CopyButton
          className="text-muted-foreground"
          copiedLabel={copiedLabel}
          label={copyLabel}
          onCopied={onCopied}
          size="xs"
          text={command}
          variant="ghost"
        />
      </div>
    </div>
  );
}

function CatalogRow({
  expanded,
  item,
  locale,
  locked,
  onCopied,
  onToggle,
  slot,
}: {
  expanded: boolean;
  item: CatalogItem;
  locale: AccountLocale;
  locked: boolean;
  onToggle: () => void;
  onCopied?: () => void;
  slot?: string;
}) {
  const t = COPY[locale];

  return (
    <div
      className="border-t first:border-t-0"
      data-slot={slot}
      data-state={expanded ? 'open' : 'closed'}
    >
      <div className="flex items-center gap-2 py-1.5 pr-1.5 pl-2">
        <button
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-1 text-left"
          onClick={onToggle}
          type="button"
        >
          {locked ? (
            <LockIcon className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRightIcon
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground transition-transform',
                expanded && 'rotate-90'
              )}
            />
          )}
          <code className="min-w-0 flex-1 font-mono text-[13px] leading-snug wrap-anywhere whitespace-normal sm:w-72 sm:flex-none sm:shrink-0 sm:truncate sm:leading-normal">
            {item.label}
          </code>
          <span className="hidden min-w-0 flex-1 truncate text-sm text-muted-foreground sm:block">
            {item.summary}
          </span>
        </button>
        {!locked && (
          <CopyButton
            className="text-muted-foreground"
            copiedLabel={t.copied}
            label={t.copy}
            onCopied={onCopied}
            size="xs"
            text={item.command}
            variant="ghost"
          />
        )}
      </div>
      {expanded && (
        <div className="space-y-2 pr-3 pb-3 pl-7.5 text-xs">
          <p className="max-w-3xl leading-relaxed text-muted-foreground">
            {item.description}
          </p>
          {!locked && (
            <>
              <CommandBar
                command={item.command}
                copiedLabel={t.copied}
                copyLabel={t.copy}
                onCopied={onCopied}
              />
              {item.syncCommand && (
                <CommandBar
                  command={item.syncCommand}
                  copiedLabel={t.copied}
                  copyLabel={t.sync}
                  onCopied={onCopied}
                />
              )}
            </>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            {item.deps && item.deps.length > 0 && (
              <span>
                {t.requires}{' '}
                {item.deps.map((dep) => (
                  <code key={dep} className="mr-1 font-mono text-foreground">
                    {dep}
                  </code>
                ))}
              </span>
            )}
            {item.docHref && (
              <Link
                className="font-medium text-foreground hover:underline"
                href={hrefWithLocale(item.docHref, locale)}
              >
                {t.docs} →
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function matches(item: CatalogItem, query: string) {
  if (!query) return true;
  return [item.label, item.summary, item.description].some((value) =>
    value.toLowerCase().includes(query)
  );
}

export function UnlockedCatalog({
  apiKeyCount,
  apiUrl,
  entitlement,
  locale,
  onInstallCopied,
}: {
  apiKeyCount: number;
  apiUrl: string;
  entitlement: CatalogEntitlement;
  locale: AccountLocale;
  onInstallCopied?: () => void;
}) {
  const t = COPY[locale];
  const access = getCatalogAccess(entitlement);
  const businessUnlocked = access.hasBusiness || access.hasVerifyCi;
  const [activeTab, setActiveTab] = React.useState<
    'business' | 'modules' | 'skills'
  >('modules');
  const [query, setQuery] = React.useState('');
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const normalizedQuery = query.trim().toLowerCase();

  const moduleGroups = React.useMemo(
    () =>
      PRO_OUTCOME_BUCKETS.map((bucket) => ({
        id: bucket.id,
        items: bucket.slices.flatMap((name): CatalogItem[] => {
          const slice = SLICE_BY_NAME.get(name);
          if (!slice) return [];
          const cnCopy = locale === 'cn' ? PRO_SLICE_COPY_CN[name] : undefined;
          return [
            {
              command: getProSliceInstallCommand(slice.name),
              deps: slice.registryDependencies,
              description: cnCopy?.description ?? slice.description,
              docHref: slice.docHref,
              id: slice.name,
              label: `@plate-pro/${slice.name}`,
              summary: cnCopy?.title ?? slice.title,
              syncCommand: getProSliceSyncCommand(slice.name),
            },
          ];
        }),
        title: bucket.title[locale],
      })),
    [locale]
  );

  const skillItems = PRO_SKILLS.map((skill): CatalogItem => ({
    command: getProSkillSyncCommand(apiUrl, skill.name),
    description:
      locale === 'cn' ? PRO_SKILL_DESC_CN[skill.name] : skill.description,
    id: skill.name,
    label: skill.name,
    summary: skill.title,
  }));

  const businessItems: CatalogItem[] = [
    ...BUSINESS_MODULES.map((mod) => {
      const cnCopy = locale === 'cn' ? BUSINESS_MODULE_COPY_CN[mod.name] : null;
      return {
        command: getBusinessModuleInstallCommand(mod.name),
        deps: mod.registryDependencies,
        description: cnCopy?.description ?? mod.description,
        docHref: mod.docHref,
        id: mod.name,
        label: `@plate-business/${mod.name}`,
        summary: cnCopy?.title ?? mod.title,
      };
    }),
    ...BUSINESS_SKILLS.map((skill) => {
      const cnCopy =
        locale === 'cn' ? BUSINESS_SKILL_COPY_CN[skill.name] : null;
      return {
        command: getBusinessSkillSyncCommand(apiUrl),
        description: cnCopy?.description ?? skill.description,
        id: skill.name,
        label: skill.name,
        summary: cnCopy?.title ?? skill.title,
      };
    }),
    {
      command: getPlateVerifyCommand(),
      description: t.verifyDescription,
      id: 'plate-verify',
      label: 'plate verify',
      summary: t.verifyTitle,
    },
  ];

  const isBusinessItemLocked = (item: CatalogItem) =>
    item.id === 'plate-verify' ? !access.hasVerifyCi : !access.hasBusiness;

  const renderRows = (
    items: readonly CatalogItem[],
    scope: string,
    isLocked: (item: CatalogItem) => boolean = () => false,
    slot?: string
  ) =>
    items
      .filter((item) => matches(item, normalizedQuery))
      .map((item) => {
        const key = `${scope}:${item.id}`;
        return (
          <CatalogRow
            key={key}
            expanded={expanded === key}
            item={item}
            locale={locale}
            locked={isLocked(item)}
            onCopied={onInstallCopied}
            onToggle={() => setExpanded(expanded === key ? null : key)}
            slot={slot}
          />
        );
      });

  const moduleMatchCount = moduleGroups.reduce(
    (sum, group) =>
      sum + group.items.filter((item) => matches(item, normalizedQuery)).length,
    0
  );
  const visibleSkills = renderRows(skillItems, 'skill');
  const visibleBusiness = renderRows(
    businessItems,
    'business',
    isBusinessItemLocked,
    'catalog-business-row'
  );
  const tabMatchCounts = {
    business: visibleBusiness.length,
    modules: moduleMatchCount,
    skills: visibleSkills.length,
  } as const;

  const renderEmptyState = (currentTab: 'business' | 'modules' | 'skills') => {
    const otherTabs = (
      [
        {
          count: tabMatchCounts.modules,
          id: 'modules',
          label: t.modulesTabMatch(tabMatchCounts.modules),
        },
        {
          count: tabMatchCounts.skills,
          id: 'skills',
          label: t.skillsTabMatch(tabMatchCounts.skills),
        },
        {
          count: tabMatchCounts.business,
          id: 'business',
          label: t.businessTabMatch(tabMatchCounts.business),
        },
      ] as const
    ).filter((tab) => tab.id !== currentTab && tab.count > 0);

    return (
      <div className="space-y-2 p-4 text-center text-sm text-muted-foreground">
        <p>{t.noMatches}</p>
        {normalizedQuery && otherTabs.length > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
            <span>{t.matchesElsewhere}</span>
            {otherTabs.map((tab) => (
              <Button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                size="xs"
                type="button"
                variant="outline"
              >
                {tab.label} →
              </Button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <section
      className="rounded-xl border bg-card"
      data-slot="unlocked-catalog"
      id="unlocked-catalog"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">
            {t.quickInstall}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t.quickInstallLead}
          </p>
        </div>
        {apiKeyCount > 0 ? (
          <Badge className="gap-1" variant="secondary">
            <CheckIcon className="text-emerald-600" />
            {t.keyReady}
          </Badge>
        ) : (
          <Badge asChild variant="outline">
            <a href="#keys">{t.needsKey}</a>
          </Badge>
        )}
      </div>

      <div className="mx-5 divide-y rounded-lg border">
        {PRO_TEMPLATES.map((template) => {
          const images = TEMPLATE_DEMOS[template.name];
          return (
            <div
              key={template.name}
              className="flex flex-col gap-2.5 p-2.5 sm:flex-row sm:items-center sm:gap-3"
              data-slot="catalog-template-card"
            >
              <div className="flex min-w-0 items-center gap-3 sm:w-[248px] sm:shrink-0">
                <Image
                  alt=""
                  className="h-9 w-14 shrink-0 rounded border object-cover object-top dark:hidden"
                  height={72}
                  src={images.lightImage}
                  width={112}
                />
                <Image
                  alt=""
                  className="hidden h-9 w-14 shrink-0 rounded border object-cover object-top dark:block"
                  height={72}
                  src={images.darkImage}
                  width={112}
                />
                <div className="min-w-0">
                  <div
                    className="truncate text-sm font-medium"
                    title={
                      locale === 'cn'
                        ? PRO_TEMPLATE_DESC_CN[template.name]
                        : template.description
                    }
                  >
                    {template.title}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {t.templateKinds[template.name]}
                  </div>
                </div>
              </div>
              <CommandBar
                className="flex-1"
                command={template.cloneCommand}
                copiedLabel={t.copied}
                copyLabel={t.copy}
                onCopied={onInstallCopied}
              />
              <div className="flex shrink-0 gap-3 text-xs text-muted-foreground">
                {template.demoHref && (
                  <a
                    className="hover:text-foreground"
                    href={template.demoHref}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {t.demo}
                  </a>
                )}
                <a
                  className="hover:text-foreground"
                  href={template.repoUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  GitHub
                </a>
                <Link
                  className="hover:text-foreground"
                  href={hrefWithLocale(template.docsHref, locale)}
                >
                  {t.docs}
                </Link>
              </div>
            </div>
          );
        })}
      </div>

      <Tabs
        className="mt-4 px-5"
        onValueChange={(value) => {
          if (
            value === 'modules' ||
            value === 'skills' ||
            value === 'business'
          ) {
            setActiveTab(value);
          }
        }}
        value={activeTab}
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <TabsList className="flex w-full justify-start sm:w-auto">
            <TabsTrigger
              className="flex-1 px-2 text-xs sm:flex-initial sm:px-3 sm:text-sm"
              value="modules"
            >
              {normalizedQuery
                ? t.modulesTabMatch(tabMatchCounts.modules)
                : t.modulesTab}
            </TabsTrigger>
            <TabsTrigger
              className="flex-1 px-2 text-xs sm:flex-initial sm:px-3 sm:text-sm"
              value="skills"
            >
              {normalizedQuery
                ? t.skillsTabMatch(tabMatchCounts.skills)
                : t.skillsTab}
            </TabsTrigger>
            <TabsTrigger
              className="flex-1 px-2 text-xs sm:flex-initial sm:px-3 sm:text-sm"
              value="business"
            >
              {!businessUnlocked && <LockIcon className="size-3" />}
              {normalizedQuery
                ? t.businessTabMatch(tabMatchCounts.business)
                : t.businessTab}
            </TabsTrigger>
          </TabsList>
          <div className="relative sm:w-64">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t.filter}
              className={cn(
                'h-8 pl-8 text-sm pointer-coarse:text-base',
                query && 'pr-8'
              )}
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
                className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                onClick={() => setQuery('')}
                type="button"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        <TabsContent className="space-y-3" value="modules">
          {moduleGroups.map((group) => {
            const rows = renderRows(group.items, 'module');
            if (rows.length === 0) return null;
            return (
              <div key={group.id}>
                <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">
                  {group.title}
                </h3>
                <div className="rounded-lg border">{rows}</div>
              </div>
            );
          })}
          {moduleMatchCount === 0 && (
            <div className="rounded-lg border">
              {renderEmptyState('modules')}
            </div>
          )}
        </TabsContent>

        <TabsContent value="skills">
          <div className="rounded-lg border">
            {visibleSkills.length > 0
              ? visibleSkills
              : renderEmptyState('skills')}
          </div>
        </TabsContent>

        <TabsContent className="space-y-3" value="business">
          {!businessUnlocked && (
            <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span>{t.businessLocked}</span>
              <Link
                className="shrink-0 font-medium hover:underline"
                href={hrefWithLocale('/pricing#business-deliverables', locale)}
              >
                {BUSINESS_CTA_LABEL[locale]} →
              </Link>
            </div>
          )}
          <div className="rounded-lg border">
            {visibleBusiness.length > 0
              ? visibleBusiness
              : renderEmptyState('business')}
          </div>
        </TabsContent>
      </Tabs>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
        <span className="tabular-nums">
          {access.unlockedCount} {t.ofLabel} {CATALOG_TOTAL}
        </span>
        <div className="flex gap-4">
          <Link
            className="hover:text-foreground"
            href={hrefWithLocale('/docs/pro', locale)}
          >
            {t.proDocs}
          </Link>
          <Link
            className="hover:text-foreground"
            href={hrefWithLocale('/docs/business', locale)}
          >
            {t.businessDocs}
          </Link>
        </div>
      </div>
    </section>
  );
}

export function UpgradeCard({ locale }: { locale: AccountLocale }) {
  const t = COPY[locale];
  const plans = [
    {
      bullets: t.upgradePro,
      cta: PRO_CTA_LABEL[locale],
      href: getTierCheckoutHref('pro'),
      name: 'Pro',
      pill: t.popular,
      price: '$1,490/yr',
      primary: true,
    },
    {
      bullets: t.upgradeBusiness,
      cta: BUSINESS_CTA_LABEL[locale],
      href: getTierCheckoutHref('business'),
      name: 'Business',
      pill: t.zeroPii,
      price: '$4,990/yr',
      primary: false,
    },
  ];

  return (
    <section
      className="rounded-xl border bg-card"
      data-slot="unlocked-catalog"
      id="upgrade"
    >
      <div className="p-5 pb-0">
        <h2 className="text-base font-semibold tracking-tight">
          {t.upgradeHeading}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{t.upgradeLead}</p>
      </div>
      <div className="grid gap-3 p-5 md:grid-cols-2">
        {plans.map((plan) => (
          <div
            key={plan.name}
            className={cn(
              'flex flex-col rounded-lg border p-4',
              plan.primary && 'border-foreground/30'
            )}
          >
            <div className="flex items-center gap-2">
              <span className="font-semibold">{plan.name}</span>
              <Badge variant={plan.primary ? 'default' : 'secondary'}>
                {plan.pill}
              </Badge>
              <span className="ml-auto text-sm text-muted-foreground tabular-nums">
                {plan.price}
              </span>
            </div>
            <ul className="mt-3 flex-1 space-y-1.5 text-sm">
              {plan.bullets.map((bullet) => (
                <li key={bullet} className="flex gap-2">
                  <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  {bullet}
                </li>
              ))}
            </ul>
            <Button
              asChild
              className="mt-4"
              size="sm"
              variant={plan.primary ? 'default' : 'outline'}
            >
              <a href={plan.href}>
                {plan.cta}
                <ArrowRightIcon />
              </a>
            </Button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
        <span>{t.foundingNote}</span>
        <Link
          className="font-medium text-foreground hover:underline"
          href={hrefWithLocale('/pricing#compare-heading', locale)}
        >
          {t.compare} →
        </Link>
      </div>
    </section>
  );
}
