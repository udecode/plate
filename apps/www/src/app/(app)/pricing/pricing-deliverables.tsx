'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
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
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import {
  BUSINESS_CANARY_TITLES_CN,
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
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale, toLinkHref } from '@/lib/withLocale';

import {
  AgentGateFlow,
  ProSliceVisual,
  VerifyCheckRun,
  WireRedactionPreview,
} from './pricing-visuals';

type DeliverablesLocale = 'cn' | 'en';
type SliceTab = ProSliceCategory | 'all';
type ArtifactCopy = { description: string; infra?: string; title: string };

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
      artifacts: {
        'compliance-pdf': {
          description:
            '零网络 PDF 导出：不可逆脱敏、防 SSRF 的媒体内联、取证水印、元数据清理与 SHA-256 签名证明。',
          infra: '自托管 Cloudflare Worker / Playwright / Typst（零外网出站）',
          title: '合规 PDF 导出服务',
        },
        'security-kernel': {
          description:
            '统一的服务端策略层：线上级脱敏、标签页与同步区块 ACL、仅建议式智能体沙箱、修改额度、锁定修订版的审批，以及 SHA-256 审计链。',
          infra: '自托管 Cloudflare Workers / Node.js / VPC 同步服务器',
          title: '安全内核',
        },
        'security-proof': {
          description:
            '自动化安全防泄漏测试套件与面向 CI 的 PlateSecurityProfile 校验器。',
          infra: '本地运行器或 GitHub Actions / CI',
          title: '安全验证包',
        },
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
      subtitle:
        '包含 Pro 全部内容，另加自托管服务端安全模块与运行在你 CI 中的 plate verify。',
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
      blueprintsDescription: '可直接克隆并完全拥有的完整应用。',
      blueprintsTitle: '旗舰模板',
      docsLink: '浏览 Pro 文档',
      heading: 'Plate Pro 包含什么',
      mobile: {
        description:
          'Space 的 Expo + react-native-webview 移动端应用，支持 Bearer 会话、SQLite 离线发件箱与 DO 同步。',
        docs: '模块文档',
        status: 'Expo 伴侣应用',
      },
      templateDocsAction: '模板文档',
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
        '每个模块都会把 TypeScript 源码与私有 README 复制到你的仓库，可直接修改。',
      slicesTitle: '自有源码生产模块',
      subtitle: `${PRO_TEMPLATES.length} 个旗舰 Web 模板、${PRO_SLICE_COUNT} 个附带私有 README 的自有源码模块，以及 ${PRO_SKILLS.length} 个编程智能体技能。`,
    },
  },
  en: {
    business: {
      artifacts: {
        'compliance-pdf': {
          description:
            'Zero-network PDF export with irreversible redaction, SSRF-safe media inlining, forensic watermarks, metadata scrub, and a signed SHA-256 attestation.',
          title: 'Compliance PDF Worker',
        },
        'security-kernel': {
          description:
            'One server policy layer for wire-level redaction, tab and synced-block ACLs, propose-only agent sandboxes, edit budgets, revision-pinned approvals, and a SHA-256 audit chain.',
          title: 'Security Kernel',
        },
        'security-proof': {
          description:
            'The automated breach suite and PlateSecurityProfile verifier for CI.',
          title: 'Security Proof Pack',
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
      subtitle:
        'Everything in Pro, plus self-hosted server security modules and plate verify in your CI.',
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
        'Three full-stack web apps you clone and own, plus the Space Mobile Expo companion.',
      blueprintsTitle: 'Flagship templates',
      docsLink: 'Explore Pro docs',
      heading: 'What ships with Plate Pro',
      mobile: {
        description: `Expo + react-native-webview companion for Plate Space (one of the ${PRO_SLICE_COUNT} @plate-pro/* modules) with Bearer sessions, an offline SQLite outbox, and Durable Object sync.`,
        docs: 'Module docs',
        status: 'Expo companion',
      },
      skillsDescription:
        'Agent playbooks for deploys and upgrades, synced with your org key.',
      skillsLink: 'Set up in Pro Installation',
      skillsTitle: 'Coding-agent skills',
      sliceGroups: {
        collaboration: 'Collaboration',
        governance: 'Governance',
        publishing: 'Publishing',
        workspace: 'Workspace',
      },
      slicesDescription:
        'Each module copies TypeScript source and a private README into your repo, ready to edit.',
      slicesTitle: 'Production modules you own',
      subtitle: `${PRO_TEMPLATES.length} flagship web templates, ${PRO_SLICE_COUNT} copy-owned modules with private READMEs, and ${PRO_SKILLS.length} coding-agent skills.`,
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

function FlagshipCard({
  actions,
  codes,
  description,
  icon: Icon,
  slot,
  status,
  title,
}: {
  actions: ReadonlyArray<{ href: string; label: string; external?: boolean }>;
  codes: readonly string[];
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  slot: string;
  status: string;
  title: string;
}) {
  return (
    <article
      className="flex h-full min-w-0 flex-col rounded-xl border bg-card p-4"
      data-slot={slot}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50">
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">{title}</h4>
            <LabelPill label="Pro" />
            <span className="text-xs text-muted-foreground">{status}</span>
          </div>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            {description}
          </p>
          <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
            {codes.map((code) => (
              <code key={code} className="break-words text-foreground">
                <BreakablePath text={code} />
              </code>
            ))}
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3 text-sm">
        {actions.map((action) =>
          action.external ? (
            <a
              key={action.label}
              className={QUIET_LINK}
              href={action.href}
              rel="noreferrer"
              target="_blank"
            >
              {action.label}
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </a>
          ) : (
            <Link
              key={action.label}
              className={QUIET_LINK}
              href={toLinkHref(action.href)}
            >
              {action.label}
              <ArrowRightIcon aria-hidden className="size-3.5" />
            </Link>
          )
        )}
      </div>
    </article>
  );
}

export function ProDeliverables({ locale }: { locale: DeliverablesLocale }) {
  const t = COPY[locale].pro;
  const { labels } = COPY[locale];
  const [tab, setTab] = React.useState<SliceTab>('governance');
  const templatesHref = hrefWithLocale('/docs/pro/templates', locale);
  const mobileSlice = PRO_SLICES.find((slice) => slice.name === 'space-mobile');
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

        <div className="mt-4">
          {mobileSlice && (
            <FlagshipCard
              actions={[
                {
                  href: hrefWithLocale(mobileSlice.docHref, locale),
                  label: t.mobile.docs,
                },
              ]}
              codes={[`@plate-pro/${mobileSlice.name}`, 'plate-deploy-expo']}
              description={t.mobile.description}
              icon={SmartphoneIcon}
              slot="space-mobile-card"
              status={t.mobile.status}
              title="Space Mobile"
            />
          )}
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
