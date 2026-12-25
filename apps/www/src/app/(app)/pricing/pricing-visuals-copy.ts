import {
  BotIcon,
  CheckIcon,
  PenToolIcon,
  ShieldCheckIcon,
  UserIcon,
} from 'lucide-react';

export type VisualLocale = 'cn' | 'en';

export const VISUAL_COPY = {
  cn: {
    gate: [
      {
        body: '§4 付款期限：30\u00A0天\u00A0→\u00A045\u00A0天',
        title: 'AI 智能体修改锁定条款',
      },
      { body: '直接写入被拒，降级为建议', title: 'Security Kernel' },
      {
        body: '发票须在收到后 30\u00A0→\u00A045\u00A0天内付清。',
        title: '可追踪的修改建议',
      },
      { body: 'Dana Kim（法务），锁\u2060定\u00A0r1842', title: '人工签核' },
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
      more: (count: number) => `··· 其余 ${count} 项可选检查`,
      regression: '模拟回归',
      restore: '恢复修复',
      sarif: 'SARIF 2.1.0 → GitHub Code Scanning',
      summaryBad: '1 条边界失守 · exit 1',
      summaryOk: '已配置检查全部通过 · exit 0',
    },
  },
  en: {
    gate: [
      {
        body: '§4 Payment terms: 30\u00A0days\u00A0→\u00A045\u00A0days',
        title: 'AI agent edits a locked clause',
      },
      {
        body: 'Direct write denied, kept as a proposal',
        title: 'Security Kernel',
      },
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
      more: (count: number) => `··· ${count} more available checks`,
      regression: 'Simulate regression',
      restore: 'Restore fix',
      sarif: 'SARIF 2.1.0 → GitHub Code Scanning',
      summaryBad: '1 boundary broken · exit 1',
      summaryOk: 'Configured checks passed · exit 0',
    },
  },
} as const;

export const VERIFY_CHECK_IDS = [
  'SYNC-READ-CANARY-LEAK',
  'AI-LOCKED-BLOCK-BYPASS',
  'SYNC-FORGED-WRITE',
  'SYNC-FORGED-ACTOR',
  'RECORDS-FIELD-ACL-LEAK',
  'RECORDS-CSV-INJECTION',
  'PRESS-PDF-CANARY-LEAK',
] as const;

export const GATE_ICONS = [
  BotIcon,
  ShieldCheckIcon,
  PenToolIcon,
  UserIcon,
  CheckIcon,
];

export const TOGGLE_BUTTON =
  'h-6 cursor-pointer rounded-[5px] px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:h-8 pointer-coarse:px-3';
