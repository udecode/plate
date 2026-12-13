'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ServerIcon,
  ShieldCheckIcon,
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
  PRO_TEMPLATES,
  type ProSliceOutcome,
} from '@/app/(app)/account/account-catalog';
import {
  BUSINESS_CANARY_TITLES_CN,
  BUSINESS_MODULE_COPY_CN,
  PRO_SKILL_DESC_CN,
  PRO_SLICE_COPY_CN,
} from '@/app/(app)/account/account-catalog-cn';
import { LabelPill } from '@/components/label-pill';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  PRICING_TIERS,
  PRO_SLICE_COUNT,
  PRO_SLICE_OUTCOMES,
  SPACE_NATIVE_PREVIEW_SCOPE,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  AgentGateFlow,
  ProSliceVisual,
  VerifyCheckRun,
  WireRedactionPreview,
} from './pricing-visuals';

type DeliverablesLocale = 'cn' | 'en';
type SliceTab = ProSliceOutcome | 'all';
type ArtifactCopy = { description: string; infra?: string; title: string };

const SLICE_TABS: readonly SliceTab[] = [
  'all',
  ...PRO_SLICE_OUTCOMES.map((outcome) => outcome.id),
];

const COPY = {
  cn: {
    business: {
      artifacts: {
        ...BUSINESS_MODULE_COPY_CN,
        verify: {
          description:
            '在你自己的 CI 中运行 26 个验证套件（默认 3 个：editor、sync-security、ai-sandbox，另加 23 个按需套件），把 SARIF 上传到 GitHub Code Scanning，并附带 `plate-security-hardening` 智能体技能。',
          title: 'plate verify CI 与安全加固技能',
        },
      },
      artifactsDescription:
        '安装到 `src/server/plate-security/`，运行在你自己的服务器与 CI 中。',
      artifactsTitle: '服务端模块与 CI',
      catalogTrigger: `查看全部 ${BUSINESS_CANARY_COUNT} 项安全测试`,
      checksDescription: '每项测试都会攻击一条信任边界，且必须被拦截。',
      checksLink: '阅读 Security Proof 文档',
      checksTitle: '自动化安全防泄漏测试',
      docsLink: '浏览 Business 文档',
      groups: {
        agents: {
          highlights: [
            '智能体只能提交可追踪的修改建议',
            '按智能体限制修改额度',
            '每个智能卡片独立隔离 OAuth 权限',
          ],
          title: 'AI 智能体边界',
        },
        approvals: {
          highlights: [
            '审批锁定到具体修订版',
            '每次签核都生成签名回执',
            '锁定条款与模板',
          ],
          title: '审批与合规',
        },
        publishing: {
          highlights: [
            '只追加的审计链',
            'Git 与 MDX 合并前安全门禁',
            '付费墙与群发隔离',
          ],
          title: '发布与审计',
        },
        'read-isolation': {
          highlights: [
            '受限条款永不离开服务器',
            '每次读取都执行字段、行与标签页 ACL',
            '导出、演示文稿与发布页面自动脱敏',
          ],
          title: '读取隔离',
        },
      },
      heading: 'Plate Business 包含什么',
      risks: [
        {
          fix: 'Business 在服务端过滤同步帧，受限内容不会到达浏览器或模型。',
          problem: '仅在 UI 中隐藏条款，同步负载仍会把它发给每个客户端。',
          title: '通过同步泄露内容',
        },
        {
          fix: '智能体只获得仅建议权限与修改额度，在提交前由服务端强制执行。',
          problem: '系统提示词挡不住读到恶意文本的智能体改写锁定章节。',
          title: '提示词注入的智能体写入',
        },
        {
          fix: '每次审批都锁定具体修订版，并返回签名回执。',
          problem: '并发编辑可能在审批通过后改动条款。',
          title: '基于过期文本的审批',
        },
      ],
      subtitle: `包含 Pro 全部内容，另加 ${BUSINESS_MODULES.length} 个可组合自托管服务端安全模块与运行在你 CI 中的 plate verify。`,
      trustBadge: '为受监管与多租户应用而建',
      trustHeading: '生产环境承受不起的三类文档泄露',
      verifyInfra: 'GitHub Actions 或本地运行器',
      visuals: {
        gate: {
          description:
            'SecurityKernel 把智能体对锁定章节的写入转为可追踪建议，再为人工决定签名。',
          title: '智能体提议，人来批准',
        },
        redaction: {
          description:
            '切换视图：受限区块完全移出同步帧，编号自动重排，不留任何存在痕迹。',
          title: '在线上脱敏，而不是用 CSS 隐藏',
        },
        verify: {
          description:
            '点击「模拟回归」，预览信任边界失守时的 PR 拦截与 SARIF 告警。',
          title: '每个 PR 都运行 plate verify',
        },
      },
    },
    delivery: {
      heading: '交付方式',
      steps: [
        {
          body: '在 /cn/account 创建 Bearer `PLATE_API_KEY` 并邀请团队 GitHub 成员。',
          title: '创建组织密钥',
        },
        {
          body: '通过 `shadcn` 或 `@platejs/cli` 将 TypeScript 源码与私有 README.md 直接复制到你的仓库。',
          title: '安装源码与私有文档',
        },
        {
          body: '运行在你的 Cloudflare、Vercel、Expo 或 VPC 基础设施中。Plate 零托管、零客户 PII。',
          title: '部署到自有基础设施',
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
      blueprintsDescription:
        'Space、Paper 与 Plate Agent 均提供独立 Web 应用模板；Space 单仓另含早期预览版 Electron 桌面端与 Expo 移动端伴随应用。',
      blueprintsTitle: '旗舰模板',
      docsLink: '浏览 Pro 文档',
      earlyPreview: '早期预览',
      heading: 'Plate Pro 包含什么',
      nativeScope: {
        buyerOwned: '由买家自管',
        heading: 'Space 桌面端与移动端范围',
        includedToday: '当前已包含',
        inProgress: '开发中（尚未原生化）',
        subtitle:
          '随 Space 单仓包含在 Pro 中（apps/desktop 基于 Electron 45.7，apps/mobile 基于 Expo SDK 58）。',
        tryDownload: '扫码配对与下载页',
      },
      skillsDescription: '用组织密钥同步的部署与升级智能体手册。',
      skillsLink: '在 Pro 安装指南中配置',
      skillsTitle: '编程智能体技能',
      slicesDescription:
        '每个模块都包含可直接修改的 TypeScript 源码与私有 README。已有 Expo 应用可单独接入 `@plate-pro/mobile-sync` 无头 SDK，为 WebView 编辑器添加离线同步。',
      slicesTitle: '自有源码生产模块',
      subtitle: `${PRO_TEMPLATES.length} 个 Web 应用模板、${PRO_SLICE_COUNT} 个源码模块和 ${PRO_SKILLS.length} 个编程智能体技能，另附早期预览版 Space 桌面端与移动端。`,
      templateDocsAction: '模板文档',
    },
  },
  en: {
    business: {
      artifacts: {
        'agent-security': {
          description:
            'Composable `withAgentSecurity(policy)` extension on Core for agent starter, workspace artifacts, composer, context chips, memory, automations, deep research, live blocks, and MCP Apps. Plate Agent vendors Core plus Agent.',
          title: 'Agent Security Pack',
        },
        'compliance-pdf': {
          description:
            'Zero-network PDF export with irreversible redaction, SSRF-safe media inlining, forensic watermarks, metadata scrub, and a signed SHA-256 attestation.',
          title: 'Compliance PDF Worker',
        },
        'records-security': {
          description:
            'Composable `withRecordsSecurity(policy)` extension on Core for records field ACLs, relational rollups, portals, Row Owners, row automations, quarantined CSV/XLSX I/O, AI Autofill enrichment, and supertag schemas.',
          title: 'Records Security Pack',
        },
        'security-kernel': {
          description:
            'Core `createPlateSecurity(policy, ...extensions)` kernel (~0.8 MB source, zero third-party sync deps) for wire and scoped-lens redaction, raster redaction, doc-share, comments, approvals, workspace-query, and standalone export-clean. Space and Paper vendor Core alone.',
          title: 'Security Kernel (Core)',
        },
        'security-proof': {
          description:
            'The automated 63-canary breach suite covering all 4 composable security packs and Compliance PDF, plus the PlateSecurityProfile verifier for CI.',
          title: 'Security Proof Pack',
        },
        'vertical-security': {
          description:
            'Composable `withVerticalSecurity(policy)` extension on Core for governance, guardrails, playbooks, procedures, templates, workspace sync/blobs, vaults, GitSync, E2EE recovery, docs-feed, print-chrome, decks, doc audio, citations, EmailPress, format transfer, boards, smart chips, voice compliance, migration, graph ACLs, AI blocks, and Ink-Loop.',
          title: 'Vertical Security Pack',
        },
        verify: {
          description:
            'Runs 26 verification suites (3 default: editor, sync-security, and ai-sandbox, plus 23 opt-in suites) in your own CI, uploads SARIF to GitHub Code Scanning, and ships the `plate-security-hardening` agent skill.',
          title: 'plate verify CI & hardening skill',
        },
      },
      artifactsDescription:
        'Installed into `src/server/plate-security/` and run on your own servers and CI.',
      artifactsTitle: 'Server modules & CI',
      catalogTrigger: `Inspect all ${BUSINESS_CANARY_COUNT} security checks`,
      checksDescription:
        'Each check attacks one trust boundary and must be blocked.',
      checksLink: 'Read the Security Proof docs',
      checksTitle: 'Automated breach checks',
      docsLink: 'Explore Business docs',
      groups: {
        agents: {
          highlights: [
            'Agents can only propose tracked changes',
            'Per-agent edit budgets',
            'OAuth scopes isolated per smart chip',
          ],
          title: 'AI agent boundaries',
        },
        approvals: {
          highlights: [
            'Approvals pinned to the exact revision',
            'Signed receipt for every sign-off',
            'Locked clauses and templates',
          ],
          title: 'Approvals & compliance',
        },
        publishing: {
          highlights: [
            'Append-only audit chain',
            'Pre-merge gates for Git and MDX',
            'Paywall and broadcast isolation',
          ],
          title: 'Publishing & audit',
        },
        'read-isolation': {
          highlights: [
            'Restricted clauses never leave the server',
            'Field, row, and tab ACLs on every read',
            'Redacted exports, decks, and published pages',
          ],
          title: 'Read isolation',
        },
      },
      heading: 'What ships with Plate Business',
      risks: [
        {
          fix: 'Business filters sync frames on the server, so restricted text never reaches the browser or the model.',
          problem:
            'Hiding a clause in the UI still ships it to every client in the sync payload.',
          title: 'Read leaks through sync',
        },
        {
          fix: 'Agents get propose-only grants and edit budgets, enforced on the server before commit.',
          problem:
            'A system prompt cannot stop an agent that reads hostile text from rewriting locked sections.',
          title: 'Prompt-injected agent writes',
        },
        {
          fix: 'Every approval pins the exact revision and returns a signed receipt.',
          problem:
            'A concurrent edit can change a clause after someone already approved it.',
          title: 'Approvals on stale text',
        },
      ],
      subtitle: `Everything in Pro, plus ${BUSINESS_MODULES.length} composable self-hosted server security modules and plate verify in your CI.`,
      trustBadge: 'Built for regulated & multi-tenant apps',
      trustHeading: "Three document leaks you can't afford in production",
      verifyInfra: 'GitHub Actions or local runner',
      visuals: {
        gate: {
          description:
            'Security Kernel turns an agent write to a locked section into a tracked proposal, then signs the human decision.',
          title: 'Agents propose. People approve.',
        },
        redaction: {
          description:
            'Flip the view. Restricted blocks leave the sync frame entirely, and numbering reflows so nothing hints they existed.',
          title: 'Redaction on the wire, not in CSS',
        },
        verify: {
          description:
            'Simulate a broken trust boundary to preview the failing PR check and SARIF alert.',
          title: 'plate verify on every pull request',
        },
      },
    },
    delivery: {
      heading: 'How delivery works',
      steps: [
        {
          body: 'Mint a Bearer `PLATE_API_KEY` and invite GitHub teammates in /account.',
          title: 'Create an org key',
        },
        {
          body: 'Copy TypeScript modules and private README.md guides into your repo with `shadcn` or `@platejs/cli`.',
          title: 'Install source & private docs',
        },
        {
          body: 'Deploy on Cloudflare, Vercel, Expo, or your VPC. Zero Plate hosting or customer PII.',
          title: 'Run on your own infra',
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
      blueprintsDescription:
        'Space, Paper, and Plate Agent ship as web app templates. The Space monorepo also includes Electron desktop and Expo mobile companions in early preview.',
      blueprintsTitle: 'Flagship templates',
      docsLink: 'Explore Pro docs',
      earlyPreview: 'Early preview',
      heading: 'What ships with Plate Pro',
      nativeScope: {
        buyerOwned: 'Buyer-owned',
        heading: 'Space desktop & mobile scope',
        includedToday: 'Included today',
        inProgress: 'In progress (not yet native)',
        subtitle:
          'Included in Pro inside the Space monorepo (apps/desktop on Electron 45.7 and apps/mobile on Expo SDK 58).',
        tryDownload: 'QR pair & downloads',
      },
      skillsDescription:
        'Agent playbooks for deploys and upgrades, synced with your org key.',
      skillsLink: 'Set up in Pro Installation',
      skillsTitle: 'Coding-agent skills',
      slicesDescription:
        'Each pack includes editable TypeScript source and a private README. Already have an Expo app? Add offline sync to your WebView editor with `@plate-pro/mobile-sync`, a standalone headless SDK.',
      slicesTitle: 'Production modules by outcome',
      subtitle: `${PRO_TEMPLATES.length} web app templates, ${PRO_SLICE_COUNT} source modules, and ${PRO_SKILLS.length} coding-agent skills, plus Space desktop and mobile in early preview.`,
      templateDocsAction: 'Docs',
    },
  },
} as const;

const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm font-medium text-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

const SECTION_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

function formatTierPrice(
  tierId: 'business' | 'pro',
  locale: DeliverablesLocale
) {
  const price = PRICING_TIERS.find(
    (tier) => tier.id === tierId
  )?.annualPriceUsd;

  if (!price) return null;

  return `$${price.toLocaleString('en-US')}${locale === 'cn' ? '/年' : '/yr'}`;
}

function getModulePath(files: readonly string[]) {
  const [first = ''] = files;

  return first.slice(0, first.lastIndexOf('/') + 1);
}

function BreakablePath({ text }: { text: string }) {
  const parts = text.split('/');
  const segments: Array<{ key: string; label: string; trailing: boolean }> = [];
  let prefix = '';

  for (let i = 0; i < parts.length; i += 1) {
    const trailing = i < parts.length - 1;
    const label = trailing ? `${parts[i]}/` : parts[i];

    if (!label) continue;

    prefix += label;
    segments.push({ key: prefix, label, trailing });
  }

  return segments.map((segment) => (
    <React.Fragment key={segment.key}>
      <span className="whitespace-nowrap">{segment.label}</span>
      {segment.trailing && <wbr />}
    </React.Fragment>
  ));
}

function InlineCode({ text }: { text: string }) {
  return text.split('`').map((part, index) =>
    index % 2 === 1 ? (
      <code
        key={part}
        className={cn(
          'rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground',
          part.length <= 32 ? 'whitespace-nowrap' : 'break-words'
        )}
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
              'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:h-9 pointer-coarse:px-3.5',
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
                active ? 'text-background/85' : 'text-muted-foreground'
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
        className={cn(SECTION_LINK, 'shrink-0 self-start sm:self-auto')}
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
        <p className="mt-1 max-w-2xl text-sm text-pretty text-muted-foreground">
          <InlineCode text={description} />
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

function VisualTile({
  children,
  className,
  description,
  title,
}: {
  children: React.ReactNode;
  description: string;
  title: string;
  className?: string;
}) {
  return (
    <figure
      className={cn(
        'flex min-w-0 flex-col rounded-xl border bg-muted/30 p-2',
        className
      )}
    >
      <div className="flex-1">{children}</div>
      <figcaption className="px-2 pt-3 pb-1.5">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-pretty text-muted-foreground">
          {description}
        </p>
      </figcaption>
    </figure>
  );
}

export function DeliveryStepsStrip({ locale }: { locale: DeliverablesLocale }) {
  const t = COPY[locale].delivery;

  return (
    <section aria-labelledby="delivery-steps-heading" className="mt-12">
      <h2
        className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
        id="delivery-steps-heading"
      >
        {t.heading}
      </h2>
      <ol className="mt-2.5 grid gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-3">
        {t.steps.map((step, index) => (
          <li key={step.title} className="flex min-w-0 gap-3 bg-card p-4">
            <span className="font-mono text-xs font-medium text-muted-foreground tabular-nums">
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
  const [tab, setTab] = React.useState<SliceTab>('all');
  const templatesHref = hrefWithLocale('/docs/pro/templates', locale);
  const visibleSlices =
    tab === 'all'
      ? PRO_SLICES
      : PRO_SLICES.filter((slice) => slice.outcome === tab);
  const outcomeLabels = Object.fromEntries(
    PRO_SLICE_OUTCOMES.map((outcome) => [outcome.id, outcome.tabLabel[locale]])
  ) as Record<ProSliceOutcome, string>;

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
        price={formatTierPrice('pro', locale)}
        subtitle={t.subtitle}
      />

      <div className="mt-8">
        <SubsectionHeader
          count={PRO_TEMPLATES.length}
          description={t.blueprintsDescription}
          title={t.blueprintsTitle}
        />
        <div className="mt-4">
          <HomeTemplatesPreview
            actions={{
              agent: [{ href: templatesHref, label: t.templateDocsAction }],
              paper: [{ href: templatesHref, label: t.templateDocsAction }],
              space: [{ href: templatesHref, label: t.templateDocsAction }],
            }}
            locale={locale}
            templates={['space', 'paper', 'agent']}
          />
        </div>

        <div
          className="mt-4 rounded-xl border bg-muted/30 p-5"
          data-slot="space-native-preview-scope"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-semibold tracking-tight text-foreground">
                {t.nativeScope.heading}
              </h4>
              <LabelPill label={t.earlyPreview} />
            </div>
            <a
              className={cn(QUIET_LINK, 'text-xs')}
              href="https://space.platejs.org/download"
              rel="noreferrer"
              target="_blank"
            >
              {t.nativeScope.tryDownload}
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </a>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t.nativeScope.subtitle}
          </p>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {(
              [
                ['includedToday', t.nativeScope.includedToday],
                ['inProgress', t.nativeScope.inProgress],
                ['buyerOwned', t.nativeScope.buyerOwned],
              ] as const
            ).map(([key, columnTitle]) => (
              <div
                key={key}
                className="rounded-lg border bg-card p-3.5 text-xs"
              >
                <p className="font-medium text-foreground">{columnTitle}</p>
                <ul className="mt-2 space-y-1.5 leading-relaxed text-muted-foreground">
                  {SPACE_NATIVE_PREVIEW_SCOPE[key][locale].map((item) => (
                    <li key={item} className="flex items-start gap-1.5">
                      <span
                        aria-hidden
                        className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/60"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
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
                  : PRO_SLICES.filter((slice) => slice.outcome === id).length,
              id,
              label: id === 'all' ? labels.all : outcomeLabels[id],
            }))}
            value={tab}
            onChange={setTab}
          />
        </div>
        <ul
          className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3"
          data-slot="pro-slice-grid"
        >
          {visibleSlices.map((slice) => {
            const cnSlice =
              locale === 'cn' ? PRO_SLICE_COPY_CN[slice.name] : undefined;
            const title = cnSlice ? cnSlice.title : slice.title;
            const description = cnSlice
              ? cnSlice.description
              : slice.description;
            const infra = cnSlice ? cnSlice.infra : slice.infra;

            return (
              <li
                key={slice.name}
                className="row-span-4 grid min-w-0 grid-rows-subgrid gap-0 overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/20"
                data-pro-slice={slice.name}
              >
                <ProSliceVisual
                  files={slice.files}
                  locale={locale}
                  name={slice.name}
                />
                <div className="min-w-0 px-4 pt-4">
                  <h4 className="text-sm font-medium text-foreground">
                    {title}
                  </h4>
                  <code className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
                    @plate-pro/{slice.name}
                  </code>
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {description}
                  </p>
                </div>
                <div className="flex min-w-0 items-center px-4 pt-3">
                  <p
                    className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                    data-slot="pro-slice-infra"
                    title={infra}
                  >
                    <ServerIcon
                      aria-hidden
                      className="size-3 shrink-0 text-muted-foreground/75"
                    />
                    <span className="min-w-0 truncate">{infra}</span>
                  </p>
                </div>
                <div className="flex items-center gap-4 px-4 pt-3 pb-4 text-xs">
                  {'demoHref' in slice && slice.demoHref && (
                    <Link
                      className={QUIET_LINK}
                      href={hrefWithLocale(slice.demoHref, locale)}
                    >
                      {labels.liveDemo}
                      <ArrowUpRightIcon aria-hidden className="size-3" />
                    </Link>
                  )}
                  <Link
                    className={QUIET_LINK}
                    href={hrefWithLocale(slice.docHref, locale)}
                  >
                    {labels.docs}
                    <ArrowRightIcon aria-hidden className="size-3" />
                  </Link>
                </div>
              </li>
            );
          })}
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
                {locale === 'cn'
                  ? PRO_SKILL_DESC_CN[skill.name]
                  : skill.description}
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
  const [hardeningSkill] = BUSINESS_SKILLS;
  const artifactCopy: Readonly<Record<string, ArtifactCopy>> = t.artifacts;
  const artifacts = [
    ...BUSINESS_MODULES.map((item) => ({
      docHref: item.docHref,
      identifiers: [`@plate-business/${item.name}`],
      infra: artifactCopy[item.name]?.infra ?? item.infra,
      name: item.name,
      path: getModulePath(item.files),
      description: artifactCopy[item.name]?.description ?? item.description,
      title: artifactCopy[item.name]?.title ?? item.title,
    })),
    {
      ...t.artifacts.verify,
      docHref: '/docs/business/verify',
      identifiers: ['plate verify', hardeningSkill.name],
      infra: t.verifyInfra,
      name: 'verify',
      path: '.github/workflows/plate-verify.yml',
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
        price={formatTierPrice('business', locale)}
        subtitle={t.subtitle}
      />

      <div
        aria-labelledby="trust-boundaries-heading"
        className="mt-8"
        role="group"
      >
        <div className="max-w-2xl">
          <p className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <ShieldCheckIcon aria-hidden className="size-3.5 text-foreground" />
            {t.trustBadge}
          </p>
          <h3
            className="mt-1.5 text-lg font-semibold tracking-tight text-balance"
            id="trust-boundaries-heading"
          >
            {t.trustHeading}
          </h3>
        </div>

        <ol className="mt-4 grid gap-3 md:grid-cols-3">
          {t.risks.map((risk, index) => (
            <li
              key={risk.title}
              className="row-span-3 grid min-w-0 grid-rows-subgrid gap-0 rounded-xl border bg-card p-4"
            >
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <h4 className="text-sm font-semibold text-foreground">
                  {risk.title}
                </h4>
              </div>
              <p className="mt-2.5 flex items-start gap-2 text-sm leading-relaxed text-muted-foreground">
                <XIcon
                  aria-hidden
                  className="mt-1 size-3.5 shrink-0 text-rose-500/80"
                  strokeWidth={2.5}
                />
                {risk.problem}
              </p>
              <p className="mt-2.5 flex items-start gap-2 border-t border-dashed pt-2.5 text-sm leading-relaxed text-foreground/90">
                <CheckIcon
                  aria-hidden
                  className="mt-1 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                  strokeWidth={2.5}
                />
                {risk.fix}
              </p>
            </li>
          ))}
        </ol>

        <div className="mt-3 grid gap-3 lg:grid-cols-12">
          <VisualTile
            className="lg:col-span-7"
            description={t.visuals.redaction.description}
            title={t.visuals.redaction.title}
          >
            <WireRedactionPreview locale={locale} />
          </VisualTile>
          <VisualTile
            className="lg:col-span-5"
            description={t.visuals.gate.description}
            title={t.visuals.gate.title}
          >
            <AgentGateFlow locale={locale} />
          </VisualTile>
        </div>
      </div>

      <div className="mt-12">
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
                {artifact.identifiers.map((identifier, index) => (
                  <React.Fragment key={identifier}>
                    {index > 0 && (
                      <span
                        aria-hidden
                        className="text-xs text-muted-foreground/50"
                      >
                        ·
                      </span>
                    )}
                    <code className="font-mono text-xs break-words text-muted-foreground">
                      <BreakablePath text={identifier} />
                    </code>
                  </React.Fragment>
                ))}
              </div>
              <h4 className="mt-3 text-base font-semibold tracking-tight">
                {artifact.title}
              </h4>
              <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-muted-foreground">
                <InlineCode text={artifact.description} />
              </p>
              <dl className="mt-4 grid gap-1.5 text-xs">
                <div className="flex min-w-0 gap-3">
                  <dt className="w-16 shrink-0 text-muted-foreground">
                    {labels.path}
                  </dt>
                  <dd className="min-w-0 font-mono break-words text-foreground/90">
                    <BreakablePath text={artifact.path} />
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

      <div className="mt-12">
        <SubsectionHeader
          count={BUSINESS_CANARY_COUNT}
          description={t.checksDescription}
          link={{
            href: hrefWithLocale('/docs/business/security-proof', locale),
            label: t.checksLink,
          }}
          title={t.checksTitle}
        />
        <div className="mt-4 grid gap-3 lg:grid-cols-12">
          <VisualTile
            className="lg:col-span-7"
            description={t.visuals.verify.description}
            title={t.visuals.verify.title}
          >
            <VerifyCheckRun locale={locale} />
          </VisualTile>
          <ul className="grid gap-3 sm:grid-cols-2 lg:col-span-5">
            {BUSINESS_CANARY_GROUPS.map((group) => (
              <li
                key={group.id}
                className="flex min-w-0 flex-col rounded-xl border bg-card p-4"
                data-business-check-group={group.id}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h4 className="text-sm font-semibold text-foreground">
                    {t.groups[group.id].title}
                  </h4>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {group.canaries.length}
                  </span>
                </div>
                <ul className="mt-2.5 flex flex-col gap-1.5">
                  {t.groups[group.id].highlights.map((highlight) => (
                    <li
                      key={highlight}
                      className="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground"
                    >
                      <CheckIcon
                        aria-hidden
                        className="mt-0.5 size-3 shrink-0 text-muted-foreground"
                        strokeWidth={2.5}
                      />
                      {highlight}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>

        <Collapsible className="mt-3 overflow-hidden rounded-xl border bg-card">
          <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset">
            {t.catalogTrigger}
            <ChevronDownIcon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div
              className="grid gap-px border-t bg-border sm:grid-cols-2 xl:grid-cols-4"
              data-slot="business-canary-list"
            >
              {BUSINESS_CANARY_GROUPS.map((group) => (
                <div key={group.id} className="min-w-0 bg-card p-4">
                  <p className="flex items-baseline justify-between gap-2 text-xs font-medium text-muted-foreground">
                    {t.groups[group.id].title}
                    <span className="font-mono tabular-nums">
                      {group.canaries.length}
                    </span>
                  </p>
                  <ol className="mt-3 flex flex-col gap-2.5">
                    {group.canaries.map((canary) => (
                      <li key={canary.id} className="min-w-0">
                        <p className="text-[13px] leading-snug text-foreground">
                          {locale === 'cn'
                            ? BUSINESS_CANARY_TITLES_CN[canary.id]
                            : canary.title}
                        </p>
                        <code className="mt-0.5 block font-mono text-[11px] break-words text-muted-foreground">
                          {canary.id}
                        </code>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </section>
  );
}
