import type {
  BusinessCanaryId,
  ProSkillName,
  ProSliceName,
} from './account-catalog';

export type ProSliceCopyCn = {
  description: string;
  infra: string;
  title: string;
};

export const PRO_SLICE_COPY_CN: Readonly<Record<ProSliceName, ProSliceCopyCn>> =
  {
    'agent-automations': {
      description:
        '独立 Cloudflare Worker、D1 状态存储与 Cron 定时触发器，支持用户自定义智能体技能、定时任务、Always Ask 持久化审批恢复令牌、AES-256-GCM 连接器密钥库（GitHub / Slack / MCP HTTP）以及 Business 安全门禁。',
      infra: 'Cloudflare Workers + D1 + Cron 触发器（无需 platejs 运行时）',
      title: '智能体自动化技能、连接器与定时任务 Worker',
    },
    'agent-memory': {
      description:
        '无 platejs 依赖的 Cloudflare Worker 与 D1/Postgres 持久化存储，提供项目指令与文件作用域、FTS5 长期记忆检索与溯源引用、外部记忆导入、无痕模式零持久化会话与线程分支检查点同步。',
      infra: 'Cloudflare Workers + D1 / Postgres（无需 platejs 运行时）',
      title: '智能体项目空间、长期记忆与线程分支 Worker',
    },
    'agent-starter': {
      description:
        '开箱即用的 Next.js 16 + AI SDK v7 + @shadcn/react 智能体工作区套件：D1/Postgres 原子持久化、Upstash 限流、默认拒绝认证、collab-do 同步令牌、多问题人工确认与升级生成器。',
      infra: 'Next.js 16（Cloudflare Workers + D1/DO 或 Vercel + Postgres）',
      title: 'Plate Agent 入门套件',
    },
    'agent-workspace': {
      description:
        '无 platejs 依赖的 Cloudflare Worker 与 D1 原子持久化层，支持实时智能体文档产物、按轮次不可变检查点、版本回退与带哈希的只读分享链接。',
      infra: 'Cloudflare Worker + D1',
      title: '智能体产物工作区与分享 Worker',
    },
    approvals: {
      description:
        '锁不变式 Plate AST 审批、CODEOWNERS 法定人数签核、已验证有效期定时巡检与 D1 Worker 处理器。',
      infra: 'Cloudflare Worker + D1 + Cron 触发器',
      title: '正式审批与内容时效验证',
    },
    'board-workspace': {
      description:
        '基于 BaseBoardPlugin 的可视化白板工作区，内置 7 种图形插件、受限空间智能体工具、按查看者隔离的叠层同步与多模态对话画布 D1 Worker。',
      infra: '浏览器 + Cloudflare DO 房间（可选 AI 智能体）',
      title: '白板工作区与空间智能体',
    },
    'branch-review': {
      description:
        '持久化 Cloudflare Worker 与带版本校验的 D1 多文档分支审阅收件箱、跨文档评论分流、MCP 2025-11-25 编程智能体闭环，以及 Claude Code / Cursor / T3 Code 钩子片段。',
      infra: 'Cloudflare Workers + D1（无需 platejs 运行时）',
      title: '分支审阅收件箱与 MCP 钩子',
    },
    'change-requests': {
      description:
        'Word .docx 修订记录导入（建议模式与直接红线模式）以及多作者变更请求审阅助手。',
      infra: '浏览器或 Node.js / Edge Worker',
      title: '变更请求与 Word 修订红线',
    },
    citations: {
      description:
        'BibTeX/CSL-JSON 解析器、交叉引用索引器，以及面向 Typst、CSP 锁定 Tufte HTML 与 Word OOXML SEQ/REF 的多目标引文编译 Worker。',
      infra: 'Cloudflare Worker 或 Node.js',
      title: '多目标引文与 BibTeX/CSL',
    },
    'collab-do': {
      description:
        '支持休眠的 Cloudflare Durable Object 文档房间，集成 SQLite 存储、防抖 D1 投影、签名令牌与 MCP 端点。',
      infra: 'Cloudflare Workers + Durable Objects（SQLite）+ D1',
      title: 'Cloudflare DO 协作与 MCP 房间',
    },
    'context-chips': {
      description:
        '多数据源 @ 上下文注册表、带非信任数据封装的服务端提及展开器与参数化命令运行器。',
      infra: '浏览器 + 服务端路由或 Edge Worker',
      title: '上下文标签与命令栏',
    },
    'database-block': {
      description:
        '表格/看板/时间线/日历/画廊/透视/图表结构化契约、精确小数台账计算引擎、frontmatter 查询求值器、CSP 沙箱 SVG 图表端点与 D1/Postgres 处理器。',
      infra: 'Cloudflare Worker（D1）或 Postgres + DO 房间',
      title: '数据库区块与记录引擎',
    },
    deck: {
      description:
        'Plate AST 幻灯片投影器、4 套主题、独立 CSP HTML 演示文稿、16:9 Chromium PDF/讲义导出与 DO 演讲者同步房间。',
      infra: 'Cloudflare Worker + Durable Object + Browser Rendering（PDF）',
      title: '幻灯片编译器与演讲者房间',
    },
    'deep-research': {
      description:
        '独立 Cloudflare Worker、D1 可恢复检查点存储与 Cron 定时触发器，支持可编辑研究计划、Effort/Persistent 预算上限、BYO Tavily/Exa/Brave/Firecrawl/MCP 搜索适配器、逐跳 SSRF 校验、片段校验 Plate 引用以及 Business 出站防火墙。',
      infra: 'Cloudflare Workers + D1 + Cron 触发器（无需 platejs 运行时）',
      title: '深度研究可恢复 D1 与定时 Worker',
    },
    disclosure: {
      description:
        '跨标题与标签页的受众文档投影、确定性与可插拔 AI 的 PII 及特权条款检测、脱敏 DOCX/HTML/Markdown 导出与交易对手子房间对账。',
      infra: 'Node.js 或 Cloudflare Worker / DO 子房间',
      title: '受众分级披露、PII 检测与洁净导出',
    },
    'doc-audio': {
      description:
        '独立 Cloudflare Worker、D1 状态存储与私有 R2 对象存储，实现按受众隔离的文档朗读、音频摘要、双人播客概览、转义 WebVTT 段落同步、Bearer Range 流式播放与 Business 安全门禁。',
      infra:
        'Cloudflare Workers + D1 + 私有 R2 + BYOK TTS（无需 platejs 运行时）',
      title: '文档音频概览与受众隔离 TTS Worker',
    },
    'doc-share': {
      description:
        '独立 Cloudflare D1 与 Durable Object 房间令牌 Worker，支持查看/批注/编辑成员权限、256 位随机过期访客链接与原子兑换、服务端禁止导出门禁、评论任务、自动分组命名版本历史、零泄露双文档对比以及通用 Paper/Space 客户端。',
      infra:
        'Cloudflare Workers + D1 + Durable Object 房间令牌（无需 platejs 运行时）',
      title: '角色权限分享链接、评论任务与命名版本对比 Worker',
    },
    'docs-press': {
      description:
        '面向智能体的 /llms.txt 与 .md 工作区发布器，支持 Accept 内容协商、CSS @page 打印样式、多节 Page Chrome 排版路由（/press/page-chrome/{html,typst,pdf,index}，含题注/交叉引用/行号封签）、加固自托管 Gotenberg v9 Docker 方案与适配器，以及 Typst WASM 字体打包 PDF Worker。',
      infra:
        'Cloudflare Worker + Browser Rendering、Gotenberg v9 Docker 或 Typst WASM/CLI',
      title: '文档发布器与 PDF 排版 Worker',
    },
    'document-tabs': {
      description:
        '3 层嵌套文档标签页引擎、支持跨标签引用的多标签 /llms.txt 与 .md 编译器以及 Cloudflare Worker/D1 处理器。',
      infra: 'Cloudflare Worker + D1',
      title: '嵌套文档标签页工作区',
    },
    'e2ee-vault': {
      description:
        '自托管零知识 Cloudflare D1/R2 .platevault.enc 盲态快照备份 Worker、SAS/QR 配对盲投信箱、M-of-N 受托人托管槽位与零依赖离线恢复 CLI。',
      infra: 'Cloudflare Worker + D1 + R2 + 离线 Node/Bun CLI',
      title: '主权端到端加密知识库备份 Worker 与离线 CLI',
    },
    emailpress: {
      description:
        'Web 与 Outlook/Gmail/深色模式双端邮件 HTML 编译器、Resend 批量/广播适配器、订阅权限控制与 RFC 8058 退订。',
      infra: 'Cloudflare Worker + D1 + Resend API',
      title: '电子报与邮件双端发布器',
    },
    'floating-discussion': {
      description:
        '宽屏页边评论与作者修订密度控制器，配套默认拒绝的实时评论同步桥接。',
      infra: '浏览器 + 任意 Plate SyncServer 或 DO 房间',
      title: '悬浮讨论与评论同步',
    },
    'format-blocks': {
      description:
        '独立 Cloudflare D1 与风格迁移 Worker（无需 platejs 运行时），提供组织级构建块库与职责分离审批、共享下拉状态预设、仅结构 StyleBlueprint 提取、带金丝雀防泄漏防火墙的格式/写作风格迁移以及通用 Paper 客户端。',
      infra: 'Cloudflare Workers + D1（无需 platejs 运行时）',
      title: '组织构建块、下拉预设与格式风格迁移 Worker',
    },
    gitsync: {
      description:
        '按源码位置最小化 diff 的 .md/.mdx 补丁器、GitHub App 与 GitLab 适配器、Webhook 验签、三方冲突检测与 Worker/D1 同步处理器。',
      infra: 'Cloudflare Worker + D1 + GitHub App 或 GitLab 令牌',
      title: 'Git/MDX 同步与动态 RFC',
    },
    guardrails: {
      description:
        '抗绕过规则包引擎、Vale 导入器、带 DLP 脱敏的 LanguageTool 与可溯源 LLM 适配器以及检查 Worker。',
      infra: 'Cloudflare Worker 或 Node.js（可选 LanguageTool / LLM）',
      title: '合规护栏与检查 Worker',
    },
    'ink-loop': {
      description:
        '端到端手写批注与服务端 AI 审阅闭环，结合 BaseInkPlugin 与同步服务器智能体。',
      infra: 'Cloudflare Worker + Durable Object + 视觉大模型',
      title: 'Ink-Loop 手写审阅房间',
    },
    'live-blocks': {
      description:
        '47 个 Plate 风格垂直场景组件、零 JS RSC 静态渲染器、无 platejs 依赖的 SpecStream/视觉/解说包 Worker、If-Match CAS 操作与 Records/Board/MCP 绑定。',
      infra: 'Cloudflare Worker + D1（可选视觉大模型）',
      title: '生成式 UI Live Blocks 专业版与 Worker',
    },
    'mcp-apps': {
      description:
        '无 platejs 依赖的 Cloudflare Worker 跨源沙箱代理，面向 SEP-1865 MCP Apps ui:// 微件，提供 HMAC 启动令牌绑定、HTTP CSP 编译与 HostContext 主题同步。',
      infra: 'Cloudflare Worker（sandbox.<domain>）',
      title: 'MCP Apps 跨源沙箱代理',
    },
    'meeting-docs': {
      description:
        '无机器人浏览器/Electron 音频与 VAD 采集适配器、D1/内存乐观并发会话存储、零留存 R2 音频销毁 Cloudflare Worker，以及可溯源 EmailPress 与 Deck 后续包。',
      infra: 'Cloudflare Worker + D1 + 零留存 R2（或直连流式）+ BYOK ASR/LLM',
      title: '会议纪要追踪文档与零留存音频 Worker',
    },
    playbooks: {
      description:
        '带版本控制的法务条款手册评估、无标记 DOCX 重锚定、带 SHA-256 回执的红线导出与 Worker API。',
      infra: 'Cloudflare Worker 或 Node.js + D1/KV',
      title: '条款手册与红线往返',
    },
    'playwright-suite': {
      description:
        '16 套可直接运行的 Playwright 浏览器验证套件，覆盖输入、IME 组合输入、斜杠菜单、表格、双标签页同步、手写批注、Page Chrome 分页/分节/排版路由与移动端视口。',
      infra: 'Playwright 测试运行器（本地或 CI）',
      title: 'Playwright UI 与 IME 验证套件',
    },
    procedures: {
      description:
        '支持 SHA-256 修订版锁定的流程模板编译器、Stop-Step DAG 强制执行、字段分支与人机协作运行工具。',
      infra: '浏览器 + Node.js 或 Cloudflare Worker',
      title: '流程模板与工作流运行引擎',
    },
    'smart-chips': {
      description:
        '同构智能卡片 URL/字段引擎、带原始字节 HMAC 验签的 GitHub/Linear/HubSpot OAuth 连接器与按查看者隔离的 Worker 处理器。',
      infra: 'Cloudflare Worker + D1/KV + OAuth 凭据',
      title: '实时外部智能卡片',
    },
    sources: {
      description:
        '仅存位置的 D1 反向链接索引（带世代防重放）、环路受限的跨文档嵌入解析器与工作区引用漂移扫描器。',
      infra: 'Cloudflare Worker + D1',
      title: '反向链接索引与跨文档嵌入',
    },
    'space-mobile': {
      description:
        'Expo + react-native-webview 移动端伴侣应用，支持 Better Auth Bearer 会话、SQLite 离线发件箱、DO 同步与原生标签栏。',
      infra: 'Expo + react-native-webview + Cloudflare DO 同步',
      title: 'Space Mobile 伴侣应用（Expo）',
    },
    'synced-block': {
      description:
        '双向同步区块与 Loop 组件引擎、共享根 Plate 插件、带 CAS 修订版的 D1 枢纽、投票与 DO 扇出。',
      infra: 'Cloudflare Worker + D1 + Durable Object 扇出',
      title: '同步区块与 Loop 组件',
    },
    templates: {
      description:
        '冻结态模板编译器（if/else 条款、重复行、CSV 批量套打）以及面向收集表单与顺序签署的 D1 Workers。',
      infra: 'Cloudflare Worker + D1',
      title: '锁定模板与批量邮件合并',
    },
    'vault-mcp': {
      description:
        '16 工具多知识库 MCP 服务器、ACP 客户端桥接、CloudSafe FTS5/BM25 跨库记忆路由器、加固 Node/OPFS 文件系统适配器、AutoGit 快照与 D1 Worker。',
      infra: 'Cloudflare Worker + D1 FTS5 或本地 stdio/HTTP',
      title: '多知识库 MCP、ACP 与 CloudSafe 记忆路由器',
    },
    'workspace-ai': {
      description:
        '独立 Cloudflare Worker（无需编辑器运行时）、D1/Cron 原子日配额与租约围栏定时 AI 任务、定时 AI Block 刷新提案与审批引擎、页面级指令与工作区技能上下文编译、共享弹窗页面级智能体访问控制、防 SSRF 自带密钥 LLM 出站，以及通用的 Space 就绪辅助函数（Workspace AI 客户端与 createSpacePageAiActions）。',
      infra: 'Cloudflare Workers + D1 + Cron 触发器（无需 platejs 运行时）',
      title: '工作区伴随 AI 对话与定时任务 Worker',
    },
    'workspace-migrator': {
      description:
        '独立 Cloudflare Worker（无需编辑器运行时）、D1 栅栏租约任务存储与 R2 产物存储、Notion 2025-09-03 / Confluence v2 / GitBook / Mintlify API 批量连接器、SSRF 校验的 R2 资源转存以及 Business CloudSafe 隔离守卫。',
      infra: 'Cloudflare Workers + D1 + R2（无需 platejs 运行时）',
      title: '工作区迁移器与资源转存 Worker',
    },
    'workspace-types': {
      description:
        '独立 Cloudflare Worker（无需编辑器运行时）、单行原子 D1/内存存储（含 tags_json）、SQLite/D1 JSON1 查询与键集游标分页、有界 /= 公式以及面向 Business 安全门禁的 /button 动作。',
      infra: 'Cloudflare Workers + D1（无需 platejs 运行时）',
      title: '工作区超级标签与 .base D1/JSON1 Worker',
    },
  };

export const PRO_SKILL_DESC_CN: Readonly<Record<ProSkillName, string>> = {
  'plate-deploy-cloudflare':
    '一条命令部署 Cloudflare Workers、Durable Objects、D1、R2、Cron 触发器与 Browser Rendering，并执行工作区、AI、音频、深度研究与排版路由的在线冒烟验证。',
  'plate-deploy-expo':
    '通过 Expo EAS 构建、校验并提交自托管的 Expo + react-native-webview Space Mobile 伴侣应用。',
  'plate-deploy-vercel':
    '将 Next.js Plate 前端部署到 Vercel，并配套 Cloudflare DO 或 Postgres WebSocket 同步旁路服务。',
  'plate-upgrade':
    '结合三方 plate sync、codemod、迁移脚本与 Playwright 验证，跨版本平滑升级定制后的 Plate 应用。',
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
