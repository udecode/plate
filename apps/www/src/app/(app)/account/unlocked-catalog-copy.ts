import { PRICING_CHECKOUT_FLAGS } from '@/lib/pricing';

import {
  type AccountLocale,
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  PRO_SKILLS,
  PRO_SLICES,
  PRO_TEMPLATES,
} from './account-catalog';

export type CatalogItem = {
  command: string;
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

export const PRO_CTA_LABEL: Record<AccountLocale, string> = {
  cn: PRICING_CHECKOUT_FLAGS.proStripeHandoff ? '开通 Pro' : '获取 Pro',
  en: PRICING_CHECKOUT_FLAGS.proStripeHandoff ? 'Start Pro' : 'Get Pro',
};

export const BUSINESS_CTA_LABEL: Record<AccountLocale, string> = {
  cn: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
    ? '开通 Business'
    : '获取 Business',
  en: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
    ? 'Start Business'
    : 'Get Business',
};

export const COPY = {
  cn: {
    billingNote: (monthly: number, isEmailCheckout: boolean) =>
      `约 $${monthly}/月 · 按年计费，不含税${isEmailCheckout ? ' · 邮件下单' : ''}`,
    businessDocs: 'Business 文档',
    businessLocked: `升级至 Business 以解锁 ${BUSINESS_MODULES.length} 个安全包、${BUSINESS_CANARY_COUNT} 项可用安全检查与 plate verify CI。`,
    ciVerified: 'CI 验证',
    clearFilter: '清除筛选',
    compare: '比较方案',
    copied: '已复制',
    copy: '复制',
    demo: '演示',
    docs: '文档',
    filter: '按名称或关键词筛选',
    foundingNote:
      'Plate Plus 买家：使用购买时的 GitHub 账号登录即可恢复 Founding Plus。',
    keyReady: '密钥就绪',
    matchesElsewhere: '其他标签页有匹配项：',
    needsKey: '需要密钥',
    noMatches: '没有匹配项。',
    ofLabel: '项已解锁，共',
    popular: '推荐',
    proDocs: 'Pro 文档',
    quickInstall: '快速安装',
    quickInstallLead:
      '使用 plate-plus GitHub 席位克隆模板。模块与技能命令会读取 .env.local 中的 PLATE_API_KEY。',
    registryCommandsHeading: '注册表模块、技能与 CI',
    requires: '依赖',
    sync: '增量同步',
    tabNames: { business: 'Business', modules: '模块', skills: '技能' },
    templateKinds: {
      agent: 'AI 智能体应用',
      paper: '分页文档',
      space: '协作工作区',
    },
    upgradeBusiness: [
      'Pro 的全部内容',
      `${BUSINESS_MODULES.length} 个安全包 + plate verify CI`,
      `${BUSINESS_CANARY_COUNT} 项可用安全检查，在自有 CI 中运行`,
    ],
    upgradeHeading: '解锁组织密钥、模板与模块',
    upgradeLead:
      '选择方案后，即可在此签发 API 密钥并邀请开发者加入 plate-plus。',
    upgradePro: [
      `${PRO_TEMPLATES.length} 个 Web 应用模板：Space、Paper、Agent`,
      `${PRO_SLICES.length} 个 @plate-pro 模块 + ${PRO_SKILLS.length} 项部署技能`,
      '组织 API 密钥，不限开发者人数',
    ],
    verifyDescription: `在你的 CI 中运行基于属性的编辑器模糊测试、对抗性安全探测与 ${BUSINESS_CANARY_COUNT} 项可用安全检查，零客户 PII 离开你的环境。`,
    verifyTitle: 'plate verify CI 运行器',
    yearUnit: '/年',
  },
  en: {
    billingNote: (monthly: number, isEmailCheckout: boolean) =>
      `~$${monthly}/mo equiv · Annual, excl. VAT${isEmailCheckout ? ' · Email checkout' : ''}`,
    businessDocs: 'Business docs',
    businessLocked: `Upgrade to Business to unlock ${BUSINESS_MODULES.length} security packs, ${BUSINESS_CANARY_COUNT} available security checks, and plate verify CI.`,
    ciVerified: 'CI verified',
    clearFilter: 'Clear filter',
    compare: 'Compare plans',
    copied: 'Copied',
    copy: 'Copy',
    demo: 'Demo',
    docs: 'Docs',
    filter: 'Filter by name or keyword',
    foundingNote:
      'Plate Plus buyer? Sign in with the GitHub account you paid with to restore Founding Plus.',
    keyReady: 'Key ready',
    matchesElsewhere: 'Matches in other tabs:',
    needsKey: 'Needs a key',
    noMatches: 'Nothing matches that filter.',
    ofLabel: 'unlocked of',
    popular: 'Popular',
    proDocs: 'Pro docs',
    quickInstall: 'Quick install',
    quickInstallLead:
      'Clone templates with your plate-plus GitHub seat. Module commands read PLATE_API_KEY from .env.local.',
    registryCommandsHeading: 'Registry modules, skills & CI',
    requires: 'Requires',
    sync: 'Upgrade sync',
    tabNames: { business: 'Business', modules: 'Modules', skills: 'Skills' },
    templateKinds: {
      agent: 'AI agent app',
      paper: 'Paginated documents',
      space: 'Collaborative workspace',
    },
    upgradeBusiness: [
      'Everything in Pro',
      `${BUSINESS_MODULES.length} security packs + plate verify CI`,
      `${BUSINESS_CANARY_COUNT} available security checks in your own CI`,
    ],
    upgradeHeading: 'Unlock org keys, templates, and modules',
    upgradeLead:
      'Pick a plan to issue API keys here and invite your developers to plate-plus.',
    upgradePro: [
      `${PRO_TEMPLATES.length} web app templates: Space, Paper, Agent`,
      `${PRO_SLICES.length} @plate-pro/* modules + ${PRO_SKILLS.length} deploy & upgrade skills`,
      'Org API keys, unlimited developers',
    ],
    verifyDescription: `Run property-based editor fuzzing, adversarial breach probes, and up to ${BUSINESS_CANARY_COUNT} available security checks in your own CI with zero customer PII leaving your infrastructure.`,
    verifyTitle: 'plate verify CI runner',
    yearUnit: '/yr',
  },
} as const;
