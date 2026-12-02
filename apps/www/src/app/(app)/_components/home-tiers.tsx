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

type Locale = 'cn' | 'en';

const COPY = {
  cn: {
    agentsRead: '智能体可读取',
    compare: '对比 Tiptap、Lexical 等',
    description:
      '所有核心包、插件、编解码器与复制的 UI 套件永久 MIT 开源。仅在需要实时蓝图、部署技能与服务端验证时升级。',
    eyebrow: '定价',
    fullPricing: '完整定价与常见问题',
    heading: '从 MIT 起步，扩展无锁定。',
    zeros: '零 Plate 托管 · 零客户 PII · 零私有 .npmrc 锁定',
  },
  en: {
    agentsRead: 'Agents can read',
    compare: 'Compare vs. Tiptap, Lexical & more',
    description:
      'Every core package, plugin, codec, and copied UI kit stays MIT forever. Upgrade only for living blueprints, deploy skills, and server proof.',
    eyebrow: 'Pricing',
    fullPricing: 'Full pricing & FAQ',
    heading: 'Start MIT. Scale without lock-in.',
    zeros:
      'Zero Plate hosting · Zero customer PII · Zero private .npmrc lock-in',
  },
} as const;

const TIERS: ReadonlyArray<{
  audience: Record<Locale, string>;
  bullets: Record<Locale, readonly React.ReactNode[]>;
  cta: { href: string; label: Record<Locale, string> };
  id: 'business' | 'free' | 'pro';
  note: Record<Locale, string>;
  tag?: Record<Locale, string>;
}> = [
  {
    audience: { cn: '开发者与编码智能体', en: 'Developers & coding agents' },
    bullets: {
      cn: [
        <>
          所有 <Code>platejs</Code> 包、插件、编解码器与视图
        </>,
        <>
          复制即用的 shadcn Plate UI 套件（
          <Code>npx shadcn@latest add @plate/...</Code>）
        </>,
        '可自托管的实时协作、BYOK AI 与 WebMCP 钩子',
        <>
          公开的编码智能体技能与版本匹配的 <Code>/llms.txt</Code>
        </>,
      ],
      en: [
        <>
          Every <Code>platejs</Code> package, plugin, codec, and view
        </>,
        <>
          Copied shadcn Plate UI kits (
          <Code>npx shadcn@latest add @plate/...</Code>)
        </>,
        'Self-hostable real-time sync, BYOK AI, and WebMCP hooks',
        <>
          Public coding-agent skill & version-matched <Code>/llms.txt</Code>
        </>,
      ],
    },
    cta: { href: '/docs', label: { cn: '开始使用', en: 'Get Started' } },
    id: 'free',
    note: { cn: '永久 MIT', en: 'MIT forever' },
  },
  {
    audience: { cn: '快速交付的产品团队', en: 'Product teams shipping fast' },
    bullets: {
      cn: [
        <>
          <Code>Potion</Code> 实时蓝图与 <Code>Paper</Code>（抢先体验）
        </>,
        <>
          {PRO_SLICE_COUNT} 个可组合、复制即拥有的 <Code>@plate-pro/*</Code>{' '}
          切片
        </>,
        '一条命令自托管部署技能（Cloudflare DO/D1、Expo EAS、Vercel）',
        '持续升级技能；取消订阅后保留已安装代码',
      ],
      en: [
        <>
          <Code>Potion</Code> live blueprint & <Code>Paper</Code> (early access)
        </>,
        <>
          {PRO_SLICE_COUNT} composable copy-owned <Code>@plate-pro/*</Code>{' '}
          slices
        </>,
        '1-command self-host deploy skills (Cloudflare DO/D1, Expo EAS, Vercel)',
        'Continuous upgrade skills; keep installed code if you cancel',
      ],
    },
    cta: { href: '/pricing', label: { cn: '了解 Pro', en: 'Explore Pro' } },
    id: 'pro',
    note: {
      cn: '按组织统一计费 · 开发者不限',
      en: 'Flat per org · unlimited devs',
    },
    tag: { cn: '最受欢迎', en: 'Most popular' },
  },
  {
    audience: { cn: 'B2B 与受监管 SaaS', en: 'B2B & regulated SaaS' },
    bullets: {
      cn: [
        '自托管安全内核（线级脱敏与字段 ACL）',
        '确定性 AI 智能体沙箱与版本锁定审批',
        '零网络合规 PDF Worker 与不可变审计日志',
        <>
          <Code>plate verify</Code> CI，含 {BUSINESS_CANARY_COUNT}{' '}
          个确定性安全金丝雀
        </>,
      ],
      en: [
        'Self-hosted security kernel (wire-level redaction & field ACLs)',
        'Deterministic AI agent sandboxes & revision-pinned approvals',
        'Zero-network compliance PDF worker & immutable audit logs',
        <>
          <Code>plate verify</Code> CI with {BUSINESS_CANARY_COUNT}{' '}
          deterministic security canaries
        </>,
      ],
    },
    cta: {
      href: '/pricing',
      label: { cn: '了解 Business', en: 'Explore Business' },
    },
    id: 'business',
    note: { cn: '零客户 PII', en: 'Zero customer PII' },
    tag: { cn: '零 PII', en: 'Zero PII' },
  },
];

export function HomeTiers({ locale }: { locale: Locale }) {
  const copy = COPY[locale];
  const prefix = locale === 'cn' ? '/cn' : '';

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
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold tracking-tight">
                    {pricing?.name}
                  </h3>
                  {tier.tag && (
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground',
                        highlighted &&
                          'border-transparent bg-foreground text-background'
                      )}
                    >
                      {tier.tag[locale]}
                    </span>
                  )}
                </div>
                <div className="mt-3 flex items-baseline gap-2">
                  <span className="text-3xl font-semibold tracking-tight">
                    {pricing?.priceLabel}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {tier.note[locale]}
                  </span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {tier.audience[locale]}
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
                  className="mt-6 w-full rounded-lg shadow-none"
                  size="sm"
                  variant={highlighted ? 'default' : 'outline'}
                >
                  <Link href={{ pathname: `${prefix}${tier.cta.href}` }}>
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
              href={{ pathname: `${prefix}/docs/comparison` }}
            >
              {copy.compare}
              <ArrowRightIcon className="size-3" />
            </Link>
            <Link
              className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
              href={{ pathname: `${prefix}/pricing` }}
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
