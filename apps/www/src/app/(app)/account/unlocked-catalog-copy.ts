import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  PRO_SKILLS,
  PRO_SLICES,
  PRO_TEMPLATES,
} from './account-catalog';

export type CatalogItem = {
  command: string;
  commandLabel: string;
  description: string;
  id: string;
  label: string;
  summary: string;
  deps?: readonly string[];
  docHref?: string;
  syncCommand?: string;
};

export const CATALOG_TOTAL =
  PRO_TEMPLATES.length +
  PRO_SLICES.length +
  PRO_SKILLS.length +
  BUSINESS_MODULES.length +
  BUSINESS_SKILLS.length +
  1;

export const COPY = {
  cn: {
    billingNote: (monthly: number, isEmailCheckout: boolean) =>
      `约 $${monthly}/月 · 按年计费，不含税${isEmailCheckout ? ' · 通过邮件订购' : ''}`,
    businessDocs: 'Business 文档',
    businessLocked: `升级至 Business 以解锁 ${BUSINESS_MODULES.length} 个安全包、${BUSINESS_CANARY_COUNT} 项可用安全检查与 plate verify CI。`,
    clearFilter: '清除筛选',
    compare: '比较方案',
    copied: '已复制',
    copy: '复制',
    copySalesEmail: '复制销售邮箱',
    demo: '演示',
    docs: '文档',
    filter: '按名称或关键词筛选',
    foundingNote:
      'Plate Plus 买家：使用购买时的 GitHub 账号登录即可恢复 Founding Plus。',
    install: '安装',
    installedAutomatically: '安装时自动拉取',
    installOrUpdate: '安装或更新',
    invitePending: '邀请待发送',
    inviteSent: '邀请已发送 · 去接受',
    keyReady: '密钥就绪',
    lockedLabel: '需要 Business 方案',
    matchesElsewhere: '其他标签页有匹配项：',
    needsKey: '需要密钥',
    needsSeat: '需要 GitHub 席位',
    noMatches: '没有匹配项。',
    ofLabel: '项已解锁，共',
    orderByEmailLabel: '邮件订购：',
    proDocs: 'Pro 文档',
    quickInstall: '快速安装',
    quickInstallLead:
      '使用 plate-pro GitHub 席位克隆模板。源码包与技能命令需要 components.json 中的注册表配置以及 .env.local 中的 PLATE_API_KEY。',
    registryCommandsHeading: '注册表源码包、技能与 CI',
    releaseNotes: (label?: string) =>
      label ? `${label} 发布记录` : '发布记录',
    requires: '依赖',
    runInCi: '在 CI 中运行',
    seatReady: '席位就绪',
    tabNames: { business: 'Business', modules: 'Pro 源码包', skills: '技能' },
    templateKinds: {
      agent: 'AI 智能体应用',
      paper: '分页文档',
      space: '协作工作区',
    },
    templateNames: {
      agent: 'Agent',
      paper: 'Paper',
      space: 'Space',
    },
    templatesHeading: 'GitHub 模板 (plate-pro)',
    updateLater: '后续更新',
    upgradeBusiness: [
      'Pro 的全部内容',
      `${BUSINESS_MODULES.length} 个安全包 + plate verify CI`,
      `${BUSINESS_CANARY_COUNT} 项可用安全检查，在自有 CI 中运行`,
    ],
    upgradeHeading: '解锁组织密钥、模板与源码包',
    upgradeLead:
      '选择方案后，即可在此签发 API 密钥并邀请开发者加入 plate-pro。',
    upgradePro: [
      `${PRO_TEMPLATES.length} 个 Web 应用模板：Space、Paper、Agent`,
      `${PRO_SLICES.length} 个 @plate-pro/* 源码包 + ${PRO_SKILLS.length} 项部署与升级技能`,
      '组织 API 密钥，不限开发者人数',
    ],
    verifyDescription: `在你的 CI 中运行基于属性的编辑器模糊测试、对抗性安全探测与 ${BUSINESS_CANARY_COUNT} 项可用安全检查，零客户 PII 离开你的环境。`,
    verifyTitle: `在自有 CI 中运行编辑器模糊测试、对抗性安全探测与 ${BUSINESS_CANARY_COUNT} 项安全检查`,
    yearUnit: '/年',
  },
  en: {
    billingNote: (monthly: number, isEmailCheckout: boolean) =>
      `~$${monthly}/mo equiv · Annual, excl. VAT${isEmailCheckout ? ' · Order by email' : ''}`,
    businessDocs: 'Business docs',
    businessLocked: `Upgrade to Business to unlock ${BUSINESS_MODULES.length} security packs, ${BUSINESS_CANARY_COUNT} available security checks, and plate verify CI.`,
    clearFilter: 'Clear filter',
    compare: 'Compare plans',
    copied: 'Copied',
    copy: 'Copy',
    copySalesEmail: 'Copy sales email',
    demo: 'Demo',
    docs: 'Docs',
    filter: 'Filter by name or keyword',
    foundingNote:
      'Plate Plus buyer? Sign in with the GitHub account you paid with to restore Founding Plus.',
    install: 'Install',
    installedAutomatically: 'Installed automatically',
    installOrUpdate: 'Install or update',
    invitePending: 'Invite pending',
    inviteSent: 'Invite sent · Accept',
    keyReady: 'Key ready',
    lockedLabel: 'Requires Business',
    matchesElsewhere: 'Matches in other tabs:',
    needsKey: 'Needs a key',
    needsSeat: 'Needs a GitHub seat',
    noMatches: 'Nothing matches that filter.',
    ofLabel: 'unlocked of',
    orderByEmailLabel: 'Order by email:',
    proDocs: 'Pro docs',
    quickInstall: 'Quick install',
    quickInstallLead:
      'Clone templates with your plate-pro GitHub seat. Source packs and skills need the registries in components.json and PLATE_API_KEY in .env.local.',
    registryCommandsHeading: 'Registry source packs, skills & CI',
    releaseNotes: (label?: string) =>
      label ? `${label} release notes` : 'Release notes',
    requires: 'Requires',
    runInCi: 'Run in CI',
    seatReady: 'Seat ready',
    tabNames: { business: 'Business', modules: 'Pro packs', skills: 'Skills' },
    templateKinds: {
      agent: 'AI agent app',
      paper: 'Paginated documents',
      space: 'Collaborative workspace',
    },
    templateNames: {
      agent: 'Agent',
      paper: 'Paper',
      space: 'Space',
    },
    templatesHeading: 'GitHub templates (plate-pro)',
    updateLater: 'Update later',
    upgradeBusiness: [
      'Everything in Pro',
      `${BUSINESS_MODULES.length} security packs + plate verify CI`,
      `${BUSINESS_CANARY_COUNT} available security checks in your own CI`,
    ],
    upgradeHeading: 'Unlock org keys, templates, and source packs',
    upgradeLead:
      'Pick a plan to issue API keys here and invite your developers to plate-pro.',
    upgradePro: [
      `${PRO_TEMPLATES.length} web app templates: Space, Paper, Agent`,
      `${PRO_SLICES.length} @plate-pro/* source packs + ${PRO_SKILLS.length} deploy & upgrade skills`,
      'Org API keys, unlimited developers',
    ],
    verifyDescription: `Run property-based editor fuzzing, adversarial breach probes, and ${BUSINESS_CANARY_COUNT} available security checks in your own CI with zero customer PII leaving your infrastructure.`,
    verifyTitle: `Editor fuzzing, adversarial breach probes, and ${BUSINESS_CANARY_COUNT} security checks in your own CI`,
    yearUnit: '/yr',
  },
} as const;
