import { getDocsTier } from '../pricing.ts';
import {
  cell,
  type EditorMyth,
  type EditorPricingRow,
  type LocalizedText,
} from './types.ts';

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
