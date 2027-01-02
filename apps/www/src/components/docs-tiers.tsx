'use client';

import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useLocale } from '@/hooks/useLocale';
import {
  DOCS_OWNERSHIP_LAYERS,
  type DocsOwnershipLayer,
} from '@/lib/docs-ownership';
import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  DOCS_TIER_ACTIONS,
  DOCS_TIER_SCOPE,
  DOCS_TIERS,
  getDocsTier,
  PRO_SKILL_COUNT,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale, toLinkHref } from '@/lib/withLocale';

import { PlateReleaseLink, REFERENCE_LINK } from './plate-release-link';

import styles from './docs-tiers.module.css';

const [ORG_SCOPE, CODE_RIGHTS] = DOCS_TIER_SCOPE.split(' · ');

const CALLOUT_COPY = {
  cn: {
    actionLabels: {
      business: ['获取 Plate Business', '发票与 PO'],
      pro: ['获取 Plate Pro', '安装指南'],
    },
    codeRights: '保留已安装代码',
    includesPro: '包含 Pro',
    monthlyNote: (monthly: number) =>
      `折合约 $${monthly}/月 · 仅按年计费，不含税`,
    orgScope: '1 个组织，不限内部开发者与自有应用',
    period: '年',
    refundExceptions: '两项例外',
    refundPrefix: '开通访问后不可退款，另有',
    refundSuffix: '。',
  },
  en: {
    actionLabels: {
      business: DOCS_TIER_ACTIONS.business.map((action) => action.label),
      pro: DOCS_TIER_ACTIONS.pro.map((action) => action.label),
    },
    codeRights: CODE_RIGHTS,
    includesPro: 'Includes Pro',
    monthlyNote: (monthly: number) =>
      `~$${monthly}/mo equiv · Annual only, excl. VAT`,
    orgScope: ORG_SCOPE,
    period: null,
    refundExceptions: 'two exceptions',
    refundPrefix: 'Non-refundable once provisioned, with ',
    refundSuffix: '.',
  },
} as const;

export function TierCallout({ tier }: { tier: 'business' | 'pro' }) {
  const locale = useLocale();
  const copy = CALLOUT_COPY[locale];
  const { checkout, monthly, name, price } = getDocsTier(tier, locale);
  const [amount, period] = price.split('/');

  return (
    <Card
      className={cn(
        styles.callout,
        'mb-6 gap-0 overflow-hidden border-border/70 p-0 shadow-none md:flex-row'
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col justify-center p-5 sm:p-6">
        <div className="flex items-center gap-2 text-sm font-medium">
          {name}
          {tier === 'business' ? (
            <Badge className="text-muted-foreground" variant="outline">
              {copy.includesPro}
            </Badge>
          ) : null}
        </div>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-2 tabular-nums">
          <p className="text-3xl leading-none font-semibold tracking-tight">
            {amount}
            <span className="text-base font-medium tracking-normal text-muted-foreground">
              /{copy.period ?? period}
            </span>
          </p>
          <p className="text-sm text-muted-foreground">
            {copy.monthlyNote(monthly)}
          </p>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-pretty text-muted-foreground">
          <span className="block">{copy.orgScope}</span>
          {copy.codeRights} · <PlateReleaseLink locale={locale} />
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          {copy.refundPrefix}
          <Link
            className={REFERENCE_LINK}
            href={hrefWithLocale(
              '/docs/license#delivery-refunds-and-revocation',
              locale
            )}
          >
            {copy.refundExceptions}
          </Link>
          {copy.refundSuffix}
        </p>
      </div>
      <div className="grid shrink-0 grid-cols-1 content-center gap-2 border-t border-border/70 bg-muted/30 p-5 sm:grid-cols-2 sm:p-6 md:w-64 md:grid-cols-1 md:border-t-0 md:border-l">
        {DOCS_TIER_ACTIONS[tier].map(({ href, label }, index) => (
          <Button
            key={href}
            asChild
            className="h-10 shadow-none md:h-9"
            variant={index === 0 ? 'default' : 'outline'}
          >
            <Link href={hrefWithLocale(href, locale)}>
              {copy.actionLabels[tier][index] ?? label}
            </Link>
          </Button>
        ))}
        <p className="col-span-full text-center text-xs text-balance text-muted-foreground">
          {checkout}
        </p>
      </div>
    </Card>
  );
}

interface SummaryTableRow {
  body: string;
  href: string;
  label: string;
  sublabel: string;
}

function DocsSummaryTable({
  bodyHeading,
  labelHeading,
  rows,
  tabularSublabel = false,
}: {
  bodyHeading: string;
  labelHeading: string;
  rows: readonly SummaryTableRow[];
  tabularSublabel?: boolean;
}) {
  return (
    <div className="mt-6 overflow-hidden rounded-xl border bg-card">
      <Table className="max-sm:block">
        <TableHeader className="max-sm:sr-only">
          <TableRow className="bg-surface hover:bg-surface">
            <TableHead className="w-48 px-4 text-xs text-foreground/70 dark:text-muted-foreground">
              {labelHeading}
            </TableHead>
            <TableHead className="px-4 text-xs text-foreground/70 dark:text-muted-foreground">
              {bodyHeading}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="max-sm:block">
          {rows.map(({ body, href, label, sublabel }) => (
            <TableRow key={`${href}:${label}`} className="max-sm:block">
              <TableHead
                className="h-auto px-4 py-3.5 align-top whitespace-normal max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-4 max-sm:pb-1"
                scope="row"
              >
                <Link
                  className="underline underline-offset-4"
                  href={toLinkHref(href)}
                >
                  {label}
                </Link>
                <span
                  className={cn(
                    'block font-normal text-muted-foreground sm:mt-1',
                    tabularSublabel && 'tabular-nums'
                  )}
                >
                  {sublabel}
                </span>
              </TableHead>
              <TableCell className="px-4 py-3.5 align-top leading-relaxed text-pretty whitespace-normal max-sm:block max-sm:pt-0">
                {body.split(/(`[^`]+`)/gu).map((part) =>
                  part.startsWith('`') && part.endsWith('`') ? (
                    <code
                      key={part}
                      className="rounded-sm border border-border/60 bg-muted/80 px-[0.22rem] py-[0.1rem] font-mono text-[0.8125rem] whitespace-nowrap"
                    >
                      {part.slice(1, -1)}
                    </code>
                  ) : (
                    part
                  )
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const CN_OWNERSHIP_LAYERS: Record<
  DocsOwnershipLayer['href'],
  { layer: string; owns: string; startHere: string }
> = {
  '/docs/installation': {
    layer: 'platejs',
    owns: '编辑器核心运行时、React 绑定与编辑器 API。',
    startHere: '安装',
  },
  '/docs/plugin-components': {
    layer: '你的应用',
    owns: '已复制组件的标记与样式，以及路由、持久化和产品规则。',
    startHere: '插件组件',
  },
  '/docs/plugins': {
    layer: 'platejs/* 子路径',
    owns: '面向节点、标记、序列化、协作、AI 与编辑器行为的 headless 插件。',
    startHere: '插件',
  },
  '/docs/plugins#ui-primitives': {
    layer: 'Plate UI 注册表',
    owns: '通过 shadcn CLI 复制到项目中的 UI 组件、套件、编辑器预设与 API 路由。',
    startHere: '组件',
  },
};

export function OwnershipTable({ locale = 'en' }: { locale?: 'cn' | 'en' }) {
  const isCn = locale === 'cn';

  return (
    <DocsSummaryTable
      bodyHeading={isCn ? '职责边界' : 'What it owns'}
      labelHeading={isCn ? '层' : 'Layer'}
      rows={DOCS_OWNERSHIP_LAYERS.map((row) => {
        const { layer, owns, startHere } = isCn
          ? CN_OWNERSHIP_LAYERS[row.href]
          : row;

        return {
          body: owns,
          href: hrefWithLocale(row.href, locale),
          label: layer,
          sublabel: startHere,
        };
      })}
    />
  );
}

const CN_TIER_INCLUDES: Record<(typeof DOCS_TIERS)[number]['href'], string> = {
  '/docs/business': `包含 Pro 全部内容，外加 ${BUSINESS_MODULE_COUNT} 个独立的 \`@plate-business/*\` 安全包、预付 PO 发票，以及 \`plate verify\` CI 中的 ${BUSINESS_CANARY_COUNT} 项可用安全检查。`,
  '/docs/installation': '编辑器、插件、UI 套件、AI、协作与 DOCX。',
  '/docs/pro': `3 个 Web 应用模板（Plate Space、Paper、Plate Agent）、${PRO_SLICE_COUNT} 个源码包与 ${PRO_SKILL_COUNT} 个部署与升级技能。`,
};

export function TierTable({ locale = 'en' }: { locale?: 'cn' | 'en' }) {
  const isCn = locale === 'cn';

  return (
    <DocsSummaryTable
      bodyHeading={isCn ? '包含内容' : 'Included'}
      labelHeading={isCn ? '方案' : 'Plan'}
      rows={DOCS_TIERS.map(({ href, includes, name, price }) => ({
        body: isCn ? CN_TIER_INCLUDES[href] : includes,
        href: hrefWithLocale(href, locale),
        label: name,
        sublabel: isCn ? price.replace('/yr', '/年') : price,
      }))}
      tabularSublabel
    />
  );
}
