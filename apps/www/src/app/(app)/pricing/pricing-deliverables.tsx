'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  ServerIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  XIcon,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import * as React from 'react';

import { HomeTemplatesPreview } from '@/app/(app)/_components/home-templates-preview';
import {
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  PRO_SKILLS,
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  PRICING_TIERS,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale, toLinkHref } from '@/lib/withLocale';

import {
  AgentGateFlow,
  ProSliceVisual,
  VerifyCheckRun,
  WireRedactionPreview,
} from './pricing-visuals';

type DeliverablesLocale = 'cn' | 'en';
type SliceTab = ProSliceCategory | 'all';
type ArtifactCopy = { description: string; infra?: string; title: string };
type SliceCopy = { description: string; infra: string; title: string };

const PRO_SLICE_COPY_CN: Readonly<Record<string, SliceCopy>> = {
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
  disclosure: {
    description:
      '跨标题与标签页的受众文档投影、确定性与可插拔 AI 的 PII 及特权条款检测、脱敏 DOCX/HTML/Markdown 导出与交易对手子房间对账。',
    infra: 'Node.js 或 Cloudflare Worker / DO 子房间',
    title: '受众分级披露、PII 检测与洁净导出',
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
      '10 套可直接运行的 Playwright 浏览器验证套件，覆盖输入、IME 组合输入、斜杠菜单、表格、双标签页同步、手写批注、Page Chrome 分页/分节/排版路由与移动端视口。',
    infra: 'Playwright 测试运行器（本地或 CI）',
    title: 'Playwright UI 与 IME 验证套件',
  },
  'potion-mobile': {
    description:
      'Expo + react-native-webview 移动端伴侣应用，支持 Better Auth Bearer 会话、SQLite 离线发件箱、DO 同步与原生标签栏。',
    infra: 'Expo + react-native-webview + Cloudflare DO 同步',
    title: 'Potion Mobile 伴侣应用（Expo）',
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
      '独立 Cloudflare Worker（无需编辑器运行时）、D1/Cron 原子日配额与租约围栏定时 AI 任务、定时 AI Block 刷新提案与审批引擎、页面级指令与工作区技能上下文编译、共享弹窗页面级智能体访问控制、防 SSRF 自带密钥 LLM 出站，以及通用的 Potion 就绪辅助函数（Workspace AI 客户端与 createPotionPageAiActions）。',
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
  'agent-automations': {
    description:
      '独立 Cloudflare Worker、D1 状态存储与 Cron 定时触发器，支持用户自定义智能体技能、定时任务、Always Ask 持久化审批恢复令牌、AES-256-GCM 连接器密钥库（GitHub / Slack / MCP HTTP）以及 Business 安全门禁。',
    infra: 'Cloudflare Workers + D1 + Cron 触发器（无需 platejs 运行时）',
    title: '智能体自动化技能、连接器与定时任务 Worker',
  },
  'deep-research': {
    description:
      '独立 Cloudflare Worker、D1 可恢复检查点存储与 Cron 定时触发器，支持可编辑研究计划、Effort/Persistent 预算上限、BYO Tavily/Exa/Brave/Firecrawl/MCP 搜索适配器、逐跳 SSRF 校验、片段校验 Plate 引用以及 Business 出站防火墙。',
    infra: 'Cloudflare Workers + D1 + Cron 触发器（无需 platejs 运行时）',
    title: '深度研究可恢复 D1 与定时 Worker',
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
      '独立 Cloudflare D1 与 Durable Object 房间令牌 Worker，支持查看/批注/编辑成员权限、256 位随机过期访客链接与原子兑换、服务端禁止导出门禁、评论任务、自动分组命名版本历史、零泄露双文档对比以及通用 Paper/Potion 客户端。',
    infra:
      'Cloudflare Workers + D1 + Durable Object 房间令牌（无需 platejs 运行时）',
    title: '角色权限分享链接、评论任务与命名版本对比 Worker',
  },
  'format-blocks': {
    description:
      '独立 Cloudflare D1 与风格迁移 Worker（无需 platejs 运行时），提供组织级构建块库与职责分离审批、共享下拉状态预设、仅结构 StyleBlueprint 提取、带金丝雀防泄漏防火墙的格式/写作风格迁移以及通用 Paper 客户端。',
    infra: 'Cloudflare Workers + D1（无需 platejs 运行时）',
    title: '组织构建块、下拉预设与格式风格迁移 Worker',
  },
};

const PRO_SKILL_DESC_CN: Readonly<Record<string, string>> = {
  'plate-deploy-cloudflare':
    '一条命令部署 Cloudflare Workers、Durable Objects、D1、R2、Cron 触发器与 Browser Rendering（v1.44.0），并执行 deep-research、agent-automations、agent-memory、doc-audio、format-blocks、/press/page-chrome/* 与工作区在线冒烟验证。',
  'plate-deploy-expo':
    '通过 Expo EAS 构建、校验并提交自托管的 Expo + react-native-webview Potion Mobile 伴侣应用。',
  'plate-deploy-vercel':
    '将 Next.js Plate 前端部署到 Vercel，并配套 Cloudflare DO 或 Postgres WebSocket 同步旁路服务。',
  'plate-upgrade':
    '结合三方 plate sync、codemod、迁移脚本与 Playwright 验证，跨版本平滑升级定制后的 Plate 应用。',
};

const BUSINESS_CANARY_TITLES_CN: Readonly<Record<string, string>> = {
  'agent-artifact-workspace-security':
    '智能体产物章节锁、托管策略上限、零存在性泄露分享与签名回执',
  'agent-automations-firewall':
    '无人值守智能体自动化防火墙：强制 Always Ask 暂停与一次性 pat1. 恢复令牌、不可降级组织托管策略、触发时 ACL 与连接器范围重检、技能指令漂移锁、参数凭据拦截、仅建议 onAdmit 门禁与链式 WORM 审计',
  'deep-research-egress-firewall':
    '深度研究出站防火墙：双通道域名白名单与逐跳 SSRF/DNS 重绑定拦截、CaMeL 机密污点与 POST 凭据 DLP、CSPRNG 隔离标记、片段校验引用门禁、仅建议 onAdmit 与每任务哈希链 pdr1. WORM 回执',
  'agent-composer-security': '智能体输入器技能、DLP 与操控回执',
  'agent-confinement': '仅建议模式智能体写入隔离',
  'agent-memory-firewall-taint-isolation-incognito-gdpr':
    '智能体记忆污点追踪防投毒、项目与租户隔离、无痕模式零读写证明、CloudSafe/PII 脱敏与 GDPR 遗忘 pam1. 回执',
  'agent-starter-trust-boundary': '智能体入门套件租户、人工确认与交接边界',
  'agent-workspace-trust-kernel': '智能体工作区信任内核与托管策略',
  'artifact-ux-share-remix-security':
    '产物设计令牌锁、零泄露分享/二创分支与签名分叉回执',
  'authorized-sources-backlinks': '授权来源与反向链接隔离',
  'board-overlay-isolation': '白板叠层隔离与画框锁定',
  'citation-corpus-grounding': '引文语料溯源与伦理隔离墙',
  'comment-governance': '评论治理与脱敏过滤',
  'compliance-pdf': '零网络合规 PDF 导出',
  'context-chips-command-bar': '上下文标签与命令栏权限范围',
  'deck-redaction': '幻灯片演示文稿脱敏',
  'document-tabs-acl': '文档标签页 ACL 隔离',
  'doc-audio-redaction-cache-cloudsafe-and-receipt':
    '文档音频 TTS 前脱敏与标签页 ACL 投影、实时重投影防缓存投毒、CloudSafe 隐私拦截、onAdmit 音频按钮锁定与不可篡改 pda1. 回执',
  'doc-share-commenter-fence-link-expiry-and-export-gate':
    '角色权限分享链接、批注者仅建议围栏、链接撤销踢出、服务端禁止导出与零泄露版本/对比 ACL',
  'e2ee-recovery-escrow-revocation-and-opacity':
    '主权 E2EE M-of-N 受托人托管、职责分离设备吊销、WORM per1. 回执与 .platevault.enc 零明文不透明性',
  'emailpress-paywall-and-broadcast-isolation': 'EmailPress 付费墙与群发隔离',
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
    'Print Chrome 密级防剥离、首页/奇偶页/根重定向锁定、锁定法律行号、服务端查看者水印、双世界题注/交叉引用无干扰与 WORM ppc1. 回执',
  'procedure-enforcement': '流程步骤强制执行',
  'raster-image-region-redaction': '字节级光栅图像区域脱敏',
  'records-aggregate-oracle': '聚合查询小分桶防推断抑制',
  'records-field-acl': '记录字段级 ACL',
  'relations-workbook-acl': '关联汇总与多表工作簿证明',
  'revision-pinned-approvals': '修订版锁定审批',
  'row-automation-policy': '行自动化与审批锁策略',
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
  'scoped-writer-lens-sync-redaction':
    '单房间实时 suggest/edit EditorLens 线上级部分树与子块脱敏、光标坐标屏蔽与 WORM psl1. 回执',
  'workspace-ai-agent-access-grant-and-scheduled-non-escalation':
    '工作区 AI 共享弹窗智能体访问授权、定时任务防提权、零泄露上下文/技能防火墙与 WORM pwa1. 回执',
  'ai-block-prompt-injection-and-cloudsafe-egress':
    'AI Block 提示词注入漂移防护、CloudSafe 出站拦截、受众越权外泄防火墙、直接写入绕过拦截与 WORM pab1. 回执',
  'workspace-branch-inbox-and-refactor-locks':
    '工作区分支审阅收件箱、重构锁与零存在性泄露跨文档评论',
  'workspace-migration-quarantine-dlp-and-cloudsafe':
    '工作区迁移 ZIP/XXE/SSRF/XSS/CSV 隔离、DLP 自动 CloudSafe 标记与 WORM pwm1. 回执',
  'workspace-query-fts-acl-and-cursor-isolation':
    '工作区查询 FTS5/JSON1 权限控制、签名游标隔离与零泄露聚合',
  'workspace-schemas-lock-redaction-and-formula-sandbox':
    '工作区超级标签模式锁、按角色隔离字段脱敏、公式沙箱与签名 WORM 回执',
  'workspace-shape-and-e2ee-key-epoch':
    '工作区 Shape ACL、智能体分支写入集与本地 E2EE 密钥代际隔离',
};

const SLICE_TABS: readonly SliceTab[] = [
  'governance',
  'collaboration',
  'workspace',
  'publishing',
  'all',
];

const COPY = {
  cn: {
    business: {
      artifacts: {
        'compliance-pdf': {
          description:
            '零网络 PDF 导出：不可逆脱敏、防 SSRF 的媒体内联、取证水印、元数据清理与 SHA-256 签名证明。',
          infra: '自托管 Cloudflare Worker / Playwright / Typst（零外网出站）',
          title: '合规 PDF 导出服务',
        },
        'security-kernel': {
          description:
            '统一的服务端策略层：线上级脱敏、标签页与同步区块 ACL、仅建议式智能体沙箱、修改额度、锁定修订版的审批，以及 SHA-256 审计链。',
          infra: '自托管 Cloudflare Workers / Node.js / VPC 同步服务器',
          title: '安全内核',
        },
        'security-proof': {
          description: `${BUSINESS_CANARY_COUNT} 项自动化安全防泄漏测试，以及由 plate verify 在 CI 中运行的 PlateSecurityProfile 校验器。`,
          infra: '本地运行器或 GitHub Actions / CI',
          title: '安全验证包',
        },
        verify: {
          description:
            '在你自己的 CI 中运行 editor、sync-security 与 ai-sandbox 检查套件，把 SARIF 上传到 GitHub Code Scanning，并附带 plate-security-hardening 智能体技能。',
          title: 'plate verify CI 与安全加固技能',
        },
      },
      artifactsDescription:
        '安装到 src/server/plate-security/，运行在你自己的服务器与 CI 中。',
      artifactsTitle: '服务端模块与 CI',
      catalogTrigger: `查看全部 ${BUSINESS_CANARY_COUNT} 项安全测试`,
      checksDescription: `每项测试都会攻击一条信任边界，且必须被拦截。全部 ${BUSINESS_CANARY_COUNT} 项随 @plate-business/security-proof 交付，由 plate verify 运行。`,
      checksLink: '阅读 Security Proof 文档',
      checksTitle: '自动化安全防泄漏测试',
      copyIntakeButton: '复制 AI 采购评估提示词',
      copyIntakeCopied: '已复制提示词',
      docsLink: '浏览 Business 文档',
      groups: {
        agents: {
          highlights: [
            '智能体只能提交可追踪的修改建议',
            '按智能体限制修改额度',
            '每个智能卡片独立隔离 OAuth 权限',
          ],
          title: 'AI 智能体边界',
        },
        approvals: {
          highlights: [
            '审批锁定到具体修订版',
            '每次签核都生成签名回执',
            '锁定条款与模板',
          ],
          title: '审批与合规',
        },
        publishing: {
          highlights: [
            '只追加的审计链',
            'Git 与 MDX 合并前安全门禁',
            '付费墙与群发隔离',
          ],
          title: '发布与审计',
        },
        'read-isolation': {
          highlights: [
            '受限条款永不离开服务器',
            '每次读取都执行字段、行与标签页 ACL',
            '导出、演示文稿与发布页面自动脱敏',
          ],
          title: '读取隔离',
        },
      },
      heading: 'Plate Business 包含什么',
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
      subtitle: `包含 Pro 全部内容，另加自托管安全模块、${BUSINESS_CANARY_COUNT} 项自动化安全防泄漏测试，以及在你 CI 中运行的 plate verify。`,
      trustBadge: '为受监管与多租户应用而建',
      trustHeading: '生产环境承受不起的三类文档泄露',
      verifyInfra: 'GitHub Actions 或本地运行器',
      visuals: {
        gate: {
          description:
            'SecurityKernel 把智能体对锁定章节的写入转为可追踪建议，再为人工决定签名。',
          title: '智能体提议，人来批准',
        },
        redaction: {
          description:
            '切换视图：受限区块完全移出同步帧，编号自动重排，不留任何存在痕迹。',
          title: '在线上脱敏，而不是用 CSS 隐藏',
        },
        verify: {
          description:
            '每项检查都会攻击一条边界且必须被拦截。点「模拟回归」看看边界失守时 PR 中的样子。',
          title: '每个 PR 都运行 plate verify',
        },
      },
    },
    delivery: {
      heading: '交付方式',
      steps: [
        {
          body: '在 /cn/account 创建 Bearer `PLATE_API_KEY` 并邀请团队成员。1 个组织覆盖不限开发者与自有应用。',
          title: '创建组织密钥',
        },
        {
          body: '运行 `npx shadcn@latest add @plate-pro/...` 或 `npx @platejs/cli sync @plate-business/...`，把 TypeScript 源码与私有 README.md 指南直接复制到你的仓库。',
          title: '安装源码与私有文档',
        },
        {
          body: '运行在你的 Cloudflare、Vercel、Expo 或 VPC 技术栈中。Plate 不托管任何服务，不接触客户 PII，取消订阅后已安装代码依然归你。',
          title: '部署到你自己的基础设施',
        },
      ],
    },
    labels: {
      all: '全部',
      docs: '文档',
      liveDemo: '在线演示',
      path: '路径',
      readDocs: '阅读文档',
      runsOn: '运行环境',
    },
    pro: {
      agent: {
        description:
          'Next.js 16 + AI SDK v7 智能体工作区，含 PromptEditor、实时文档与白板产物、Better Auth、D1 持久化与 DO 同步。',
        liveDemo: '在线演示',
        starterDemo: '入门演示',
        status: '早期访问',
        templates: '模板文档',
      },
      blueprintsDescription: '可直接克隆并完全拥有的完整应用。',
      blueprintsTitle: '旗舰模板',
      docsLink: '浏览 Pro 文档',
      heading: 'Plate Pro 包含什么',
      mobile: {
        description:
          'Potion 的 Expo + react-native-webview 移动端伴侣应用，支持 Bearer 会话、SQLite 离线发件箱与 DO 同步。',
        docs: '模块文档',
        status: '早期访问',
        templates: '模板文档',
      },
      paperActions: ['打开 Paper 在线演示', '模板文档'],
      potionActions: ['打开 Potion 在线演示', '模板文档'],
      skillsDescription: '用组织密钥同步的部署与升级智能体手册。',
      skillsLink: '在 Pro 安装指南中配置',
      skillsTitle: '编程智能体技能',
      sliceGroups: {
        collaboration: '协作',
        governance: '治理',
        publishing: '发布',
        workspace: '工作区',
      },
      slicesDescription:
        '每个模块都会把 TypeScript 源码与私有 README 复制到你的仓库，可直接修改。',
      slicesTitle: '自有源码生产模块',
      subtitle: `4 个旗舰模板、${PRO_SLICE_COUNT} 个附带私有 README 的自有源码模块，以及 ${PRO_SKILLS.length} 个编程智能体技能。`,
    },
  },
  en: {
    business: {
      artifacts: {
        'compliance-pdf': {
          description:
            'Zero-network PDF export with irreversible redaction, SSRF-safe media inlining, forensic watermarks, metadata scrub, and a signed SHA-256 attestation.',
          title: 'Compliance PDF Worker',
        },
        'security-kernel': {
          description:
            'One server policy layer for wire-level redaction, tab and synced-block ACLs, propose-only agent sandboxes, edit budgets, revision-pinned approvals, and a SHA-256 audit chain.',
          title: 'Security Kernel',
        },
        'security-proof': {
          description: `All ${BUSINESS_CANARY_COUNT} automated breach checks, plus the PlateSecurityProfile verifier that plate verify runs in CI.`,
          title: 'Security Proof Pack',
        },
        verify: {
          description:
            'Runs the editor, sync-security, and ai-sandbox suites in your own CI, uploads SARIF to GitHub Code Scanning, and ships the plate-security-hardening agent skill.',
          title: 'plate verify CI & hardening skill',
        },
      },
      artifactsDescription:
        'Installed into src/server/plate-security/ and run on your own servers and CI.',
      artifactsTitle: 'Server modules & CI',
      catalogTrigger: `Inspect all ${BUSINESS_CANARY_COUNT} security checks`,
      checksDescription: `Each check attacks one trust boundary and must be blocked. All ${BUSINESS_CANARY_COUNT} ship in @plate-business/security-proof and run through plate verify.`,
      checksLink: 'Read the Security Proof docs',
      checksTitle: 'Automated breach checks',
      copyIntakeButton: 'Copy AI intake prompt',
      copyIntakeCopied: 'Copied intake prompt',
      docsLink: 'Explore Business docs',
      groups: {
        agents: {
          highlights: [
            'Agents can only propose tracked changes',
            'Per-agent edit budgets',
            'OAuth scopes isolated per smart chip',
          ],
          title: 'AI agent boundaries',
        },
        approvals: {
          highlights: [
            'Approvals pinned to the exact revision',
            'Signed receipt for every sign-off',
            'Locked clauses and templates',
          ],
          title: 'Approvals & compliance',
        },
        publishing: {
          highlights: [
            'Append-only audit chain',
            'Pre-merge gates for Git and MDX',
            'Paywall and broadcast isolation',
          ],
          title: 'Publishing & audit',
        },
        'read-isolation': {
          highlights: [
            'Restricted clauses never leave the server',
            'Field, row, and tab ACLs on every read',
            'Redacted exports, decks, and published pages',
          ],
          title: 'Read isolation',
        },
      },
      heading: 'What ships with Plate Business',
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
      subtitle: `Everything in Pro, plus self-hosted security modules, ${BUSINESS_CANARY_COUNT} automated breach checks, and plate verify in your CI.`,
      trustBadge: 'Built for regulated & multi-tenant apps',
      trustHeading: "Three document leaks you can't afford in production",
      verifyInfra: 'GitHub Actions or local runner',
      visuals: {
        gate: {
          description:
            'Security Kernel turns an agent write to a locked section into a tracked proposal, then signs the human decision.',
          title: 'Agents propose. People approve.',
        },
        redaction: {
          description:
            'Flip the view. Restricted blocks leave the sync frame entirely, and numbering reflows so nothing hints they existed.',
          title: 'Redaction on the wire, not in CSS',
        },
        verify: {
          description:
            'Each check attacks a boundary and must be blocked. Simulate a regression to see how a broken boundary shows up in your PR.',
          title: 'plate verify on every pull request',
        },
      },
    },
    delivery: {
      heading: 'How delivery works',
      steps: [
        {
          body: 'Create a Bearer `PLATE_API_KEY` and invite teammates in /account. One org covers unlimited developers and your own apps.',
          title: 'Create an org key',
        },
        {
          body: 'Run `npx shadcn@latest add @plate-pro/...` or `npx @platejs/cli sync @plate-business/...` to copy TypeScript files and private README.md guides straight into your repo.',
          title: 'Install source and private docs',
        },
        {
          body: 'Runs in your Cloudflare, Vercel, Expo, or VPC stack. Plate hosts nothing, never sees customer PII, and installed code stays yours if you cancel.',
          title: 'Deploy on your own infra',
        },
      ],
    },
    labels: {
      all: 'All',
      docs: 'Docs',
      liveDemo: 'Live demo',
      path: 'Path',
      readDocs: 'Read docs',
      runsOn: 'Runs on',
    },
    pro: {
      agent: {
        description:
          'Next.js 16 + AI SDK v7 agent workspace with a rich prompt editor, live doc and board artifacts, Better Auth, D1 persistence, and Durable Object sync.',
        liveDemo: 'Live demo',
        starterDemo: 'Starter demo',
        status: 'Early access',
        templates: 'Template docs',
      },
      blueprintsDescription: 'Complete apps you clone and own.',
      blueprintsTitle: 'Flagship templates',
      docsLink: 'Explore Pro docs',
      heading: 'What ships with Plate Pro',
      mobile: {
        description:
          'Expo + react-native-webview companion for Potion with Bearer sessions, an offline SQLite outbox, and Durable Object sync.',
        docs: 'Module docs',
        status: 'Early access',
        templates: 'Template docs',
      },
      paperActions: ['Open live Paper', 'Template docs'],
      potionActions: ['Open live Potion', 'Template docs'],
      skillsDescription:
        'Agent playbooks for deploys and upgrades, synced with your org key.',
      skillsLink: 'Setup in Pro Installation',
      skillsTitle: 'Coding-agent skills',
      sliceGroups: {
        collaboration: 'Collaboration',
        governance: 'Governance',
        publishing: 'Publishing',
        workspace: 'Workspace',
      },
      slicesDescription:
        'Each module copies TypeScript source and a private README into your repo, ready to edit.',
      slicesTitle: 'Production modules you own',
      subtitle: `4 flagship templates, ${PRO_SLICE_COUNT} copy-owned modules with private READMEs, and ${PRO_SKILLS.length} coding-agent skills.`,
    },
  },
} as const;

const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm font-medium text-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

const EMERALD_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-emerald-700 underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:text-emerald-400';

function formatTierPrice(
  tierId: 'business' | 'pro',
  locale: DeliverablesLocale
) {
  const price = PRICING_TIERS.find(
    (tier) => tier.id === tierId
  )?.annualPriceUsd;

  if (!price) return null;

  return `$${price.toLocaleString('en-US')}${locale === 'cn' ? '/年' : '/yr'}`;
}

function getModulePath(files: readonly string[]) {
  const [first = ''] = files;

  return first.slice(0, first.lastIndexOf('/') + 1);
}

function InlineCode({ text }: { text: string }) {
  return text.split('`').map((part, index) =>
    index % 2 === 1 ? (
      <code
        key={part}
        className="rounded bg-muted px-1 py-0.5 font-mono text-xs break-words text-foreground"
      >
        {part}
      </code>
    ) : (
      <React.Fragment key={part}>{part}</React.Fragment>
    )
  );
}

function PillTabs<T extends string>({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ count: number; id: T; label: string }>;
  value: T;
}) {
  return (
    <div aria-label={label} className="flex flex-wrap gap-1.5" role="group">
      {options.map((option) => {
        const active = option.id === value;

        return (
          <button
            key={option.id}
            aria-pressed={active}
            className={cn(
              'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              active
                ? 'border-foreground bg-foreground text-background'
                : 'bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
            )}
            data-state={active ? 'active' : 'inactive'}
            type="button"
            onClick={() => {
              onChange(option.id);
            }}
          >
            {option.label}
            <span
              className={cn(
                'font-mono tabular-nums',
                active ? 'text-background/85' : 'text-muted-foreground'
              )}
            >
              {option.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SectionHeader({
  docsHref,
  docsLabel,
  headingId,
  heading,
  label,
  price,
  subtitle,
}: {
  docsHref: Route;
  docsLabel: string;
  heading: string;
  headingId: string;
  label: 'Business' | 'Pro';
  price: string | null;
  subtitle: string;
}) {
  return (
    <header className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
      <div className="max-w-2xl">
        <div className="flex items-center gap-2">
          <LabelPill label={label} />
          {price && (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {price}
            </span>
          )}
        </div>
        <h2
          className="mt-2 text-2xl font-semibold tracking-tight"
          id={headingId}
        >
          {heading}
        </h2>
        <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
          {subtitle}
        </p>
      </div>
      <Link
        className={cn(EMERALD_LINK, 'shrink-0 self-start sm:self-auto')}
        href={docsHref}
      >
        {docsLabel}
        <ArrowRightIcon aria-hidden className="size-3.5" />
      </Link>
    </header>
  );
}

function SubsectionHeader({
  count,
  description,
  link,
  title,
}: {
  description: string;
  title: string;
  count?: number;
  link?: { href: Route; label: string };
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight">
          {count !== undefined && (
            <span className="inline-flex h-5 min-w-6 items-center justify-center rounded-md border bg-muted/60 px-1.5 font-mono text-xs font-medium text-foreground tabular-nums">
              {count}
            </span>
          )}
          {title}
        </h3>
        <p className="mt-1 max-w-2xl text-sm text-pretty text-muted-foreground">
          {description}
        </p>
      </div>
      {link && (
        <Link
          className={cn(QUIET_LINK, 'shrink-0 self-start text-sm sm:self-auto')}
          href={link.href}
        >
          {link.label}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      )}
    </div>
  );
}

function VisualTile({
  children,
  className,
  description,
  title,
}: {
  children: React.ReactNode;
  description: string;
  title: string;
  className?: string;
}) {
  return (
    <figure
      className={cn(
        'flex min-w-0 flex-col rounded-xl border bg-muted/30 p-2',
        className
      )}
    >
      <div className="flex-1">{children}</div>
      <figcaption className="px-2 pt-3 pb-1.5">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-pretty text-muted-foreground">
          {description}
        </p>
      </figcaption>
    </figure>
  );
}

export function DeliveryStepsStrip({ locale }: { locale: DeliverablesLocale }) {
  const t = COPY[locale].delivery;

  return (
    <section aria-labelledby="delivery-steps-heading" className="mt-5">
      <h2
        className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
        id="delivery-steps-heading"
      >
        {t.heading}
      </h2>
      <ol className="mt-2.5 grid gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-3">
        {t.steps.map((step, index) => (
          <li key={step.title} className="flex min-w-0 gap-3 bg-card p-4">
            <span className="font-mono text-xs font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
              {String(index + 1).padStart(2, '0')}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {step.title}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <InlineCode text={step.body} />
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function FlagshipCard({
  actions,
  codes,
  description,
  icon: Icon,
  slot,
  status,
  title,
}: {
  actions: ReadonlyArray<{ href: string; label: string; external?: boolean }>;
  codes: readonly string[];
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  slot: string;
  status: string;
  title: string;
}) {
  return (
    <article
      className="flex h-full min-w-0 flex-col rounded-xl border bg-card p-4"
      data-slot={slot}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50">
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">{title}</h4>
            <LabelPill label="Pro" />
            <span className="text-xs text-muted-foreground">{status}</span>
          </div>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            {description}
          </p>
          <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
            {codes.map((code) => (
              <code key={code} className="break-all text-foreground">
                {code}
              </code>
            ))}
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3 text-sm">
        {actions.map((action) =>
          action.external ? (
            <a
              key={action.label}
              className={QUIET_LINK}
              href={action.href}
              rel="noreferrer"
              target="_blank"
            >
              {action.label}
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </a>
          ) : (
            <Link
              key={action.label}
              className={QUIET_LINK}
              href={toLinkHref(action.href)}
            >
              {action.label}
              <ArrowRightIcon aria-hidden className="size-3.5" />
            </Link>
          )
        )}
      </div>
    </article>
  );
}

export function ProDeliverables({ locale }: { locale: DeliverablesLocale }) {
  const t = COPY[locale].pro;
  const { labels } = COPY[locale];
  const [tab, setTab] = React.useState<SliceTab>('governance');
  const templatesHref = hrefWithLocale('/docs/pro/templates', locale);
  const mobileSlice = PRO_SLICES.find(
    (slice) => slice.name === 'potion-mobile'
  );
  const agentSlice = PRO_SLICES.find((slice) => slice.name === 'agent-starter');
  const agentTemplate = PRO_TEMPLATES.find(
    (template) => template.name === 'agent'
  );
  const visibleSlices =
    tab === 'all'
      ? PRO_SLICES
      : PRO_SLICES.filter((slice) => slice.category === tab);

  return (
    <section
      aria-labelledby="pro-deliverables-heading"
      className="mt-16 scroll-mt-20"
      id="pro-deliverables"
    >
      <SectionHeader
        docsHref={hrefWithLocale('/docs/pro', locale)}
        docsLabel={t.docsLink}
        heading={t.heading}
        headingId="pro-deliverables-heading"
        label="Pro"
        price={formatTierPrice('pro', locale)}
        subtitle={t.subtitle}
      />

      <div className="mt-8">
        <SubsectionHeader
          count={4}
          description={t.blueprintsDescription}
          title={t.blueprintsTitle}
        />
        <div className="mt-4">
          <HomeTemplatesPreview
            actions={{
              paper: [
                {
                  href: 'https://paper.platejs.org',
                  label: t.paperActions[0],
                },
                { href: templatesHref, label: t.paperActions[1] },
              ],
              potion: [
                {
                  href: 'https://potion.platejs.org',
                  label: t.potionActions[0],
                },
                { href: templatesHref, label: t.potionActions[1] },
              ],
            }}
            locale={locale}
            templates={['potion', 'paper']}
          />
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {agentSlice && (
            <FlagshipCard
              actions={[
                ...(agentTemplate?.demoHref
                  ? [
                      {
                        external: true,
                        href: agentTemplate.demoHref,
                        label: t.agent.liveDemo,
                      },
                    ]
                  : []),
                ...(agentSlice.demoHref
                  ? [
                      {
                        href: hrefWithLocale(agentSlice.demoHref, locale),
                        label: t.agent.starterDemo,
                      },
                    ]
                  : []),
                { href: templatesHref, label: t.agent.templates },
              ]}
              codes={[`@plate-pro/${agentSlice.name}`, 'plate-plus/agent']}
              description={t.agent.description}
              icon={BotIcon}
              slot="plate-agent-card"
              status={t.agent.status}
              title="Plate Agent"
            />
          )}
          {mobileSlice && (
            <FlagshipCard
              actions={[
                {
                  href: hrefWithLocale(mobileSlice.docHref, locale),
                  label: t.mobile.docs,
                },
                { href: templatesHref, label: t.mobile.templates },
              ]}
              codes={[`@plate-pro/${mobileSlice.name}`, 'plate-deploy-expo']}
              description={t.mobile.description}
              icon={SmartphoneIcon}
              slot="potion-mobile-card"
              status={t.mobile.status}
              title="Potion Mobile"
            />
          )}
        </div>
      </div>

      <div className="mt-12">
        <SubsectionHeader
          count={PRO_SLICE_COUNT}
          description={t.slicesDescription}
          title={t.slicesTitle}
        />
        <div className="mt-4">
          <PillTabs
            label={t.slicesTitle}
            options={SLICE_TABS.map((id) => ({
              count:
                id === 'all'
                  ? PRO_SLICES.length
                  : PRO_SLICES.filter((slice) => slice.category === id).length,
              id,
              label: id === 'all' ? labels.all : t.sliceGroups[id],
            }))}
            value={tab}
            onChange={setTab}
          />
        </div>
        <ul
          className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3"
          data-slot="pro-slice-grid"
        >
          {visibleSlices.map((slice) => {
            const cnSlice =
              locale === 'cn' ? PRO_SLICE_COPY_CN[slice.name] : undefined;
            const title = cnSlice?.title ?? slice.title;
            const description = cnSlice?.description ?? slice.description;
            const infra = cnSlice?.infra ?? slice.infra;

            return (
              <li
                key={slice.name}
                className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/20"
                data-pro-slice={slice.name}
              >
                <ProSliceVisual locale={locale} name={slice.name} />
                <div className="flex flex-1 flex-col p-4">
                  <h4 className="text-sm font-medium text-foreground">
                    {title}
                  </h4>
                  <code className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
                    @plate-pro/{slice.name}
                  </code>
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {description}
                  </p>
                  <p
                    className="mt-3 inline-flex h-5 max-w-full min-w-0 items-center gap-1.5 self-start rounded-full border bg-muted/40 px-2 text-xs text-muted-foreground"
                    title={infra}
                  >
                    <ServerIcon aria-hidden className="size-3 shrink-0" />
                    <span className="truncate">{infra}</span>
                  </p>
                  <div className="mt-auto flex items-center gap-4 pt-3 text-xs">
                    {slice.demoHref && (
                      <Link
                        className={QUIET_LINK}
                        href={hrefWithLocale(slice.demoHref, locale)}
                      >
                        {labels.liveDemo}
                        <ArrowUpRightIcon aria-hidden className="size-3" />
                      </Link>
                    )}
                    <Link
                      className={QUIET_LINK}
                      href={hrefWithLocale(slice.docHref, locale)}
                    >
                      {labels.docs}
                      <ArrowRightIcon aria-hidden className="size-3" />
                    </Link>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-12">
        <SubsectionHeader
          count={PRO_SKILLS.length}
          description={t.skillsDescription}
          link={{
            href: hrefWithLocale('/docs/pro/installation', locale),
            label: t.skillsLink,
          }}
          title={t.skillsTitle}
        />
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PRO_SKILLS.map((skill) => (
            <li
              key={skill.name}
              className="min-w-0 rounded-xl border bg-muted/30 p-4"
              data-pro-skill={skill.name}
            >
              <code className="block truncate font-mono text-[13px] font-medium text-foreground">
                {skill.name}
              </code>
              <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                {locale === 'cn'
                  ? (PRO_SKILL_DESC_CN[skill.name] ?? skill.description)
                  : skill.description}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function BusinessDeliverables({
  locale,
}: {
  locale: DeliverablesLocale;
}) {
  const t = COPY[locale].business;
  const { labels } = COPY[locale];
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [hardeningSkill] = BUSINESS_SKILLS;
  const artifactCopy: Readonly<Record<string, ArtifactCopy>> = t.artifacts;
  const artifacts = [
    ...BUSINESS_MODULES.map((item) => ({
      docHref: item.docHref,
      identifiers: [`@plate-business/${item.name}`],
      infra: artifactCopy[item.name]?.infra ?? item.infra,
      name: item.name,
      path: getModulePath(item.files),
      description: artifactCopy[item.name]?.description ?? item.description,
      title: artifactCopy[item.name]?.title ?? item.title,
    })),
    {
      ...t.artifacts.verify,
      docHref: '/docs/business/verify',
      identifiers: ['plate verify', hardeningSkill.name],
      infra: t.verifyInfra,
      name: 'verify',
      path: '.github/workflows/plate-verify.yml',
    },
  ];

  return (
    <section
      aria-labelledby="business-deliverables-heading"
      className="mt-20 scroll-mt-20"
      id="business-deliverables"
    >
      <SectionHeader
        docsHref={hrefWithLocale('/docs/business', locale)}
        docsLabel={t.docsLink}
        heading={t.heading}
        headingId="business-deliverables-heading"
        label="Business"
        price={formatTierPrice('business', locale)}
        subtitle={t.subtitle}
      />

      <div
        aria-labelledby="trust-boundaries-heading"
        className="mt-8"
        role="group"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <ShieldCheckIcon
                aria-hidden
                className="size-3.5 text-foreground"
              />
              {t.trustBadge}
            </p>
            <h3
              className="mt-1.5 text-lg font-semibold tracking-tight text-balance"
              id="trust-boundaries-heading"
            >
              {t.trustHeading}
            </h3>
          </div>
          <Button
            className="gap-1.5 shadow-none"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              copyToClipboard(ENTERPRISE_AGENT_INTAKE_PROMPT);
            }}
          >
            {isCopied ? (
              <CheckIcon className="size-3.5" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
            {isCopied ? t.copyIntakeCopied : t.copyIntakeButton}
          </Button>
        </div>

        <ol className="mt-4 grid gap-3 md:grid-cols-3">
          {t.risks.map((risk, index) => (
            <li
              key={risk.title}
              className="flex min-w-0 flex-col rounded-xl border bg-card p-4"
            >
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <h4 className="text-sm font-semibold text-foreground">
                  {risk.title}
                </h4>
              </div>
              <p className="mt-2.5 flex items-start gap-2 text-sm leading-relaxed text-muted-foreground">
                <XIcon
                  aria-hidden
                  className="mt-1 size-3.5 shrink-0 text-rose-500/80"
                  strokeWidth={2.5}
                />
                {risk.problem}
              </p>
              <p className="mt-2.5 flex items-start gap-2 border-t border-dashed pt-2.5 text-sm leading-relaxed text-foreground/90">
                <CheckIcon
                  aria-hidden
                  className="mt-1 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                  strokeWidth={2.5}
                />
                {risk.fix}
              </p>
            </li>
          ))}
        </ol>

        <div className="mt-3 grid gap-3 lg:grid-cols-12">
          <VisualTile
            className="lg:col-span-7"
            description={t.visuals.redaction.description}
            title={t.visuals.redaction.title}
          >
            <WireRedactionPreview locale={locale} />
          </VisualTile>
          <VisualTile
            className="lg:col-span-5"
            description={t.visuals.gate.description}
            title={t.visuals.gate.title}
          >
            <AgentGateFlow locale={locale} />
          </VisualTile>
        </div>
      </div>

      <div className="mt-12">
        <SubsectionHeader
          count={artifacts.length}
          description={t.artifactsDescription}
          title={t.artifactsTitle}
        />
        <ul className="mt-4 grid gap-3 md:grid-cols-2">
          {artifacts.map((artifact) => (
            <li
              key={artifact.name}
              className="flex min-w-0 flex-col rounded-xl border bg-card p-5"
              data-business-artifact={artifact.name}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <LabelPill label="Business" />
                {artifact.identifiers.map((identifier, index) => (
                  <React.Fragment key={identifier}>
                    {index > 0 && (
                      <span aria-hidden className="text-xs text-border">
                        ·
                      </span>
                    )}
                    <code className="font-mono text-xs break-all text-muted-foreground">
                      {identifier}
                    </code>
                  </React.Fragment>
                ))}
              </div>
              <h4 className="mt-3 text-base font-semibold tracking-tight">
                {artifact.title}
              </h4>
              <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-muted-foreground">
                {artifact.description}
              </p>
              <dl className="mt-4 grid gap-1.5 text-xs">
                <div className="flex min-w-0 gap-3">
                  <dt className="w-16 shrink-0 text-muted-foreground">
                    {labels.path}
                  </dt>
                  <dd className="min-w-0 font-mono break-all text-foreground/90">
                    {artifact.path}
                  </dd>
                </div>
                <div className="flex min-w-0 gap-3">
                  <dt className="w-16 shrink-0 text-muted-foreground">
                    {labels.runsOn}
                  </dt>
                  <dd className="min-w-0 text-foreground/90">
                    {artifact.infra}
                  </dd>
                </div>
              </dl>
              <div className="mt-auto pt-4">
                <Link
                  className={cn(QUIET_LINK, 'text-sm')}
                  href={hrefWithLocale(artifact.docHref, locale)}
                >
                  {labels.readDocs}
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </Link>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-12">
        <SubsectionHeader
          count={BUSINESS_CANARY_COUNT}
          description={t.checksDescription}
          link={{
            href: hrefWithLocale('/docs/business/security-proof', locale),
            label: t.checksLink,
          }}
          title={t.checksTitle}
        />
        <div className="mt-4 grid gap-3 lg:grid-cols-12">
          <VisualTile
            className="lg:col-span-7"
            description={t.visuals.verify.description}
            title={t.visuals.verify.title}
          >
            <VerifyCheckRun locale={locale} />
          </VisualTile>
          <ul className="grid gap-3 sm:grid-cols-2 lg:col-span-5">
            {BUSINESS_CANARY_GROUPS.map((group) => (
              <li
                key={group.id}
                className="flex min-w-0 flex-col rounded-xl border bg-card p-4"
                data-business-check-group={group.id}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h4 className="text-sm font-semibold text-foreground">
                    {t.groups[group.id].title}
                  </h4>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {group.canaries.length}
                  </span>
                </div>
                <ul className="mt-2.5 flex flex-col gap-1.5">
                  {t.groups[group.id].highlights.map((highlight) => (
                    <li
                      key={highlight}
                      className="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground"
                    >
                      <CheckIcon
                        aria-hidden
                        className="mt-0.5 size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                        strokeWidth={2.5}
                      />
                      {highlight}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>

        <Collapsible className="mt-3 overflow-hidden rounded-xl border bg-card">
          <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset">
            {t.catalogTrigger}
            <ChevronDownIcon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div
              className="grid gap-px border-t bg-border sm:grid-cols-2 xl:grid-cols-4"
              data-slot="business-canary-list"
            >
              {BUSINESS_CANARY_GROUPS.map((group) => (
                <div key={group.id} className="min-w-0 bg-card p-4">
                  <p className="flex items-baseline justify-between gap-2 text-xs font-medium text-muted-foreground">
                    {t.groups[group.id].title}
                    <span className="font-mono tabular-nums">
                      {group.canaries.length}
                    </span>
                  </p>
                  <ol className="mt-3 flex flex-col gap-2.5">
                    {group.canaries.map((canary) => (
                      <li key={canary.id} className="min-w-0">
                        <p className="text-[13px] leading-snug text-foreground">
                          {locale === 'cn'
                            ? (BUSINESS_CANARY_TITLES_CN[canary.id] ??
                              canary.title)
                            : canary.title}
                        </p>
                        <code className="mt-0.5 block font-mono text-[11px] break-all text-muted-foreground">
                          {canary.id}
                        </code>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </section>
  );
}
