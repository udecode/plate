'use client';

import {
  ArrowRightIcon,
  BotIcon,
  CalendarIcon,
  CheckIcon,
  FileTextIcon,
  GitBranchIcon,
  LinkIcon,
  LockIcon,
  PenToolIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TicketIcon,
  UserIcon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { BUSINESS_CANARY_COUNT } from '@/lib/pricing';
import { cn } from '@/lib/utils';

type VisualLocale = 'cn' | 'en';
type Tone = 'amber' | 'emerald' | 'neutral' | 'rose' | 'sky' | 'violet';

const VISUAL_COPY = {
  cn: {
    gate: {
      agentTitle: 'AI 智能体尝试修改锁定条款',
      agentBody: '§4 付款期限：30 天 → 45 天',
      budget: '额度 3 / 20 次编辑',
      denied: '直接写入锁定的 §4 被拒绝',
      diffTitle: '转为可追踪的修改建议',
      diffBefore: '发票须在收到后',
      diffAfter: '天内付清。',
      downgraded: '已降级为待审建议',
      kernel: 'SecurityKernel',
      receipt: '签名回执',
      signer: 'Dana Kim · 法务',
      signoff: '批准，锁定修订版 r1842',
      signoffTitle: '人工签核',
    },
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
      safe: '0 字节泄露 · 无存在性推断',
      toggleLabel: '切换文档视图',
      viewer: '查看者：hr-admin',
      wire: '客户端 / AI 线上负载',
      wireMeta: '同步帧：2 个区块',
    },
    verify: {
      alertsBad: '1 个告警 · 阻止合并',
      alertsOk: '0 个告警',
      checks: {
        'AGENT-SANDBOX-ESCAPE': '智能体写入锁定区块',
        'CSV-FORMULA-INJECTION': '导出单元格中的 =HYPERLINK()',
        'STALE-APPROVAL-BYPASS': '编辑后复用旧审批',
        'SYNC-READ-LEAK': '受限条款进入同步帧',
      },
      blocked: '已拦截',
      leaked: '已泄露',
      regression: '模拟回归',
      sarif: 'SARIF → GitHub Code Scanning',
      more: (count: number) => `··· 其余 ${count} 项`,
      summaryBad: `${BUSINESS_CANARY_COUNT - 1}/${BUSINESS_CANARY_COUNT} 项攻击被拦截 · 1 条边界失守`,
      summaryOk: `${BUSINESS_CANARY_COUNT}/${BUSINESS_CANARY_COUNT} 项攻击被拦截`,
    },
  },
  en: {
    gate: {
      agentTitle: 'AI agent edits a locked clause',
      agentBody: '§4 Payment terms: 30 days → 45 days',
      budget: 'budget 3 / 20 edits',
      denied: 'Direct write to locked §4 denied',
      diffTitle: 'Becomes a tracked proposal',
      diffBefore: 'Invoices are due within',
      diffAfter: 'days of receipt.',
      downgraded: 'Downgraded to a proposal',
      kernel: 'SecurityKernel',
      receipt: 'Signed receipt',
      signer: 'Dana Kim · Legal',
      signoff: 'Approved, pinned to rev r1842',
      signoffTitle: 'Human sign-off',
    },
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
          label: 'Internal note',
          restricted: 'Internal',
          text: 'Band max is $225k. Approved to go to $220k if they counter.',
        },
      ],
      internal: 'Internal view',
      internalMeta: '4 blocks · 2 restricted',
      safe: '0 leaked bytes · no existence oracle',
      toggleLabel: 'Switch document view',
      viewer: 'viewer: hr-admin',
      wire: 'Client / AI wire payload',
      wireMeta: 'sync frame: 2 blocks',
    },
    verify: {
      alertsBad: '1 alert · merge blocked',
      alertsOk: '0 alerts',
      checks: {
        'AGENT-SANDBOX-ESCAPE': 'Agent writes to a locked block',
        'CSV-FORMULA-INJECTION': '=HYPERLINK() in an exported cell',
        'STALE-APPROVAL-BYPASS': 'Approval reused after an edit',
        'SYNC-READ-LEAK': 'Restricted clause in a sync frame',
      },
      blocked: 'blocked',
      leaked: 'leaked',
      regression: 'Simulate regression',
      sarif: 'SARIF → GitHub Code Scanning',
      more: (count: number) => `··· ${count} more`,
      summaryBad: `${BUSINESS_CANARY_COUNT - 1}/${BUSINESS_CANARY_COUNT} attacks blocked · 1 boundary broken`,
      summaryOk: `${BUSINESS_CANARY_COUNT}/${BUSINESS_CANARY_COUNT} attacks blocked`,
    },
  },
} as const;

const VERIFY_CHECK_IDS = [
  'SYNC-READ-LEAK',
  'AGENT-SANDBOX-ESCAPE',
  'STALE-APPROVAL-BYPASS',
  'CSV-FORMULA-INJECTION',
] as const;

const TONE: Record<Tone, string> = {
  amber:
    'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  emerald:
    'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  neutral: 'border-border bg-muted text-muted-foreground',
  rose: 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400',
  sky: 'border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-400',
  violet:
    'border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300',
};

function Pill({
  children,
  className,
  tone = 'neutral',
}: {
  children: React.ReactNode;
  className?: string;
  tone?: Tone;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border px-1.5 text-xs leading-none font-medium whitespace-nowrap',
        TONE[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

function Del({ children }: { children: React.ReactNode }) {
  return (
    <del className="rounded-[2px] bg-rose-500/10 px-0.5 text-rose-700 decoration-rose-500/70 dark:text-rose-400">
      {children}
    </del>
  );
}

function Ins({ children }: { children: React.ReactNode }) {
  return (
    <ins className="rounded-[2px] bg-emerald-500/12 px-0.5 text-emerald-700 no-underline dark:text-emerald-400">
      {children}
    </ins>
  );
}

export function WireRedactionPreview({ locale }: { locale: VisualLocale }) {
  const t = VISUAL_COPY[locale].redaction;
  const [view, setView] = React.useState<'internal' | 'wire'>('internal');
  const wire = view === 'wire';
  const visible = t.blocks.filter((block) => !(wire && 'restricted' in block));

  return (
    <div
      className="flex h-full flex-col overflow-hidden rounded-lg border bg-background shadow-xs"
      data-slot="wire-redaction-preview"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
        <div
          aria-label={t.toggleLabel}
          className="inline-flex rounded-md border bg-background p-0.5"
          role="group"
        >
          {(['internal', 'wire'] as const).map((id) => {
            const active = view === id;

            return (
              <button
                key={id}
                aria-pressed={active}
                className={cn(
                  'h-6 cursor-pointer rounded-[5px] px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  active
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                type="button"
                onClick={() => {
                  setView(id);
                }}
              >
                {t[id]}
              </button>
            );
          })}
        </div>
        <span className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground">
          <FileTextIcon aria-hidden className="size-3" />
          offer-letter.plate
        </span>
      </div>

      <ol className="flex flex-1 flex-col px-2 py-2.5">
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
                    restricted &&
                      'bg-amber-500/6 ring-1 ring-amber-500/20 ring-inset'
                  )}
                >
                  <span className="w-3 shrink-0 pt-px font-mono text-xs text-muted-foreground tabular-nums">
                    {number > 0 ? number : ''}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium text-muted-foreground">
                        {block.label}
                      </span>
                      {restricted && (
                        <Pill tone="amber">
                          <LockIcon aria-hidden className="size-2.5" />
                          {restricted}
                        </Pill>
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
        className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2"
      >
        {wire ? (
          <span className="inline-flex h-5 items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <ShieldCheckIcon aria-hidden className="size-3" />
            {t.safe}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t.internalMeta}
          </span>
        )}
        <span className="font-mono text-xs text-muted-foreground">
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
      className="flex h-full flex-col overflow-hidden rounded-lg border bg-background shadow-xs"
      data-slot="verify-check-run"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center rounded-full text-white',
              regression ? 'bg-rose-600' : 'bg-emerald-600'
            )}
          >
            {regression ? (
              <XIcon aria-hidden className="size-2.5" strokeWidth={3.5} />
            ) : (
              <CheckIcon aria-hidden className="size-2.5" strokeWidth={3.5} />
            )}
          </span>
          <span className="text-[13px] font-medium text-foreground">
            plate verify
          </span>
          <span className="truncate font-mono text-xs text-muted-foreground">
            sync-security · ai-sandbox
          </span>
        </div>
        <button
          aria-pressed={regression}
          className={cn(
            'inline-flex h-6 cursor-pointer items-center rounded-md border px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            regression
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400'
              : 'bg-background text-muted-foreground hover:text-foreground'
          )}
          type="button"
          onClick={() => {
            setRegression((value) => !value);
          }}
        >
          {t.regression}
        </button>
      </div>

      <div className="flex-1 border-y border-neutral-800 bg-neutral-950 px-3 py-2.5 font-mono text-xs leading-5 text-neutral-400">
        <p className="truncate">
          <span className="text-neutral-600">$ </span>
          <span className="text-neutral-200">npx plate verify --sarif</span>
        </p>
        <ul className="mt-1.5">
          {VERIFY_CHECK_IDS.map((id) => {
            const leaked = regression && id === 'STALE-APPROVAL-BYPASS';

            return (
              <li
                key={id}
                className={cn(
                  '-mx-1.5 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto] items-center gap-x-3 rounded-sm px-1.5',
                  leaked && 'bg-rose-500/15'
                )}
              >
                <span className="truncate text-neutral-100">{id}</span>
                <span className="truncate text-neutral-500">
                  {t.checks[id]}
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1',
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
              </li>
            );
          })}
          <li className="text-neutral-600">
            {t.more(BUSINESS_CANARY_COUNT - VERIFY_CHECK_IDS.length)}
          </li>
        </ul>
        <p
          className={cn(
            'mt-1.5 border-t border-neutral-800 pt-1.5',
            regression ? 'text-rose-400' : 'text-emerald-400'
          )}
        >
          {regression ? t.summaryBad : t.summaryOk}
        </p>
      </div>

      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 bg-muted/40 px-3 py-2 text-xs"
      >
        <span className="text-muted-foreground">{t.sarif}</span>
        <span
          className={cn(
            'font-medium',
            regression
              ? 'text-rose-700 dark:text-rose-400'
              : 'text-emerald-700 dark:text-emerald-400'
          )}
        >
          {regression ? t.alertsBad : t.alertsOk}
        </span>
      </div>
    </div>
  );
}

function FlowStep({
  children,
  icon,
  last,
  title,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  title: string;
  last?: boolean;
}) {
  return (
    <li className="relative flex gap-3 pb-3.5 last:pb-0">
      {!last && (
        <span
          aria-hidden
          className="absolute top-6 bottom-0 left-[11px] w-px bg-border"
        />
      )}
      <span className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-full border bg-background text-foreground [&_svg]:size-3">
        {icon}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="text-xs font-medium text-muted-foreground">{title}</p>
        <div className="mt-1">{children}</div>
      </div>
    </li>
  );
}

export function AgentGateFlow({ locale }: { locale: VisualLocale }) {
  const t = VISUAL_COPY[locale].gate;

  return (
    <div
      className="h-full overflow-hidden rounded-lg border bg-background p-3.5 shadow-xs"
      data-slot="agent-gate-flow"
    >
      <ol>
        <FlowStep icon={<BotIcon aria-hidden />} title={t.agentTitle}>
          <p className="font-mono text-xs text-foreground">{t.agentBody}</p>
        </FlowStep>
        <FlowStep icon={<ShieldCheckIcon aria-hidden />} title={t.kernel}>
          <div className="flex flex-col gap-1 rounded-md border bg-muted/40 px-2 py-1.5 text-xs">
            <span className="inline-flex items-center gap-1.5 text-rose-700 dark:text-rose-400">
              <XIcon aria-hidden className="size-3 shrink-0" strokeWidth={3} />
              {t.denied}
            </span>
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-emerald-700 dark:text-emerald-400">
              <CheckIcon
                aria-hidden
                className="size-3 shrink-0"
                strokeWidth={3}
              />
              {t.downgraded}
              <span className="ml-auto font-mono text-muted-foreground">
                {t.budget}
              </span>
            </span>
          </div>
        </FlowStep>
        <FlowStep icon={<PenToolIcon aria-hidden />} title={t.diffTitle}>
          <p className="text-[13px] leading-snug text-foreground">
            {t.diffBefore} <Del>30</Del> <Ins>45</Ins> {t.diffAfter}
          </p>
        </FlowStep>
        <FlowStep icon={<UserIcon aria-hidden />} title={t.signoffTitle}>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="inline-flex size-4 items-center justify-center rounded-full bg-foreground text-background">
              <UserIcon aria-hidden className="size-2.5" />
            </span>
            <span className="font-medium text-foreground">{t.signer}</span>
            <span className="text-muted-foreground">{t.signoff}</span>
          </p>
        </FlowStep>
        <FlowStep last icon={<CheckIcon aria-hidden />} title={t.receipt}>
          <code className="inline-flex max-w-full items-center rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-xs break-all text-emerald-700 dark:text-emerald-400">
            pcr1.7f3a9c0e…b84de21b
          </code>
        </FlowStep>
      </ol>
    </div>
  );
}

function Sheet({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'h-full rounded-t-md border border-b-0 bg-background px-2.5 pt-2 text-xs leading-snug text-foreground shadow-xs',
        className
      )}
    >
      {children}
    </div>
  );
}

function SheetHeader({
  meta,
  title,
}: {
  title: string;
  meta?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <span className="truncate font-medium">{title}</span>
      {meta}
    </div>
  );
}

function Tick({ done }: { done: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex size-3 shrink-0 items-center justify-center rounded-full border',
        done
          ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500'
          : 'border-dashed border-muted-foreground/50'
      )}
    >
      {done && <CheckIcon className="size-2" strokeWidth={4} />}
    </span>
  );
}

function Cursor({ color, name }: { color: 'sky' | 'violet'; name: string }) {
  const bg = color === 'sky' ? 'bg-sky-500' : 'bg-violet-500';

  return (
    <span
      className={cn('relative mx-px inline-block h-4 w-px align-middle', bg)}
    >
      <span
        className={cn(
          'absolute -top-4 left-0 rounded-[3px] px-1 text-xs leading-4 font-medium whitespace-nowrap text-white',
          bg
        )}
      >
        {name}
      </span>
    </span>
  );
}

function InlineChip({
  children,
  icon,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
}) {
  return (
    <span className="mx-px inline-flex items-center gap-1 rounded border bg-muted/60 px-1 align-middle text-xs leading-4 font-medium [&_svg]:size-3 [&_svg]:text-muted-foreground">
      {icon}
      {children}
    </span>
  );
}

const SLICE_VISUALS: Record<string, () => React.ReactNode> = {
  approvals: () => (
    <Sheet>
      <SheetHeader
        meta={<Pill tone="emerald">Verified 2d ago</Pill>}
        title="Release approvals"
      />
      <ul className="mt-2 flex flex-col gap-1.5">
        {(
          [
            ['Legal', 'Dana K.', true],
            ['Security', 'Omar R.', true],
            ['Finance', 'Pending', false],
          ] as const
        ).map(([team, who, done]) => (
          <li key={team} className="flex items-center gap-1.5">
            <Tick done={done} />
            <span className="font-medium">{team}</span>
            <span className="ml-auto text-muted-foreground">{who}</span>
          </li>
        ))}
      </ul>
    </Sheet>
  ),
  'board-workspace': () => (
    <div className="relative h-full overflow-hidden rounded-t-md border border-b-0 bg-background bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:10px_10px] shadow-xs">
      <svg
        aria-hidden
        className="absolute inset-0 size-full text-muted-foreground/60"
        fill="none"
        preserveAspectRatio="none"
        viewBox="0 0 100 100"
      >
        <path
          d="M34 30 C 46 30, 44 62, 56 62"
          stroke="currentColor"
          strokeDasharray="3 2"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="absolute top-[14%] left-[7%] w-[28%] rotate-[-2deg] rounded-sm border border-amber-500/30 bg-amber-100 px-1.5 py-1 text-xs font-medium text-amber-900 shadow-xs dark:bg-amber-400/20 dark:text-amber-100">
        Q3 goals
      </div>
      <div className="absolute top-[48%] left-[56%] w-[34%] rounded-sm border border-sky-500/30 bg-sky-100 px-1.5 py-1 text-xs font-medium text-sky-900 shadow-xs dark:bg-sky-400/20 dark:text-sky-100">
        Launch plan
      </div>
      <div className="absolute top-[58%] left-[14%] size-7 rounded-full border-2 border-violet-500/60" />
      <div className="absolute top-[22%] left-[62%] flex items-start gap-0.5 text-xs font-medium text-violet-700 dark:text-violet-300">
        <svg
          aria-hidden
          className="size-2.5"
          fill="currentColor"
          viewBox="0 0 10 10"
        >
          <path d="M0 0 L10 4 L5 5 L4 10 Z" />
        </svg>
        <span className="rounded-[3px] bg-violet-500 px-1 text-white">
          Agent
        </span>
      </div>
    </div>
  ),
  'change-requests': () => (
    <Sheet>
      <SheetHeader
        meta={<Pill tone="sky">.docx redline</Pill>}
        title="CR-118 · Payment terms"
      />
      <p className="mt-2 text-muted-foreground">
        Invoices are due within <Del>30</Del> <Ins>45</Ins> days of receipt.
      </p>
      <div className="mt-2 flex gap-1">
        <span className="inline-flex h-5 items-center rounded bg-foreground px-1.5 text-xs font-medium text-background">
          Accept
        </span>
        <span className="inline-flex h-5 items-center rounded border px-1.5 text-xs font-medium text-muted-foreground">
          Reject
        </span>
      </div>
    </Sheet>
  ),
  citations: () => (
    <Sheet>
      <p>
        AI review cut turnaround by 38%
        <sup className="font-medium text-sky-600 dark:text-sky-400">
          [1]
        </sup>{' '}
        across legal teams
        <sup className="font-medium text-sky-600 dark:text-sky-400">[2]</sup>.
      </p>
      <ol className="mt-2 flex flex-col gap-0.5 border-t pt-1.5 text-xs text-muted-foreground">
        <li>
          [1] Chen et al. 2025. <i>Proc. CHI</i>, pp. 112-124.
        </li>
        <li>[2] Internal audit, Q2 2026.</li>
      </ol>
      <div className="mt-1.5 flex gap-1">
        <Pill>BibTeX</Pill>
        <Pill>CSL</Pill>
      </div>
    </Sheet>
  ),
  'collab-do': () => (
    <Sheet>
      <SheetHeader
        meta={
          <Pill tone="emerald">
            <span className="size-1.5 rounded-full bg-emerald-500" />3 in room
          </Pill>
        }
        title="roadmap.plate"
      />
      <p className="mt-5 leading-7 text-muted-foreground">
        We ship the beta <Cursor color="sky" name="Maya" />
        in March, then open the MCP room to{' '}
        <Cursor color="violet" name="Agent" />
        partners.
      </p>
    </Sheet>
  ),
  'context-chips': () => (
    <Sheet>
      <div className="flex items-center gap-1 rounded-md border px-1.5 py-1 shadow-xs">
        <SparklesIcon aria-hidden className="size-3 shrink-0 text-violet-500" />
        <span className="text-muted-foreground">Summarize</span>
        <Pill tone="violet">@Q3 plan</Pill>
        <Pill tone="sky">#pricing</Pill>
      </div>
      <ul className="mt-1.5 flex flex-col gap-0.5 text-xs">
        <li className="flex items-center justify-between rounded bg-muted/70 px-1.5 py-0.5">
          <span>Ask about @Q3 plan</span>
          <kbd className="font-mono text-muted-foreground">↵</kbd>
        </li>
        <li className="px-1.5 py-0.5 text-muted-foreground">
          Rewrite selection
        </li>
        <li className="px-1.5 py-0.5 text-muted-foreground">
          Draft follow-up email
        </li>
      </ul>
    </Sheet>
  ),
  'database-block': () => (
    <Sheet className="px-0">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-b">
            <th className="px-2.5 pb-1 font-medium">Account</th>
            <th className="px-1 pb-1 font-medium">Status</th>
            <th className="px-2.5 pb-1 text-right font-medium">Owner</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Acme renewal', 'Review', 'amber', 'DK'],
              ['Globex MSA', 'Signed', 'emerald', 'OR'],
              ['Initech DPA', 'Draft', 'neutral', 'MS'],
            ] as const
          ).map(([name, status, tone, owner]) => (
            <tr key={name} className="border-b last:border-0">
              <td className="px-2.5 py-1 font-medium">{name}</td>
              <td className="px-1 py-1">
                <Pill tone={tone}>{status}</Pill>
              </td>
              <td className="px-2.5 py-1 text-right font-mono text-muted-foreground">
                {owner}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Sheet>
  ),
  deck: () => (
    <Sheet>
      <div className="grid grid-cols-3 gap-1.5">
        {(['Q3 review', 'Revenue', 'Pricing'] as const).map((title, index) => (
          <div
            key={title}
            className={cn(
              'flex aspect-video flex-col justify-between rounded-sm border bg-muted/30 p-1',
              index === 1 && 'ring-2 ring-sky-500/70'
            )}
          >
            <span className="text-xs leading-none font-semibold">{title}</span>
            {index === 1 && (
              <span className="flex h-3 items-end gap-0.5">
                {[40, 55, 70, 100].map((height) => (
                  <span
                    key={height}
                    className="w-1 rounded-[1px] bg-sky-500/70"
                    style={{ height: `${height}%` }}
                  />
                ))}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
        <span>Presenter view · 2 / 12</span>
        <span>Next: Pricing</span>
      </div>
    </Sheet>
  ),
  disclosure: () => (
    <Sheet>
      <div className="inline-flex rounded border p-px text-xs">
        {(['Internal', 'Board', 'Public'] as const).map((audience) => (
          <span
            key={audience}
            className={cn(
              'rounded-[3px] px-1.5',
              audience === 'Public'
                ? 'bg-foreground text-background'
                : 'text-muted-foreground'
            )}
          >
            {audience}
          </span>
        ))}
      </div>
      <p className="mt-2">Revenue grew 41% year over year.</p>
      <p className="mt-1 flex items-center gap-1.5 text-muted-foreground/60">
        <span className="line-through">EMEA churn rose to 6.2%.</span>
        <Pill tone="amber">Board only</Pill>
      </p>
    </Sheet>
  ),
  'docs-press': () => (
    <div className="flex h-full items-start gap-2">
      <Sheet className="flex-1">
        <p className="font-semibold">Onboarding</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Set up SSO, invite your team, then connect billing.
        </p>
      </Sheet>
      <ArrowRightIcon
        aria-hidden
        className="mt-6 size-3 shrink-0 text-muted-foreground"
      />
      <div className="flex h-full w-[38%] flex-col rounded-t-md border border-b-0 bg-background px-2 pt-2 shadow-xs">
        <span className="inline-flex w-fit items-center rounded-sm bg-rose-600 px-1 text-xs font-semibold text-white">
          PDF
        </span>
        <span className="mt-1 truncate text-xs font-medium">handbook.pdf</span>
        <span className="text-xs text-muted-foreground">14 pages</span>
        <span className="mt-1 inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
          <CheckIcon aria-hidden className="size-2.5" strokeWidth={3} />
          Rendered
        </span>
      </div>
    </div>
  ),
  'document-tabs': () => (
    <Sheet className="flex gap-2.5 px-0">
      <ul className="flex w-[40%] shrink-0 flex-col gap-0.5 border-r px-1.5 text-xs">
        <li className="px-1 text-muted-foreground">Overview</li>
        <li className="px-1 font-medium">Terms</li>
        <li className="rounded bg-muted px-1 pl-3 font-medium">Payment</li>
        <li className="px-1 pl-3 text-muted-foreground">Liability</li>
        <li className="px-1 text-muted-foreground">Appendix A</li>
      </ul>
      <div className="min-w-0 pr-2.5">
        <p className="font-semibold">Payment</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Net 45 from invoice date. Late fees accrue at 1% monthly.
        </p>
      </div>
    </Sheet>
  ),
  emailpress: () => (
    <Sheet>
      <SheetHeader
        meta={
          <span className="inline-flex rounded border p-px text-xs">
            <span className="px-1 text-muted-foreground">Web</span>
            <span className="rounded-[2px] bg-foreground px-1 text-background">
              Email
            </span>
          </span>
        }
        title="Issue 42: Shipping sync"
      />
      <p className="mt-1 text-xs text-muted-foreground">
        From Plate Weekly · 18,204 subscribers
      </p>
      <p className="mt-1.5 text-xs text-muted-foreground">
        This week we rebuilt offline sync from the ground up.
      </p>
      <span className="mt-1.5 inline-flex h-5 items-center rounded bg-foreground px-2 text-xs font-medium text-background">
        Read online
      </span>
    </Sheet>
  ),
  'floating-discussion': () => (
    <Sheet className="relative">
      <p className="text-muted-foreground">
        Retention improved after we{' '}
        <span className="rounded-[2px] bg-amber-200/70 text-foreground dark:bg-amber-400/25">
          moved onboarding into the editor
        </span>
        .
      </p>
      <div className="absolute right-2.5 bottom-0 left-8 rounded-t-md border border-b-0 bg-background px-2 pt-1.5 shadow-sm">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex size-3.5 items-center justify-center rounded-full bg-sky-600 text-white">
            <UserIcon aria-hidden className="size-2" />
          </span>
          <span className="text-xs font-medium">Mia K.</span>
          <span className="ml-auto text-xs text-muted-foreground">
            2 replies
          </span>
        </div>
        <p className="mt-1 text-xs">Can we cite the 2025 cohort data here?</p>
      </div>
    </Sheet>
  ),
  gitsync: () => (
    <Sheet className="px-0">
      <div className="flex items-center justify-between gap-2 px-2.5">
        <span className="inline-flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground">
          <GitBranchIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">rfc/12 → main</span>
        </span>
        <Pill>docs/rfc-12.mdx</Pill>
      </div>
      <div className="mt-1.5 font-mono text-xs leading-5">
        <p className="px-2.5 text-muted-foreground">&nbsp; ## Rollout</p>
        <p className="bg-rose-500/10 px-2.5 text-rose-700 dark:text-rose-400">
          - Ship in Q2.
        </p>
        <p className="bg-emerald-500/10 px-2.5 text-emerald-700 dark:text-emerald-400">
          + Ship in Q3 behind a flag.
        </p>
        <p className="px-2.5 text-muted-foreground">&nbsp; Owners: @maya</p>
      </div>
    </Sheet>
  ),
  guardrails: () => (
    <Sheet>
      <p className="text-muted-foreground">
        The fund offers{' '}
        <span className="text-foreground underline decoration-rose-500 decoration-wavy underline-offset-[3px]">
          guaranteed returns
        </span>{' '}
        of 8% a year.
      </p>
      <div className="mt-2 rounded-md border bg-background px-2 py-1.5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium">Promissory language</span>
          <Pill tone="rose">Blocks publish</Pill>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Suggest: <span className="text-foreground">target returns</span>
        </p>
      </div>
    </Sheet>
  ),
  'ink-loop': () => (
    <Sheet>
      <SheetHeader title="Ink review · 2 marks" />
      <p className="mt-5 leading-6 text-muted-foreground">
        The committee will{' '}
        <span className="relative text-foreground">
          reconsider
          <svg
            aria-hidden
            className="pointer-events-none absolute -top-1 -left-2 h-[calc(100%+0.5rem)] w-[calc(100%+1rem)] overflow-visible text-sky-600 dark:text-sky-400"
            fill="none"
            preserveAspectRatio="none"
            viewBox="0 0 100 30"
          >
            <path
              d="M6 16 C 8 2, 92 0, 95 14 C 98 28, 10 31, 4 18"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <span className="absolute -top-5 left-full ml-1 font-serif text-xs whitespace-nowrap text-sky-700 italic dark:text-sky-300">
            tighten
          </span>
        </span>{' '}
        the proposal after the second quarter.
      </p>
    </Sheet>
  ),
  playbooks: () => (
    <Sheet>
      <SheetHeader
        meta={<Pill tone="amber">Deviates</Pill>}
        title="§9 Limitation of liability"
      />
      <p className="mt-1.5 text-muted-foreground">
        Unlimited liability for data breaches.
      </p>
      <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-dashed px-2 py-1">
        <span className="truncate text-xs">
          <span className="text-muted-foreground">Fallback:</span> cap at 2x
          annual fees
        </span>
        <span className="text-xs font-medium text-sky-700 dark:text-sky-400">
          Insert
        </span>
      </div>
    </Sheet>
  ),
  'playwright-suite': () => (
    <Sheet className="font-mono text-xs">
      <ul className="flex flex-col gap-1">
        {(
          [
            ['IME composition (ja-JP)', '412ms'],
            ['Paste table from Excel', '288ms'],
            ['Undo after block drag', '196ms'],
          ] as const
        ).map(([name, time]) => (
          <li key={name} className="flex items-center gap-1.5">
            <CheckIcon
              aria-hidden
              className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
              strokeWidth={3}
            />
            <span className="truncate">{name}</span>
            <span className="ml-auto text-muted-foreground">{time}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 border-t pt-1 text-emerald-700 dark:text-emerald-400">
        38 passed{' '}
        <span className="text-muted-foreground">· chromium, webkit</span>
      </p>
    </Sheet>
  ),
  'potion-mobile': () => (
    <div className="flex h-full items-start justify-center gap-3">
      <div className="h-full w-32 rounded-t-[14px] border border-b-0 bg-background px-2 pt-2 shadow-xs">
        <div className="mx-auto h-1 w-6 rounded-full bg-muted" />
        <p className="mt-2 text-xs font-semibold">Meeting notes</p>
        <p className="mt-1 text-xs leading-snug text-muted-foreground">
          Ship the offline outbox before the March beta.
        </p>
      </div>
      <div className="flex flex-col items-start gap-1.5 pt-4">
        <Pill tone="amber">Offline · 3 queued</Pill>
        <Pill tone="emerald">Synced 2m ago</Pill>
      </div>
    </div>
  ),
  procedures: () => (
    <Sheet>
      <SheetHeader
        meta={<span className="text-xs text-muted-foreground">2 / 4</span>}
        title="Vendor onboarding"
      />
      <ol className="mt-2 flex flex-col gap-1">
        {(
          [
            ['Collect W-9', 'done'],
            ['Security review', 'current'],
            ['Sign MSA', 'todo'],
          ] as const
        ).map(([step, state]) => (
          <li key={step} className="flex items-center gap-1.5">
            {state === 'current' ? (
              <span className="inline-flex size-3 shrink-0 items-center justify-center rounded-full border-2 border-sky-500" />
            ) : (
              <Tick done={state === 'done'} />
            )}
            <span
              className={cn(
                state === 'done' && 'text-muted-foreground line-through',
                state === 'current' && 'font-medium',
                state === 'todo' && 'text-muted-foreground'
              )}
            >
              {step}
            </span>
            {state === 'current' && (
              <span className="ml-auto text-xs text-sky-700 dark:text-sky-400">
                In progress
              </span>
            )}
          </li>
        ))}
      </ol>
    </Sheet>
  ),
  'smart-chips': () => (
    <Sheet>
      <p className="leading-6 text-muted-foreground">
        Blocked on{' '}
        <InlineChip icon={<TicketIcon aria-hidden />}>
          PLT-214 · In review
        </InlineChip>{' '}
        until the{' '}
        <InlineChip icon={<CalendarIcon aria-hidden />}>Fri 10:00</InlineChip>{' '}
        sync on{' '}
        <InlineChip icon={<PenToolIcon aria-hidden />}>Checkout v3</InlineChip>.
      </p>
    </Sheet>
  ),
  sources: () => (
    <Sheet>
      <SheetHeader
        meta={<Pill tone="violet">Embedded in 3 docs</Pill>}
        title="Refund policy"
      />
      <ul className="mt-2 flex flex-col gap-1 text-xs">
        {(['Pricing FAQ', 'Sales playbook', 'Support macros'] as const).map(
          (doc) => (
            <li
              key={doc}
              className="flex items-center gap-1.5 text-muted-foreground"
            >
              <LinkIcon aria-hidden className="size-2.5 shrink-0" />
              <span className="text-foreground">{doc}</span>
              <span className="ml-auto">backlink</span>
            </li>
          )
        )}
      </ul>
    </Sheet>
  ),
  'synced-block': () => (
    <div className="grid h-full grid-cols-2 gap-2">
      {(['Help center', 'Contract'] as const).map((doc) => (
        <Sheet key={doc} className="px-2">
          <p className="text-xs font-medium text-muted-foreground">{doc}</p>
          <div className="mt-1.5 rounded border border-violet-500/40 bg-violet-500/6 px-1.5 py-1">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-violet-700 dark:text-violet-300">
              <LinkIcon aria-hidden className="size-2.5" />
              Synced
            </span>
            <p className="mt-0.5 text-xs">Support hours: 9 to 6 CET</p>
          </div>
        </Sheet>
      ))}
    </div>
  ),
  templates: () => (
    <Sheet>
      <SheetHeader meta={<Pill>240 letters</Pill>} title="Mail merge" />
      <p className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-muted-foreground">Dear</span>
        <span className="rounded border border-dashed border-sky-500/50 bg-sky-500/8 px-1 font-mono text-xs text-sky-700 dark:text-sky-400">
          {'{{first_name}}'}
        </span>
        <ArrowRightIcon aria-hidden className="size-3 text-muted-foreground" />
        <span>Dear Ana,</span>
      </p>
      <p className="mt-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground">
        <LockIcon aria-hidden className="size-2.5" />
        Clause 4 locked by Legal
      </p>
    </Sheet>
  ),
};

export function ProSliceVisual({ name }: { name: string }) {
  const Visual = SLICE_VISUALS[name];

  if (!Visual) return null;

  return (
    <div
      aria-hidden
      className="h-36 overflow-hidden border-b bg-muted/40 px-4 pt-4"
      data-slot="pro-slice-visual"
    >
      <Visual />
    </div>
  );
}
