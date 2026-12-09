import { ArrowRightIcon, CheckIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  BUSINESS_CANARY_COUNT,
  PRICING_TIERS,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

type Locale = 'cn' | 'en';

const COPY = {
  cn: {
    agentsRead: '智能体可读取',
    compare: '对比 Tiptap、Lexical 等',
    description:
      '从 6 个免费 MIT 起步编辑器开始。需要 Space、Paper 与 Agent 时升级到 Pro，需要安全内核与 plate verify CI 时升级到 Business。',
    eyebrow: '定价',
    fullPricing: '完整定价与常见问题',
    heading: '从 MIT 起步，扩展无锁定。',
    zeros: '零 Plate 托管 · 零客户 PII · 零私有 .npmrc 锁定',
  },
  en: {
    agentsRead: 'Agents can read',
    compare: 'Compare vs. Tiptap, Lexical & more',
    description:
      'Start with six free MIT editor starters. Upgrade to Pro for Space, Paper, and Agent, or to Business for the Security Kernel and plate verify CI.',
    eyebrow: 'Pricing',
    fullPricing: 'Full pricing & FAQ',
    heading: 'Start MIT. Scale without lock-in.',
    zeros:
      'Zero Plate hosting · Zero customer PII · Zero private .npmrc lock-in',
  },
} as const;

const TIERS: ReadonlyArray<{
  audience: Record<Locale, string>;
  badge?: Record<Locale, string>;
  bullets: Record<Locale, readonly React.ReactNode[]>;
  cta: { href: string; label: Record<Locale, string> };
  id: 'business' | 'free' | 'pro';
  note: Record<Locale, string>;
}> = [
  {
    audience: { cn: '开发者与编码智能体', en: 'Developers & coding agents' },
    bullets: {
      cn: [
        <>
          6 个起步编辑器：<Product>Markdown</Product>、<Product>Prompt</Product>
          、<Product>评论</Product>、<Product>基础</Product>、
          <Product>分页</Product>与<Product>完整 AI</Product>
        </>,
        <>
          用 <Code>npx shadcn@latest add @plate/editor-*</Code> 安装，或在{' '}
          <Code>/create</Code> 中调整
        </>,
        <>
          所有 <Code>platejs</Code> 包、插件、编解码器与视图
        </>,
        <>
          复制即拥有的 shadcn UI，支持 <Code>ui-sdk</Code>、Base UI 与 Radix
        </>,
        '可自托管的实时协作、BYOK AI 与版本匹配的 /llms.txt',
      ],
      en: [
        <>
          Six starters: <Product>Markdown</Product>, <Product>Prompt</Product>,{' '}
          <Product>Comment</Product>, <Product>Basic</Product>,{' '}
          <Product>Paged</Product> & <Product>Full AI</Product>
        </>,
        <>
          Install with <Code>npx shadcn@latest add @plate/editor-*</Code> or
          tune in <Code>/create</Code>
        </>,
        <>
          Every <Code>platejs</Code> package, plugin, codec, and view
        </>,
        <>
          Copy-owned shadcn UI on <Code>ui-sdk</Code>, Base UI & Radix
        </>,
        'Self-hostable sync, BYOK AI, and version-matched /llms.txt',
      ],
    },
    cta: {
      href: '/create',
      label: { cn: '选择免费起步编辑器', en: 'Pick a free starter' },
    },
    id: 'free',
    note: { cn: '永久 MIT', en: 'MIT forever' },
  },
  {
    audience: { cn: '快速交付的产品团队', en: 'Product teams shipping fast' },
    bullets: {
      cn: [
        <>
          <Product>Space</Product>、<Product>Paper</Product> 与{' '}
          <Product>Plate Agent</Product> 旗舰应用
        </>,
        <>
          <Product>Space Mobile</Product>（Expo）应用
        </>,
        <>
          {PRO_SLICE_COUNT} 个 <Code>@plate-pro/*</Code> 模块：Live Blocks、MCP
          Apps、Guardrails 等
        </>,
        '一条命令自托管部署技能（Cloudflare DO/D1、Expo EAS、Vercel）',
      ],
      en: [
        <>
          <Product>Plate Space</Product>, <Product>Paper</Product> &{' '}
          <Product>Plate Agent</Product> flagship apps
        </>,
        <>
          <Product>Space Mobile</Product> (Expo) app
        </>,
        <>
          {PRO_SLICE_COUNT} <Code>@plate-pro/*</Code> modules: Live Blocks, MCP
          Apps, Guardrails & more
        </>,
        '1-command self-host deploy skills (Cloudflare DO/D1, Expo EAS, Vercel)',
      ],
    },
    badge: { cn: 'Beta 价', en: 'Beta rate' },
    cta: { href: '/pricing', label: { cn: '了解 Pro', en: 'Explore Pro' } },
    id: 'pro',
    note: {
      cn: 'Space、Paper 与 Agent 演示已上线 · 模块早期访问',
      en: 'Space, Paper & Agent demos live · Modules early access',
    },
  },
  {
    audience: { cn: 'B2B 与受监管 SaaS', en: 'B2B & regulated SaaS' },
    bullets: {
      cn: [
        '自托管安全内核（线级脱敏与字段 ACL）',
        '沙箱化的 AI、Live Blocks 与 MCP Apps 写入',
        '零网络合规 PDF 与 WORM 审计日志',
        <>
          <Code>plate verify</Code> CI，含 {BUSINESS_CANARY_COUNT}{' '}
          项必拦安全金丝雀
        </>,
      ],
      en: [
        'Self-hosted Security Kernel (wire-level redaction & field ACLs)',
        'Sandboxed AI, Live Blocks & MCP Apps writes',
        'Zero-network Compliance PDF & WORM audit logs',
        <>
          <Code>plate verify</Code> CI with {BUSINESS_CANARY_COUNT} must-fail
          security canaries
        </>,
      ],
    },
    badge: { cn: '零 PII', en: 'Zero PII' },
    cta: {
      href: '/pricing',
      label: { cn: '了解 Business', en: 'Explore Business' },
    },
    id: 'business',
    note: { cn: '早期访问 · 自托管', en: 'Early access · Self-hosted' },
  },
];

export function HomeTiers({ locale }: { locale: Locale }) {
  const copy = COPY[locale];

  return (
    <section
      className="container-wrapper border-t border-border/60 bg-muted/30 dark:bg-background"
      data-slot="home-tiers"
    >
      <div className="container max-w-screen-xl px-4 py-14 md:px-6 md:py-20">
        <div className="mb-8 flex max-w-2xl flex-col gap-2 md:mb-10">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {copy.eyebrow}
          </span>
          <h2 className="text-2xl font-semibold tracking-tight text-balance md:text-3xl">
            {copy.heading}
          </h2>
          <p className="text-sm text-pretty text-muted-foreground md:text-base">
            {copy.description}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {TIERS.map((tier) => {
            const pricing = PRICING_TIERS.find((item) => item.id === tier.id);

            if (!pricing) return null;

            const highlighted = tier.id === 'pro';

            return (
              <article
                key={tier.id}
                className={cn(
                  'flex min-w-0 flex-col rounded-xl border bg-card p-6 text-card-foreground',
                  highlighted &&
                    'border-foreground/25 ring-1 ring-foreground/10'
                )}
                data-slot="tier-card"
              >
                <div className="flex h-6 items-center justify-between gap-2">
                  <h3 className="font-semibold tracking-tight">
                    {pricing.name}
                  </h3>
                  {tier.badge && (
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground',
                        highlighted &&
                          'border-transparent bg-foreground text-background'
                      )}
                    >
                      {tier.badge[locale]}
                    </span>
                  )}
                </div>
                <div className="mt-3 text-3xl font-semibold tracking-tight">
                  {pricing.priceLabel}
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {tier.audience[locale]}
                </p>
                <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      tier.id === 'business' ? 'bg-amber-500' : 'bg-emerald-500'
                    )}
                  />
                  {tier.note[locale]}
                </p>

                <ul className="mt-5 flex flex-1 flex-col gap-2.5 border-t pt-5 text-sm">
                  {tier.bullets[locale].map((bullet, index) => (
                    <li
                      key={`${tier.id}-${index}`}
                      className="flex items-start gap-2"
                    >
                      <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 text-pretty">{bullet}</span>
                    </li>
                  ))}
                </ul>

                <Button
                  asChild
                  className="mt-6 w-full rounded-lg shadow-none pointer-coarse:h-10"
                  size="sm"
                  variant={highlighted ? 'default' : 'outline'}
                >
                  <Link href={hrefWithLocale(tier.cta.href, locale)}>
                    {tier.cta.label[locale]}
                    <ArrowRightIcon className="size-3.5" />
                  </Link>
                </Button>
              </article>
            );
          })}
        </div>

        <div className="mt-4 flex flex-col gap-3 rounded-xl border bg-card px-5 py-4 text-xs text-muted-foreground md:flex-row md:items-center md:justify-between">
          <p className="text-pretty">
            {copy.zeros} · {copy.agentsRead}{' '}
            <Link
              className="font-mono text-foreground underline-offset-4 hover:underline"
              href="/pricing.md"
              prefetch={false}
            >
              /pricing.md
            </Link>
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 font-medium">
            <Link
              className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
              href={hrefWithLocale('/docs/comparison', locale)}
            >
              {copy.compare}
              <ArrowRightIcon className="size-3" />
            </Link>
            <Link
              className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
              href={hrefWithLocale('/pricing', locale)}
            >
              {copy.fullPricing}
              <ArrowRightIcon className="size-3" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded bg-muted px-1 py-px font-mono text-[0.85em] break-words">
      {children}
    </code>
  );
}

function Product({ children }: { children: React.ReactNode }) {
  return <span className="font-semibold text-foreground">{children}</span>;
}
