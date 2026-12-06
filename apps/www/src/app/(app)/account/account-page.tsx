'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CloudOffIcon,
  CopyIcon,
  CreditCardIcon,
  KeyRoundIcon,
  Link2Icon,
  LogOutIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserPlusIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Icons } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { FOUNDING_PLUS_SUMMARY, getTierCheckoutHref } from '@/lib/pricing';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  type AccountLocale,
  getBusinessSkillSyncCommand,
  getPlateVerifyCommand,
  getProSkillSyncCommand,
  getWhoamiCommand,
} from './account-catalog';
import { UnlockedCatalog } from './unlocked-catalog';

type ApiKeyScopePreset =
  | 'skills:read'
  | 'skills:read,verify:run'
  | 'verify:run';

type PlanTier =
  | 'business'
  | 'enterprise'
  | 'founding_plus_personal'
  | 'founding_plus_team'
  | 'free'
  | 'pro';

type AuthProviders = {
  github: boolean;
  google: boolean;
};

type AccountResponse = {
  apiKeys: Array<{
    createdAt: string;
    id: string;
    keyPrefix: string;
    lastUsedAt: string | null;
    name: string;
    scopes: string;
  }>;
  entitlement: {
    businessLoyaltyDiscountPercent: number;
    hasBusinessModules: boolean;
    hasPlateVerifyCi: boolean;
    hasProBlueprints: boolean;
    isFoundingPlus: boolean;
    keepInstalledCodeOnCancel: true;
    proUpgradeCreditUsd?: number;
    tier: PlanTier;
    unlimitedOrgDevs: boolean;
  };
  hasStripeCustomer: boolean;
  licenses: Array<{
    createdAt: string;
    githubUsername: string;
    id: string;
    invitationId: number | null;
    invitationSentAt: string | null;
  }>;
  linkedProviders?: string[];
  providers?: AuthProviders;
  sessionAuthMethod?: string | null;
  stripeEnabled: boolean;
  user: {
    email: string;
    foundingPlusKind: 'personal' | 'team' | null;
    githubUsername: string | null;
    id: string;
    image: string | null;
    isFoundingPlus: boolean;
    name: string | null;
    planTier: PlanTier;
  };
};

type AccountState =
  | { data: AccountResponse; status: 'signed-in' }
  | { error: string; status: 'error' }
  | { providers: AuthProviders; status: 'signed-out' }
  | { status: 'loading' };

const PLATE_API_URL = (
  process.env.NEXT_PUBLIC_PLATE_API_URL || 'https://api.platejs.org'
).replace(/\/$/, '');

const DEFAULT_AUTH_PROVIDERS: AuthProviders = {
  github: true,
  google: false,
};

const PLAN_LABELS: Record<PlanTier, string> = {
  business: 'Business',
  enterprise: 'Enterprise',
  founding_plus_personal: 'Founding Plus (Personal)',
  founding_plus_team: 'Founding Plus (Team)',
  free: 'Free (MIT)',
  pro: 'Pro',
};

const BEARER_HEADER_EXAMPLE = [
  'Authorization: Bearer $',
  '{PLATE_API_KEY}',
].join('');

const COPY = {
  cn: {
    active: '已启用',
    apiKeysHeading: '组织 API 密钥',
    apiKeysHint:
      '用于认证私有 Pro / Business 技能注册表与 plate verify CI。密钥以 SHA-256 哈希存储，仅显示一次。',
    apiKeysRequired:
      '需要 Pro、Business 或 Founding Plus 权限以签发 API 密钥。',
    badge: 'Plate 账户',
    billingCardLabel: '账单与结账',
    billingDisabled: '尚未开启在线支付',
    billingEnabled: '已启用 Stripe 账单',
    businessCardLabel: 'Business 安全模块与 CI',
    businessModulesIntro: `在 components.json 中添加 @plate-business（https://api.platejs.org/r/business/{name}.json，使用 ${BEARER_HEADER_EXAMPLE}）并同步 Business 安全加固技能：`,
    businessSetupTitle: 'Business 安全模块与 plate verify CI',
    businessVerifyIntro:
      '在 CI 中使用带 verify:run 权限的 Business 密钥作为 PLATE_VERIFY_KEY（不会向 Plate 发送任何客户 PII）：',
    buyerNoGithubBadge: '无需 GitHub 账号',
    checkingSession: '正在检查 api.platejs.org 会话...',
    configureTitle: '配置项目',
    continueGitHub: '使用 GitHub 登录',
    continueGoogle: '使用 Google 登录',
    copiedKey: '已复制',
    copyCommand: '复制命令',
    copyKey: '复制密钥',
    copyOnceNotice: '请立即复制此 API 密钥，关闭后不会再次显示。',
    createKey: '创建 API 密钥',
    creatingKey: '创建中...',
    dismiss: '关闭',
    errApiReach: '无法连接 api.platejs.org，请重试。',
    errorHeading: '账户服务暂不可用',
    errCreateKey: '无法创建 API 密钥。',
    errEnterGithub: '请输入 GitHub 用户名。',
    errInvite: '无法发送 GitHub 组织邀请。',
    errRevokeKey: '无法撤销 API 密钥。',
    errRevokeSeat: '无法撤销组织席位。',
    foundingDiscountBadge: 'Business 20% 忠诚折扣',
    freeTier: '免费方案',
    googleUnavailableNote: 'Google 登录暂未在 api.platejs.org 上启用。',
    heading: '账户与组织权限',
    inviteButton: '发送邀请',
    inviteLabel: '团队成员 GitHub 用户名',
    invitePlaceholder: 'GitHub 用户名（例如 octocat）',
    inviting: '发送中...',
    keyNameLabel: 'API 密钥名称',
    keyPlaceholder: '密钥名称（例如 CI 或本地开发）',
    keyScopeAll: '全部 Business（skills:read + verify:run）',
    keyScopeLabel: '密钥权限范围',
    keyScopeSkills: '仅技能与模块（skills:read）',
    keyScopeVerify: '仅 CI 验证（verify:run）',
    lastUsed: '最后使用',
    legacyPortal: 'v53 Plus 门户',
    linkGitHub: '关联 GitHub（可选）',
    linkingGitHub: '正在跳转 GitHub...',
    manageBilling: '管理账单',
    neverUsed: '从未使用',
    noKeys: '暂无有效 API 密钥。',
    noLicenses: '暂未邀请团队成员。',
    nonGitHubBuyerSeatHint:
      '你无需拥有 GitHub 账号。直接在下方输入开发者的 GitHub 用户名即可为其开通组织访问权限。',
    notActive: '未启用',
    orgSeatsCardLabel: '组织 GitHub 席位',
    orgSeatsHeading: '组织 GitHub 席位 (plate-plus)',
    orgSeatsHint:
      '邀请组织成员加入私有 GitHub 组织，按组织统一计费且不限开发者人数。',
    orgSeatsRequired:
      '需要 Pro、Business 或 Founding Plus Team 权限以邀请组织成员。Founding Plus Personal 覆盖 1 个开发者席位；升级至 Pro 即可获得不限组织席位。',
    perpetualNote:
      '即使订阅结束，已安装的 MIT 与复制式代码仍会在你的仓库中永久可用。',
    proCardLabel: 'Pro 模板与技能',
    proSetupIntro: `在 .env.local 中设置 PLATE_API_KEY，在 components.json 中添加 @plate-pro（https://api.platejs.org/r/{name}.json，使用 ${BEARER_HEADER_EXAMPLE}），然后同步 Pro 技能：`,
    retry: '重试',
    revoke: '撤销',
    signInBuyerNote:
      '团队负责人、创始人与财务人员可使用 Google 登录完成订阅、管理账单、签发 API 密钥并邀请开发者的 GitHub 用户名，无需个人 GitHub 账号。',
    signInHeading: '登录 Plate',
    signInLead:
      '已有 Plate Plus 终身买家将自动保留 Founding Plus 终身 Pro 权限（Personal 为 1 个开发者席位，Teams 自动升级为不限组织开发者）。Plate v53 Plus 资源同时继续保留在',
    signOut: '退出登录',
    signingOut: '正在退出...',
    soloDev: '1 个开发者席位',
    subtitle:
      '使用 GitHub 或 Google 登录，管理组织方案、团队 GitHub 席位、账单门户与 API 密钥。',
    unlimitedDevs: '不限组织开发者',
    upgradeBusinessLoyalty: '升级到 Business（享 8 折）',
    upgradeProCredit: '升级到 Pro 组织版（首年减 $299）',
    upgradeProOrg: '升级到 Pro 组织版',
    viewPricing: '查看定价',
    whoamiIntro: '使用 /whoami 验证密钥与当前权限：',
  },
  en: {
    active: 'Active',
    apiKeysHeading: 'Org API keys',
    apiKeysHint:
      'Used to authenticate private Pro and Business skill registries and plate verify CI runners. Keys are SHA-256 hashed at rest and shown once.',
    apiKeysRequired:
      'Pro, Business, or Founding Plus access is required to issue org API keys.',
    badge: 'Plate Account',
    billingCardLabel: 'Billing & checkout',
    billingDisabled: 'Paid checkout not enabled yet',
    billingEnabled: 'Stripe billing enabled',
    businessCardLabel: 'Business security & verify CI',
    businessModulesIntro: `Add @plate-business to components.json (https://api.platejs.org/r/business/{name}.json with ${BEARER_HEADER_EXAMPLE}) and sync Business hardening skills:`,
    businessSetupTitle: 'Business security modules & plate verify CI',
    businessVerifyIntro:
      'Pass a Business key with verify:run scope as PLATE_VERIFY_KEY in CI (zero customer PII leaves your runner):',
    buyerNoGithubBadge: 'No GitHub required',
    checkingSession: 'Checking your session on api.platejs.org...',
    configureTitle: 'Configure your project',
    continueGitHub: 'Continue with GitHub',
    continueGoogle: 'Continue with Google',
    copiedKey: 'Copied',
    copyCommand: 'Copy command',
    copyKey: 'Copy key',
    copyOnceNotice: 'Copy this API key now. It will not be shown again.',
    createKey: 'Create API key',
    creatingKey: 'Creating...',
    dismiss: 'Dismiss',
    errApiReach: 'Could not reach api.platejs.org. Please retry.',
    errorHeading: 'Account service unavailable',
    errCreateKey: 'Could not create API key.',
    errEnterGithub: 'Enter a GitHub username.',
    errInvite: 'Could not send GitHub org invite.',
    errRevokeKey: 'Could not revoke API key.',
    errRevokeSeat: 'Could not revoke org seat.',
    foundingDiscountBadge: '20% Business loyalty discount',
    freeTier: 'Free tier',
    googleUnavailableNote:
      'Google sign-in is not enabled on api.platejs.org yet.',
    heading: 'Account & org access',
    inviteButton: 'Send invite',
    inviteLabel: 'Teammate GitHub username',
    invitePlaceholder: 'GitHub username (e.g. octocat)',
    inviting: 'Inviting...',
    keyNameLabel: 'API key name',
    keyPlaceholder: 'Key name (e.g. CI or local dev)',
    keyScopeAll: 'All scopes (skills:read + verify:run)',
    keyScopeLabel: 'API key scope',
    keyScopeSkills: 'Skills & modules only (skills:read)',
    keyScopeVerify: 'CI verify only (verify:run)',
    lastUsed: 'Last used',
    legacyPortal: 'v53 Plus portal',
    linkGitHub: 'Link GitHub (optional)',
    linkingGitHub: 'Redirecting to GitHub...',
    manageBilling: 'Manage billing',
    neverUsed: 'Never used',
    noKeys: 'No active API keys yet.',
    noLicenses: 'No teammates invited yet.',
    nonGitHubBuyerSeatHint:
      'No GitHub account required for you. Enter your developers\u2019 GitHub usernames below to grant org access.',
    notActive: 'Not active',
    orgSeatsCardLabel: 'Org GitHub seats',
    orgSeatsHeading: 'Org GitHub seats (plate-plus)',
    orgSeatsHint:
      'Invite teammates in your organization to the private GitHub org. Flat per-org pricing includes unlimited developers.',
    orgSeatsRequired:
      'Pro, Business, or Founding Plus Team access is required to invite org teammates. Founding Plus Personal covers 1 developer seat; upgrade to Pro for unlimited org seats.',
    perpetualNote:
      'Installed MIT and copied code keeps running in your repo forever even if a subscription ends.',
    proCardLabel: 'Pro templates & skills',
    proSetupIntro: `Set PLATE_API_KEY in .env.local, add @plate-pro to components.json (https://api.platejs.org/r/{name}.json with ${BEARER_HEADER_EXAMPLE}), and sync Pro skills:`,
    retry: 'Retry',
    revoke: 'Revoke',
    signInBuyerNote:
      'Managers, founders, and finance leads can sign in with Google to manage billing, create org API keys, and invite teammates\u2019 GitHub usernames without a GitHub account.',
    signInHeading: 'Sign in to Plate',
    signInLead:
      'Existing Plate Plus buyers automatically retain lifetime Founding Plus Pro access (1 developer seat for Personal, unlimited org developers for Teams). Plate v53 Plus resources also remain live at',
    signOut: 'Sign out',
    signingOut: 'Signing out...',
    soloDev: '1 developer seat',
    subtitle:
      'Sign in with GitHub or Google to manage your org plan, team GitHub seats, billing, and API keys.',
    unlimitedDevs: 'Unlimited org devs',
    upgradeBusinessLoyalty: 'Upgrade to Business (20% off)',
    upgradeProCredit: 'Upgrade to Pro org ($299 off Year 1)',
    upgradeProOrg: 'Upgrade to Pro org',
    viewPricing: 'View pricing',
    whoamiIntro: 'Verify your key and active tier with /whoami:',
  },
} as const;

function formatAuthCallbackError(code: string, locale: AccountLocale): string {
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

function formatDate(value: string | null, locale: AccountLocale): string {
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

function normalizeAuthProviders(raw: unknown): AuthProviders {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_AUTH_PROVIDERS;
  }
  const candidate = raw as Partial<AuthProviders>;
  return {
    github: candidate.github ?? true,
    google: Boolean(candidate.google),
  };
}

function CopyableCommand({
  command,
  copiedLabel,
  copyLabel,
}: {
  command: string;
  copiedLabel: string;
  copyLabel: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <div className="mt-2 flex items-center gap-2 rounded bg-background px-2.5 py-1.5">
      <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[11px] whitespace-nowrap text-foreground">
        {command}
      </code>
      <Button
        aria-label={isCopied ? copiedLabel : copyLabel}
        className="size-6 shrink-0"
        onClick={() => copyToClipboard(command)}
        size="icon"
        type="button"
        variant="ghost"
      >
        {isCopied ? (
          <CheckIcon className="size-3" />
        ) : (
          <CopyIcon className="size-3" />
        )}
      </Button>
    </div>
  );
}

async function fetchAccountState(locale: AccountLocale): Promise<AccountState> {
  try {
    const response = await fetch(`${PLATE_API_URL}/account`, {
      credentials: 'include',
    });
    if (response.status === 401) {
      const payload = (await response.json().catch(() => ({}))) as {
        providers?: unknown;
      };
      return {
        providers: normalizeAuthProviders(payload.providers),
        status: 'signed-out',
      };
    }
    if (!response.ok) {
      return {
        error:
          locale === 'cn'
            ? `账户 API 返回 HTTP ${response.status}。`
            : `Account API returned HTTP ${response.status}.`,
        status: 'error',
      };
    }
    const data = (await response.json()) as AccountResponse;
    return { data, status: 'signed-in' };
  } catch {
    return {
      error:
        locale === 'cn'
          ? '无法连接 api.platejs.org，请稍后重试或重新登录。'
          : 'Could not reach api.platejs.org. Sign in again or retry once the API is reachable.',
      status: 'error',
    };
  }
}

export function AccountPageClient({
  locale = 'en',
}: {
  locale?: AccountLocale;
}) {
  const t = COPY[locale];
  const accountPath = locale === 'cn' ? '/cn/account' : '/account';
  const pricingPath = locale === 'cn' ? '/cn/pricing' : '/pricing';

  const [state, setState] = React.useState<AccountState>({ status: 'loading' });
  const [authCallbackError, setAuthCallbackError] = React.useState<
    string | null
  >(null);

  const [isLinkingGitHub, setIsLinkingGitHub] = React.useState(false);
  const [linkError, setLinkError] = React.useState<string | null>(null);

  const [keyName, setKeyName] = React.useState('');
  const [keyScopePreset, setKeyScopePreset] = React.useState<ApiKeyScopePreset>(
    'skills:read,verify:run'
  );
  const [keyError, setKeyError] = React.useState<string | null>(null);
  const [isCreatingKey, setIsCreatingKey] = React.useState(false);
  const [revokingKeyId, setRevokingKeyId] = React.useState<string | null>(null);
  const [createdToken, setCreatedToken] = React.useState<string | null>(null);

  const [inviteUsername, setInviteUsername] = React.useState('');
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [isInviting, setIsInviting] = React.useState(false);
  const [revokingLicenseId, setRevokingLicenseId] = React.useState<
    string | null
  >(null);

  const [isSigningOut, setIsSigningOut] = React.useState(false);
  const [signOutError, setSignOutError] = React.useState<string | null>(null);
  const { copyToClipboard: copyToken, isCopied: isTokenCopied } =
    useCopyToClipboard();

  const loadAccount = React.useCallback(async () => {
    setState({ status: 'loading' });
    setState(await fetchAccountState(locale));
  }, [locale]);

  const refreshAccountInPlace = React.useCallback(async () => {
    const nextState = await fetchAccountState(locale);
    if (nextState.status === 'signed-in' || nextState.status === 'signed-out') {
      setState(nextState);
    }
  }, [locale]);

  React.useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get('error');
    if (errorCode) {
      params.delete('error');
      params.delete('error_description');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', nextUrl);
    }

    void fetchAccountState(locale).then((nextState) => {
      if (!active) return;
      if (errorCode) {
        setAuthCallbackError(formatAuthCallbackError(errorCode, locale));
      }
      setState(nextState);
    });
    return () => {
      active = false;
    };
  }, [locale]);

  const githubSignInHref = `${PLATE_API_URL}/sign-in?provider=github&returnTo=${encodeURIComponent(accountPath)}`;
  const googleSignInHref = `${PLATE_API_URL}/sign-in?provider=google&returnTo=${encodeURIComponent(accountPath)}`;
  const portalHref = `${PLATE_API_URL}/portal`;

  const handleLinkGitHub = async () => {
    setLinkError(null);
    setAuthCallbackError(null);
    setIsLinkingGitHub(true);
    try {
      const returnUrl = `${window.location.origin}${accountPath}`;
      const response = await fetch(`${PLATE_API_URL}/auth/link-social`, {
        body: JSON.stringify({
          callbackURL: returnUrl,
          disableRedirect: true,
          errorCallbackURL: returnUrl,
          provider: 'github',
        }),
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        url?: string;
      };
      if (!response.ok || !payload.url) {
        setLinkError(
          payload.error ??
            payload.message ??
            (locale === 'cn'
              ? '无法开始 GitHub 关联，请重试。'
              : 'Could not start GitHub linking. Please retry.')
        );
        return;
      }
      window.location.assign(payload.url);
    } catch {
      setLinkError(
        locale === 'cn'
          ? '无法连接 api.platejs.org，请重试。'
          : 'Could not reach api.platejs.org. Please retry.'
      );
    } finally {
      setIsLinkingGitHub(false);
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    setSignOutError(null);
    try {
      const response = await fetch(`${PLATE_API_URL}/sign-out`, {
        body: '{}',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      if (!response.ok) {
        setSignOutError(
          locale === 'cn'
            ? '退出登录失败，请重试。'
            : 'Could not sign out. Please retry.'
        );
        return;
      }
      setCreatedToken(null);
      setLinkError(null);
      await loadAccount();
    } catch {
      setSignOutError(
        locale === 'cn'
          ? '无法连接 api.platejs.org，请重试。'
          : 'Could not reach api.platejs.org. Please retry.'
      );
    } finally {
      setIsSigningOut(false);
    }
  };

  const handleCreateKey = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setKeyError(null);
    setCreatedToken(null);
    setIsCreatingKey(true);
    try {
      const canChooseScopes =
        state.status === 'signed-in' && state.data.entitlement.hasPlateVerifyCi;
      const bodyPayload: { name: string; scopes?: string } = {
        name: keyName.trim() || 'Default key',
      };
      if (canChooseScopes) {
        bodyPayload.scopes = keyScopePreset;
      }
      const response = await fetch(`${PLATE_API_URL}/api-keys`, {
        body: JSON.stringify(bodyPayload),
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        token?: string;
      };
      if (!response.ok || !payload.token) {
        setKeyError(payload.error ?? t.errCreateKey);
        return;
      }
      setCreatedToken(payload.token);
      setKeyName('');
      await refreshAccountInPlace();
    } catch {
      setKeyError(t.errApiReach);
    } finally {
      setIsCreatingKey(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    setKeyError(null);
    setRevokingKeyId(id);
    try {
      const response = await fetch(`${PLATE_API_URL}/api-keys/${id}`, {
        credentials: 'include',
        method: 'DELETE',
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setKeyError(payload.error ?? t.errRevokeKey);
        return;
      }
      await refreshAccountInPlace();
    } catch {
      setKeyError(t.errApiReach);
    } finally {
      setRevokingKeyId(null);
    }
  };

  const handleInviteMember = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    setInviteError(null);
    const username = inviteUsername.trim().replace(/^@/, '');
    if (!username) {
      setInviteError(t.errEnterGithub);
      return;
    }
    setIsInviting(true);
    try {
      const response = await fetch(`${PLATE_API_URL}/licenses`, {
        body: JSON.stringify({ githubUsername: username }),
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setInviteError(payload.error ?? t.errInvite);
        return;
      }
      setInviteUsername('');
      await refreshAccountInPlace();
    } catch {
      setInviteError(t.errApiReach);
    } finally {
      setIsInviting(false);
    }
  };

  const handleRevokeLicense = async (id: string) => {
    setInviteError(null);
    setRevokingLicenseId(id);
    try {
      const response = await fetch(`${PLATE_API_URL}/licenses/${id}`, {
        credentials: 'include',
        method: 'DELETE',
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setInviteError(payload.error ?? t.errRevokeSeat);
        return;
      }
      await refreshAccountInPlace();
    } catch {
      setInviteError(t.errApiReach);
    } finally {
      setRevokingLicenseId(null);
    }
  };

  return (
    <div className="container-wrapper">
      <div className="container max-w-4xl py-10 md:py-16">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <Badge className="mb-3" variant="outline">
              {t.badge}
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
              {t.heading}
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              {t.subtitle}
            </p>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href={pricingPath}>
              {t.viewPricing}
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </Button>
        </div>

        {authCallbackError && (
          <div
            className="mt-6 flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            data-slot="account-auth-error"
            role="alert"
          >
            <span>{authCallbackError}</span>
            <Button
              className="h-auto px-2 py-0.5 text-xs text-destructive hover:text-destructive"
              onClick={() => setAuthCallbackError(null)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t.dismiss}
            </Button>
          </div>
        )}

        {state.status === 'loading' && (
          <div className="mt-8 rounded-xl border bg-card p-6 text-sm text-muted-foreground">
            {t.checkingSession}
          </div>
        )}

        {state.status === 'signed-out' && (
          <div
            className="mt-8 rounded-xl border bg-card p-6 md:p-8"
            data-slot="account-signin-card"
          >
            <div className="grid gap-6 md:grid-cols-[1fr_280px] md:items-center">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">
                  {t.signInHeading}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  {t.signInBuyerNote}
                </p>
                <p className="mt-3 text-sm text-muted-foreground">
                  {t.signInLead}{' '}
                  <a
                    className="font-medium text-foreground underline underline-offset-4"
                    href="https://pro.platejs.org"
                    rel="noreferrer"
                    target="_blank"
                  >
                    pro.platejs.org
                  </a>
                  .
                </p>
              </div>

              <div className="flex flex-col gap-2.5">
                <Button asChild className="w-full" size="default">
                  <a href={githubSignInHref}>
                    <Icons.gitHub className="size-4" />
                    {t.continueGitHub}
                  </a>
                </Button>

                {state.providers.google ? (
                  <Button
                    asChild
                    className="w-full"
                    size="default"
                    variant="outline"
                  >
                    <a href={googleSignInHref}>
                      <Icons.google className="size-4" />
                      {t.continueGoogle}
                    </a>
                  </Button>
                ) : (
                  <Button
                    className="w-full"
                    disabled
                    size="default"
                    title={t.googleUnavailableNote}
                    type="button"
                    variant="outline"
                  >
                    <Icons.google className="size-4" />
                    {t.continueGoogle}
                  </Button>
                )}

                {!state.providers.google && (
                  <p className="text-xs text-muted-foreground">
                    {t.googleUnavailableNote}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {state.status === 'error' && (
          <div
            className="mt-8 rounded-xl border bg-card p-5 md:p-6"
            data-slot="account-error-card"
            role="alert"
          >
            <div className="flex items-start gap-3.5">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground">
                <CloudOffIcon aria-hidden className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold tracking-tight">
                  {t.errorHeading}
                </h2>
                <p className="mt-1 text-sm text-pretty text-muted-foreground">
                  {state.error}
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Button asChild size="sm">
                    <a href={githubSignInHref}>
                      <Icons.gitHub className="size-3.5" />
                      {t.continueGitHub}
                    </a>
                  </Button>
                  <Button
                    onClick={() => void loadAccount()}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <RefreshCwIcon className="size-3.5" />
                    {t.retry}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {state.status === 'signed-in' && (
          <div className="mt-8 flex flex-col gap-6">
            <section className="rounded-xl border bg-card p-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold tracking-tight">
                      {state.data.user.name || state.data.user.email}
                    </h2>
                    <Badge variant="secondary">
                      {PLAN_LABELS[state.data.entitlement.tier]}
                    </Badge>
                    {!state.data.user.githubUsername && (
                      <Badge variant="outline">{t.buyerNoGithubBadge}</Badge>
                    )}
                    {state.data.entitlement.isFoundingPlus && (
                      <Badge variant="outline">
                        <PlateAiIcon className="mr-1 size-3" />
                        {t.foundingDiscountBadge}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {state.data.user.githubUsername
                      ? `@${state.data.user.githubUsername} · `
                      : ''}
                    {state.data.user.email}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {state.data.entitlement.isFoundingPlus &&
                    !state.data.entitlement.unlimitedOrgDevs && (
                      <Button asChild size="sm" variant="secondary">
                        <a href={getTierCheckoutHref('pro')}>
                          {(state.data.entitlement.proUpgradeCreditUsd ?? 0) > 0
                            ? t.upgradeProCredit
                            : t.upgradeProOrg}
                          <ArrowUpRightIcon className="size-3.5" />
                        </a>
                      </Button>
                    )}
                  {state.data.entitlement.isFoundingPlus &&
                    !state.data.entitlement.hasBusinessModules && (
                      <Button asChild size="sm">
                        <a href={getTierCheckoutHref('business')}>
                          {t.upgradeBusinessLoyalty}
                          <ArrowUpRightIcon className="size-3.5" />
                        </a>
                      </Button>
                    )}
                  {state.data.entitlement.isFoundingPlus && (
                    <Button asChild size="sm" variant="outline">
                      <a
                        href={FOUNDING_PLUS_SUMMARY.legacyPortalUrl}
                        rel="noreferrer"
                        target="_blank"
                      >
                        {t.legacyPortal}
                        <ArrowUpRightIcon className="size-3.5" />
                      </a>
                    </Button>
                  )}
                  {!state.data.user.githubUsername && (
                    <Button
                      data-slot="link-github-button"
                      disabled={isLinkingGitHub}
                      onClick={() => void handleLinkGitHub()}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Link2Icon className="size-3.5" />
                      {isLinkingGitHub ? t.linkingGitHub : t.linkGitHub}
                    </Button>
                  )}
                  {state.data.hasStripeCustomer && state.data.stripeEnabled && (
                    <Button asChild size="sm" variant="outline">
                      <a href={portalHref}>
                        <CreditCardIcon className="size-3.5" />
                        {t.manageBilling}
                        <ArrowUpRightIcon className="size-3.5" />
                      </a>
                    </Button>
                  )}
                  <Button
                    disabled={isSigningOut}
                    onClick={() => void handleSignOut()}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <LogOutIcon className="size-3.5" />
                    {isSigningOut ? t.signingOut : t.signOut}
                  </Button>
                </div>
              </div>
              {linkError && (
                <p className="mt-2 text-xs text-destructive" role="alert">
                  {linkError}
                </p>
              )}
              {signOutError && (
                <p className="mt-2 text-xs text-destructive" role="alert">
                  {signOutError}
                </p>
              )}

              <div className="mt-5 grid grid-cols-1 gap-3 border-t pt-5 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {t.proCardLabel}
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {state.data.entitlement.hasProBlueprints
                      ? t.active
                      : t.notActive}
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {t.businessCardLabel}
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {state.data.entitlement.hasBusinessModules ||
                    state.data.entitlement.hasPlateVerifyCi
                      ? t.active
                      : t.notActive}
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {t.orgSeatsCardLabel}
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {state.data.entitlement.unlimitedOrgDevs
                      ? t.unlimitedDevs
                      : state.data.entitlement.hasProBlueprints
                        ? t.soloDev
                        : t.freeTier}
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {t.billingCardLabel}
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {state.data.stripeEnabled
                      ? t.billingEnabled
                      : t.billingDisabled}
                  </div>
                </div>
              </div>
            </section>

            <UnlockedCatalog
              apiUrl={PLATE_API_URL}
              entitlement={state.data.entitlement}
              locale={locale}
              pricingPath={pricingPath}
            />

            <section className="rounded-xl border bg-card p-6">
              <div className="flex items-center gap-2">
                <KeyRoundIcon className="size-4 text-muted-foreground" />
                <h2 className="text-base font-semibold tracking-tight">
                  {t.apiKeysHeading}
                </h2>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {t.apiKeysHint}
              </p>

              {createdToken && (
                <div className="mt-4 rounded-lg border border-foreground/20 bg-muted/40 p-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xs font-medium text-foreground">
                        {t.copyOnceNotice}
                      </p>
                      <code className="mt-1 block font-mono text-xs break-all text-foreground">
                        {createdToken}
                      </code>
                    </div>
                    <Button
                      className="shrink-0"
                      onClick={() => copyToken(createdToken)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {isTokenCopied ? (
                        <CheckIcon className="size-3.5" />
                      ) : (
                        <CopyIcon className="size-3.5" />
                      )}
                      {isTokenCopied ? t.copiedKey : t.copyKey}
                    </Button>
                  </div>
                </div>
              )}

              {state.data.entitlement.hasProBlueprints ? (
                <>
                  <div className="mt-4 space-y-3 rounded-lg border bg-muted/30 p-3.5 text-xs">
                    <div>
                      <p className="font-medium text-foreground">
                        {t.configureTitle}
                      </p>
                      <p className="mt-1 text-muted-foreground">
                        {t.proSetupIntro}
                      </p>
                      <CopyableCommand
                        command={getProSkillSyncCommand(PLATE_API_URL)}
                        copiedLabel={t.copiedKey}
                        copyLabel={t.copyCommand}
                      />
                      <p className="mt-2.5 text-muted-foreground">
                        {t.whoamiIntro}
                      </p>
                      <CopyableCommand
                        command={getWhoamiCommand(PLATE_API_URL)}
                        copiedLabel={t.copiedKey}
                        copyLabel={t.copyCommand}
                      />
                    </div>

                    {(state.data.entitlement.hasBusinessModules ||
                      state.data.entitlement.hasPlateVerifyCi) && (
                      <div className="border-t pt-3">
                        <p className="font-medium text-foreground">
                          {t.businessSetupTitle}
                        </p>
                        {state.data.entitlement.hasBusinessModules && (
                          <>
                            <p className="mt-1 text-muted-foreground">
                              {t.businessModulesIntro}
                            </p>
                            <CopyableCommand
                              command={getBusinessSkillSyncCommand(
                                PLATE_API_URL
                              )}
                              copiedLabel={t.copiedKey}
                              copyLabel={t.copyCommand}
                            />
                          </>
                        )}
                        {state.data.entitlement.hasPlateVerifyCi && (
                          <>
                            <p className="mt-2 text-muted-foreground">
                              {t.businessVerifyIntro}
                            </p>
                            <CopyableCommand
                              command={getPlateVerifyCommand()}
                              copiedLabel={t.copiedKey}
                              copyLabel={t.copyCommand}
                            />
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  <form
                    className="mt-4 flex flex-col gap-2 sm:flex-row"
                    onSubmit={(event) => void handleCreateKey(event)}
                  >
                    <Input
                      aria-label={t.keyNameLabel}
                      maxLength={64}
                      onChange={(event) => setKeyName(event.target.value)}
                      placeholder={t.keyPlaceholder}
                      value={keyName}
                    />
                    {state.data.entitlement.hasPlateVerifyCi && (
                      <Select
                        onValueChange={(value) =>
                          setKeyScopePreset(value as ApiKeyScopePreset)
                        }
                        value={keyScopePreset}
                      >
                        <SelectTrigger
                          aria-label={t.keyScopeLabel}
                          className="w-full min-w-0 shrink-0 text-sm sm:w-auto [&_[data-slot=select-value]]:truncate"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="skills:read,verify:run">
                            {t.keyScopeAll}
                          </SelectItem>
                          <SelectItem value="skills:read">
                            {t.keyScopeSkills}
                          </SelectItem>
                          <SelectItem value="verify:run">
                            {t.keyScopeVerify}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                    <Button
                      className="shrink-0"
                      disabled={isCreatingKey}
                      type="submit"
                    >
                      {isCreatingKey ? t.creatingKey : t.createKey}
                    </Button>
                  </form>
                  {keyError && (
                    <p className="mt-2 text-xs text-destructive">{keyError}</p>
                  )}

                  <div className="mt-4 divide-y rounded-lg border">
                    {state.data.apiKeys.length === 0 ? (
                      <p className="p-4 text-sm text-muted-foreground">
                        {t.noKeys}
                      </p>
                    ) : (
                      state.data.apiKeys.map((key) => (
                        <div
                          key={key.id}
                          className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">
                                {key.name}
                              </span>
                              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                                {key.keyPrefix}...
                              </code>
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {locale === 'cn' ? '权限' : 'Scopes'}:{' '}
                              {key.scopes} ·{' '}
                              {locale === 'cn' ? '创建于' : 'Created'}{' '}
                              {formatDate(key.createdAt, locale)} · {t.lastUsed}
                              :{' '}
                              {key.lastUsedAt
                                ? formatDate(key.lastUsedAt, locale)
                                : t.neverUsed}
                            </p>
                          </div>
                          <Button
                            disabled={revokingKeyId === key.id}
                            onClick={() => void handleRevokeKey(key.id)}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <Trash2Icon className="size-3.5" />
                            {t.revoke}
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <div className="mt-4 rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
                  {t.apiKeysRequired}
                </div>
              )}
            </section>

            <section className="rounded-xl border bg-card p-6">
              <div className="flex items-center gap-2">
                <UserPlusIcon className="size-4 text-muted-foreground" />
                <h2 className="text-base font-semibold tracking-tight">
                  {t.orgSeatsHeading}
                </h2>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {t.orgSeatsHint}
              </p>
              {!state.data.user.githubUsername && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t.nonGitHubBuyerSeatHint}
                </p>
              )}

              {state.data.entitlement.unlimitedOrgDevs ? (
                <>
                  <form
                    className="mt-4 flex flex-col gap-2 sm:flex-row"
                    onSubmit={(event) => void handleInviteMember(event)}
                  >
                    <Input
                      aria-label={t.inviteLabel}
                      onChange={(event) =>
                        setInviteUsername(event.target.value)
                      }
                      placeholder={t.invitePlaceholder}
                      value={inviteUsername}
                    />
                    <Button
                      className="shrink-0"
                      disabled={isInviting}
                      type="submit"
                    >
                      {isInviting ? t.inviting : t.inviteButton}
                    </Button>
                  </form>
                  {inviteError && (
                    <p className="mt-2 text-xs text-destructive">
                      {inviteError}
                    </p>
                  )}

                  <div className="mt-4 divide-y rounded-lg border">
                    {state.data.licenses.length === 0 ? (
                      <p className="p-4 text-sm text-muted-foreground">
                        {t.noLicenses}
                      </p>
                    ) : (
                      state.data.licenses.map((lic) => (
                        <div
                          key={lic.id}
                          className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div>
                            <div className="text-sm font-medium">
                              @{lic.githubUsername}
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {locale === 'cn' ? '邀请于' : 'Invited'}{' '}
                              {formatDate(lic.invitationSentAt, locale)}
                            </p>
                          </div>
                          <Button
                            disabled={revokingLicenseId === lic.id}
                            onClick={() => void handleRevokeLicense(lic.id)}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <Trash2Icon className="size-3.5" />
                            {t.revoke}
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <div className="mt-4 rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
                  {t.orgSeatsRequired}
                </div>
              )}
            </section>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <ShieldCheckIcon className="size-3.5 shrink-0" />
              <span>{t.perpetualNote}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
