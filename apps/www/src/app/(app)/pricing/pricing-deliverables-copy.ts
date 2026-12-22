import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  PRICING_CHECKOUT_FLAGS,
  PRO_SKILL_COUNT,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';

import { formatAnnualPrice } from './pricing-cta';

const SELF_SERVE_CHECKOUT =
  PRICING_CHECKOUT_FLAGS.proStripeHandoff ||
  PRICING_CHECKOUT_FLAGS.businessStripeHandoff;

export const COPY = {
  cn: {
    business: {
      eyebrow: formatAnnualPrice('business', 'cn'),
      gate: {
        description:
          'SecurityKernel 把智能体对锁定章节的写入转为可追踪建议，再为人工决定签名。',
        title: '智能体提议，人来批准',
      },
      moduleLink: `在 Business 文档中查看全部 ${BUSINESS_MODULE_COUNT} 个安全包与 ${BUSINESS_CANARY_COUNT} 项可选检查`,
      moduleStrip: `${BUSINESS_MODULE_COUNT} 个独立安全包 + plate verify CI`,
      securityLink: '1 页安全与采购说明',
      risks: [
        {
          fix: 'Business 在服务端过滤同步帧，受限内容不会到达浏览器或模型。',
          problem: '仅在 UI 中隐藏条款，同步负载仍会把它发给每个客户端。',
          title: '通过同步泄露内容',
        },
        {
          fix: '智能体只获得仅建议权限与修改额度，在提交前由服务端强制执行。',
          problem: '系统提示词挡不住读到恶意文本的智能体改写锁定章节。',
          title: '提示词注入的智能体写入',
        },
        {
          fix: '每次审批都锁定具体修订版，并返回签名回执。',
          problem: '并发编辑可能在审批通过后改动条款。',
          title: '基于过期文本的审批',
        },
      ],
      subtitle: `Business 在你自己的同步服务器上安装 ${BUSINESS_MODULE_COUNT} 个安全模块与 plate verify CI。Plate 永远看不到任何文档。`,
      tiles: {
        redaction: {
          description: '受限区块完全移出同步帧，编号自动重排，不留存在痕迹。',
          title: '在线上脱敏，而不是用 CSS 隐藏',
        },
        verify: {
          description:
            '模拟一次信任边界失守，预览失败的 PR 检查与 SARIF 告警。',
          title: '每个 PR 都运行 plate verify',
        },
      },
      title: '生产环境承受不起的三类文档泄露',
    },
    delivery: {
      heading: '如何开通与交付',
      steps: [
        SELF_SERVE_CHECKOUT
          ? {
              body: '在 /cn/account 完成结账、生成组织 API 密钥并邀请团队 GitHub 开发者。仅使用 Google 账号的管理者也可直接结账并邀请开发者。',
              chip: 'PLATE_API_KEY=pk_plate_…',
              title: '订阅、生成密钥并邀请团队',
            }
          : {
              body: '发送预填的 Pro 或 Business 邮件并按我们的回复完成付款。开通后打开 /cn/account 生成组织 API 密钥并邀请团队 GitHub 开发者。',
              chip: 'PLATE_API_KEY=pk_plate_…',
              title: '邮件下单并在 /cn/account 开通',
            },
        {
          body: '克隆 Space、Paper 或 Agent，或通过 shadcn CLI 将任意 @plate-pro/* 领域包安装到你的仓库。',
          chip: 'npx shadcn@latest add @plate-pro/doc-share',
          title: '克隆模板或添加源码包',
        },
        {
          body: '在自有基础设施运行部署技能，或用三路 plate-upgrade 技能跟进上游更新。零 Plate 托管、零客户 PII。',
          chip: 'plate-deploy-cloudflare · plate-upgrade',
          title: '在自有基础设施部署与升级',
        },
      ],
    },
    pro: {
      browseLink: `在 Pro 文档中浏览全部 ${PRO_SLICE_COUNT} 个模块与 ${PRO_SKILL_COUNT} 个技能`,
      demoGallery: {
        cta: '在线体验 UI',
        heading: '在线体验非模板源码包界面',
        items: [
          {
            demoHref: '/blocks/playbook-demo',
            description: '按法务条款手册审查文本并核对 Word 修订红线。',
            docHref: '/docs/pro/slices/legal-redlines',
            pack: '@plate-pro/legal-redlines',
            title: '法务红线与条款手册',
          },
          {
            demoHref: '/blocks/approvals-demo',
            description: '发布前要求指定审阅人批准并执行写作规则检查。',
            docHref: '/docs/pro/slices/governance',
            pack: '@plate-pro/governance',
            title: '正式审批与合规护栏',
          },
          {
            demoHref: '/blocks/records-demo',
            description: '在表格、看板、日历与精确小数公式台账视图间切换。',
            docHref: '/docs/pro/slices/database-block',
            pack: '@plate-pro/database-block',
            title: '结构化台账与公式视图',
          },
          {
            demoHref: '/blocks/deck-demo',
            description: '将文档转为多主题幻灯片并实时同步演讲者视图。',
            docHref: '/docs/pro/slices/deck',
            pack: '@plate-pro/deck',
            title: '幻灯片演示与同步放映',
          },
          {
            demoHref: '/blocks/board-demo',
            description: '在共享可视化白板上构思并通过智能体编辑图形。',
            docHref: '/docs/pro/slices/board-workspace',
            pack: '@plate-pro/board-workspace',
            title: '可视化白板与空间智能体',
          },
          {
            demoHref: '/blocks/doc-share-demo',
            description: '配置查看/批注权限、过期访客分享链接与版本对比。',
            docHref: '/docs/pro/slices/doc-share',
            pack: '@plate-pro/doc-share',
            title: '分享链接与版本对比',
          },
        ],
        subtitle: '在此在线体验界面；Pro 解锁完整自托管后端源码包与部署技能。',
      },
      docs: '文档',
      earlyPreview: '早期预览',
      eyebrow: formatAnnualPrice('pro', 'cn'),
      packs: (count: number) => `${count} 个模块包`,
      showPacks: '展开模块名',
      prerequisites: {
        heading: '技术栈前提与买方所有权',
        items: [
          {
            body: 'Cloudflare Workers、D1 与 Durable Objects（或 Vercel 前端 + 同步 Worker）。需 Node 22+。',
            title: 'Space 与 Paper',
          },
          {
            body: 'Next.js 16 与 AI SDK，搭配 Cloudflare D1 或 Postgres 持久化。需 Node 22+。',
            title: 'Plate Agent',
          },
          {
            body: 'Space 仓库内含 Expo SDK 58（移动端）与 Electron 45.7（桌面端）；已有 Expo 应用可单装 @plate-pro/mobile-sync。',
            preview: true,
            title: 'Space 跨端伴随应用',
          },
          {
            body: '自带 LLM 密钥、云账号、EAS 凭据与应用签名。零 Plate 托管，零客户 PII。',
            title: '买方自管 · 零 PII',
          },
        ],
      },
      skills: `${PRO_SKILL_COUNT} 个技能`,
      subtitle: `三款可直接克隆的生产级 Web 应用，另含 ${PRO_SLICE_COUNT} 个源码包与 ${PRO_SKILL_COUNT} 个部署技能，按需添加。`,
      templates: [
        {
          bullets: [
            '嵌套页面与数据库',
            'Durable Object 实时同步',
            'AI 对话、评论与修订建议',
          ],
          id: 'space',
          name: 'Plate Space',
          preview: '桌面端与移动端',
          tagline: '运行在 Cloudflare Workers 上的 AI 协作工作区。',
        },
        {
          bullets: [
            '原生 DOM 分页',
            '标尺与页边距',
            '多作者修订与评论',
            'DOCX 往返与 PDF 导出',
          ],
          id: 'paper',
          name: 'Paper',
          tagline: '在浏览器中起草、审阅与导出文档。',
        },
        {
          bullets: [
            'PromptEditor 富文本输入',
            '实时文档、白板、手写与表格',
            'Live Blocks 实时区块',
            '沙箱化 MCP Apps',
          ],
          id: 'agent',
          name: 'Plate Agent',
          tagline: '与智能体对话，并直接编辑它生成的内容。',
        },
      ],
      title: 'Pro 包含什么',
      tryLive: '在线体验',
    },
  },
  en: {
    business: {
      eyebrow: formatAnnualPrice('business', 'en'),
      gate: {
        description:
          'Security Kernel turns an agent write to a locked section into a tracked proposal, then signs the human decision.',
        title: 'Agents propose. People approve.',
      },
      moduleLink: `All ${BUSINESS_MODULE_COUNT} packs & ${BUSINESS_CANARY_COUNT} available checks in Business docs`,
      moduleStrip: `${BUSINESS_MODULE_COUNT} standalone security packs + plate verify CI`,
      securityLink: '1-page Security & Procurement sheet',
      risks: [
        {
          fix: 'Business filters sync frames on the server, so restricted text never reaches the browser or the model.',
          problem:
            'Hiding a clause in the UI still ships it to every client in the sync payload.',
          title: 'Read leaks through sync',
        },
        {
          fix: 'Agents get propose-only grants and edit budgets, enforced on the server before commit.',
          problem:
            'A system prompt cannot stop an agent that reads hostile text from rewriting locked sections.',
          title: 'Prompt-injected agent writes',
        },
        {
          fix: 'Every approval pins the exact revision and returns a signed receipt.',
          problem:
            'A concurrent edit can change a clause after someone already approved it.',
          title: 'Approvals on stale text',
        },
      ],
      subtitle: `Business installs ${BUSINESS_MODULE_COUNT} security modules + plate verify CI on your own sync server. Plate never sees a document.`,
      tiles: {
        redaction: {
          description:
            'Restricted blocks leave the sync frame entirely, and numbering reflows so nothing hints they existed.',
          title: 'Redaction on the wire, not in CSS',
        },
        verify: {
          description:
            'Simulate a broken trust boundary to preview the failing PR check and SARIF alert.',
          title: 'plate verify on every pull request',
        },
      },
      title: "Three document leaks you can't afford in production",
    },
    delivery: {
      heading: 'How provisioning works',
      steps: [
        SELF_SERVE_CHECKOUT
          ? {
              body: 'Complete checkout in /account, mint an org API key, and invite GitHub teammates. A Google-only manager can pay and invite devs without a GitHub account.',
              chip: 'PLATE_API_KEY=pk_plate_…',
              title: 'Subscribe, mint key & invite devs',
            }
          : {
              body: 'Send the prefilled Pro or Business email and complete payment from our reply. Once provisioned, open /account to mint an org API key and invite GitHub teammates.',
              chip: 'PLATE_API_KEY=pk_plate_…',
              title: 'Email checkout & /account setup',
            },
        {
          body: 'Clone Space, Paper, or Plate Agent, or install any @plate-pro/* pack straight into your repo with the shadcn CLI.',
          chip: 'npx shadcn@latest add @plate-pro/doc-share',
          title: 'Clone templates or add packs',
        },
        {
          body: 'Run a self-host deploy skill or keep customized apps current with the 3-way plate-upgrade skill. Zero Plate hosting or customer PII.',
          chip: 'plate-deploy-cloudflare · plate-upgrade',
          title: 'Deploy & upgrade on your infra',
        },
      ],
    },
    pro: {
      browseLink: `Browse all ${PRO_SLICE_COUNT} modules & ${PRO_SKILL_COUNT} skills in Pro docs`,
      demoGallery: {
        cta: 'Try UI demo',
        heading: 'Try non-template pack UIs live',
        items: [
          {
            demoHref: '/blocks/playbook-demo',
            description:
              'Compare contract clauses against a playbook and review Word redlines.',
            docHref: '/docs/pro/slices/legal-redlines',
            pack: '@plate-pro/legal-redlines',
            title: 'Legal redlines & playbooks',
          },
          {
            demoHref: '/blocks/approvals-demo',
            description:
              'Require reviewer sign-off and writing rule checks before publishing.',
            docHref: '/docs/pro/slices/governance',
            pack: '@plate-pro/governance',
            title: 'Formal approvals & guardrails',
          },
          {
            demoHref: '/blocks/records-demo',
            description:
              'Switch across tables, boards, calendars, and calculated formula ledgers.',
            docHref: '/docs/pro/slices/database-block',
            pack: '@plate-pro/database-block',
            title: 'Records & calculated ledgers',
          },
          {
            demoHref: '/blocks/deck-demo',
            description:
              'Turn documents into themed slide decks with live presenter sync.',
            docHref: '/docs/pro/slices/deck',
            pack: '@plate-pro/deck',
            title: 'Slide decks & presenter sync',
          },
          {
            demoHref: '/blocks/board-demo',
            description:
              'Sketch on a shared canvas and edit shapes through a spatial agent.',
            docHref: '/docs/pro/slices/board-workspace',
            pack: '@plate-pro/board-workspace',
            title: 'Visual board & spatial agent',
          },
          {
            demoHref: '/blocks/doc-share-demo',
            description:
              'Configure viewer and commenter roles, expiring guest links, and diffs.',
            docHref: '/docs/pro/slices/doc-share',
            pack: '@plate-pro/doc-share',
            title: 'Share links & version compare',
          },
        ],
        subtitle:
          'Try the UI live here; Pro unlocks the full self-hosted backend pack and deploy skill.',
      },
      docs: 'Docs',
      earlyPreview: 'Early preview',
      eyebrow: formatAnnualPrice('pro', 'en'),
      packs: (count: number) => `${count} packs`,
      showPacks: 'Show pack names',
      prerequisites: {
        heading: 'Stack prerequisites & ownership',
        items: [
          {
            body: 'Cloudflare Workers, D1, and Durable Objects (or Vercel frontend + sync Worker). Node 22+.',
            title: 'Space & Paper',
          },
          {
            body: 'Next.js 16 + AI SDK, with Cloudflare D1 or Postgres persistence. Node 22+.',
            title: 'Plate Agent',
          },
          {
            body: 'Expo SDK 58 (mobile) and Electron 45.7 (desktop) in Space, or standalone @plate-pro/mobile-sync.',
            preview: true,
            title: 'Space companions',
          },
          {
            body: 'Buyer-owned LLM keys, cloud accounts, EAS credentials, and app signing. Zero Plate hosting or PII.',
            title: 'Buyer-owned · Zero PII',
          },
        ],
      },
      skills: `${PRO_SKILL_COUNT} skills`,
      subtitle: `Three production web apps to clone, plus ${PRO_SLICE_COUNT} source packs and ${PRO_SKILL_COUNT} deploy and upgrade skills you add as needed.`,
      templates: [
        {
          bullets: [
            'Nested pages & databases',
            'Durable Object real-time sync',
            'AI chat, comments & suggestions',
          ],
          id: 'space',
          name: 'Plate Space',
          preview: 'Desktop & mobile',
          tagline: 'AI workspace on Cloudflare Workers.',
        },
        {
          bullets: [
            'Native DOM pagination',
            'Ruler & page margins',
            'Suggestions & comments',
            'DOCX round-trip & PDF export',
          ],
          id: 'paper',
          name: 'Paper',
          tagline: 'Draft, review, and export documents.',
        },
        {
          bullets: [
            'Rich PromptEditor input',
            'Live docs, boards, ink & tables',
            'Live Blocks',
            'Sandboxed MCP Apps',
          ],
          id: 'agent',
          name: 'Plate Agent',
          tagline: 'Chat with an agent and edit its work.',
        },
      ],
      title: 'What ships with Pro',
      tryLive: 'Try live',
    },
  },
} as const;
