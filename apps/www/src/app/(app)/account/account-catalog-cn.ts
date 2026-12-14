import {
  BUSINESS_CANARY_COUNT,
  type BusinessCanaryId,
  type BusinessModuleName,
  type BusinessSkillName,
  type ProSkillName,
  type ProSliceName,
  type ProTemplateItem,
} from './account-catalog';

export const PRO_TEMPLATE_DESC_CN: Readonly<
  Record<ProTemplateItem['name'], string>
> = {
  agent:
    '基于 Next.js 16 和 AI SDK v7 的独立 Web 应用，内含 PromptEditor、实时文档、白板、手写和表格产物，支持 Better Auth、D1 存储与 Durable Object 同步。',
  paper: '独立的 Web 文档审阅应用，支持分页、修订建议、页边评论和 DOCX 往返。',
  space:
    '运行在 Cloudflare Workers 上的 TanStack Start 协作 Web 工作区（D1 存储、Durable Objects 实时同步）。仓库同时包含早期预览版桌面端（Electron 45.7 轻量包装器，支持原生菜单、多窗口、自定义 macOS 标题栏、@electron/fuses 与 space:// 深度链接）与移动端（Expo SDK 58 伴随应用，内置离线 SQLite、Better Auth、Face ID 锁定、Durable Object 同步、离线 Plate WebView 编辑器、区块插入面板、嵌套子页面树与 Ask AI），签名、EAS 与更新源由买家自管。',
};

export type ProSliceCopyCn = {
  description: string;
  infra: string;
  title: string;
};

export const PRO_SLICE_COPY_CN: Readonly<Record<ProSliceName, ProSliceCopyCn>> =
  {
    'agent-runtime': {
      description:
        '自托管 Cloudflare Worker 套件，整合实时智能体文档产物与按轮次检查点回退、基于 D1/Postgres 的项目指令与可溯源记忆（含无痕零持久化模式与线程分支），以及自定义智能体技能、定时任务、Always Ask 审批与加密连接器密钥库。',
      infra: 'Cloudflare Workers + D1（记忆支持 Postgres）+ Cron 触发器',
      title: '智能体产物、记忆与自动化',
    },
    'agent-starter': {
      description:
        '开箱即用的 Next.js 16 + AI SDK v7 智能体工作区套件：D1/Postgres 原子持久化、Upstash 限流、默认拒绝认证、实时同步令牌、多问题人工确认与升级生成器。',
      infra: 'Next.js 16（Cloudflare Workers + D1/DO 或 Vercel + Postgres）',
      title: 'Plate Agent 入门套件',
    },
    'board-workspace': {
      description:
        '可视化白板工作区，内置 7 种图形类型、受限空间智能体工具、按查看者隔离的叠层同步与对话画布 D1 Worker。',
      infra: '浏览器 + Cloudflare DO 房间（可选 AI 智能体）',
      title: '白板工作区与空间智能体',
    },
    'collab-do': {
      description:
        '支持休眠的 Cloudflare Durable Object 文档房间，集成 SQLite 存储、防抖 D1 投影、签名令牌、MCP 端点、零知识 E2EE 盲中继、Workspace Shape 部分同步、Ink 手写 AI 审阅闭环与默认拒绝的实时评论同步。',
      infra: 'Cloudflare Workers + Durable Objects（SQLite）+ D1',
      title: 'Cloudflare DO 协作、MCP 与手写房间',
    },
    connectors: {
      description:
        '外部集成套件，包含实时智能卡片 OAuth 连接器（GitHub、Linear、HubSpot 与 Salesforce，支持受控写回与 Webhook 验签），以及支持 Notion、Confluence、GitBook 与 Mintlify 的批量工作区迁移与 R2 资源转存 Worker。',
      infra: 'Cloudflare Workers + D1 + R2 + OAuth 凭据',
      title: '智能卡片连接器与工作区迁移器',
    },
    'database-block': {
      description:
        '结构化数据套件，整合 12 种视图（表格、看板、卡片、列表、时间线、日历、画廊、透视、图表、仪表盘、动态与地图）、精确小数公式引擎、AI 自动填充、多源关联视图、CSV/XLSX 表格导入导出，以及基于 Cloudflare D1 的超级标签 .base JSON1 查询与游标分页。',
      infra: 'Cloudflare Worker（D1）+ DO 房间',
      title: '数据库区块、记录与超级标签',
    },
    deck: {
      description:
        '将 Plate 文档编译为幻灯片，内置 4 套主题、独立 HTML 演示文稿、多比例 PDF、原生 .pptx 导出、品牌规范提取与 DO 演讲者同步房间。',
      infra: 'Cloudflare Worker + Durable Object + Browser Rendering（PDF）',
      title: '幻灯片编译器与演讲者房间',
    },
    'deep-research': {
      description:
        '独立 Cloudflare Worker、D1 可恢复检查点存储与 Cron 定时触发器，支持可编辑研究计划、Effort/Persistent 预算上限、BYO Tavily/Exa/Brave/Firecrawl/MCP 搜索适配器、SSRF 校验抓取与可核验 Plate 引用。',
      infra: 'Cloudflare Workers + D1 + Cron 触发器',
      title: '深度研究可恢复 Worker',
    },
    'doc-share': {
      description:
        '独立 Cloudflare Worker 与 DO 房间令牌服务，支持查看/批注/编辑角色权限、过期访客分享链接、服务端禁止导出门禁、评论任务、命名版本历史、双文档对比与 Paper/Space 客户端。',
      infra: 'Cloudflare Workers + D1 + Durable Object 房间令牌',
      title: '分享链接、评论任务与版本对比',
    },
    'doc-voice': {
      description:
        '语音与音频套件，整合无机器人浏览器/Electron 会议采集（零留存 R2 音频销毁 Worker 及可溯源 EmailPress/Deck 后续包）与按受众隔离的文档朗读、双人音频概览、段落同步字幕及 BYOK TTS 流式播放。',
      infra: 'Cloudflare Workers + D1 + 私有/零留存 R2 + BYOK ASR/TTS',
      title: '会议纪要与文档音频 Worker',
    },
    'docs-press': {
      description:
        '发布排版套件，整合 /llms.txt、Markdown、打印 HTML、Typst 与 Gotenberg/Browser Rendering PDF 导出、BibTeX/CSL-JSON 多目标引文编译、组织级构建块与下拉预设及风格迁移，以及 EmailPress 网页/邮件双端发布器。',
      infra:
        'Cloudflare Worker + D1 + Browser Rendering / Gotenberg / Typst + Resend API',
      title: '文档发布、引文、构建块与邮件',
    },
    governance: {
      description:
        '文档治理套件，整合锁不变式 CODEOWNERS 法定人数审批与时效巡检、修订版锁定的停顿步骤流程引擎、抗绕过合规护栏（Vale、LanguageTool 与可溯源 LLM 检查），以及冻结态锁定模板与 CSV 批量套打。',
      infra: 'Cloudflare Worker + D1 + Cron 触发器',
      title: '审批、流程、合规护栏与模板',
    },
    'legal-redlines': {
      description:
        '法务审阅套件，整合受众分级文档投影、PII 检测与交易对手子房间、带无标记 DOCX 重锚定与 SHA-256 红线回执的版本化条款手册，以及 Word .docx 修订导入与审阅助手。',
      infra: 'Cloudflare Worker / DO 子房间或 Node.js',
      title: '分级披露、条款手册与 Word 红线',
    },
    'live-blocks': {
      description:
        '47 个 Plate 风格垂直场景组件、零 JS 服务端渲染器、SpecStream 流式/视觉/解说包 Worker、冲突安全操作以及 Records、Board 与 MCP 绑定。',
      infra: 'Cloudflare Worker + D1（可选视觉大模型）',
      title: '生成式 UI Live Blocks 专业版与 Worker',
    },
    'mcp-apps': {
      description:
        '独立 Cloudflare Worker 跨源沙箱代理（sandbox.<domain>），面向 MCP Apps 微件，提供签名启动令牌、编译后的 HTTP CSP 策略头与主题同步。',
      infra: 'Cloudflare Worker（sandbox.<domain>）',
      title: 'MCP Apps 跨源沙箱代理',
    },
    'mobile-sync': {
      description:
        '将独立的无头 SDK 接入已有 Expo 应用，添加 SQLite 文档缓存和离线同步队列。',
      infra: 'Expo + react-native-webview + Cloudflare DO',
      title: '移动端离线同步 SDK（Expo / WebView）',
    },
    'playwright-suite': {
      description:
        '16 套可直接运行的 Playwright 浏览器验证套件（共 17 个交付文件，含指南），覆盖输入、IME 组合输入、斜杠菜单、表格、双标签页同步、手写批注、文档分享、Page Chrome、构建块、文档音频、智能体记忆与自动化、深度研究、本地同步、超级标签、迁移器与移动端视口。',
      infra: 'Playwright 测试运行器（本地或 CI）',
      title: 'Playwright UI 与 IME 验证套件',
    },
    'vault-git': {
      description:
        '本地优先知识库与 Git 套件，整合 16 工具多知识库 MCP 服务器与 ACP 桥接（含 CloudSafe 记忆检索）、按源码位置最小化 diff 的 GitHub/GitLab 同步、多文档分支审阅收件箱与 MCP 钩子，以及零知识 E2EE 加密备份与 M-of-N 离线恢复 CLI。',
      infra: 'Cloudflare Workers + D1/R2 + GitHub/GitLab + 本地 Node/Bun CLI',
      title: '知识库 MCP、GitSync、分支审阅与 E2EE',
    },
    'workspace-ai': {
      description:
        '工作区 AI 套件，整合伴随对话抽屉、定时 AI 任务与 AI Block 刷新提案（含共享弹窗按页授权）、多数据源 @ 上下文注册表、带非信任数据封装的服务端提及展开器与参数化命令运行器。',
      infra: 'Cloudflare Workers + D1 + Cron 触发器',
      title: '工作区 AI、上下文标签与命令栏',
    },
    'workspace-graph': {
      description:
        '跨文档图谱套件，整合带 Durable Object 扇出的双向同步区块与 Loop 组件、仅存位置的 D1 反向链接索引（含环路受限嵌入与引用漂移扫描），以及 3 层嵌套文档标签页与多标签 Markdown / /llms.txt 导出。',
      infra: 'Cloudflare Worker + D1 + Durable Object 扇出',
      title: '同步区块、反向链接与文档标签页',
    },
  };

export const PRO_SKILL_DESC_CN: Readonly<Record<ProSkillName, string>> = {
  'plate-deploy-cloudflare':
    '提供 18 个与功能包一一对应的部署脚本，一键部署 Cloudflare Workers、Durable Objects、D1、R2、Cron 触发器与 Browser Rendering 并运行在线冒烟验证。',
  'plate-deploy-expo':
    '将 @plate-pro/mobile-sync 无头离线同步 SDK 接入你的 Expo + react-native-webview 应用，校验原生桥接，并使用你自己的 EAS 凭据与签名配置构建流程。',
  'plate-deploy-vercel':
    '将 Next.js Plate 前端部署到 Vercel，并配套 Cloudflare DO 或 Postgres WebSocket 同步旁路服务。',
  'plate-upgrade':
    '结合三方 plate sync、codemod、迁移脚本与 Playwright 验证，跨版本平滑升级定制后的 Plate 应用。',
};

export const BUSINESS_MODULE_COPY_CN: Readonly<
  Record<BusinessModuleName, ProSliceCopyCn>
> = {
  'agent-security': {
    description:
      '基于核心内核的可组合 withAgentSecurity(policy) 扩展，覆盖 agent-starter、agent-workspace、composer、context-chips、agent-memory、agent-automations、deep-research、live-blocks 与 mcp-apps。Plate Agent 引入核心 + Agent 扩展。',
    infra: '自托管 Cloudflare Workers / Node.js / VPC 同步服务器',
    title: '智能体安全包',
  },
  'compliance-pdf': {
    description:
      '零网络 PDF 导出服务：不可逆脱敏、防 SSRF 媒体内联、离线 Chromium 或 Typst 渲染、取证水印、元数据清理与 SHA-256 签名证明。',
    infra: '自托管 Cloudflare Worker / Playwright / Typst（零外网出站）',
    title: '合规 PDF 导出服务',
  },
  'records-security': {
    description:
      '基于核心内核的可组合 withRecordsSecurity(policy) 扩展，覆盖记录字段 ACL、关联汇总、角色门户、行所有者、行自动化、隔离 CSV/XLSX 导入导出、AI 自动填充防火墙与工作区超级标签模式锁。',
    infra: '自托管 Cloudflare Workers / Node.js / VPC 同步服务器',
    title: '记录与数据库安全包',
  },
  'security-kernel': {
    description:
      '核心可组合 createPlateSecurity(policy, ...extensions) 内核（约 0.9 MB 源码，同步 Worker 零第三方依赖），覆盖线上与作用域镜头脱敏、光栅图像脱敏、doc-share、评论、审批、工作区查询、审计证据导出、Core 配置就绪校验、SIEM 流式传输（JSONL、Datadog、Splunk HEC、OCSF）、IPv4/IPv6 CIDR 白名单、独立 export-clean 入口及公共存储/SSRF/Webhook 辅助层。Space 与 Paper 仅需核心包。',
    infra: '自托管 Cloudflare Workers / Node.js / VPC 同步服务器',
    title: '安全内核（核心）',
  },
  'security-proof': {
    description: `覆盖全部 4 个可组合安全包与合规 PDF 的 ${BUSINESS_CANARY_COUNT} 项自动化安全防泄漏测试套件，以及接入 26 个 plate verify CI 套件的 PlateSecurityProfile 校验器。`,
    infra: '本地运行器或 GitHub Actions / CI',
    title: `安全验证包（${BUSINESS_CANARY_COUNT} 项金丝雀）`,
  },
  'vertical-security': {
    description:
      '基于核心内核的可组合 withVerticalSecurity(policy) 扩展，覆盖治理、合规护栏、条款手册、流程、模板、工作区同步与文件、Markdown 知识库、GitSync、E2EE 恢复、docs-feed、print-chrome、幻灯片、文档音频、引文、EmailPress、风格迁移、白板、智能卡片、语音合规、工作区迁移、同步组件、来源、标签页、按页 AI 授权、AI 区块与 Ink-Loop。',
    infra: '自托管 Cloudflare Workers / Node.js / VPC 同步服务器',
    title: '垂直场景安全包',
  },
};

export const BUSINESS_SKILL_COPY_CN: Readonly<
  Record<BusinessSkillName, { description: string; title: string }>
> = {
  'plate-security-hardening': {
    description: `对照全部 ${BUSINESS_CANARY_COUNT} 项安全金丝雀，审计并加固自托管 Plate 同步服务器、智能体沙箱、ACL 边界与合规 PDF 导出。`,
    title: 'Plate 安全加固技能',
  },
};

export const BUSINESS_CANARY_TITLES_CN: Readonly<
  Record<BusinessCanaryId, string>
> = {
  'agent-artifact-workspace-security':
    '智能体产物章节锁、托管策略上限、零存在性泄露分享与签名回执',
  'agent-automations-firewall':
    '无人值守自动化防火墙：Always Ask 暂停与一次性审批恢复、组织策略锁、触发时 ACL 重检与签名审计',
  'agent-composer-security': '智能体输入器技能、DLP 与操控回执',
  'agent-confinement': '仅建议模式智能体写入隔离',
  'agent-memory-firewall-taint-isolation-incognito-gdpr':
    '智能体记忆防投毒、项目与租户隔离、无痕模式零持久化与 GDPR 遗忘签名回执',
  'agent-starter-trust-boundary': '智能体入门套件租户、人工确认与交接边界',
  'agent-workspace-trust-kernel': '智能体工作区信任内核与托管策略',
  'ai-block-prompt-injection-and-cloudsafe-egress':
    'AI Block 提示词注入防护、隐私出站拦截、受众隔离与签名回执',
  'artifact-ux-share-remix-security':
    '产物设计令牌锁、零泄露分享/二创分支与签名分叉回执',
  'authorized-sources-backlinks': '授权来源与反向链接隔离',
  'board-overlay-isolation': '白板叠层隔离与画框锁定',
  'citation-corpus-grounding': '引文语料溯源与伦理隔离墙',
  'comment-governance': '评论治理与脱敏过滤',
  'compliance-pdf': '零网络合规 PDF 导出',
  'context-chips-command-bar': '上下文标签与命令栏权限范围',
  'deck-redaction': '幻灯片演示文稿脱敏',
  'deep-research-egress-firewall':
    '深度研究出站防火墙：域名白名单、逐跳 SSRF/DNS 防护、机密污点 DLP、引用核验与签名审计',
  'doc-audio-redaction-cache-cloudsafe-and-receipt':
    '文档音频 TTS 前脱敏、标签页 ACL 投影、缓存实时重投影与签名回执',
  'doc-share-commenter-fence-link-expiry-and-export-gate':
    '角色权限分享链接、批注者仅建议围栏、链接撤销踢出、服务端禁止导出与零泄露版本/对比 ACL',
  'document-tabs-acl': '文档标签页 ACL 隔离',
  'e2ee-recovery-escrow-revocation-and-opacity':
    '主权 E2EE 受托人托管、职责分离设备吊销、加密归档零明文与签名回执',
  'emailpress-paywall-and-broadcast-isolation': 'EmailPress 付费墙与群发隔离',
  'enrichment-firewall-and-linked-view-redaction':
    'AI 自动填充列级权限范围、费用上限与脱敏关联视图',
  'formal-approvals-governance': '正式审批与签名回执',
  'format-transfer-canary-bleed-and-org-block-lock':
    '仅结构样式蓝图隔离、示例金丝雀防泄漏防火墙、组织构建块与下拉预设职责分离锁、状态标签准入围栏与签名 WORM 回执',
  'gitsync-premerge-security': 'Git/MDX 合并前安全门禁',
  'guardrail-enforcement': '合规护栏实时拦截',
  'immutable-audit-chain': '不可篡改 WORM 审计链',
  'ink-loop-review-gate': 'Ink-Loop 手写审阅门禁',
  'live-blocks-security': 'Live Blocks 准入、脱敏投影与回执',
  'markdown-vault-cloudsafe-and-authority-lock':
    'Markdown 知识库 CloudSafe 隐私闸门、目录权威锁与嵌入 ACL',
  'mcp-apps-security':
    'MCP Apps 组织不放松 CSP、ui:// 固定、可见性防火墙、外链守卫、Spotlighting 与签名回执',
  'multi-agent-room': '多智能体协作房间隔离',
  'mutation-budgets': '智能体修改额度限制',
  'playbook-ethical-wall-and-clause-lock': '条款手册锁定与伦理隔离墙',
  'press-redaction': '发布文档与 /llms.txt 脱敏',
  'print-chrome-classification-watermark-and-line-seal':
    '打印排版密级防剥离、锁定法律行号、服务端查看者水印与签名回执',
  'procedure-enforcement': '流程步骤强制执行',
  'raster-image-region-redaction': '字节级光栅图像区域脱敏',
  'records-aggregate-oracle': '聚合查询小分桶防推断抑制',
  'records-field-acl': '记录字段级 ACL',
  'relations-workbook-acl': '关联汇总与多表工作簿证明',
  'revision-pinned-approvals': '修订版锁定审批',
  'row-automation-policy': '行自动化与审批锁策略',
  'scoped-writer-lens-sync-redaction':
    '单房间实时建议/编辑线上级部分树与子块脱敏、光标屏蔽与签名回执',
  'section-tab-redaction': '章节与标签页在线脱敏',
  'signed-comparison-receipts': '签名对比回执',
  'smart-chips-oauth-isolation': '实时智能卡片 OAuth 隔离',
  'smart-chips-writeback-acl-and-pinning':
    '智能卡片写回 ACL、Salesforce 域名固定与签名 WORM 审计回执',
  'synced-component-acl-and-quorum': '多根同步组件 ACL 与法定人数',
  'table-io-quarantine-and-redacted-xlsx': '隔离表格导入与脱敏 XLSX 导出',
  'table-portals-row-owner-acl': '按角色隔离的数据库门户与行所有者 ACL',
  'template-firewall-signing': '锁定模板防火墙与顺序签署',
  'typst-pdf-real-compilation': '真实 Typst PDF/A 编译与 XMP/Info 元数据校验',
  'voice-compliance-consent-pii-and-zero-audio':
    '语音合规双端同意门禁、出站前 PII/发言人脱敏、零音频留存销毁与 WORM 溯源回执',
  'wire-redaction': '同步帧线上级读取脱敏',
  'workspace-ai-agent-access-grant-and-scheduled-non-escalation':
    '工作区 AI 按页授权、定时任务防提权、零泄露上下文防火墙与签名回执',
  'workspace-blobs-acl-quarantine-and-worm-gc':
    '工作区文件 ACL、上传隔离与审计安全清理',
  'workspace-branch-inbox-and-refactor-locks':
    '工作区分支审阅收件箱、重构锁与零存在性泄露跨文档评论',
  'workspace-migration-quarantine-dlp-and-cloudsafe':
    '工作区迁移 ZIP/XXE/SSRF/CSV 隔离、DLP 自动隐私标记与签名回执',
  'workspace-query-fts-acl-and-cursor-isolation':
    '工作区查询 FTS5/JSON1 权限控制、签名游标隔离与零泄露聚合',
  'workspace-schemas-lock-redaction-and-formula-sandbox':
    '工作区超级标签模式锁、按角色隔离字段脱敏、公式沙箱与签名 WORM 回执',
  'workspace-shape-and-e2ee-key-epoch':
    '工作区 Shape ACL、智能体分支写入集与本地 E2EE 密钥代际隔离',
};
