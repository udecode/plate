'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { TemplateScreenshot } from '@/app/(app)/_components/template-screenshot';
import {
  BUSINESS_MODULES,
  PRO_SKILLS,
} from '@/app/(app)/account/account-catalog';
import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  getTierCheckoutHref,
  PLATE_VERIFY_DEMO_PR_URL,
  PRICING_TIERS,
  type PricingAttributionSource,
  type PricingTier,
  type PricingTierId,
  PRO_OUTCOME_BUCKETS,
  PRO_SKILL_COUNT,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { BusinessInvoicePoSection } from './business-invoice-po-section';
import {
  AgentGateFlow,
  VerifyCheckRun,
  WireRedactionPreview,
} from './pricing-visuals';

export type PricingLocale = 'cn' | 'en';

const TIERS = Object.fromEntries(
  PRICING_TIERS.map((tier) => [tier.id, tier])
) as Record<PricingTierId, PricingTier>;

const CN_CTA_LABELS: Record<PricingTierId, readonly [string, string]> = {
  business: ['获取 Business', '开通 Business'],
  enterprise: ['申请书面报价', '申请书面报价'],
  free: ['免费开始', '免费开始'],
  pro: ['获取 Pro', '开通 Pro'],
};

const yearUnit = (locale: PricingLocale) => (locale === 'cn' ? '/年' : '/yr');

export function formatAnnualPrice(
  tierId: 'business' | 'pro',
  locale: PricingLocale
) {
  return `$${(TIERS[tierId].annualPriceUsd ?? 0).toLocaleString('en-US')}${yearUnit(locale)}`;
}

export function TierCta({
  className,
  from,
  locale,
  size,
  suffix,
  tierId,
  variant = 'outline',
}: {
  locale: PricingLocale;
  tierId: PricingTierId;
  className?: string;
  from?: PricingAttributionSource;
  size?: React.ComponentProps<typeof Button>['size'];
  suffix?: string;
  variant?: React.ComponentProps<typeof Button>['variant'];
}) {
  const tier = TIERS[tierId];
  const label =
    locale === 'cn'
      ? CN_CTA_LABELS[tierId][tier.checkoutMode === 'stripe-handoff' ? 1 : 0]
      : tier.ctaLabel;
  const rawHref =
    tierId === 'pro' || tierId === 'business'
      ? getTierCheckoutHref(tierId, from)
      : tier.ctaHref;
  const href = hrefWithLocale(rawHref, locale);
  const content = (
    <>
      {label}
      {suffix && <span className="font-normal opacity-70">{suffix}</span>}
    </>
  );

  return (
    <Button
      asChild
      className={cn('shadow-none', className)}
      size={size}
      variant={variant}
    >
      {href.startsWith('/') ? (
        <Link href={href}>
          {content}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      ) : (
        <a href={href}>
          {content}
          <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </a>
      )}
    </Button>
  );
}

const COPY = {
  cn: {
    business: {
      eyebrow: `${formatAnnualPrice('business', 'cn')} · 零 PII`,
      gate: {
        description:
          'SecurityKernel 把智能体对锁定章节的写入转为可追踪建议，再为人工决定签名。',
        title: '智能体提议，人来批准',
      },
      liveProofLink: '在 GitHub 查看真实失败 PR #1',
      moduleLink: `在 Business 文档中查看全部 ${BUSINESS_MODULE_COUNT} 个安全包与 ${BUSINESS_CANARY_COUNT} 项可选检查`,
      moduleStrip: `${BUSINESS_MODULE_COUNT} 个独立安全包 + plate verify CI`,
      securityLink: '1 页安全与采购说明',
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
      subtitle: `Business 在你自己的同步服务器上安装 ${BUSINESS_MODULE_COUNT} 个安全模块与 plate verify CI。Plate 永远看不到任何文档。`,
      tiles: {
        redaction: {
          description: '受限区块完全移出同步帧，编号自动重排，不留存在痕迹。',
          title: '在线上脱敏，而不是用 CSS 隐藏',
        },
        verify: {
          description:
            '模拟一次信任边界失守，预览失败的 PR 检查与 SARIF 告警。',
          title: '每个 PR 都运行 plate verify',
        },
      },
      title: '生产环境承受不起的三类文档泄露',
    },
    delivery: {
      heading: '订阅后如何开通',
      steps: [
        {
          body: '订阅并在 /cn/account 生成组织 API 密钥、邀请团队 GitHub 开发者。仅使用 Google 账号的管理者也可直接结账并邀请开发者。',
          chip: 'PLATE_API_KEY=pk_plate_…',
          title: '订阅、生成密钥并邀请团队',
        },
        {
          body: '克隆 Space、Paper 或 Agent，或通过 shadcn CLI 将任意 @plate-pro/* 领域包安装到你的仓库。',
          chip: 'npx shadcn@latest add @plate-pro/doc-share',
          title: '克隆模板或添加源码包',
        },
        {
          body: '在自有基础设施运行部署技能，或用三路 plate-upgrade 技能跟进上游更新。零 Plate 托管、零客户 PII。',
          chip: 'plate-deploy-cloudflare · plate-upgrade',
          title: '在自有基础设施部署与升级',
        },
      ],
    },
    pro: {
      browseLink: `在 Pro 文档中浏览全部 ${PRO_SLICE_COUNT} 个模块与 ${PRO_SKILL_COUNT} 个技能`,
      demoGallery: {
        cta: '在线体验 UI',
        heading: '在线体验非模板源码包界面',
        items: [
          {
            demoHref: '/blocks/playbook-demo',
            description: '按法务条款手册审查文本并核对 Word 修订红线。',
            docHref: '/docs/pro/slices/legal-redlines',
            pack: '@plate-pro/legal-redlines',
            title: '法务红线与条款手册',
          },
          {
            demoHref: '/blocks/approvals-demo',
            description: '发布前要求指定审阅人批准并执行写作规则检查。',
            docHref: '/docs/pro/slices/governance',
            pack: '@plate-pro/governance',
            title: '正式审批与合规护栏',
          },
          {
            demoHref: '/blocks/records-demo',
            description: '在表格、看板、日历与精确小数公式台账视图间切换。',
            docHref: '/docs/pro/slices/database-block',
            pack: '@plate-pro/database-block',
            title: '结构化台账与公式视图',
          },
          {
            demoHref: '/blocks/deck-demo',
            description: '将文档转为多主题幻灯片并实时同步演讲者视图。',
            docHref: '/docs/pro/slices/deck',
            pack: '@plate-pro/deck',
            title: '幻灯片演示与同步放映',
          },
          {
            demoHref: '/blocks/board-demo',
            description: '在共享可视化白板上构思并通过智能体编辑图形。',
            docHref: '/docs/pro/slices/board-workspace',
            pack: '@plate-pro/board-workspace',
            title: '可视化白板与空间智能体',
          },
          {
            demoHref: '/blocks/doc-share-demo',
            description: '配置查看/批注权限、过期访客分享链接与版本对比。',
            docHref: '/docs/pro/slices/doc-share',
            pack: '@plate-pro/doc-share',
            title: '分享链接与版本对比',
          },
        ],
        subtitle: '在此在线体验界面；Pro 解锁完整自托管后端源码包与部署技能。',
      },
      docs: '文档',
      earlyPreview: '早期预览',
      eyebrow: formatAnnualPrice('pro', 'cn'),
      packs: (count: number) => `${count} 个模块包`,
      showPacks: '展开模块名',
      prerequisites: {
        heading: '技术栈前提与买方所有权',
        items: [
          {
            body: 'Cloudflare Workers、D1 与 Durable Objects（或 Vercel 前端 + 同步 Worker）。需 Node 22+。',
            title: 'Space 与 Paper',
          },
          {
            body: 'Next.js 16 与 AI SDK，搭配 Cloudflare D1 或 Postgres 持久化。需 Node 22+。',
            title: 'Plate Agent',
          },
          {
            body: 'Space 仓库内含 Expo SDK 58（移动端）与 Electron 45.7（桌面端）；已有 Expo 应用可单装 @plate-pro/mobile-sync。',
            preview: true,
            title: 'Space 跨端伴随应用',
          },
          {
            body: '自带 LLM 密钥、云账号、EAS 凭据与应用签名。零 Plate 托管，零客户 PII。',
            title: '买方自管 · 零 PII',
          },
        ],
      },
      skills: `${PRO_SKILL_COUNT} 个技能`,
      subtitle: `三款可直接克隆的生产级 Web 应用，另含 ${PRO_SLICE_COUNT} 个源码包与 ${PRO_SKILL_COUNT} 个部署技能，按需添加。`,
      templates: [
        {
          bullets: [
            '嵌套页面与数据库',
            'Durable Object 实时同步',
            'AI 对话、评论与修订建议',
          ],
          id: 'space',
          name: 'Plate Space',
          preview: '桌面端与移动端',
          tagline: '运行在 Cloudflare Workers 上的 AI 协作工作区。',
        },
        {
          bullets: [
            '原生 DOM 分页',
            '标尺与页边距',
            '多作者修订与评论',
            'DOCX 往返与 PDF 导出',
          ],
          id: 'paper',
          name: 'Paper',
          tagline: '在浏览器中起草、审阅与导出文档。',
        },
        {
          bullets: [
            'PromptEditor 富文本输入',
            '实时文档、白板、手写与表格',
            'Live Blocks 实时区块',
            '沙箱化 MCP Apps',
          ],
          id: 'agent',
          name: 'Plate Agent',
          tagline: '与智能体对话，并直接编辑它生成的内容。',
        },
      ],
      title: 'Pro 包含什么',
      tryLive: '在线体验',
    },
  },
  en: {
    business: {
      eyebrow: `${formatAnnualPrice('business', 'en')} · Zero PII`,
      gate: {
        description:
          'Security Kernel turns an agent write to a locked section into a tracked proposal, then signs the human decision.',
        title: 'Agents propose. People approve.',
      },
      liveProofLink: 'Live Red PR #1 proof on GitHub',
      moduleLink: `All ${BUSINESS_MODULE_COUNT} packs & ${BUSINESS_CANARY_COUNT} available checks in Business docs`,
      moduleStrip: `${BUSINESS_MODULE_COUNT} standalone security packs + plate verify CI`,
      securityLink: '1-page Security & Procurement sheet',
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
      subtitle: `Business installs ${BUSINESS_MODULE_COUNT} security modules + plate verify CI on your own sync server. Plate never sees a document.`,
      tiles: {
        redaction: {
          description:
            'Restricted blocks leave the sync frame entirely, and numbering reflows so nothing hints they existed.',
          title: 'Redaction on the wire, not in CSS',
        },
        verify: {
          description:
            'Simulate a broken trust boundary to preview the failing PR check and SARIF alert.',
          title: 'plate verify on every pull request',
        },
      },
      title: "Three document leaks you can't afford in production",
    },
    delivery: {
      heading: 'After you subscribe',
      steps: [
        {
          body: 'Subscribe, mint an org API key, and invite GitHub devs in /account. A Google-only manager can pay and invite GitHub teammates without a GitHub account.',
          chip: 'PLATE_API_KEY=pk_plate_…',
          title: 'Subscribe, mint key & invite devs',
        },
        {
          body: 'Clone Space, Paper, or Plate Agent, or install any @plate-pro/* pack straight into your repo with the shadcn CLI.',
          chip: 'npx shadcn@latest add @plate-pro/doc-share',
          title: 'Clone templates or add packs',
        },
        {
          body: 'Run a self-host deploy skill or keep customized apps current with the 3-way plate-upgrade skill. Zero Plate hosting or customer PII.',
          chip: 'plate-deploy-cloudflare · plate-upgrade',
          title: 'Deploy & upgrade on your infra',
        },
      ],
    },
    pro: {
      browseLink: `Browse all ${PRO_SLICE_COUNT} modules & ${PRO_SKILL_COUNT} skills in Pro docs`,
      demoGallery: {
        cta: 'Try UI demo',
        heading: 'Try non-template pack UIs live',
        items: [
          {
            demoHref: '/blocks/playbook-demo',
            description:
              'Compare contract clauses against a playbook and review Word redlines.',
            docHref: '/docs/pro/slices/legal-redlines',
            pack: '@plate-pro/legal-redlines',
            title: 'Legal redlines & playbooks',
          },
          {
            demoHref: '/blocks/approvals-demo',
            description:
              'Require reviewer sign-off and writing rule checks before publishing.',
            docHref: '/docs/pro/slices/governance',
            pack: '@plate-pro/governance',
            title: 'Formal approvals & guardrails',
          },
          {
            demoHref: '/blocks/records-demo',
            description:
              'Switch across tables, boards, calendars, and calculated formula ledgers.',
            docHref: '/docs/pro/slices/database-block',
            pack: '@plate-pro/database-block',
            title: 'Records & calculated ledgers',
          },
          {
            demoHref: '/blocks/deck-demo',
            description:
              'Turn documents into themed slide decks with live presenter sync.',
            docHref: '/docs/pro/slices/deck',
            pack: '@plate-pro/deck',
            title: 'Slide decks & presenter sync',
          },
          {
            demoHref: '/blocks/board-demo',
            description:
              'Sketch on a shared canvas and edit shapes through a spatial agent.',
            docHref: '/docs/pro/slices/board-workspace',
            pack: '@plate-pro/board-workspace',
            title: 'Visual board & spatial agent',
          },
          {
            demoHref: '/blocks/doc-share-demo',
            description:
              'Configure viewer and commenter roles, expiring guest links, and diffs.',
            docHref: '/docs/pro/slices/doc-share',
            pack: '@plate-pro/doc-share',
            title: 'Share links & version compare',
          },
        ],
        subtitle:
          'Try the UI live here; Pro unlocks the full self-hosted backend pack and deploy skill.',
      },
      docs: 'Docs',
      earlyPreview: 'Early preview',
      eyebrow: formatAnnualPrice('pro', 'en'),
      packs: (count: number) => `${count} packs`,
      showPacks: 'Show pack names',
      prerequisites: {
        heading: 'Stack prerequisites & ownership',
        items: [
          {
            body: 'Cloudflare Workers, D1, and Durable Objects (or Vercel frontend + sync Worker). Node 22+.',
            title: 'Space & Paper',
          },
          {
            body: 'Next.js 16 + AI SDK, with Cloudflare D1 or Postgres persistence. Node 22+.',
            title: 'Plate Agent',
          },
          {
            body: 'Expo SDK 58 (mobile) and Electron 45.7 (desktop) in Space, or standalone @plate-pro/mobile-sync.',
            preview: true,
            title: 'Space companions',
          },
          {
            body: 'Buyer-owned LLM keys, cloud accounts, EAS credentials, and app signing. Zero Plate hosting or PII.',
            title: 'Buyer-owned · Zero PII',
          },
        ],
      },
      skills: `${PRO_SKILL_COUNT} skills`,
      subtitle: `Three production web apps to clone, plus ${PRO_SLICE_COUNT} source packs and ${PRO_SKILL_COUNT} deploy and upgrade skills you add as needed.`,
      templates: [
        {
          bullets: [
            'Nested pages & databases',
            'Durable Object real-time sync',
            'AI chat, comments & suggestions',
          ],
          id: 'space',
          name: 'Plate Space',
          preview: 'Desktop & mobile',
          tagline: 'AI workspace on Cloudflare Workers.',
        },
        {
          bullets: [
            'Native DOM pagination',
            'Ruler & page margins',
            'Suggestions & comments',
            'DOCX round-trip & PDF export',
          ],
          id: 'paper',
          name: 'Paper',
          tagline: 'Draft, review, and export documents.',
        },
        {
          bullets: [
            'Rich PromptEditor input',
            'Live docs, boards, ink & tables',
            'Live Blocks',
            'Sandboxed MCP Apps',
          ],
          id: 'agent',
          name: 'Plate Agent',
          tagline: 'Chat with an agent and edit its work.',
        },
      ],
      title: 'What ships with Pro',
      tryLive: 'Try live',
    },
  },
} as const;

const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

function SectionHeader({
  cta,
  eyebrow,
  id,
  label,
  subtitle,
  title,
}: {
  cta: React.ReactNode;
  eyebrow: string;
  id: string;
  label: 'Business' | 'Pro';
  subtitle: string;
  title: string;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-8">
      <div className="max-w-3xl">
        <p className="flex items-center gap-2 font-mono text-xs text-muted-foreground tabular-nums">
          <LabelPill label={label} />
          {eyebrow}
        </p>
        <h2
          className="mt-2 text-2xl font-semibold tracking-tight text-balance"
          id={id}
        >
          {title}
        </h2>
        <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
          {subtitle}
        </p>
      </div>
      {cta}
    </div>
  );
}

export function DeliverySteps({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale].delivery;

  return (
    <section aria-labelledby="delivery-steps-heading" className="mt-14">
      <h2
        className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
        id="delivery-steps-heading"
      >
        {t.heading}
      </h2>
      <ol className="mt-2.5 grid overflow-hidden rounded-xl border bg-card md:grid-cols-3">
        {t.steps.map((step, index) => (
          <li
            key={step.title}
            className="flex min-w-0 gap-3 border-b p-4 last:border-b-0 md:border-r md:border-b-0 md:last:border-r-0"
          >
            <span className="font-mono text-xs font-medium text-muted-foreground tabular-nums">
              {String(index + 1).padStart(2, '0')}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium">{step.title}</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {step.body}
              </p>
              <code className="mt-2.5 hidden w-fit max-w-full truncate rounded-md border bg-muted/50 px-1.5 py-0.5 font-mono text-xs text-foreground md:flex">
                {step.chip}
              </code>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function ProDeliverables({
  from,
  locale,
}: {
  locale: PricingLocale;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale].pro;
  const docsHref = hrefWithLocale('/docs/pro/templates', locale);

  return (
    <section
      aria-labelledby="pro-deliverables-heading"
      className="mt-16 scroll-mt-20 md:mt-20"
      id="pro-deliverables"
    >
      <SectionHeader
        cta={
          <TierCta from={from} locale={locale} tierId="pro" variant="default" />
        }
        eyebrow={t.eyebrow}
        id="pro-deliverables-heading"
        label="Pro"
        subtitle={t.subtitle}
        title={t.title}
      />

      <ul className="mt-6 grid gap-4 md:grid-cols-3">
        {t.templates.map((template) => (
          <li
            key={template.id}
            className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card"
            data-pro-template={template.id}
          >
            <div className="relative aspect-[2/1] overflow-hidden border-b bg-muted md:aspect-[1200/760]">
              <TemplateScreenshot
                alt={template.name}
                app={template.id}
                className="size-full object-cover object-top"
                sizes="(min-width: 768px) 360px, 100vw"
              />
              {template.id === 'space' && (
                <div className="absolute right-3 -bottom-6 w-[22%] overflow-hidden rounded-t-[14px] border-4 border-b-0 border-zinc-950 bg-background shadow-lg">
                  <TemplateScreenshot app="iphone" sizes="90px" />
                </div>
              )}
            </div>
            <div className="flex flex-1 flex-col p-4">
              <h3 className="text-sm font-semibold">{template.name}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {template.tagline}
              </p>
              <ul className="mt-3 hidden flex-col gap-1.5 text-[13px] md:flex">
                {[
                  ...template.bullets,
                  ...('preview' in template ? [template.preview] : []),
                ].map((bullet) => (
                  <li key={bullet} className="flex items-center gap-2">
                    <CheckIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    {bullet}
                    {'preview' in template && bullet === template.preview && (
                      <LabelPill label={t.earlyPreview} />
                    )}
                  </li>
                ))}
              </ul>
              <div className="mt-auto flex items-center gap-4 pt-4">
                <a
                  className={QUIET_LINK}
                  href={`https://${template.id}.platejs.org`}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t.tryLive}
                  <ArrowUpRightIcon aria-hidden className="size-3.5" />
                </a>
                <Link
                  className={cn(
                    QUIET_LINK,
                    'text-muted-foreground hover:text-foreground'
                  )}
                  href={docsHref}
                >
                  {t.docs}
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </Link>
              </div>
            </div>
          </li>
        ))}
      </ul>

      <div className="mt-4 overflow-hidden rounded-xl border bg-card">
        <ul className="grid md:grid-cols-3">
          {PRO_OUTCOME_BUCKETS.map((bucket) => (
            <li
              key={bucket.id}
              className="min-w-0 border-b p-4 md:border-r md:last:border-r-0"
              data-pro-outcome={bucket.id}
            >
              <p className="font-mono text-xs text-muted-foreground tabular-nums">
                {t.packs(bucket.slices.length)}
              </p>
              <h3 className="mt-1 text-sm font-semibold">
                {bucket.title[locale]}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {bucket.description[locale]}
              </p>
              <ul className="mt-2 hidden flex-wrap gap-x-3 gap-y-1 font-mono text-xs leading-relaxed text-muted-foreground md:flex">
                {bucket.slices.map((slice) => (
                  <li key={slice} className="whitespace-nowrap">
                    {slice}
                  </li>
                ))}
              </ul>
              <details className="mt-2 md:hidden">
                <summary className="cursor-pointer py-1 font-mono text-xs font-medium text-foreground select-none">
                  {t.showPacks}
                </summary>
                <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs leading-relaxed text-muted-foreground">
                  {bucket.slices.map((slice) => (
                    <li key={slice} className="whitespace-nowrap">
                      {slice}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-2 px-4 py-3 text-xs md:flex-row md:items-center md:justify-between">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 text-muted-foreground">
            <span className="shrink-0 font-medium text-foreground">
              {t.skills}
            </span>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
              {PRO_SKILLS.map((skill) => (
                <li key={skill.name} className="whitespace-nowrap">
                  {skill.name}
                </li>
              ))}
            </ul>
          </div>
          <Link
            className={cn(QUIET_LINK, 'shrink-0 text-xs')}
            href={hrefWithLocale('/docs/pro', locale)}
          >
            {t.browseLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        </div>
      </div>

      <div
        className="mt-4 overflow-hidden rounded-xl border bg-card"
        data-pro-prerequisites
      >
        <div className="border-b bg-muted/40 px-4 py-2">
          <h3 className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase">
            {t.prerequisites.heading}
          </h3>
        </div>
        <ul className="grid gap-px bg-border sm:grid-cols-2 lg:grid-cols-4">
          {t.prerequisites.items.map((item) => (
            <li key={item.title} className="min-w-0 bg-card p-4">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                {item.title}
                {'preview' in item && item.preview && (
                  <LabelPill label={t.earlyPreview} />
                )}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {item.body}
              </p>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-6" data-pro-demo-gallery>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
          <h3 className="text-base font-semibold tracking-tight">
            {t.demoGallery.heading}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t.demoGallery.subtitle}
          </p>
        </div>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {t.demoGallery.items.map((item) => (
            <li
              key={item.pack}
              className="flex min-w-0 flex-col rounded-xl border bg-card p-4"
            >
              <p className="font-mono text-xs text-muted-foreground">
                {item.pack}
              </p>
              <h4 className="mt-1 text-sm font-semibold">{item.title}</h4>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {item.description}
              </p>
              <div className="mt-auto flex items-center gap-4 pt-3">
                <Link
                  className={cn(QUIET_LINK, 'text-xs')}
                  href={hrefWithLocale(item.demoHref, locale)}
                >
                  {t.demoGallery.cta}
                  <ArrowRightIcon aria-hidden className="size-3" />
                </Link>
                <Link
                  className={cn(
                    QUIET_LINK,
                    'text-xs text-muted-foreground hover:text-foreground'
                  )}
                  href={hrefWithLocale(item.docHref, locale)}
                >
                  {t.docs}
                  <ArrowRightIcon aria-hidden className="size-3" />
                </Link>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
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
    <figure className={cn('flex min-w-0 flex-col gap-3', className)}>
      <figcaption>
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
          {description}
        </p>
      </figcaption>
      <div className="flex-1">{children}</div>
    </figure>
  );
}

export function BusinessDeliverables({
  from,
  locale,
}: {
  locale: PricingLocale;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale].business;

  return (
    <section
      aria-labelledby="business-deliverables-heading"
      className="mt-16 scroll-mt-20 md:mt-20"
      id="business-deliverables"
    >
      <SectionHeader
        cta={<TierCta from={from} locale={locale} tierId="business" />}
        eyebrow={t.eyebrow}
        id="business-deliverables-heading"
        label="Business"
        subtitle={t.subtitle}
        title={t.title}
      />

      <ol className="mt-6 grid gap-4 md:grid-cols-3">
        {t.risks.map((risk, index) => (
          <li
            key={risk.title}
            className="row-span-3 grid min-w-0 grid-rows-subgrid gap-0 rounded-xl border bg-card p-4"
          >
            <h3 className="flex items-baseline gap-2 text-sm font-semibold">
              <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
                {String(index + 1).padStart(2, '0')}
              </span>
              {risk.title}
            </h3>
            <p className="mt-2.5 flex gap-2 text-[13px] leading-relaxed text-muted-foreground">
              <XIcon
                aria-hidden
                className="mt-1 size-3.5 shrink-0 text-rose-600 dark:text-rose-400"
                strokeWidth={2.5}
              />
              {risk.problem}
            </p>
            <p className="mt-2.5 flex gap-2 border-t border-dashed pt-2.5 text-[13px] leading-relaxed">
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

      <div className="mt-8 grid gap-6 lg:grid-cols-2 lg:gap-x-4 lg:gap-y-3">
        <VisualTile
          className="lg:row-span-2 lg:grid lg:grid-rows-subgrid"
          {...t.tiles.redaction}
        >
          <WireRedactionPreview locale={locale} />
        </VisualTile>
        <VisualTile
          className="lg:row-span-2 lg:grid lg:grid-rows-subgrid"
          {...t.tiles.verify}
        >
          <VerifyCheckRun locale={locale} />
        </VisualTile>
      </div>

      <div className="mt-8">
        <VisualTile {...t.gate}>
          <AgentGateFlow locale={locale} />
        </VisualTile>
      </div>

      <div className="mt-4 flex flex-col gap-2 rounded-xl border bg-muted/30 px-4 py-3 text-xs lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 text-muted-foreground">
          <span className="shrink-0 font-medium text-foreground">
            {t.moduleStrip}
          </span>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
            {BUSINESS_MODULES.map((module) => (
              <li key={module.name} className="whitespace-nowrap">
                {module.name}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex shrink-0 flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-2">
          <a
            className={cn(QUIET_LINK, 'min-h-9 shrink-0 text-xs sm:min-h-0')}
            href={PLATE_VERIFY_DEMO_PR_URL}
            rel="noreferrer"
            target="_blank"
          >
            {t.liveProofLink}
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </a>
          <Link
            className={cn(QUIET_LINK, 'min-h-9 shrink-0 text-xs sm:min-h-0')}
            href="/security"
          >
            {t.securityLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
          <Link
            className={cn(QUIET_LINK, 'min-h-9 shrink-0 text-xs sm:min-h-0')}
            href={hrefWithLocale('/docs/business', locale)}
          >
            {t.moduleLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        </div>
      </div>

      <BusinessInvoicePoSection locale={locale} />
    </section>
  );
}
