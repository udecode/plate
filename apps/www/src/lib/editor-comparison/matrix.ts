import { cell, type EditorComparisonGroup, no, row } from './types.ts';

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
            cn: '核心白板（platejs/labs/board）、演示投影（platejs/labs/deck）与墨迹（platejs/labs/ink）均为 MIT；Pro 另提供可选的空间 AI 工具、Durable Object 演示房间与 .pptx/PDF 服务端导出',
            en: 'Core whiteboard (platejs/labs/board), slide projection (platejs/labs/deck), and ink (platejs/labs/ink) are MIT; Pro adds optional spatial AI tools, Durable Object presenter rooms, and .pptx/PDF server export',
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
