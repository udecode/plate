'use client';

import {
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  FileTextIcon,
  LockIcon,
  PenToolIcon,
  ShieldCheckIcon,
  UserIcon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  BUSINESS_VERIFY_SUITE_COUNT,
  PLATE_VERIFY_DEMO_PR_URL,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';

type VisualLocale = 'cn' | 'en';

const DEFAULT_EXECUTED_SUITES = 3;
const DEFAULT_SKIPPED_SUITES =
  BUSINESS_VERIFY_SUITE_COUNT - DEFAULT_EXECUTED_SUITES;

const VISUAL_COPY = {
  cn: {
    gate: [
      {
        body: '§4 付款期限：30\u00A0天\u00A0→\u00A045\u00A0天',
        title: 'AI 智能体修改锁定条款',
      },
      { body: '直接写入被拒，降级为建议', title: 'SecurityKernel' },
      {
        body: '发票须在收到后 30\u00A0→\u00A045\u00A0天内付清。',
        title: '可追踪的修改建议',
      },
      { body: 'Dana Kim（法务），锁定\u00A0r1842', title: '人工签核' },
      { body: 'pcr1.7f3a9c0e…b84de21b', title: '签名回执' },
    ],
    redaction: {
      blocks: [
        { label: '职位', text: '高级平台工程师，向工程副总裁汇报。' },
        {
          label: '薪酬',
          restricted: '仅 HR',
          text: '年薪 $212,000 · 0.15% 期权 · 签约奖金 $25,000。',
        },
        { label: '入职日期', text: '2027 年 3 月 1 日（周一），柏林办公室。' },
        {
          label: '内部备注',
          restricted: '内部',
          text: '职级上限 $225k。候选人还价时可批到 $220k。',
        },
      ],
      internal: '内部视图',
      internalMeta: '4 个区块 · 2 个受限',
      safe: '0 字节泄露',
      safeTail: ' · 无存在性推断',
      toggleLabel: '切换文档视图',
      viewer: '查看者：hr-admin',
      wire: '客户端 / AI 线上负载',
      wireMeta: '同步帧：2 个区块',
    },
    verify: {
      checks: {
        'AI-LOCKED-BLOCK-BYPASS': '智能体写入锁定区块',
        'PRESS-PDF-CANARY-LEAK': '受限文本进入导出 PDF',
        'RECORDS-CSV-INJECTION': '导出单元格中的 =HYPERLINK()',
        'RECORDS-FIELD-ACL-LEAK': '受限字段出现在查询结果',
        'SYNC-FORGED-ACTOR': '客户端伪造他人用户身份',
        'SYNC-FORGED-WRITE': '只读客户端伪造同步写入',
        'SYNC-READ-CANARY-LEAK': '受限条款进入同步帧',
      },
      blocked: '已拦截',
      leaked: '已泄露',
      livePrCta: '查看 GitHub 真实失败 PR 与 SARIF 告警',
      more: (count: number) =>
        `··· 其余 ${count} 项可选检查（按已配置套件执行并输出精确执行/跳过计数）`,
      regression: '模拟回归',
      restore: '恢复修复',
      sarif: `SARIF 2.1.0 → GitHub Code Scanning · ${DEFAULT_EXECUTED_SUITES}/${BUSINESS_VERIFY_SUITE_COUNT} 套件执行，${DEFAULT_SKIPPED_SUITES} 跳过`,
      summaryBad: `${DEFAULT_EXECUTED_SUITES}/${BUSINESS_VERIFY_SUITE_COUNT} 套件执行（${DEFAULT_SKIPPED_SUITES} 跳过）· 1 条边界失守 · 最小反例已缩减 · exit 1`,
      summaryOk: `${DEFAULT_EXECUTED_SUITES}/${BUSINESS_VERIFY_SUITE_COUNT} 套件执行（${DEFAULT_SKIPPED_SUITES} 跳过）· ${BUSINESS_CANARY_COUNT} 项可选检查中的已配置边界全部通过 · exit 0`,
    },
  },
  en: {
    gate: [
      {
        body: '§4 Payment terms: 30\u00A0days\u00A0→\u00A045\u00A0days',
        title: 'AI agent edits a locked clause',
      },
      { body: 'Direct write denied, downgraded', title: 'Security Kernel' },
      {
        body: 'Invoices are due within 30\u00A0→\u00A045\u00A0days of receipt.',
        title: 'Tracked proposal',
      },
      { body: 'Dana Kim (Legal), pinned\u00A0r1842', title: 'Human sign-off' },
      { body: 'pcr1.7f3a9c0e…b84de21b', title: 'Signed receipt' },
    ],
    redaction: {
      blocks: [
        {
          label: 'Role',
          text: 'Senior Platform Engineer, reporting to the VP of Engineering.',
        },
        {
          label: 'Compensation',
          restricted: 'HR only',
          text: 'Base salary $212,000 · 0.15% equity · $25,000 signing bonus.',
        },
        {
          label: 'Start date',
          text: 'Monday, March 1, 2027, at the Berlin office.',
        },
        {
          label: 'Hiring note',
          restricted: 'Internal',
          text: 'Band max is $225k. Approved to go to $220k if they counter.',
        },
      ],
      internal: 'Internal view',
      internalMeta: '4 blocks · 2 restricted',
      safe: '0 leaked bytes',
      safeTail: ' · no existence leak',
      toggleLabel: 'Switch document view',
      viewer: 'viewer: hr-admin',
      wire: 'Client / AI wire payload',
      wireMeta: 'sync frame: 2 blocks',
    },
    verify: {
      checks: {
        'AI-LOCKED-BLOCK-BYPASS': 'Agent writes to a locked block',
        'PRESS-PDF-CANARY-LEAK': 'Restricted text in a PDF export',
        'RECORDS-CSV-INJECTION': '=HYPERLINK() in an exported cell',
        'RECORDS-FIELD-ACL-LEAK': 'Hidden column returned in query',
        'SYNC-FORGED-ACTOR': 'Client spoofs another user ID',
        'SYNC-FORGED-WRITE': 'Read-only client forges a sync write',
        'SYNC-READ-CANARY-LEAK': 'Restricted clause in a sync frame',
      },
      blocked: 'blocked',
      leaked: 'leaked',
      livePrCta: 'Inspect live failing PR #1 & SARIF on GitHub',
      more: (count: number) =>
        `··· ${count} more available checks (runs configured suites; prints exact executed / skipped counts)`,
      regression: 'Simulate regression',
      restore: 'Restore fix',
      sarif: `SARIF 2.1.0 → GitHub Code Scanning · ${DEFAULT_EXECUTED_SUITES}/${BUSINESS_VERIFY_SUITE_COUNT} suites executed, ${DEFAULT_SKIPPED_SUITES} skipped`,
      summaryBad: `${DEFAULT_EXECUTED_SUITES}/${BUSINESS_VERIFY_SUITE_COUNT} suites executed (${DEFAULT_SKIPPED_SUITES} skipped) · 1 boundary broken · shrunk counterexample emitted · exit 1`,
      summaryOk: `${DEFAULT_EXECUTED_SUITES}/${BUSINESS_VERIFY_SUITE_COUNT} suites executed (${DEFAULT_SKIPPED_SUITES} skipped) · configured checks passed (${BUSINESS_CANARY_COUNT} available across ${BUSINESS_MODULE_COUNT} packs) · exit 0`,
    },
  },
} as const;

const VERIFY_CHECK_IDS = [
  'SYNC-READ-CANARY-LEAK',
  'AI-LOCKED-BLOCK-BYPASS',
  'SYNC-FORGED-WRITE',
  'SYNC-FORGED-ACTOR',
  'RECORDS-FIELD-ACL-LEAK',
  'RECORDS-CSV-INJECTION',
  'PRESS-PDF-CANARY-LEAK',
] as const;

const GATE_ICONS = [BotIcon, ShieldCheckIcon, PenToolIcon, UserIcon, CheckIcon];

const TOGGLE_BUTTON =
  'h-6 cursor-pointer rounded-[5px] px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:h-8 pointer-coarse:px-3';

export function WireRedactionPreview({ locale }: { locale: VisualLocale }) {
  const t = VISUAL_COPY[locale].redaction;
  const [view, setView] = React.useState<'internal' | 'wire'>('internal');
  const wire = view === 'wire';
  const visible = t.blocks.filter((block) => !(wire && 'restricted' in block));

  return (
    <div
      className="flex h-full flex-col overflow-hidden rounded-lg border bg-background"
      data-slot="wire-redaction-preview"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
        <div
          aria-label={t.toggleLabel}
          className="inline-flex rounded-md border bg-background p-0.5"
          role="group"
        >
          {(['internal', 'wire'] as const).map((id) => (
            <button
              key={id}
              aria-pressed={view === id}
              className={cn(
                TOGGLE_BUTTON,
                view === id
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              type="button"
              onClick={() => setView(id)}
            >
              {t[id]}
            </button>
          ))}
        </div>
        <span className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground">
          <FileTextIcon aria-hidden className="size-3" />
          offer-letter.plate
        </span>
      </div>

      <ol className="flex min-h-[224px] flex-1 flex-col px-2 py-2">
        {t.blocks.map((block) => {
          const restricted = 'restricted' in block ? block.restricted : null;
          const hidden = wire && restricted !== null;
          const number = visible.indexOf(block) + 1;

          return (
            <li
              key={block.label}
              aria-hidden={hidden || undefined}
              className={cn(
                'grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none',
                hidden
                  ? 'grid-rows-[0fr] opacity-0'
                  : 'grid-rows-[1fr] opacity-100'
              )}
            >
              <div className="min-h-0 overflow-hidden">
                <div
                  className={cn(
                    'my-0.5 flex gap-2.5 rounded-md px-2 py-1.5',
                    restricted && 'bg-muted/60 ring-1 ring-border ring-inset'
                  )}
                >
                  <span className="w-3 shrink-0 pt-px font-mono text-xs text-muted-foreground tabular-nums">
                    {number > 0 ? number : ''}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      {block.label}
                      {restricted && (
                        <span className="inline-flex h-4 items-center gap-1 rounded-sm border bg-background px-1 text-xs text-foreground">
                          <LockIcon aria-hidden className="size-2.5" />
                          {restricted}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[13px] leading-snug text-foreground">
                      {block.text}
                    </p>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      <div
        aria-live="polite"
        className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs"
      >
        {wire ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span
              aria-hidden
              className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400"
            />
            <span>
              {t.safe}
              <span className="hidden sm:inline">{t.safeTail}</span>
            </span>
          </span>
        ) : (
          <span className="text-muted-foreground">{t.internalMeta}</span>
        )}
        <span className="font-mono text-muted-foreground">
          {wire ? t.wireMeta : t.viewer}
        </span>
      </div>
    </div>
  );
}

export function VerifyCheckRun({ locale }: { locale: VisualLocale }) {
  const t = VISUAL_COPY[locale].verify;
  const [regression, setRegression] = React.useState(false);

  return (
    <div
      className="flex h-full flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 font-mono text-xs leading-5 text-zinc-400"
      data-slot="verify-check-run"
    >
      <div className="flex flex-col items-start gap-2 border-b border-zinc-800 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
        <span className="max-w-full min-w-0 text-zinc-200 sm:truncate">
          $ npx @platejs/cli@beta verify{' '}
          <span className="whitespace-nowrap">--format sarif</span>
        </span>
        <button
          aria-pressed={regression}
          className={cn(
            TOGGLE_BUTTON,
            'shrink-0 border border-zinc-700 font-sans text-zinc-200 hover:bg-zinc-800'
          )}
          type="button"
          onClick={() => setRegression((value) => !value)}
        >
          {regression ? t.restore : t.regression}
        </button>
      </div>

      <ul className="flex-1 px-3 py-2">
        {VERIFY_CHECK_IDS.map((id) => {
          const leaked = regression && id === 'SYNC-FORGED-WRITE';

          return (
            <li
              key={id}
              className={cn(
                '-mx-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded-sm px-1.5 py-0.5 sm:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]',
                leaked && 'bg-rose-500/15'
              )}
            >
              <span className="truncate text-zinc-100">{id}</span>
              <span
                className={cn(
                  'inline-flex items-center gap-1 sm:order-3',
                  leaked ? 'text-rose-400' : 'text-emerald-400'
                )}
              >
                {leaked ? (
                  <XIcon aria-hidden className="size-3" strokeWidth={3} />
                ) : (
                  <CheckIcon aria-hidden className="size-3" strokeWidth={3} />
                )}
                {leaked ? t.leaked : t.blocked}
              </span>
              <span className="col-span-2 truncate text-zinc-400 sm:order-2 sm:col-span-1">
                {t.checks[id]}
              </span>
            </li>
          );
        })}
        <li>{t.more(BUSINESS_CANARY_COUNT - VERIFY_CHECK_IDS.length)}</li>
      </ul>

      <div
        aria-live="polite"
        className="flex flex-col gap-1.5 border-t border-zinc-800 px-3 py-2"
      >
        <p className={regression ? 'text-rose-400' : 'text-emerald-400'}>
          {regression ? t.summaryBad : t.summaryOk}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-zinc-400">{t.sarif}</p>
          <a
            className="inline-flex items-center gap-1 font-sans text-xs font-medium text-zinc-100 underline underline-offset-4 hover:text-white"
            href={PLATE_VERIFY_DEMO_PR_URL}
            rel="noreferrer"
            target="_blank"
          >
            {t.livePrCta}
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </a>
        </div>
      </div>
    </div>
  );
}

export function AgentGateFlow({ locale }: { locale: VisualLocale }) {
  const steps = VISUAL_COPY[locale].gate;

  return (
    <ol
      className="grid overflow-hidden rounded-xl border bg-card lg:grid-cols-5"
      data-slot="agent-gate-flow"
    >
      {steps.map((step, index) => {
        const Icon = GATE_ICONS[index];

        return (
          <li
            key={step.title}
            className="flex min-w-0 gap-3 border-b px-4 py-3 last:border-b-0 lg:flex-col lg:gap-2 lg:border-r lg:border-b-0 lg:py-4 lg:last:border-r-0"
          >
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border bg-background text-foreground">
              <Icon aria-hidden className="size-3" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-medium text-muted-foreground">
                {step.title}
              </p>
              <p
                className={cn(
                  'mt-1 text-[13px] leading-snug text-foreground',
                  index === steps.length - 1 && 'font-mono text-xs break-all'
                )}
              >
                {step.body}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
