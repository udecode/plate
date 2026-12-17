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
      moduleLink: `在 Business 文档中查看全部 ${BUSINESS_MODULE_COUNT} 个模块与 ${BUSINESS_CANARY_COUNT} 项测试`,
      moduleStrip: `${BUSINESS_MODULE_COUNT} 个安全模块 + plate verify CI`,
      securityLink: '安全架构与子处理方',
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
      heading: '交付方式',
      steps: [
        {
          body: '在 /cn/account 创建 Bearer 密钥并邀请团队 GitHub 成员。',
          chip: 'PLATE_API_KEY=pk_plate_…',
          title: '创建组织密钥',
        },
        {
          body: '将 TypeScript 源码与私有 README 直接复制到你的仓库。',
          chip: 'npx shadcn add @plate-pro/doc-share',
          title: '安装源码与私有文档',
        },
        {
          body: '部署到 Cloudflare、Vercel、Expo 或你的 VPC。Plate 零托管、零客户 PII。',
          chip: 'plate-deploy-cloudflare',
          title: '部署到自有基础设施',
        },
      ],
    },
    pro: {
      browseLink: `在 Pro 文档中浏览全部 ${PRO_SLICE_COUNT} 个模块与 ${PRO_SKILL_COUNT} 个技能`,
      docs: '文档',
      earlyPreview: '早期预览',
      eyebrow: formatAnnualPrice('pro', 'cn'),
      packs: (count: number) => `${count} 个模块包`,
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
      moduleLink: `All ${BUSINESS_MODULE_COUNT} modules & ${BUSINESS_CANARY_COUNT} checks in Business docs`,
      moduleStrip: `${BUSINESS_MODULE_COUNT} security modules + plate verify CI`,
      securityLink: 'Security & subprocessors',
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
      heading: 'How delivery works',
      steps: [
        {
          body: 'Mint a Bearer key and invite GitHub teammates in /account.',
          chip: 'PLATE_API_KEY=pk_plate_…',
          title: 'Create an org key',
        },
        {
          body: 'Copy TypeScript modules and private READMEs into your repo.',
          chip: 'npx shadcn@latest add @plate-pro/doc-share',
          title: 'Install source & private docs',
        },
        {
          body: 'Deploy on Cloudflare, Vercel, Expo, or your VPC. Zero Plate hosting or customer PII.',
          chip: 'plate-deploy-cloudflare',
          title: 'Run on your own infra',
        },
      ],
    },
    pro: {
      browseLink: `Browse all ${PRO_SLICE_COUNT} modules & ${PRO_SKILL_COUNT} skills in Pro docs`,
      docs: 'Docs',
      earlyPreview: 'Early preview',
      eyebrow: formatAnnualPrice('pro', 'en'),
      packs: (count: number) => `${count} packs`,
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
    </section>
  );
}
