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

export function getEditorName(id: EditorId) {
  return EDITORS.find((editor) => editor.id === id)?.name ?? id;
}

export const EDITOR_COMPARISON_FILTERS: ReadonlyArray<{
  editors: readonly EditorId[];
  id: EditorComparisonFilterId;
  label: LocalizedText;
}> = [
  {
    editors: [
      'tiptap',
      'blocknote',
      'lexical',
      'slate',
      'tinymce',
      'ckeditor',
      'quill',
      'superdoc',
    ],
    id: 'all',
    label: { cn: '全部 8 款', en: 'All 8' },
  },
  {
    editors: ['tiptap', 'blocknote', 'lexical', 'slate', 'quill'],
    id: 'react-oss',
    label: { cn: 'React 与开源', en: 'React & OSS' },
  },
  {
    editors: ['tiptap', 'blocknote', 'tinymce', 'ckeditor', 'superdoc'],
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

const CN_LABELS: Record<string, string> = {
  '3rd-party': '第三方',
  Basic: '基础',
  'Break only': '仅分页符',
  'Built-in': '内置',
  'BYO UI': '自建 UI',
  'Closed core': '闭源核心',
  'Cloud caps': '云端限额',
  'Cloud or self-host': '云或自托管',
  'Cloud-first': '云优先',
  'Core API': '核心 API',
  DIY: '自建',
  'Docs + dev seats': '文档 + 开发席位',
  'DOCX-first': 'DOCX 优先',
  'Editor loads': '按加载量',
  Flat: '固定价',
  'Flat per org': '按组织固定',
  Free: '免费',
  Hidden: '不开放',
  'HTML only': '仅 HTML',
  'In-place': '原地编辑',
  'Load caps': '加载计量',
  'Low-level': '底层',
  'MCP (AGPL)': 'MCP (AGPL)',
  'MIT / Paid': 'MIT / 付费',
  'MIT server': 'MIT 服务端',
  None: '无',
  Paid: '付费',
  'Paid add-on': '付费附加',
  'Paid kits': '付费套件',
  'PDF export': 'PDF 导出',
  Plugins: '插件',
  'React only': '仅 React',
  'Self-host': '自托管',
  'Self-host, zero PII': '自托管，零 PII',
  Themed: '主题化',
  Themes: '主题',
  Unlimited: '不限量',
  Widgets: '组件',
  'Word layout': 'Word 排版',
  'Word tables': 'Word 表格',
  'Word UI': 'Word 界面',
  Yes: '支持',
  'Yjs / Cloud': 'Yjs / 云',
  'Yjs plugin': 'Yjs 插件',
  'Zero PII': '零 PII',
};

export function localizeEditorComparisonLabel(
  label: string,
  locale: EditorComparisonLocale = 'en'
) {
  if (locale === 'en') return label;

  return (CN_LABELS[label] ?? label)
    .replaceAll('/mo', '/月')
    .replaceAll('/yr', '/年');
}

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
  cells: EditorCells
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
        cell('yes', 'Zero PII'),
        cell('partial', 'Cloud caps'),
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
        cell('paid', 'Paid kits'),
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
          cell('yes', 'Plite'),
          cell('yes', 'ProseMirror'),
          cell('partial', 'Hidden'),
          cell('yes', 'Core API'),
          cell('partial', 'Low-level'),
          cell('partial', 'Plugins'),
          cell('partial', 'MVC'),
          cell('partial', 'Blots'),
          cell('paid', 'Closed core'),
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
        cell('partial', 'Yjs / Cloud'),
        cell('yes', 'Yjs'),
        cell('partial', 'Yjs plugin'),
        cell('partial', '3rd-party'),
        no,
        cell('paid', '$299/mo'),
        cell('partial', '3rd-party'),
        cell('partial', 'Yjs (AGPL)'),
      ]),
      row('tracked-changes', { cn: '修订追踪', en: 'Tracked changes' }, [
        cell('yes', 'MIT'),
        cell('paid', 'Paid add-on'),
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
          cell('paid', 'Paid add-on'),
          cell('paid', '$195/mo'),
          cell('partial', 'DIY'),
          cell('partial', 'DIY'),
          cell('paid', '$79/mo'),
          cell('paid', '$160+/mo'),
          no,
          cell('partial', 'MCP (AGPL)'),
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
          cell('yes', 'MIT'),
          cell('partial', 'DIY'),
          cell('partial', 'HTML only'),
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
          cell('paid', '$195/mo', {
            cn: '多栏属于 XL 包',
            en: 'Multi-column is an XL package',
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
        [cell('yes', 'MIT'), no, no, no, no, no, no, no, no]
      ),
      row('frameworks', { cn: '非 React 框架', en: 'Non-React frameworks' }, [
        cell('partial', 'React + WV', {
          cn: 'React 客户端、Node/RSC 编解码器、移动端 WebView 桥接',
          en: 'React client, Node/RSC codecs, mobile WebView bridge',
        }),
        cell('yes', 'Yes'),
        cell('partial', 'React only'),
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

export const EDITOR_PRICING_COLUMNS: ReadonlyArray<{
  id: 'hosting' | 'license' | 'metering' | 'paidEntry';
  label: LocalizedText;
}> = [
  { id: 'license', label: { cn: '开源协议', en: 'OSS license' } },
  { id: 'paidEntry', label: { cn: '付费起价', en: 'Paid entry' } },
  { id: 'metering', label: { cn: '计量 / 席位', en: 'Metering / seats' } },
  { id: 'hosting', label: { cn: '托管', en: 'Hosting' } },
];

export const EDITOR_PRICING_ROWS: readonly EditorPricingRow[] = [
  {
    editor: 'plate',
    hosting: cell('yes', 'Self-host, zero PII'),
    license: cell('yes', 'MIT'),
    metering: cell('yes', 'Flat per org', {
      cn: '1 个组织不限开发者与自有应用；不含 OEM/客户分发',
      en: '1 org, unlimited devs and own apps; no OEM/client redistribution',
    }),
    paidEntry: cell('yes', 'Pro $1,490/yr', {
      cn: '可选按年授权（无月付）。v2 Beta 价：Pro $1,490/年（折合 $124/月），Business $4,990/年（折合 $416/月），已安装代码永久回退，抢先体验',
      en: 'Optional annual license (no monthly plan). v2 Beta rates: Pro $1,490/yr ($124/mo equiv), Business $4,990/yr ($416/mo equiv), perpetual fallback on installed code, early access',
    }),
  },
  {
    editor: 'tiptap',
    hosting: cell('partial', 'Cloud or self-host'),
    license: cell('yes', 'MIT core'),
    metering: cell('paid', 'Docs + dev seats', {
      cn: '500 / 5k / 50k 云文档，2 / 5 / 10 名开发者，额外 $49/开发者/月',
      en: '500 / 5k / 50k cloud docs, 2 / 5 / 10 devs, +$49/dev/mo',
    }),
    paidEntry: cell('paid', '$59/mo', {
      cn: 'Start $59/月 (年付 $49)，Team $179/月，Business $1,199/月；Tracked Changes 与 AI Toolkit 单独议价',
      en: 'Start $59/mo ($49 annual), Team $179/mo, Business $1,199/mo; Tracked Changes and AI Toolkit custom',
    }),
  },
  {
    editor: 'blocknote',
    hosting: cell('yes', 'Self-host'),
    license: cell('partial', 'MPL-2.0 / GPL-3.0', {
      cn: '核心 MPL-2.0，XL 包 GPL-3.0',
      en: 'Core MPL-2.0, XL packages GPL-3.0',
    }),
    metering: cell('yes', 'Flat'),
    paidEntry: cell('paid', '$195/mo', {
      cn: 'Business $195/月 ($2,340/年)，XL 商业授权：AI、多栏、PDF/DOCX/ODT/Email 导出',
      en: 'Business $195/mo ($2,340/yr) for the commercial XL license: AI, multi-column, PDF/DOCX/ODT/Email export',
    }),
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
    paidEntry: cell('paid', '$79/mo', {
      cn: 'Essential 年付 $79/月，Professional 年付 $145/月',
      en: 'Essential $79/mo annual, Professional $145/mo annual',
    }),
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
    paidEntry: cell('paid', '$160/mo', {
      cn: 'Essential $160/月 (年付 $144)，Professional $319/月；协作 $299/月，AI $160 至 $560/月',
      en: 'Essential $160/mo ($144 annual), Professional $319/mo; Collaboration $299/mo, AI $160 to $560/mo',
    }),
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
    metering: cell('yes', 'Unlimited'),
    paidEntry: cell('paid', '$500/mo', {
      cn: 'Business $500/月 ($6,000/年)，不限文档与用户，替代 AGPL-3.0',
      en: 'Business $500/mo ($6,000/yr), unlimited docs and users, replaces AGPL-3.0',
    }),
  },
];

export const EDITOR_MYTHS: readonly EditorMyth[] = [
  {
    claim: {
      cn: '基于上游 Slate 0.x',
      en: 'Built on upstream Slate 0.x',
    },
    fact: {
      cn: 'Plate 运行在自研 MIT 运行时 Plite 上：不可变 JSON 节点、显式 read/update 事务、多根文档。',
      en: 'Plate runs on Plite, its own MIT runtime with immutable JSON nodes, explicit read and update transactions, and multi-root documents.',
    },
    href: '/docs/plite/why-this-fork',
    linkLabel: { cn: 'Why Plite', en: 'Why Plite' },
  },
  {
    claim: {
      cn: '仅支持单用户，无内置协作',
      en: 'Single-user only, no built-in collaboration',
    },
    fact: {
      cn: 'platejs/sync 提供可自托管的 MIT 实时同步，并配套 MIT 修订建议与评论。',
      en: 'platejs/sync ships self-hostable MIT real-time sync, paired with MIT suggestions and comments.',
    },
    href: '/docs/collaboration',
    linkLabel: { cn: 'Collaboration', en: 'Collaboration' },
  },
  {
    claim: {
      cn: 'UI 与编辑器逻辑强耦合',
      en: 'Tightly coupled UI and editor logic',
    },
    fact: {
      cn: '无头插件不依赖组件库，shadcn UI 复制进你的仓库，源码归你所有。',
      en: 'Headless plugins run without a component library, and shadcn UI copies into your repo so you own the code.',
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

export function localizeDocsHref(
  href: string,
  locale: EditorComparisonLocale = 'en'
) {
  return locale === 'cn' && href.startsWith('/docs') ? `/cn${href}` : href;
}

const MARKDOWN_COPY = {
  cn: {
    capability: '能力',
    editor: '编辑器',
    fact: '当前事实',
    key: '图例',
    notes: '说明',
    outdated: '过时说法',
  },
  en: {
    capability: 'Capability',
    editor: 'Editor',
    fact: 'Current fact',
    key: 'Key',
    notes: 'Notes',
    outdated: 'Outdated claim',
  },
} as const;

function toneWord(tone: EditorComparisonTone, locale: EditorComparisonLocale) {
  const entry = EDITOR_COMPARISON_TONES.find((item) => item.tone === tone);

  return entry ? entry.markdown[locale] : tone;
}

function escapeCell(text: string) {
  return text.replaceAll('|', '\\|');
}

function renderCellMarkdown(
  value: EditorComparisonCell,
  locale: EditorComparisonLocale
) {
  const word = toneWord(value.tone, locale);
  const label = localizeEditorComparisonLabel(value.label, locale);

  return escapeCell(label ? `${label} (${word})` : word);
}

function renderToneKeyMarkdown(locale: EditorComparisonLocale) {
  const keys = EDITOR_COMPARISON_TONES.map(
    (item) => `\`${item.markdown[locale]}\` ${item.label[locale]}`
  );

  return `${MARKDOWN_COPY[locale].key}: ${keys.join(', ')}.`;
}

function tableRow(cells: readonly string[]) {
  return `| ${cells.join(' | ')} |`;
}

export function renderEditorComparisonMatrixMarkdown(
  locale: EditorComparisonLocale = 'en'
) {
  const copy = MARKDOWN_COPY[locale];
  const lines = [renderToneKeyMarkdown(locale), ''];
  const notes: string[] = [];

  for (const group of EDITOR_COMPARISON_GROUPS) {
    lines.push(
      `**${group.label[locale]}**`,
      '',
      tableRow([copy.capability, ...EDITORS.map((editor) => editor.name)]),
      tableRow(['---', ...EDITORS.map(() => '---')])
    );

    for (const item of group.rows) {
      lines.push(
        tableRow([
          escapeCell(item.label[locale]),
          ...EDITORS.map((editor) =>
            renderCellMarkdown(item.cells[editor.id], locale)
          ),
        ])
      );

      for (const editor of EDITORS) {
        const { note } = item.cells[editor.id];

        if (note) {
          notes.push(
            `- ${editor.name}, ${item.label[locale]}: ${note[locale]}`
          );
        }
      }
    }

    lines.push('');
  }

  if (notes.length > 0) {
    lines.push(`${copy.notes}:`, '', ...notes, '');
  }

  return lines.join('\n').trim();
}

export function renderEditorPricingComparisonMarkdown(
  locale: EditorComparisonLocale = 'en'
) {
  const copy = MARKDOWN_COPY[locale];
  const lines = [
    renderToneKeyMarkdown(locale),
    '',
    tableRow([
      copy.editor,
      ...EDITOR_PRICING_COLUMNS.map((column) => column.label[locale]),
    ]),
    tableRow(['---', ...EDITOR_PRICING_COLUMNS.map(() => '---')]),
  ];
  const notes: string[] = [];

  for (const item of EDITOR_PRICING_ROWS) {
    const name = getEditorName(item.editor);

    lines.push(
      tableRow([
        `**${name}**`,
        ...EDITOR_PRICING_COLUMNS.map((column) =>
          renderCellMarkdown(item[column.id], locale)
        ),
      ])
    );

    for (const column of EDITOR_PRICING_COLUMNS) {
      const { note } = item[column.id];

      if (note) {
        notes.push(`- ${name}, ${column.label[locale]}: ${note[locale]}`);
      }
    }
  }

  lines.push('', `${copy.notes}:`, '', ...notes);

  return lines.join('\n');
}

export function renderEditorMythsComparisonMarkdown(
  locale: EditorComparisonLocale = 'en'
) {
  const copy = MARKDOWN_COPY[locale];

  return EDITOR_MYTHS.map(
    (myth) =>
      `- ${copy.outdated}: "${myth.claim[locale]}". ${copy.fact}: ${myth.fact[locale]} See [${myth.linkLabel[locale]}](${localizeDocsHref(myth.href, locale)}).`
  ).join('\n');
}
