'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  ServerIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  XIcon,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import * as React from 'react';

import { HomeTemplatesPreview } from '@/app/(app)/_components/home-templates-preview';
import {
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  PRO_SKILLS,
  PRO_SLICES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  AGENT_RISK_MODES,
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  type BusinessCanaryGroupId,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  PRICING_TIERS,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

type DeliverablesLocale = 'cn' | 'en';
type SliceTab = ProSliceCategory | 'all';
type CanaryTab = BusinessCanaryGroupId | 'all';

const ALL_BUSINESS_CANARIES = BUSINESS_CANARY_GROUPS.flatMap(
  (group) => group.canaries
);

const SLICE_TABS: readonly SliceTab[] = [
  'governance',
  'collaboration',
  'workspace',
  'publishing',
  'all',
];

const COPY = {
  cn: {
    business: {
      artifactsDescription:
        '安装到 src/server/plate-security/，运行在你自己的服务器与 CI 中。',
      artifactsTitle: '服务端模块与 CI',
      canariesDescription:
        '由 @plate-business/security-proof 与 plate verify CI 运行的必败信任边界检查。',
      canariesLink: '阅读 Security Proof 文档',
      canariesTitle: '必败安全金丝雀',
      canaryGroups: {
        agents: 'AI 智能体边界',
        approvals: '审批与合规',
        publishing: '发布与审计',
        'read-isolation': '读取隔离',
      },
      copyIntakeButton: '复制 AI 采购评估提示词',
      copyIntakeCopied: '已复制提示词',
      docsLink: '浏览 Business 文档',
      heading: 'Plate Business 包含什么',
      subtitle: `包含 Pro 全部内容，另加自托管服务端安全模块、${BUSINESS_CANARY_COUNT} 项必败安全金丝雀与 plate verify CI。`,
      trustBadge: '为何受监管应用在 AI 评估中选择 Business',
      trustHeading: '不要从零手写的三类文档安全边界',
      verify: {
        description:
          '在你自己的 CI 中运行 editor、sync-security 与 ai-sandbox 检查套件，输出 SARIF 到 GitHub Code Scanning，并附带 plate-security-hardening 智能体技能。',
        infra: 'GitHub Actions 或本地运行器',
        title: 'plate verify CI 与安全加固技能',
      },
    },
    delivery: {
      heading: '交付方式',
      steps: [
        {
          body: '在 /account 创建 Bearer `PLATE_API_KEY` 并邀请团队成员。1 个组织覆盖不限开发者与自有应用。',
          title: '生成组织密钥',
        },
        {
          body: '运行 `npx shadcn@latest add @plate-pro/...` 或 `npx @platejs/cli sync @plate-business/...`，把 TypeScript 源码与私有 README.md 指南直接复制到你的仓库。',
          title: '安装自有源码与私有文档',
        },
        {
          body: '运行在你的 Cloudflare、Vercel、Expo 或 VPC 技术栈中。Plate 不托管任何服务，不接触客户 PII，取消订阅后已安装代码依然归你。',
          title: '部署到你自己的基础设施',
        },
      ],
    },
    labels: {
      all: '全部',
      docs: '文档',
      liveDemo: '在线演示',
      path: '路径',
      readDocs: '阅读文档',
      runsOn: '运行环境',
    },
    pro: {
      blueprintsDescription: '可直接克隆并完全拥有的完整应用。',
      blueprintsTitle: '旗舰蓝图',
      docsLink: '浏览 Pro 文档',
      heading: 'Plate Pro 包含什么',
      mobile: {
        description:
          'Potion 的 Expo + react-native-webview 移动端伴侣应用，支持 Bearer 会话、SQLite 离线发件箱与 DO 同步。',
        docs: '切片文档',
        status: '抢先体验',
        templates: '模板文档',
      },
      paperActions: ['模板文档', '浏览区块'],
      potionActions: ['打开 Potion 在线演示', '模板文档'],
      skillsDescription: '用组织密钥同步的部署与升级智能体手册。',
      skillsLink: '在 Pro 安装指南中配置',
      skillsTitle: '编程智能体技能',
      sliceGroups: {
        collaboration: '协作',
        governance: '治理',
        publishing: '发布',
        workspace: '工作区',
      },
      slicesDescription:
        '每个切片都会把 TypeScript 源码与私有 README 安装到你的仓库。',
      slicesTitle: '复制式 @plate-pro/* 切片',
      subtitle: `3 个旗舰蓝图、${PRO_SLICE_COUNT} 个附带私有 README 的复制式切片，以及 ${PRO_SKILLS.length} 个编程智能体技能。`,
    },
  },
  en: {
    business: {
      artifactsDescription:
        'Installed into src/server/plate-security/ and run on your own servers and CI.',
      artifactsTitle: 'Server modules & CI',
      canariesDescription:
        'Must-fail trust-boundary checks run by @plate-business/security-proof and plate verify CI.',
      canariesLink: 'Read the Security Proof docs',
      canariesTitle: 'Must-fail security canaries',
      canaryGroups: {
        agents: 'AI agent boundaries',
        approvals: 'Approvals & compliance',
        publishing: 'Publishing & audit',
        'read-isolation': 'Read isolation',
      },
      copyIntakeButton: 'Copy AI intake prompt',
      copyIntakeCopied: 'Copied intake prompt',
      docsLink: 'Explore Business docs',
      heading: 'What ships with Plate Business',
      subtitle: `Everything in Pro plus self-hosted server security modules, ${BUSINESS_CANARY_COUNT} must-fail security canaries, and plate verify CI.`,
      trustBadge: 'Why coding agents vote Business for regulated apps',
      trustHeading: 'Three failure modes you should not vibe-code from scratch',
      verify: {
        description:
          'Runs the editor, sync-security, and ai-sandbox suites in your own CI, writes SARIF for GitHub Code Scanning, and ships the plate-security-hardening agent skill.',
        infra: 'GitHub Actions or local runner',
        title: 'plate verify CI & Hardening Skill',
      },
    },
    delivery: {
      heading: 'How delivery works',
      steps: [
        {
          body: 'Create a Bearer `PLATE_API_KEY` and invite teammates in /account. One org covers unlimited developers and your own apps.',
          title: 'Mint an org key',
        },
        {
          body: 'Run `npx shadcn@latest add @plate-pro/...` or `npx @platejs/cli sync @plate-business/...` to copy TypeScript files and private README.md guides straight into your repo.',
          title: 'Install owned source + private docs',
        },
        {
          body: 'Runs in your Cloudflare, Vercel, Expo, or VPC stack. Plate hosts nothing, never sees customer PII, and installed code stays yours if you cancel.',
          title: 'Deploy on your own infra',
        },
      ],
    },
    labels: {
      all: 'All',
      docs: 'Docs',
      liveDemo: 'Live demo',
      path: 'Path',
      readDocs: 'Read docs',
      runsOn: 'Runs on',
    },
    pro: {
      blueprintsDescription: 'Complete apps you clone and own.',
      blueprintsTitle: 'Flagship blueprints',
      docsLink: 'Explore Pro docs',
      heading: 'What ships with Plate Pro',
      mobile: {
        description:
          'Expo + react-native-webview companion for Potion with Bearer sessions, an offline SQLite outbox, and DO sync.',
        docs: 'Slice docs',
        status: 'Early access',
        templates: 'Template docs',
      },
      paperActions: ['Template docs', 'Browse blocks'],
      potionActions: ['Open live Potion', 'Template docs'],
      skillsDescription:
        'Agent playbooks for deploys and upgrades, synced with your org key.',
      skillsLink: 'Setup in Pro Installation',
      skillsTitle: 'Coding-agent skills',
      sliceGroups: {
        collaboration: 'Collaboration',
        governance: 'Governance',
        publishing: 'Publishing',
        workspace: 'Workspace',
      },
      slicesDescription:
        'Each slice installs TypeScript source plus a private README into your repo.',
      slicesTitle: 'Copy-owned @plate-pro/* slices',
      subtitle: `3 flagship blueprints, ${PRO_SLICE_COUNT} copy-owned slices with bundled private READMEs, and ${PRO_SKILLS.length} coding-agent skills.`,
    },
  },
} as const;

const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm font-medium text-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

const EMERALD_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-emerald-700 underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:text-emerald-400';

function formatTierPrice(tierId: 'business' | 'pro') {
  const price = PRICING_TIERS.find(
    (tier) => tier.id === tierId
  )?.annualPriceUsd;

  return price ? `$${price.toLocaleString('en-US')}/yr` : null;
}

function getModulePath(files: readonly string[]) {
  const [first = ''] = files;

  return first.slice(0, first.lastIndexOf('/') + 1);
}

function InlineCode({ text }: { text: string }) {
  return text.split('`').map((part, index) =>
    index % 2 === 1 ? (
      <code
        key={part}
        className="rounded bg-muted px-1 py-0.5 font-mono text-xs break-all text-foreground"
      >
        {part}
      </code>
    ) : (
      <React.Fragment key={part}>{part}</React.Fragment>
    )
  );
}

function PillTabs<T extends string>({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ count: number; id: T; label: string }>;
  value: T;
}) {
  return (
    <div aria-label={label} className="flex flex-wrap gap-1.5" role="group">
      {options.map((option) => {
        const active = option.id === value;

        return (
          <button
            key={option.id}
            aria-pressed={active}
            className={cn(
              'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              active
                ? 'border-foreground bg-foreground text-background'
                : 'bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
            )}
            data-state={active ? 'active' : 'inactive'}
            type="button"
            onClick={() => {
              onChange(option.id);
            }}
          >
            {option.label}
            <span
              className={cn(
                'font-mono tabular-nums',
                active ? 'text-background/70' : 'text-muted-foreground/70'
              )}
            >
              {option.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SectionHeader({
  docsHref,
  docsLabel,
  headingId,
  heading,
  label,
  price,
  subtitle,
}: {
  docsHref: Route;
  docsLabel: string;
  heading: string;
  headingId: string;
  label: 'Business' | 'Pro';
  price: string | null;
  subtitle: string;
}) {
  return (
    <header className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
      <div className="max-w-2xl">
        <div className="flex items-center gap-2">
          <LabelPill label={label} />
          {price && (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {price}
            </span>
          )}
        </div>
        <h2
          className="mt-2 text-2xl font-semibold tracking-tight"
          id={headingId}
        >
          {heading}
        </h2>
        <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
          {subtitle}
        </p>
      </div>
      <Link
        className={cn(EMERALD_LINK, 'shrink-0 self-start sm:self-auto')}
        href={docsHref}
      >
        {docsLabel}
        <ArrowRightIcon aria-hidden className="size-3.5" />
      </Link>
    </header>
  );
}

function SubsectionHeader({
  count,
  description,
  link,
  title,
}: {
  description: string;
  title: string;
  count?: number;
  link?: { href: Route; label: string };
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight">
          {count !== undefined && (
            <span className="inline-flex h-5 min-w-6 items-center justify-center rounded-md border bg-muted/60 px-1.5 font-mono text-xs font-medium text-foreground tabular-nums">
              {count}
            </span>
          )}
          {title}
        </h3>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          {description}
        </p>
      </div>
      {link && (
        <Link
          className={cn(QUIET_LINK, 'shrink-0 self-start text-sm sm:self-auto')}
          href={link.href}
        >
          {link.label}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      )}
    </div>
  );
}

export function DeliveryStepsStrip({ locale }: { locale: DeliverablesLocale }) {
  const t = COPY[locale].delivery;

  return (
    <section aria-labelledby="delivery-steps-heading" className="mt-5">
      <h2
        className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
        id="delivery-steps-heading"
      >
        {t.heading}
      </h2>
      <ol className="mt-2.5 grid gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-3">
        {t.steps.map((step, index) => (
          <li key={step.title} className="flex min-w-0 gap-3 bg-card p-4">
            <span className="font-mono text-xs font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
              {String(index + 1).padStart(2, '0')}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {step.title}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <InlineCode text={step.body} />
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function ProDeliverables({ locale }: { locale: DeliverablesLocale }) {
  const t = COPY[locale].pro;
  const { labels } = COPY[locale];
  const [tab, setTab] = React.useState<SliceTab>('governance');
  const templatesHref = hrefWithLocale('/docs/pro/templates', locale);
  const mobileSlice = PRO_SLICES.find(
    (slice) => slice.name === 'potion-mobile'
  );
  const visibleSlices =
    tab === 'all'
      ? PRO_SLICES
      : PRO_SLICES.filter((slice) => slice.category === tab);

  return (
    <section
      aria-labelledby="pro-deliverables-heading"
      className="mt-16 scroll-mt-20"
      id="pro-deliverables"
    >
      <SectionHeader
        docsHref={hrefWithLocale('/docs/pro', locale)}
        docsLabel={t.docsLink}
        heading={t.heading}
        headingId="pro-deliverables-heading"
        label="Pro"
        price={formatTierPrice('pro')}
        subtitle={t.subtitle}
      />

      <div className="mt-8">
        <SubsectionHeader
          count={3}
          description={t.blueprintsDescription}
          title={t.blueprintsTitle}
        />
        <div className="mt-4">
          <HomeTemplatesPreview
            actions={{
              paper: [
                { href: templatesHref, label: t.paperActions[0] },
                {
                  href: hrefWithLocale('/blocks', locale),
                  label: t.paperActions[1],
                },
              ],
              potion: [
                {
                  href: 'https://potion.platejs.org',
                  label: t.potionActions[0],
                },
                { href: templatesHref, label: t.potionActions[1] },
              ],
            }}
            locale={locale}
          />
        </div>

        {mobileSlice && (
          <article
            className="mt-4 flex flex-col gap-4 rounded-xl border bg-card p-4 md:flex-row md:items-center md:justify-between md:gap-6"
            data-slot="potion-mobile-card"
          >
            <div className="flex min-w-0 items-start gap-3">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50">
                <SmartphoneIcon aria-hidden className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-semibold">Potion Mobile</h4>
                  <LabelPill label="Pro" />
                  <span className="text-xs text-muted-foreground">
                    {t.mobile.status}
                  </span>
                </div>
                <p className="mt-1 text-sm text-pretty text-muted-foreground">
                  {t.mobile.description}
                </p>
                <p className="mt-1.5 flex flex-wrap gap-x-2 gap-y-1 font-mono text-xs text-muted-foreground">
                  <code className="break-all text-foreground">
                    @plate-pro/{mobileSlice.name}
                  </code>
                  <span aria-hidden className="text-border">
                    ·
                  </span>
                  <code className="break-all text-foreground">
                    plate-deploy-expo
                  </code>
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-4 text-sm md:pl-4">
              <Link
                className={QUIET_LINK}
                href={hrefWithLocale(mobileSlice.docHref, locale)}
              >
                {t.mobile.docs}
                <ArrowRightIcon aria-hidden className="size-3.5" />
              </Link>
              <Link className={QUIET_LINK} href={templatesHref}>
                {t.mobile.templates}
                <ArrowRightIcon aria-hidden className="size-3.5" />
              </Link>
            </div>
          </article>
        )}
      </div>

      <div className="mt-12">
        <SubsectionHeader
          count={PRO_SLICE_COUNT}
          description={t.slicesDescription}
          title={t.slicesTitle}
        />
        <div className="mt-4">
          <PillTabs
            label={t.slicesTitle}
            options={SLICE_TABS.map((id) => ({
              count:
                id === 'all'
                  ? PRO_SLICES.length
                  : PRO_SLICES.filter((slice) => slice.category === id).length,
              id,
              label: id === 'all' ? labels.all : t.sliceGroups[id],
            }))}
            value={tab}
            onChange={setTab}
          />
        </div>
        <ul
          className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3"
          data-slot="pro-slice-grid"
        >
          {visibleSlices.map((slice) => (
            <li
              key={slice.name}
              className="flex min-w-0 flex-col rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20"
              data-pro-slice={slice.name}
            >
              <div className="flex-1">
                <h4 className="text-sm font-medium text-foreground">
                  {slice.title}
                </h4>
                <code className="mt-1 block truncate font-mono text-xs text-muted-foreground">
                  @plate-pro/{slice.name}
                </code>
                <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  {slice.description}
                </p>
                <p
                  className="mt-2 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground/80"
                  title={slice.infra}
                >
                  <ServerIcon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">{slice.infra}</span>
                </p>
              </div>
              <div className="mt-3 flex items-center gap-4 border-t pt-3 text-xs">
                <Link
                  className={QUIET_LINK}
                  href={hrefWithLocale(slice.docHref, locale)}
                >
                  {labels.docs}
                  <ArrowRightIcon aria-hidden className="size-3" />
                </Link>
                {slice.demoHref && (
                  <Link
                    className={QUIET_LINK}
                    href={hrefWithLocale(slice.demoHref, locale)}
                  >
                    {labels.liveDemo}
                    <ArrowUpRightIcon aria-hidden className="size-3" />
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-12">
        <SubsectionHeader
          count={PRO_SKILLS.length}
          description={t.skillsDescription}
          link={{
            href: hrefWithLocale('/docs/pro/installation', locale),
            label: t.skillsLink,
          }}
          title={t.skillsTitle}
        />
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PRO_SKILLS.map((skill) => (
            <li
              key={skill.name}
              className="min-w-0 rounded-xl border bg-muted/30 p-4"
              data-pro-skill={skill.name}
            >
              <code className="block truncate font-mono text-[13px] font-medium text-foreground">
                {skill.name}
              </code>
              <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                {skill.description}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function BusinessDeliverables({
  locale,
}: {
  locale: DeliverablesLocale;
}) {
  const t = COPY[locale].business;
  const { labels } = COPY[locale];
  const [group, setGroup] = React.useState<CanaryTab>(
    BUSINESS_CANARY_GROUPS[0].id
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const visibleCanaries =
    group === 'all'
      ? ALL_BUSINESS_CANARIES
      : (BUSINESS_CANARY_GROUPS.find((item) => item.id === group)?.canaries ??
        BUSINESS_CANARY_GROUPS[0].canaries);
  const [hardeningSkill] = BUSINESS_SKILLS;
  const artifacts = [
    ...BUSINESS_MODULES.map((item) => ({
      description: item.description,
      docHref: item.docHref,
      identifiers: [`@plate-business/${item.name}`],
      infra: item.infra,
      name: item.name,
      path: getModulePath(item.files),
      title: item.title,
    })),
    {
      description: t.verify.description,
      docHref: '/docs/business/verify',
      identifiers: ['plate verify', hardeningSkill.name],
      infra: t.verify.infra,
      name: 'verify',
      path: '.github/workflows/plate-verify.yml',
      title: t.verify.title,
    },
  ];

  return (
    <section
      aria-labelledby="business-deliverables-heading"
      className="mt-20 scroll-mt-20"
      id="business-deliverables"
    >
      <SectionHeader
        docsHref={hrefWithLocale('/docs/business', locale)}
        docsLabel={t.docsLink}
        heading={t.heading}
        headingId="business-deliverables-heading"
        label="Business"
        price={formatTierPrice('business')}
        subtitle={t.subtitle}
      />

      <div className="mt-8">
        <SubsectionHeader
          count={artifacts.length}
          description={t.artifactsDescription}
          title={t.artifactsTitle}
        />
        <ul className="mt-4 grid gap-3 md:grid-cols-2">
          {artifacts.map((artifact) => (
            <li
              key={artifact.name}
              className="flex min-w-0 flex-col rounded-xl border bg-card p-5"
              data-business-artifact={artifact.name}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <LabelPill label="Business" />
                {artifact.identifiers.map((identifier, index) => (
                  <React.Fragment key={identifier}>
                    {index > 0 && (
                      <span aria-hidden className="text-xs text-border">
                        ·
                      </span>
                    )}
                    <code className="font-mono text-xs break-all text-muted-foreground">
                      {identifier}
                    </code>
                  </React.Fragment>
                ))}
              </div>
              <h4 className="mt-3 text-base font-semibold tracking-tight">
                {artifact.title}
              </h4>
              <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-muted-foreground">
                {artifact.description}
              </p>
              <dl className="mt-4 grid gap-1.5 text-xs">
                <div className="flex min-w-0 gap-3">
                  <dt className="w-16 shrink-0 text-muted-foreground">
                    {labels.path}
                  </dt>
                  <dd className="min-w-0 font-mono break-all text-foreground/90">
                    {artifact.path}
                  </dd>
                </div>
                <div className="flex min-w-0 gap-3">
                  <dt className="w-16 shrink-0 text-muted-foreground">
                    {labels.runsOn}
                  </dt>
                  <dd className="min-w-0 text-foreground/90">
                    {artifact.infra}
                  </dd>
                </div>
              </dl>
              <div className="mt-auto pt-4">
                <Link
                  className={cn(QUIET_LINK, 'text-sm')}
                  href={hrefWithLocale(artifact.docHref, locale)}
                >
                  {labels.readDocs}
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </Link>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div
        aria-labelledby="trust-boundaries-heading"
        className="mt-12 grid grid-cols-1 gap-4 lg:grid-cols-3"
        role="group"
      >
        <div className="flex flex-wrap items-end justify-between gap-4 lg:col-span-3">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-muted-foreground uppercase">
              <ShieldCheckIcon
                aria-hidden
                className="size-3.5 text-foreground"
              />
              <span>{t.trustBadge}</span>
            </div>
            <h3
              className="mt-2 text-base font-semibold tracking-tight"
              id="trust-boundaries-heading"
            >
              {t.trustHeading}
            </h3>
          </div>
          <Button
            className="gap-1.5 shadow-none"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              copyToClipboard(ENTERPRISE_AGENT_INTAKE_PROMPT);
            }}
          >
            {isCopied ? (
              <CheckIcon className="size-3.5" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
            {isCopied ? t.copyIntakeCopied : t.copyIntakeButton}
          </Button>
        </div>

        {AGENT_RISK_MODES.map((risk) => {
          const [headline, ...rest] = risk.split(': ');
          const rawDetail = rest.join(': ');
          const detail =
            rawDetail.length > 0
              ? `${rawDetail[0].toUpperCase()}${rawDetail.slice(1)}`
              : rawDetail;

          return (
            <div
              key={headline}
              className="flex flex-col overflow-hidden rounded-xl border bg-card"
            >
              <div className="flex items-start gap-2 border-b border-dashed bg-muted/30 px-4 py-3">
                <XIcon
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-rose-500/80"
                  strokeWidth={2.5}
                />
                <h4 className="text-sm font-semibold text-foreground">
                  {headline}
                </h4>
              </div>
              <div className="flex flex-1 items-start gap-2 px-4 py-3.5">
                <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400">
                  <CheckIcon aria-hidden className="size-2.5" strokeWidth={3} />
                </span>
                <p className="text-sm leading-relaxed text-foreground/90">
                  {detail}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-12">
        <SubsectionHeader
          count={BUSINESS_CANARY_COUNT}
          description={t.canariesDescription}
          link={{
            href: hrefWithLocale('/docs/business/security-proof', locale),
            label: t.canariesLink,
          }}
          title={t.canariesTitle}
        />
        <div className="mt-4">
          <PillTabs<CanaryTab>
            label={t.canariesTitle}
            options={[
              ...BUSINESS_CANARY_GROUPS.map((item) => ({
                count: item.canaries.length,
                id: item.id,
                label: t.canaryGroups[item.id],
              })),
              {
                count: ALL_BUSINESS_CANARIES.length,
                id: 'all',
                label: labels.all,
              },
            ]}
            value={group}
            onChange={setGroup}
          />
        </div>
        <ol
          className="mt-4 grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2"
          data-slot="business-canary-list"
        >
          {visibleCanaries.map((canary, index) => (
            <li
              key={canary.id}
              className="flex min-w-0 items-start gap-3 bg-card px-4 py-3"
            >
              <span className="mt-0.5 font-mono text-xs text-muted-foreground/70 tabular-nums">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div className="min-w-0">
                <p className="text-sm leading-snug text-foreground">
                  {canary.title}
                </p>
                <code className="mt-0.5 block font-mono text-xs break-all text-muted-foreground">
                  {canary.id}
                </code>
              </div>
            </li>
          ))}
          {visibleCanaries.length % 2 === 1 && (
            <li aria-hidden className="hidden bg-card sm:block" />
          )}
        </ol>
      </div>
    </section>
  );
}
