import { getDocsTier } from './pricing.ts';

export type EditorComparisonLocale = 'cn' | 'en';

export type EditorComparisonTone = 'no' | 'paid' | 'partial' | 'yes';

export type EditorId =
  | 'blocknote'
  | 'ckeditor'
  | 'lexical'
  | 'plate'
  | 'quill'
  | 'slate'
  | 'superdoc'
  | 'tinymce'
  | 'tiptap';

export type EditorComparisonFilterId = 'all' | 'commercial-docx' | 'react-oss';

type LocalizedText = { cn: string; en: string };

export type EditorComparisonCell = {
  label: string;
  tone: EditorComparisonTone;
  note?: LocalizedText;
  subline?: LocalizedText;
};

type EditorCells = readonly [
  plate: EditorComparisonCell,
  tiptap: EditorComparisonCell,
  blocknote: EditorComparisonCell,
  lexical: EditorComparisonCell,
  slate: EditorComparisonCell,
  tinymce: EditorComparisonCell,
  ckeditor: EditorComparisonCell,
  quill: EditorComparisonCell,
  superdoc: EditorComparisonCell,
];

export type EditorComparisonRow = {
  cells: Record<EditorId, EditorComparisonCell>;
  id: string;
  label: LocalizedText;
  href?: string;
};

export type EditorComparisonGroup = {
  id: string;
  label: LocalizedText;
  rows: readonly EditorComparisonRow[];
};

export type EditorPricingRow = {
  editor: EditorId;
  hosting: EditorComparisonCell;
  license: EditorComparisonCell;
  metering: EditorComparisonCell;
  paidEntry: EditorComparisonCell;
};

export type EditorMyth = {
  claim: LocalizedText;
  fact: LocalizedText;
  href: string;
  linkLabel: LocalizedText;
};

export const EDITORS: ReadonlyArray<{ id: EditorId; name: string }> = [
  { id: 'plate', name: 'Plate' },
  { id: 'tiptap', name: 'Tiptap' },
  { id: 'blocknote', name: 'BlockNote' },
  { id: 'lexical', name: 'Lexical' },
  { id: 'slate', name: 'Slate' },
  { id: 'tinymce', name: 'TinyMCE' },
  { id: 'ckeditor', name: 'CKEditor 5' },
  { id: 'quill', name: 'Quill' },
  { id: 'superdoc', name: 'SuperDoc' },
];

export const EDITOR_COMPARISON_FILTERS: ReadonlyArray<{
  editors: readonly EditorId[];
  id: EditorComparisonFilterId;
  label: LocalizedText;
}> = [
  {
    editors: [
      'tiptap',
      'lexical',
      'tinymce',
      'ckeditor',
      'blocknote',
      'slate',
      'quill',
      'superdoc',
    ],
    id: 'all',
    label: { cn: '全部 8 款', en: 'All 8' },
  },
  {
    editors: ['lexical', 'blocknote', 'tiptap', 'slate', 'quill'],
    id: 'react-oss',
    label: { cn: 'React 与开源', en: 'React & OSS' },
  },
  {
    editors: ['tinymce', 'ckeditor', 'superdoc', 'tiptap', 'blocknote'],
    id: 'commercial-docx',
    label: { cn: '商业与 DOCX', en: 'Commercial & DOCX' },
  },
];

export const EDITOR_COMPARISON_TONES: ReadonlyArray<{
  label: LocalizedText;
  markdown: LocalizedText;
  tone: EditorComparisonTone;
}> = [
  {
    label: { cn: 'MIT / 已包含', en: 'MIT / included' },
    markdown: { cn: '支持', en: 'yes' },
    tone: 'yes',
  },
  {
    label: { cn: '部分 / 自建', en: 'Partial / DIY' },
    markdown: { cn: '部分', en: 'partial' },
    tone: 'partial',
  },
  {
    label: { cn: '付费 / Copyleft', en: 'Paid / copyleft' },
    markdown: { cn: '付费', en: 'paid' },
    tone: 'paid',
  },
  {
    label: { cn: '不包含', en: 'Not included' },
    markdown: { cn: '无', en: 'no' },
    tone: 'no',
  },
];

function cell(
  tone: EditorComparisonTone,
  label: string,
  note?: LocalizedText
): EditorComparisonCell {
  return note ? { label, note, tone } : { label, tone };
}

const no = cell('no', '');

function row(
  id: string,
  label: LocalizedText,
  cells: EditorCells,
  href?: string
): EditorComparisonRow {
  const [
    plate,
    tiptap,
    blocknote,
    lexical,
    slate,
    tinymce,
    ckeditor,
    quill,
    superdoc,
  ] = cells;

  return {
    cells: {
      blocknote,
      ckeditor,
      lexical,
      plate,
      quill,
      slate,
      superdoc,
      tinymce,
      tiptap,
    },
    ...(href ? { href } : {}),
    id,
    label,
  };
}

export const EDITOR_COMPARISON_GROUPS: readonly EditorComparisonGroup[] = [
  {
    id: 'license',
    label: { cn: '协议、托管与 UI', en: 'License, hosting & UI' },
    rows: [
      row('oss-license', { cn: '宽松开源协议', en: 'Permissive OSS license' }, [
        cell('yes', 'MIT'),
        cell('yes', 'MIT core'),
        cell('partial', 'MPL-2.0', {
          cn: '核心 MPL-2.0，XL 包 GPL-3.0',
          en: 'Core MPL-2.0, XL packages GPL-3.0',
        }),
        cell('yes', 'MIT'),
        cell('yes', 'MIT'),
        cell('paid', 'GPL-2.0+'),
        cell('paid', 'GPL-2.0+'),
        cell('yes', 'BSD-3'),
        cell('paid', 'AGPL-3.0'),
      ]),
      row('hosting', { cn: '零托管与计量', en: 'Zero hosting / metering' }, [
        cell('yes', 'Self-host', {
          cn: '自托管，不按文档或席位计费。Plate 不接收用户个人数据。',
          en: 'No document or seat metering. Plate receives no end-user personal data.',
        }),
        cell('partial', 'Self-host / Cloud', {
          cn: '核心与 Hocuspocus 可自托管；Tiptap Cloud 按文档数与开发者席位计量',
          en: 'Core and Hocuspocus are self-hostable; Tiptap Cloud meters docs and dev seats',
        }),
        cell('yes', 'Self-host'),
        cell('yes', 'Self-host'),
        cell('yes', 'Self-host'),
        cell('paid', 'Load caps'),
        cell('paid', 'Load caps'),
        cell('yes', 'Self-host'),
        cell('yes', 'Self-host'),
      ]),
      row('shadcn-ui', { cn: '可复制 shadcn UI', en: 'Copy-owned shadcn UI' }, [
        cell('yes', 'Built-in'),
        cell('partial', 'MIT starter / Paid', {
          cn: '提供免费 MIT React 起步模板与 CLI 组件，完整 UI 套件与高级模板需付费',
          en: 'Ships a free MIT React starter and CLI components; full UI kits and templates are paid',
        }),
        cell('partial', 'Themed'),
        cell('partial', 'BYO UI'),
        cell('partial', 'BYO UI'),
        cell('partial', 'Iframe'),
        cell('partial', 'Widgets'),
        cell('partial', 'Themes'),
        cell('partial', 'Word UI'),
      ]),
      row(
        'headless-runtime',
        { cn: '无头插件运行时', en: 'Headless plugin runtime' },
        [
          cell('yes', 'platejs'),
          cell('yes', 'ProseMirror'),
          cell('partial', 'Hidden'),
          cell('yes', 'Core API'),
          cell('partial', 'Low-level'),
          cell('partial', 'Plugins'),
          cell('partial', 'MVC'),
          cell('partial', 'Blots'),
          cell('paid', 'DOCX engine', {
            cn: 'SuperDoc 将 AGPL-3.0 编辑器外壳与闭源专有 DOCX 渲染引擎打包在一起',
            en: 'SuperDoc pairs an AGPL-3.0 editor shell with a proprietary closed-source DOCX layout engine',
          }),
        ]
      ),
    ],
  },
  {
    id: 'collaboration',
    label: { cn: '协作、审阅与 AI', en: 'Collaboration, review & AI' },
    rows: [
      row('sync', { cn: '实时同步 (开源)', en: 'Real-time sync (OSS)' }, [
        cell('yes', 'MIT server'),
        cell('yes', 'MIT Hocuspocus', {
          cn: '官方 MIT Hocuspocus 服务端（基于 Yjs）可自托管，另提供托管 Tiptap Cloud',
          en: 'Official MIT Hocuspocus server (Yjs-based) is self-hostable; hosted Tiptap Cloud is optional',
        }),
        cell('yes', 'Yjs'),
        cell('yes', 'MIT @lexical/yjs', {
          cn: '官方 MIT @lexical/yjs 协作绑定，需自配 Yjs 服务端',
          en: 'Official MIT @lexical/yjs collaboration binding; bring your own Yjs server',
        }),
        cell('partial', '3rd-party'),
        no,
        cell('paid', '$299/mo'),
        cell('partial', '3rd-party'),
        cell('paid', 'Yjs (AGPL)'),
      ]),
      row('tracked-changes', { cn: '修订追踪', en: 'Tracked changes' }, [
        cell('yes', 'MIT'),
        cell('paid', 'Custom add-on', {
          cn: 'Tiptap 在所有方案中均以单独议价附加组件销售，Plate 为 MIT 开源',
          en: 'Custom-priced add-on on every Tiptap plan; MIT in Plate',
        }),
        no,
        cell('partial', 'DIY'),
        cell('partial', 'DIY'),
        cell('paid', '$145/mo'),
        cell('paid', '$299/mo'),
        no,
        cell('paid', 'AGPL / $500'),
      ]),
      row('comments', { cn: '评论与讨论串', en: 'Comments & threads' }, [
        cell('yes', 'MIT'),
        cell('paid', 'Paid'),
        cell('yes', 'Built-in'),
        cell('partial', 'DIY'),
        cell('partial', 'DIY'),
        cell('paid', '$145/mo'),
        cell('paid', '$299/mo'),
        no,
        cell('paid', 'AGPL / $500'),
      ]),
      row(
        'ai',
        { cn: 'AI 编辑与 Agent 工具', en: 'AI editing & agent tools' },
        [
          cell('yes', 'MIT BYOK'),
          cell('paid', 'Custom add-on', {
            cn: '内联 AI 含于 Start 起步方案；AI Toolkit 在所有方案中均需单独议价，Plate 为 MIT 开源',
            en: 'Inline AI starts on Start; AI Toolkit is a custom-priced add-on on every plan (MIT in Plate)',
          }),
          cell('paid', '$195/mo', {
            cn: 'XL 商业授权 $195/月（$2,340/年），限 1 个应用',
            en: 'Commercial XL license at $195/mo ($2,340/yr), limited to 1 application',
          }),
          cell('partial', 'DIY'),
          cell('partial', 'DIY'),
          cell('paid', '$79/mo'),
          cell('paid', '$160+/mo'),
          no,
          cell('paid', 'MCP (AGPL)'),
        ]
      ),
    ],
  },
  {
    id: 'documents',
    label: { cn: '文档、编解码与媒体', en: 'Documents, codecs & media' },
    rows: [
      row('docx', { cn: 'DOCX 导入导出', en: 'DOCX import & export' }, [
        cell('yes', 'MIT OOXML', {
          cn: '直接 OOXML 导入导出，保留受支持的 Word 修订与评论；retainSource 将未改动的受支持文档逐字节原样导出',
          en: 'Direct OOXML import and export with supported Word revisions and comments; retainSource exports an unchanged supported package byte for byte',
        }),
        cell('paid', 'Paid'),
        cell('paid', '$195/mo', { cn: '仅导出', en: 'Export only' }),
        cell('partial', 'DIY'),
        cell('partial', 'DIY'),
        cell('paid', '$79/mo'),
        cell('paid', '$289/mo'),
        no,
        cell('yes', 'In-place', {
          cn: '原地修改 OOXML XML，保留形状与 SmartArt；AGPL-3.0 或 $500/月',
          en: 'Edits OOXML XML in place, keeping shapes and SmartArt; AGPL-3.0 or $500/mo',
        }),
      ]),
      row(
        'markdown-html',
        { cn: 'Markdown 与 HTML 编解码', en: 'Markdown & HTML codecs' },
        [
          cell('yes', 'MIT'),
          cell('yes', 'MIT'),
          cell('yes', 'Built-in'),
          cell('yes', 'MIT', {
            cn: '内置 @lexical/markdown（lexical-markdown）编解码；UI、同步服务端、分页、DOCX 与工作区层需自建',
            en: 'Ships @lexical/markdown (lexical-markdown); UI, sync server, pagination, DOCX, and workspace layers remain app code',
          }),
          cell('partial', 'DIY'),
          cell('partial', 'HTML / Paid MD', {
            cn: '核心内置 HTML；Markdown 插件属于付费层级',
            en: 'HTML is built in; Markdown plugin is on paid tiers',
          }),
          cell('yes', 'Built-in'),
          cell('partial', 'HTML/Delta'),
          cell('partial', 'DOCX-first'),
        ]
      ),
      row(
        'tables-math',
        { cn: '表格、多栏与公式', en: 'Tables, columns & math' },
        [
          cell('yes', 'MIT'),
          cell('partial', 'MIT / Paid'),
          cell('partial', 'MPL-2.0 / Paid', {
            cn: '内置表格与 @blocknote/math-block 为 MPL-2.0，多栏布局 @blocknote/xl-multi-column 需付费 $195/月 XL 授权',
            en: 'Built-in tables and @blocknote/math-block are MPL-2.0; multi-column via @blocknote/xl-multi-column requires the paid $195/mo XL license',
          }),
          cell('partial', 'Basic'),
          cell('partial', 'DIY'),
          cell('yes', 'Built-in'),
          cell('yes', 'Built-in'),
          cell('partial', 'Basic'),
          cell('partial', 'Word tables'),
        ]
      ),
      row('pagination', { cn: '分页排版', en: 'Page layout / pagination' }, [
        cell('yes', 'MIT CSS', {
          cn: '原生 DOM 的 PaginationPlugin',
          en: 'Native DOM PaginationPlugin',
        }),
        cell('paid', '$149/mo'),
        cell('partial', 'PDF export'),
        no,
        no,
        cell('partial', 'Break only'),
        cell('paid', 'Paid'),
        no,
        cell('yes', 'Word layout', {
          cn: '专有 DOCX Engine 绘制 Word 分页',
          en: 'Proprietary DOCX Engine paints Word pages',
        }),
      ]),
      row(
        'board-deck-ink',
        { cn: '白板、演示与墨迹', en: 'Board, deck & ink' },
        [
          cell('yes', 'MIT', {
            cn: '核心白板（platejs/board）、演示投影（platejs/deck）与墨迹（platejs/ink）均为 MIT；Pro 另提供可选的空间 AI 工具、Durable Object 演示房间与 .pptx/PDF 服务端导出',
            en: 'Core whiteboard (platejs/board), slide projection (platejs/deck), and ink (platejs/ink) are MIT; Pro adds optional spatial AI tools, Durable Object presenter rooms, and .pptx/PDF server export',
          }),
          cell('partial', 'Alpha board', {
            cn: '提供实验性 Alpha Whiteboard 扩展，无内置演示文稿或文档级墨迹层',
            en: 'Experimental alpha Whiteboard extension; no built-in slide decks or document ink layer',
          }),
          no,
          no,
          no,
          no,
          no,
          no,
          no,
        ]
      ),
      row('frameworks', { cn: '非 React 框架', en: 'Non-React frameworks' }, [
        cell('partial', 'React + WV', {
          cn: 'React 客户端、Node/RSC 编解码器、移动端 WebView 桥接',
          en: 'React client, Node/RSC codecs, mobile WebView bridge',
        }),
        cell('yes', 'Yes'),
        cell('partial', 'React UI / JS', {
          cn: '无头 @blocknote/core 可在原生 JS 中挂载并通过扩展 store 自建 UI，内置 UI 组件面向 React',
          en: 'Headless @blocknote/core mounts in Vanilla JS with custom UI via extension stores; built-in UI components are React-first',
        }),
        cell('yes', 'Yes'),
        cell('partial', 'React only'),
        cell('yes', 'Yes'),
        cell('yes', 'Yes'),
        cell('yes', 'Yes'),
        cell('yes', 'Yes'),
      ]),
    ],
  },
];

export const EDITOR_WORKSPACE_COMPARISON_GROUP: EditorComparisonGroup = {
  id: 'workspace',
  label: { cn: '本地优先与工作区', en: 'Local-first & workspace' },
  rows: [
    row(
      'local-oplog',
      { cn: '离线操作日志与冷合并', en: 'Offline oplog & cold merge' },
      [
        cell('yes', 'MIT oplog', {
          cn: 'platejs/sync：无锁 IndexedDB 适配器、可自定义的 StorageAdapter 契约、因果操作日志、浅快照与三路冷合并',
          en: 'platejs/sync ships a lock-free IndexedDB adapter, a StorageAdapter contract for custom stores, a causal oplog, shallow snapshots, and cold three-way merge',
        }),
        cell('partial', 'y-indexeddb', {
          cn: '浏览器离线存储依赖第三方 y-indexeddb（基于 Yjs）；Hocuspocus SQLite 仅用于服务端',
          en: 'Browser offline storage pairs third-party y-indexeddb with Yjs; Hocuspocus SQLite is server-side only',
        }),
        cell('partial', 'y-indexeddb', {
          cn: '浏览器离线存储依赖第三方 y-indexeddb 与 Yjs',
          en: 'Browser offline storage relies on third-party y-indexeddb with Yjs',
        }),
        cell('partial', 'DIY / Yjs', {
          cn: '需组合 @lexical/yjs（含实验性离线持久化）与 y-indexeddb 或自建存储',
          en: 'Pairs @lexical/yjs (with experimental offline persistence) with y-indexeddb or custom storage',
        }),
        cell('partial', 'DIY'),
        no,
        no,
        cell('partial', 'DIY'),
        cell('partial', 'DIY / Yjs', {
          cn: '协作基于 Yjs provider，无内置离线操作日志',
          en: 'Uses Yjs providers for collaboration; no built-in offline oplog',
        }),
      ],
      '/docs/local-sync'
    ),
    row(
      'e2ee-rooms',
      { cn: '主权端到端加密房间', en: 'Sovereign E2EE rooms' },
      [
        cell('yes', 'MIT E2EE', {
          cn: 'WebCrypto Ed25519/X25519/AES-256-GCM 密钥轮换、零知识盲中继、SAS/QR 配对与 Shamir M-of-N 恢复保险库',
          en: 'WebCrypto Ed25519/X25519/AES-256-GCM epochs, zero-knowledge blind relay, SAS/QR pairing, and Shamir M-of-N recovery vault',
        }),
        cell('no', '', {
          cn: 'Tiptap Cloud 提供服务端 TLS 与静态加密，非客户端端到端加密',
          en: 'Tiptap Cloud provides server-side TLS and encryption at rest, not client-side E2EE',
        }),
        no,
        no,
        no,
        no,
        no,
        no,
        no,
      ],
      '/docs/local-sync#end-to-end-encryption-and-blind-relay'
    ),
    row(
      'workspace-graph',
      { cn: '多文档工作区图谱', en: 'Multi-doc workspace graph' },
      [
        cell('yes', 'MIT graph', {
          cn: 'platejs/workspace：按需句柄与显式回收、反向链接与环检测图谱、增量索引、多文档原子事务与 Shape 部分同步',
          en: 'platejs/workspace provides lazy handles with explicit eviction, a backlink and cycle graph, incremental indexes, atomic multi-doc transactions, and Shape partial sync',
        }),
        no,
        no,
        no,
        no,
        no,
        no,
        no,
        no,
      ],
      '/docs/workspace'
    ),
    row(
      'workspace-query',
      { cn: '本地 SQLite FTS5 检索', en: 'Local SQLite FTS5 search' },
      [
        cell('yes', 'MIT FTS5', {
          cn: 'platejs/workspace/query：可重建 SQLite 缓存、BM25 全文检索、JSON1 生成列、游标分页与记录聚合',
          en: 'platejs/workspace/query maintains a disposable SQLite cache with BM25 full-text search, JSON1 generated columns, cursor pagination, and record rollups',
        }),
        no,
        no,
        no,
        no,
        no,
        no,
        no,
        no,
      ],
      '/docs/workspace'
    ),
    row(
      'markdown-vault',
      { cn: '无损 Markdown 知识库桥接', en: 'Markdown vault bridge' },
      [
        cell('yes', 'MIT bridge', {
          cn: '双向同步 .md 文件夹、不向 .md 写入块 ID、保留原片段回写、文件夹权威锁与默认阻断的 CloudSafe frontmatter 门禁',
          en: 'Two-way .md folder sync without writing block IDs into files, span-preserving writeback, folder authority lock, and fail-closed CloudSafe frontmatter gate',
        }),
        cell('partial', 'Codec only', {
          cn: '仅支持单文档 Markdown 解析与序列化，无文件夹级桥接或 CloudSafe 门禁',
          en: 'Single-document Markdown parse/serialize only; no folder-level vault bridge or CloudSafe gate',
        }),
        cell('partial', 'Codec only', {
          cn: '仅支持客户端单文档 Markdown 导入导出',
          en: 'Client-side single-document Markdown import/export only',
        }),
        cell('partial', 'Codec only', {
          cn: '仅支持单文档 Markdown 转换器',
          en: 'Single-document Markdown transformers only',
        }),
        no,
        no,
        cell('partial', 'Codec only', {
          cn: '仅支持单文档 Markdown 输出与粘贴',
          en: 'Single-document Markdown output/paste only',
        }),
        no,
        no,
      ],
      '/docs/workspace#markdown-vault-bridge'
    ),
    row(
      'blob-store',
      { cn: '内容寻址大对象存储', en: 'Content-addressed blob store' },
      [
        cell('yes', 'MIT blobs', {
          cn: 'platejs/workspace：以 blob:<sha256> 句柄将二进制内容存放在文档之外，提供 SHA-256 校验、远程回退、URL 缓存与未引用对象回收',
          en: 'platejs/workspace keeps binaries outside the document behind blob:<sha256> handles with SHA-256 verification, remote fallback, a URL cache, and cleanup of unreferenced blobs',
        }),
        cell('partial', 'Upload hook', {
          cn: '通过上传回调插入外部 URL，无内容寻址对象存储或 CRDT 卸载',
          en: 'Upload callback / FileHandler inserts external URLs; no content-addressed blob store or CRDT offload',
        }),
        cell('partial', 'Upload hook', {
          cn: '通过自定义 uploadFile 回调返回 URL，无内容寻址对象存储',
          en: 'Custom uploadFile callback returning URLs; no content-addressed blob store',
        }),
        cell('partial', 'DIY'),
        cell('partial', 'DIY'),
        cell('partial', 'Upload hook'),
        cell('partial', 'Upload hook'),
        cell('partial', 'DIY'),
        cell('partial', 'In DOCX', {
          cn: '媒体嵌入在 .docx 包内，而非工作区内容寻址存储',
          en: 'Embeds media inside .docx packages rather than a workspace blob store',
        }),
      ],
      '/docs/upload#content-addressed-workspace-blobs'
    ),
  ],
};

export const EDITOR_PRICING_COLUMNS: ReadonlyArray<{
  id: 'hosting' | 'license' | 'metering' | 'paidEntry';
  label: LocalizedText;
}> = [
  { id: 'paidEntry', label: { cn: '起价', en: 'Entry price' } },
  { id: 'license', label: { cn: '开源协议', en: 'OSS license' } },
  { id: 'metering', label: { cn: '计量 / 席位', en: 'Metering / seats' } },
  { id: 'hosting', label: { cn: '托管', en: 'Hosting' } },
];

const pro = getDocsTier('pro');
const business = getDocsTier('business');

export const EDITOR_PRICING_ROWS: readonly EditorPricingRow[] = [
  {
    editor: 'plate',
    hosting: cell('yes', 'Self-host, zero PII'),
    license: cell('yes', 'MIT'),
    metering: cell('yes', 'Flat per org', {
      cn: '1 个组织不限开发者与自有应用；不含 OEM/客户分发',
      en: '1 org, unlimited devs and own apps; no OEM/client redistribution',
    }),
    paidEntry: {
      label: '$0 MIT',
      note: {
        cn: `MIT 编辑器免费。可选 Pro ${pro.price} 和 Business ${business.price} 仅按年授权，取消后可继续使用已安装的代码。`,
        en: `Optional annual licenses only. Pro ${pro.price}, Business ${business.price}. Keep installed code if you cancel.`,
      },
      subline: {
        cn: `Pro 折合每月 $${pro.monthly} 起`,
        en: `Pro from $${pro.monthly}/mo equiv`,
      },
      tone: 'yes',
    },
  },
  {
    editor: 'tiptap',
    hosting: cell('partial', 'Cloud or self-host'),
    license: cell('yes', 'MIT core'),
    metering: cell('paid', 'Docs + dev seats', {
      cn: '500 / 5k / 50k 云文档，2 / 5 / 10 名开发者；额外席位年付 $39/人/月（月付 $49/月）',
      en: '500 / 5k / 50k cloud docs, 2 / 5 / 10 devs; extra dev $39/dev/mo annual ($49/mo monthly)',
    }),
    paidEntry: {
      label: '$0 MIT core',
      note: {
        cn: 'MIT 开源核心免费；Start 年付 $49/月（$588/年，月付 $59），Team $1,788/年（5k 文档），Business $11,988/年（50k 文档）；Tracked Changes 与 AI Toolkit 均需单独议价',
        en: 'MIT core is free; Start $49/mo annual ($588/yr, $59/mo monthly), Team $1,788/yr (5k docs), Business $11,988/yr (50k docs); Tracked Changes and AI Toolkit are custom-priced add-ons on every plan',
      },
      subline: {
        cn: '付费方案折合每月 $49 起',
        en: 'Paid from $49/mo equiv',
      },
      tone: 'yes',
    },
  },
  {
    editor: 'blocknote',
    hosting: cell('yes', 'Self-host'),
    license: cell('partial', 'MPL-2.0 / GPL-3.0', {
      cn: '核心 MPL-2.0，XL 包 GPL-3.0',
      en: 'Core MPL-2.0, XL packages GPL-3.0',
    }),
    metering: cell('paid', '1 app / license', {
      cn: 'XL 商业授权每份限 1 个应用（Plate Pro $1,490/年覆盖不限自有应用）',
      en: 'Commercial XL license is limited to 1 application (vs unlimited own apps in Plate Pro at $1,490/yr)',
    }),
    paidEntry: {
      label: '$0 MPL-2.0',
      note: {
        cn: '核心包为免费 MPL-2.0；XL 商业授权 Business 年付 $195/月（$2,340/年，月付 $390），限 1 个应用，覆盖 AI、多栏与 PDF/DOCX/ODT/Email 导出',
        en: 'Core is free under MPL-2.0; XL Business $195/mo annual ($2,340/yr, $390/mo monthly) for 1 app covers AI, multi-column, and PDF/DOCX/ODT/Email export',
      },
      subline: {
        cn: 'XL 商业版 $195/月起',
        en: 'XL from $195/mo',
      },
      tone: 'partial',
    },
  },
  {
    editor: 'lexical',
    hosting: cell('yes', 'Self-host'),
    license: cell('yes', 'MIT'),
    metering: cell('yes', 'None'),
    paidEntry: cell('yes', 'Free'),
  },
  {
    editor: 'slate',
    hosting: cell('yes', 'Self-host'),
    license: cell('yes', 'MIT'),
    metering: cell('yes', 'None'),
    paidEntry: cell('yes', 'Free'),
  },
  {
    editor: 'tinymce',
    hosting: cell('partial', 'Cloud-first', {
      cn: '自托管商业部署需 Enterprise 合同',
      en: 'Self-hosted commercial use needs Enterprise',
    }),
    license: cell('paid', 'GPL-2.0+'),
    metering: cell('paid', 'Editor loads', {
      cn: '免费 1k 次加载/月，超额 $40/1k；Essential 5k，Professional 20k',
      en: 'Free 1k loads/mo, $40/1k over; Essential 5k, Professional 20k',
    }),
    paidEntry: {
      label: '$0 GPL-2.0+',
      note: {
        cn: 'GPL-2.0+ 开源免费，云端免费 1k 次加载/月；闭源商用 Essential 年付 $79/月，Professional 年付 $145/月',
        en: 'Free under GPL-2.0+ or 1k cloud loads/mo; commercial Essential $79/mo annual, Professional $145/mo annual',
      },
      subline: {
        cn: '付费方案 $79/月起',
        en: 'Paid from $79/mo',
      },
      tone: 'paid',
    },
  },
  {
    editor: 'ckeditor',
    hosting: cell('partial', 'Cloud-first', {
      cn: '自托管与 LTS 需 Enterprise',
      en: 'Self-hosting and LTS need Enterprise',
    }),
    license: cell('paid', 'GPL-2.0+'),
    metering: cell('paid', 'Editor loads', {
      cn: '免费 1k 次加载带水印，超额 $60/1k；Essential 5k，Professional 20k',
      en: 'Free 1k loads with watermark, $60/1k over; Essential 5k, Professional 20k',
    }),
    paidEntry: {
      label: '$0 GPL-2.0+',
      note: {
        cn: 'GPL-2.0+ 开源免费，免费 1k 次加载带水印；Essential $160/月 (年付 $144)，Professional $319/月；协作 $299/月，AI $160 至 $560/月',
        en: 'Free under GPL-2.0+ or 1k watermarked loads/mo; Essential $160/mo ($144 annual), Professional $319/mo; Collaboration $299/mo, AI $160 to $560/mo',
      },
      subline: {
        cn: '付费方案 $160/月起',
        en: 'Paid from $160/mo',
      },
      tone: 'paid',
    },
  },
  {
    editor: 'quill',
    hosting: cell('yes', 'Self-host'),
    license: cell('yes', 'BSD-3'),
    metering: cell('yes', 'None'),
    paidEntry: cell('yes', 'Free'),
  },
  {
    editor: 'superdoc',
    hosting: cell('yes', 'Self-host'),
    license: cell('paid', 'AGPL-3.0', {
      cn: '依赖单独授权的专有 @superdoc/docx-engine',
      en: 'Depends on the separately licensed @superdoc/docx-engine',
    }),
    metering: cell('yes', 'Unlimited', {
      cn: '不限文档与用户，限 1 个授权产品',
      en: 'Unlimited docs and users; 1 licensed product',
    }),
    paidEntry: {
      label: '$0 AGPL-3.0',
      note: {
        cn: 'AGPL-3.0 开源免费；商业 Business $500/月（$6,000/年），不限文档与用户（1 个授权产品），替代 AGPL-3.0',
        en: 'Free under AGPL-3.0; commercial Business $500/mo ($6,000/yr), unlimited docs and users (1 licensed product)',
      },
      subline: {
        cn: '付费方案 $500/月起',
        en: 'Paid from $500/mo',
      },
      tone: 'paid',
    },
  },
];

export const EDITOR_MYTHS: readonly EditorMyth[] = [
  {
    claim: {
      cn: '基于单用户的上游 Slate 0.x',
      en: 'Built on single-user upstream Slate 0.x',
    },
    fact: {
      cn: 'Plate 运行在自研 MIT 运行时（platejs）上：不可变 JSON 节点、显式 read/update 事务、多根文档。',
      en: 'Plate runs on its own MIT runtime (platejs) with immutable JSON nodes, explicit read and update transactions, and multi-root documents.',
    },
    href: '/docs/document-model',
    linkLabel: { cn: '文档模型', en: 'Document Model' },
  },
  {
    claim: {
      cn: '协作编辑：未内置（仅支持单用户）',
      en: 'Collaborative editing: not built-in',
    },
    fact: {
      cn: 'platejs/sync 内置可自托管的 MIT 实时同步，并配套 MIT 修订建议与评论。',
      en: 'platejs/sync ships built-in self-hostable MIT real-time sync, paired with MIT tracked changes and comments.',
    },
    href: '/docs/collaboration',
    linkLabel: { cn: 'Collaboration', en: 'Collaboration' },
  },
  {
    claim: {
      cn: '非无头架构（UI 与编辑器逻辑强耦合）',
      en: 'Headless: no (UI tightly coupled to editor logic)',
    },
    fact: {
      cn: '无头插件不依赖组件库，shadcn UI 复制进你的仓库，源码完全归你所有。',
      en: 'Headless plugins run without any component library, and copied shadcn UI lives in your repo so you own the code.',
    },
    href: '/docs/installation/plate-ui',
    linkLabel: { cn: 'Plate UI', en: 'Plate UI' },
  },
  {
    claim: {
      cn: '自定义 Schema 与命令受限',
      en: 'Limited custom schemas and commands',
    },
    fact: {
      cn: 'definePlugin 声明强类型元素、标记、状态字段与命令，具备完整类型推断。',
      en: 'definePlugin declares typed elements, marks, state fields, and commands with full TypeScript inference.',
    },
    href: '/docs/plugin',
    linkLabel: { cn: 'Plugin', en: 'Plugin' },
  },
];
