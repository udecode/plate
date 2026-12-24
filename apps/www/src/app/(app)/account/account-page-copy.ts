import type {
  AccountResponse,
  AuthProviders,
  PlanTier,
} from '@/lib/account-session';

import {
  type AccountLocale,
  BUSINESS_MODULES,
  PRO_SLICES,
  PRO_TEMPLATES,
} from './account-catalog';

export type ApiKey = AccountResponse['apiKeys'][number];

export type ApiKeyScopePreset =
  | 'skills:read'
  | 'skills:read,verify:run'
  | 'verify:run';

export type AccountState =
  | { data: AccountResponse; status: 'signed-in' }
  | { error: string; status: 'error' }
  | { providers: AuthProviders; status: 'signed-out' }
  | { status: 'loading' };

export type SetupStep = 'install' | 'invite' | 'key' | 'setup';

export type SetupProgress = Record<SetupStep, boolean>;

export type AccountPrimaryAction =
  | 'banner-refresh'
  | 'banner-step'
  | 'create-api-key'
  | 'invite-seat'
  | 'none'
  | 'setup-copy-components'
  | 'setup-copy-env'
  | 'upgrade-pro';

export type TemplateSeatStatus =
  | 'invited-self'
  | 'needs-github-link'
  | 'needs-seat'
  | 'pending-invite'
  | 'ready';

export type AccountSeatState = Readonly<{
  canAddSelf: boolean;
  githubUsername: string | null;
  hasOwnerGithubInvite: boolean;
  hasSelfSeat: boolean;
  seatActive: number;
  seatCap: number;
  seatTileMuted: boolean;
  seatTileValue: string;
  selfSeatLicense: AccountResponse['licenses'][number] | null;
  showOwnerSeatRow: boolean;
  templateSeatStatus: TemplateSeatStatus;
}>;

export type AccountProfileActions = Readonly<{
  businessActive: boolean;
  isSoloPlan: boolean;
  showBusinessLoyalty: boolean;
  showBusinessTileUpgrade: boolean;
  showHeaderLinkGitHub: boolean;
  showProUpgrade: boolean;
}>;

export function resolveAccountProfileActions(
  account: AccountResponse
): AccountProfileActions {
  const { entitlement } = account;
  const githubUsername = account.user.githubUsername?.trim() || null;
  const businessActive = Boolean(
    entitlement.hasBusinessModules || entitlement.hasPlateVerifyCi
  );
  const isSoloPlan = Boolean(
    entitlement.hasProBlueprints && !entitlement.unlimitedOrgDevs
  );
  const showBusinessLoyalty = Boolean(
    entitlement.isFoundingPlus &&
    !entitlement.hasBusinessModules &&
    entitlement.tier !== 'pro'
  );
  const showBusinessTileUpgrade = Boolean(
    !businessActive && entitlement.hasProBlueprints && !showBusinessLoyalty
  );
  const showProUpgrade = Boolean(
    entitlement.isFoundingPlus && !entitlement.unlimitedOrgDevs
  );
  const showHeaderLinkGitHub = Boolean(
    !githubUsername && !entitlement.hasProBlueprints
  );

  return {
    businessActive,
    isSoloPlan,
    showBusinessLoyalty,
    showBusinessTileUpgrade,
    showHeaderLinkGitHub,
    showProUpgrade,
  };
}

export function resolveAccountSeatState(
  account: AccountResponse
): AccountSeatState {
  const { entitlement } = account;
  const githubUsername = account.user.githubUsername?.trim() || null;
  const normalizedGithubUsername = githubUsername?.toLowerCase() ?? null;
  const selfSeatLicense = normalizedGithubUsername
    ? (account.licenses.find(
        (lic) =>
          lic.githubUsername.trim().toLowerCase() === normalizedGithubUsername
      ) ?? null)
    : null;
  const hasOwnerGithubInvite = Boolean(
    normalizedGithubUsername && account.user.githubInvitationSent
  );
  const hasSelfSeat = Boolean(selfSeatLicense || hasOwnerGithubInvite);
  const canAddSelf = Boolean(
    entitlement.unlimitedOrgDevs && githubUsername && !hasSelfSeat
  );
  const showOwnerSeatRow = Boolean(
    entitlement.unlimitedOrgDevs &&
    hasOwnerGithubInvite &&
    !selfSeatLicense &&
    githubUsername
  );
  const isSoloPlan = Boolean(
    entitlement.hasProBlueprints && !entitlement.unlimitedOrgDevs
  );
  const seatCap = entitlement.unlimitedOrgDevs
    ? (account.orgSeats?.cap ?? 25)
    : isSoloPlan
      ? 1
      : 0;
  const seatActive = entitlement.unlimitedOrgDevs
    ? Math.max(
        account.orgSeats?.active ?? account.licenses.length,
        account.licenses.length + (showOwnerSeatRow ? 1 : 0)
      )
    : isSoloPlan
      ? githubUsername
        ? 1
        : 0
      : 0;
  const seatTileValue = isSoloPlan
    ? `${seatActive} / 1`
    : entitlement.unlimitedOrgDevs
      ? `${seatActive} / ${seatCap}`
      : '0';
  const seatTileMuted = Boolean(
    !entitlement.unlimitedOrgDevs && !(isSoloPlan && githubUsername)
  );

  let templateSeatStatus: TemplateSeatStatus;
  if (!entitlement.unlimitedOrgDevs) {
    templateSeatStatus = !normalizedGithubUsername
      ? 'needs-github-link'
      : hasOwnerGithubInvite
        ? 'invited-self'
        : 'ready';
  } else if (normalizedGithubUsername) {
    if (selfSeatLicense) {
      templateSeatStatus = selfSeatLicense.invitationSentAt
        ? 'invited-self'
        : 'pending-invite';
    } else if (hasOwnerGithubInvite) {
      templateSeatStatus = 'invited-self';
    } else {
      templateSeatStatus = 'needs-seat';
    }
  } else {
    templateSeatStatus = 'needs-seat';
  }

  return {
    canAddSelf,
    githubUsername,
    hasOwnerGithubInvite,
    hasSelfSeat,
    seatActive,
    seatCap,
    seatTileMuted,
    seatTileValue,
    selfSeatLicense,
    showOwnerSeatRow,
    templateSeatStatus,
  };
}

export function resolveAccountPrimaryAction(input: {
  hasCreatedToken: boolean;
  hasExistingKeys: boolean;
  hasProBlueprints: boolean;
  isConfirmingCheckout: boolean;
  isGoogleOrgManager: boolean;
  isPendingCheckoutBanner: boolean;
  isSetupOpen: boolean;
  showBannerStepAction: boolean;
}): AccountPrimaryAction {
  if (input.isConfirmingCheckout) return 'none';
  if (input.isPendingCheckoutBanner) return 'banner-refresh';
  if (!input.hasProBlueprints) return 'upgrade-pro';
  if (input.hasCreatedToken) return 'setup-copy-env';
  if (input.showBannerStepAction) return 'banner-step';
  if (input.isSetupOpen && input.hasExistingKeys) {
    return 'setup-copy-components';
  }
  if (input.isGoogleOrgManager && !input.isSetupOpen) return 'invite-seat';
  return 'create-api-key';
}

export const SETUP_STEPS: readonly SetupStep[] = ['key', 'setup', 'install'];

export const SETUP_STEPS_WITH_INVITE: readonly SetupStep[] = [
  'key',
  'setup',
  'invite',
  'install',
];

export function getCheckoutSetupSteps(
  hasPendingInvite: boolean
): readonly SetupStep[] {
  return hasPendingInvite ? SETUP_STEPS_WITH_INVITE : SETUP_STEPS;
}

export const PLATE_GITHUB_ORG = 'plate-plus';

export const GITHUB_ORG_INVITATION_URL = `https://github.com/orgs/${PLATE_GITHUB_ORG}/invitation`;

export const PLAN_LABELS: Record<PlanTier, string> = {
  business: 'Business',
  enterprise: 'Enterprise',
  founding_plus_personal: 'Founding Plus (Personal)',
  founding_plus_team: 'Founding Plus (Teams)',
  free: 'Free (MIT)',
  pro: 'Pro',
};

export const COPY = {
  cn: {
    acceptGitHubInvite: '接受 GitHub 邀请',
    activatingDetail:
      '付款确认完成后，你的 API 密钥、组织 GitHub 席位与快速安装目录将自动在此解锁。',
    activatingHeading: '正在激活你的方案',
    activatingSupport: '超过一分钟仍未激活？请发邮件至',
    active: '已启用',
    addBusiness: '添加安全与 CI →',
    addSelf: '+ 添加 @',
    apiKeysTile: 'API 密钥',
    cancel: '取消',
    checkingSession: '正在检查 api.platejs.org 会话...',
    checkoutConfirmingDetail: '正在等待 Stripe 完成方案激活，通常只需几秒钟。',
    checkoutConfirmingTitle: '正在确认付款...',
    checkoutDoneTitle: '设置已完成，方案已启用。',
    checkoutPendingDetail:
      '如果你刚刚完成 Stripe 结账，请稍后刷新；否则可在下方选择方案。',
    checkoutPendingTitle: '暂未检测到已激活的付费方案。',
    checkoutRefresh: '刷新状态',
    checkoutRefreshing: '正在刷新...',
    checkoutTitle: '付款成功，方案已启用。约一分钟即可完成设置：',
    confirmRevoke: '确认撤销',
    continueGitHub: '使用 GitHub 登录',
    continueGoogle: '使用 Google 登录',
    copied: '已复制',
    copyCommand: '复制命令',
    copyComponents: '复制 components.json',
    copyComponentsHint:
      '合并到现有 components.json 中。还没有该文件？先运行 npx shadcn@latest init。',
    copyEnv: '复制 .env.local',
    copyOnce: '密钥仅显示一次，请立即复制。',
    created: '创建于',
    createKey: '创建 API 密钥',
    creatingKey: '创建中...',
    dismiss: '关闭',
    done: '完成',
    errApiReach: '无法连接 api.platejs.org，请重试。',
    errCreateKey: '无法创建 API 密钥。',
    errEnterGithub: '请输入 GitHub 用户名。',
    errInvite: '无法发送 GitHub 组织邀请。',
    errLink: '无法开始 GitHub 关联，请重试。',
    errorHeading: '账户服务暂不可用',
    errRevokeKey: '无法撤销 API 密钥。',
    errRevokeSeat: '无法撤销组织席位。',
    errSignOut: '退出登录失败，请重试。',
    expect200: '预期返回 200，并显示你的组织与方案。',
    googleManagerNote:
      '你无需 GitHub 账号，输入开发者的 GitHub 用户名即可邀请。',
    googleUnavailable: 'Google 登录暂未在 api.platejs.org 上启用。',
    heading: '账户',
    included: '已包含',
    invite: '邀请',
    invited: '已邀请',
    inviteLabel: 'GitHub 用户名',
    inviting: '邀请中...',
    keyCreated: '密钥已创建',
    keyName: '密钥名称',
    keyPlaceholder: '例如 CI 或本地开发',
    keyScopeAll: '全部权限（skills:read + verify:run）',
    keyScopeAllShort: '全部权限',
    keyScopeLabel: '密钥权限范围',
    keyScopeSkills: '仅技能与模块（skills:read）',
    keyScopeSkillsShort: '仅技能与模块',
    keyScopeVerify: '仅 CI 验证（verify:run）',
    keyScopeVerifyShort: '仅 CI 验证',
    keysHeading: '组织 API 密钥与 60 秒设置',
    keysLead: '用于私有注册表。以哈希存储，仅显示一次。',
    keysLeadVerify: '用于私有注册表与 plate verify。以哈希存储，仅显示一次。',
    lastUsed: '最后使用',
    linkGitHub: '关联 GitHub',
    linkGitHubToClaimSeat: '关联 GitHub 以领取你的开发者席位。',
    linkingGitHub: '正在跳转 GitHub...',
    manageBilling: '管理账单',
    mintFirst: '创建第一个密钥 ↓',
    neverUsed: '从未使用',
    noGithub: '未关联 GitHub',
    noKeys: '暂无密钥。在上方命名并创建。',
    noSeats: '暂未邀请开发者。',
    notActive: '未启用',
    ownerSeat: '所有者席位',
    pending: '邀请待发送',
    preview: '预览',
    proModulesTile: 'Pro 模块',
    retry: '重试',
    revoke: '撤销',
    seatsCap: (cap: number) => [
      `授权覆盖组织内不限开发者人数。自助 GitHub 组织访问包含 ${cap} 个席位；如需更多，发邮件至`,
      '免费提高上限。',
    ],
    seatsHeading: '组织 GitHub 席位 (plate-plus)',
    seatsLead: ['邀请开发者加入私有', 'GitHub 组织。'],
    seatsLeadSolo: ['私有', 'GitHub 组织的访问权限。'],
    seatsTile: '组织 GitHub 席位',
    setupGuide: '配置指南',
    setupHeading: '注册表配置',
    setupHide: '收起配置',
    setupPlaceholderHint:
      '将 <your-api-key> 替换为已保存的密钥，或在上方新建一个。',
    signInCues: {
      keys: ['API 密钥', '全组织可用'],
      packs: [
        `${PRO_TEMPLATES.length} 个模板`,
        `${PRO_SLICES.length + BUSINESS_MODULES.length} 个模块`,
      ],
      seats: ['GitHub 席位', '面向整个团队'],
    },
    signInFounding: 'Founding Plus：请使用购买时的 GitHub 账号。',
    signInHeading: '登录 Plate',
    signInLead: '管理方案、API 密钥与组织 GitHub 席位。',
    signInManagers: '管理者：使用 Google 即可管理账单、签发密钥并邀请开发者。',
    signOut: '退出登录',
    signingOut: '正在退出...',
    soloNote:
      'Founding Plus Personal 包含 1 个开发者席位。升级至 Pro 即可不限组织开发者。',
    stepActions: {
      install: '浏览并安装',
      invite: '接受 GitHub 邀请',
      setup: '打开配置',
    },
    steps: {
      install: '安装',
      invite: '接受 GitHub 邀请',
      key: '创建密钥',
      setup: '复制配置',
    },
    upgradeBusinessLoyalty: '升级到 Business（享 8 折）',
    upgradeProCredit: '升级到 Pro 组织版（首年减 $299）',
    upgradeProOrg: '升级到 Pro 组织版',
    verifyAccess: '验证访问权限 (/whoami)',
    viewPricing: '查看定价',
  },
  en: {
    acceptGitHubInvite: 'Accept GitHub invite',
    activatingDetail:
      'Your API keys, org GitHub seats, and quick-install catalog will unlock here automatically as soon as payment finishes confirming.',
    activatingHeading: 'Activating your plan',
    activatingSupport: 'Taking longer than a minute? Email',
    active: 'Active',
    addBusiness: 'Add security & CI →',
    addSelf: '+ Add @',
    apiKeysTile: 'API keys',
    cancel: 'Cancel',
    checkingSession: 'Checking your session on api.platejs.org...',
    checkoutConfirmingDetail:
      'Waiting for Stripe to finish activating your plan. This usually takes a few seconds.',
    checkoutConfirmingTitle: 'Confirming your payment...',
    checkoutDoneTitle: 'Setup complete. Your plan is active.',
    checkoutPendingDetail:
      'If you just completed Stripe checkout, refresh in a moment. Otherwise choose a plan below.',
    checkoutPendingTitle: 'No active paid plan detected yet.',
    checkoutRefresh: 'Refresh status',
    checkoutRefreshing: 'Refreshing...',
    checkoutTitle:
      'Payment received. Your plan is active. Finish setup in about a minute:',
    confirmRevoke: 'Confirm revoke',
    continueGitHub: 'Continue with GitHub',
    continueGoogle: 'Continue with Google',
    copied: 'Copied',
    copyCommand: 'Copy command',
    copyComponents: 'Copy components.json',
    copyComponentsHint:
      'Merge into your existing components.json. No file yet? Run npx shadcn@latest init first.',
    copyEnv: 'Copy .env.local',
    copyOnce: 'Shown once. Copy it now.',
    created: 'Created',
    createKey: 'Create API key',
    creatingKey: 'Creating...',
    dismiss: 'Dismiss',
    done: 'Done',
    errApiReach: 'Could not reach api.platejs.org. Please retry.',
    errCreateKey: 'Could not create API key.',
    errEnterGithub: 'Enter a GitHub username.',
    errInvite: 'Could not send GitHub org invite.',
    errLink: 'Could not start GitHub linking. Please retry.',
    errorHeading: 'Account service unavailable',
    errRevokeKey: 'Could not revoke API key.',
    errRevokeSeat: 'Could not revoke org seat.',
    errSignOut: 'Could not sign out. Please retry.',
    expect200: 'Expect 200 with your org and active tier.',
    googleManagerNote:
      'You do not need a GitHub account. Invite developers by GitHub username.',
    googleUnavailable: 'Google sign-in is not enabled on api.platejs.org yet.',
    heading: 'Account',
    included: 'Included',
    invite: 'Invite',
    invited: 'Invited',
    inviteLabel: 'GitHub username',
    inviting: 'Inviting...',
    keyCreated: 'Key created',
    keyName: 'Key name',
    keyPlaceholder: 'e.g. CI or local dev',
    keyScopeAll: 'All scopes (skills:read + verify:run)',
    keyScopeAllShort: 'All scopes',
    keyScopeLabel: 'API key scope',
    keyScopeSkills: 'Skills & modules only (skills:read)',
    keyScopeSkillsShort: 'Skills & modules only',
    keyScopeVerify: 'CI verify only (verify:run)',
    keyScopeVerifyShort: 'CI verify only',
    keysHeading: 'Org API keys & 60-second setup',
    keysLead:
      'Authenticate private registries. Keys are hashed at rest and shown once.',
    keysLeadVerify:
      'Authenticate private registries and plate verify. Keys are hashed at rest and shown once.',
    lastUsed: 'Last used',
    linkGitHub: 'Link GitHub',
    linkGitHubToClaimSeat: 'Link GitHub to claim your seat.',
    linkingGitHub: 'Redirecting to GitHub...',
    manageBilling: 'Manage billing',
    mintFirst: 'Mint your first key ↓',
    neverUsed: 'Never used',
    noGithub: 'No GitHub linked',
    noKeys: 'No keys yet. Name one above and create it.',
    noSeats: 'No developers invited yet.',
    notActive: 'Not active',
    ownerSeat: 'Owner seat',
    pending: 'Invite queued',
    preview: 'Preview',
    proModulesTile: 'Pro modules',
    retry: 'Retry',
    revoke: 'Revoke',
    seatsCap: (cap: number) => [
      `Your license covers unlimited developers. Self-serve GitHub access includes ${cap} seats. Email`,
      'to raise the cap for free.',
    ],
    seatsHeading: 'Org GitHub seats (plate-plus)',
    seatsLead: ['Invite developers to the private', 'GitHub org.'],
    seatsLeadSolo: ['GitHub access to the private', 'org.'],
    seatsTile: 'Org GitHub seats',
    setupGuide: 'Setup guide',
    setupHeading: 'Registry setup',
    setupHide: 'Hide setup',
    setupPlaceholderHint:
      'Replace <your-api-key> with a saved key, or create a new one above.',
    signInCues: {
      keys: ['API keys', 'Org-wide'],
      packs: [
        `${PRO_TEMPLATES.length} templates`,
        `${PRO_SLICES.length + BUSINESS_MODULES.length} source packs`,
      ],
      seats: ['GitHub seats', 'For your team'],
    },
    signInFounding:
      'Founding Plus buyers should sign in with the GitHub account they paid with.',
    signInHeading: 'Sign in to Plate',
    signInLead: 'Manage your plan, API keys, and org GitHub seats.',
    signInManagers:
      'Managers can use Google alone to manage billing, mint keys, and invite developers.',
    signOut: 'Sign out',
    signingOut: 'Signing out...',
    soloNote:
      'Founding Plus Personal covers 1 developer seat. Upgrade to a Pro org plan for unlimited developers.',
    stepActions: {
      install: 'Browse & install',
      invite: 'Accept GitHub invite',
      setup: 'Open setup',
    },
    steps: {
      install: 'Install',
      invite: 'Accept GitHub invite',
      key: 'Create key',
      setup: 'Copy setup',
    },
    upgradeBusinessLoyalty: 'Upgrade to Business (20% off)',
    upgradeProCredit: 'Upgrade to Pro org ($299 off Year 1)',
    upgradeProOrg: 'Upgrade to Pro org',
    verifyAccess: 'Verify access (/whoami)',
    viewPricing: 'View pricing',
  },
} as const;

export function formatAuthCallbackError(
  code: string,
  locale: AccountLocale
): string {
  const normalized = code.trim().toLowerCase();
  if (normalized === 'account_not_linked') {
    return locale === 'cn'
      ? '无法自动关联该账号，因为该登录方式的邮箱尚未验证。请先验证邮箱或使用原有方式登录。'
      : 'We could not link that account automatically because its email is not verified. Sign in with your existing method or verify your email first.';
  }
  if (normalized === "email_doesn't_match") {
    return locale === 'cn'
      ? '该 GitHub 账号的主邮箱与当前账户邮箱不一致。请关联同邮箱 GitHub 账号，或直接在下方「组织 GitHub 席位」邀请任意 GitHub 用户名。'
      : 'That GitHub account uses a different email address. Link a GitHub account with the same verified email, or invite any GitHub username directly under Org GitHub seats.';
  }
  if (normalized === 'account_already_linked_to_different_user') {
    return locale === 'cn'
      ? '该 GitHub 账号已关联到另一个 Plate 账户。'
      : 'That GitHub account is already linked to another Plate account.';
  }
  if (normalized === 'access_denied') {
    return locale === 'cn'
      ? '登录已在完成前取消。'
      : 'Sign-in was canceled before completion.';
  }
  return locale === 'cn'
    ? '认证未完成，请重试。'
    : 'Authentication did not complete. Please try again.';
}

export function formatDate(
  value: string | null,
  locale: AccountLocale
): string {
  if (!value) return locale === 'cn' ? '从未' : 'Never';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return locale === 'cn' ? '未知' : 'Unknown';
  }
  return parsed.toLocaleDateString(locale === 'cn' ? 'zh-CN' : 'en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
