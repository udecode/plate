'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CreditCardIcon,
  Link2Icon,
  LogOutIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Icons } from '@/components/icons';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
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
import {
  type AccountResponse,
  type AuthProviders,
  ensureAccountSession,
  fetchAccountSession,
  getAccountSessionDataForRevision,
  markAccountSessionSignedOut,
  PLATE_API_URL,
  type PlanTier,
  useAccountSession,
} from '@/lib/account-session';
import { getTierCheckoutHref } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  type AccountLocale,
  getComponentsJsonSnippet,
  getWhoamiCommand,
} from './account-catalog';
import {
  CopyButton,
  PRO_CTA_LABEL,
  UnlockedCatalog,
  UpgradeCard,
} from './unlocked-catalog';

type ApiKey = AccountResponse['apiKeys'][number];

type ApiKeyScopePreset =
  | 'skills:read'
  | 'skills:read,verify:run'
  | 'verify:run';

type AccountState =
  | { data: AccountResponse; status: 'signed-in' }
  | { error: string; status: 'error' }
  | { providers: AuthProviders; status: 'signed-out' }
  | { status: 'loading' };

type SetupStep = 'install' | 'key' | 'setup';

type SetupProgress = Record<SetupStep, boolean>;

const SETUP_STEPS: readonly SetupStep[] = ['key', 'setup', 'install'];

const PLAN_LABELS: Record<PlanTier, string> = {
  business: 'Business',
  enterprise: 'Enterprise',
  founding_plus_personal: 'Founding Plus (Personal)',
  founding_plus_team: 'Founding Plus (Teams)',
  free: 'Free (MIT)',
  pro: 'Pro',
};

const COPY = {
  cn: {
    active: '已启用',
    addBusiness: '添加安全与 CI →',
    addSelf: '+ 添加 @',
    apiKeysTile: 'API 密钥',
    checkingSession: '正在检查 api.platejs.org 会话...',
    checkoutTitle: '付款成功，方案已启用。约一分钟即可完成设置：',
    continueGitHub: '使用 GitHub 登录',
    continueGoogle: '使用 Google 登录',
    copied: '已复制',
    copyCommand: '复制命令',
    copyComponents: '复制 components.json',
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
    keysLead: '用于私有注册表与 plate verify。以哈希存储，仅显示一次。',
    lastUsed: '最后使用',
    linkGitHub: '关联 GitHub',
    linkingGitHub: '正在跳转 GitHub...',
    manageBilling: '管理账单',
    mintFirst: '创建第一个密钥 ↓',
    neverUsed: '从未使用',
    noGithub: '未关联 GitHub',
    noKeys: '暂无密钥。在上方命名并创建。',
    noSeats: '暂未邀请开发者。',
    notActive: '未启用',
    pending: '待发送',
    preview: '预览',
    retry: '重试',
    revoke: '撤销',
    seatsCap: (cap: number) =>
      `每个组织不限开发者人数。为防滥用，席位上限为 ${cap}。`,
    seatsHeading: '组织 GitHub 席位 (plate-plus)',
    seatsLead: ['邀请开发者加入私有', 'GitHub 组织。'],
    seatsTile: '组织 GitHub 席位',
    signInFounding: 'Founding Plus：请使用购买时的 GitHub 账号。',
    signInHeading: '登录 Plate',
    signInLead: '管理方案、API 密钥与组织 GitHub 席位。',
    signInManagers: '管理者：使用 Google 即可付款、签发密钥并邀请开发者。',
    signOut: '退出登录',
    signingOut: '正在退出...',
    soloDev: '1 个开发者席位',
    soloNote:
      'Founding Plus Personal 包含 1 个开发者席位（你关联的 GitHub 账号）。升级至 Pro 即可不限组织开发者。',
    steps: { install: '安装', key: '创建密钥', setup: '复制配置' },
    upgradeBusinessLoyalty: '升级到 Business（享 8 折）',
    upgradeProCredit: '升级到 Pro 组织版（首年减 $299）',
    upgradeProOrg: '升级到 Pro 组织版',
    upgradeTile: '升级',
    viewPricing: '查看定价',
  },
  en: {
    active: 'Active',
    addBusiness: 'Add security & CI →',
    addSelf: '+ Add @',
    apiKeysTile: 'API keys',
    checkingSession: 'Checking your session on api.platejs.org...',
    checkoutTitle:
      'Payment received. Your plan is active. Finish setup in about a minute:',
    continueGitHub: 'Continue with GitHub',
    continueGoogle: 'Continue with Google',
    copied: 'Copied',
    copyCommand: 'Copy command',
    copyComponents: 'Copy components.json',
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
      'No GitHub account needed for you. Invite your developers by username.',
    googleUnavailable: 'Google sign-in is not enabled on api.platejs.org yet.',
    heading: 'Account',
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
      'Authenticate the private registries and plate verify. Stored hashed, shown once.',
    lastUsed: 'Last used',
    linkGitHub: 'Link GitHub',
    linkingGitHub: 'Redirecting to GitHub...',
    manageBilling: 'Manage billing',
    mintFirst: 'Mint your first key ↓',
    neverUsed: 'Never used',
    noGithub: 'No GitHub linked',
    noKeys: 'No keys yet. Name one above and create it.',
    noSeats: 'No developers invited yet.',
    notActive: 'Not active',
    pending: 'Pending',
    preview: 'Preview',
    retry: 'Retry',
    revoke: 'Revoke',
    seatsCap: (cap: number) =>
      `Unlimited developers per org. Seats cap at ${cap} to deter abuse.`,
    seatsHeading: 'Org GitHub seats (plate-plus)',
    seatsLead: ['Invite developers to the private', 'GitHub org.'],
    seatsTile: 'Org GitHub seats',
    signInFounding: 'Founding Plus: use the GitHub account you paid with.',
    signInHeading: 'Sign in to Plate',
    signInLead: 'Manage your plan, API keys, and org GitHub seats.',
    signInManagers:
      'Managers: Google is enough to pay, mint keys, and invite developers.',
    signOut: 'Sign out',
    signingOut: 'Signing out...',
    soloDev: '1 developer seat',
    soloNote:
      'Founding Plus Personal covers 1 developer seat: your linked GitHub account. Upgrade to Pro for unlimited org developers.',
    steps: { install: 'Install', key: 'Create key', setup: 'Copy setup' },
    upgradeBusinessLoyalty: 'Upgrade to Business (20% off)',
    upgradeProCredit: 'Upgrade to Pro org ($299 off Year 1)',
    upgradeProOrg: 'Upgrade to Pro org',
    upgradeTile: 'Upgrade',
    viewPricing: 'View pricing',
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

function SignInConsentNotice({
  className,
  locale,
}: {
  className?: string;
  locale: AccountLocale;
}) {
  return (
    <p
      className={cn(
        'text-center text-xs leading-relaxed text-muted-foreground',
        className
      )}
    >
      {locale === 'cn' ? (
        <>
          登录即表示你同意{' '}
          <span className="whitespace-nowrap">
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/terms"
            >
              服务条款
            </Link>{' '}
            和{' '}
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/privacy"
            >
              隐私政策
            </Link>
            。
          </span>
        </>
      ) : (
        <>
          By signing in, you agree to our{' '}
          <span className="whitespace-nowrap">
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/terms"
            >
              Terms
            </Link>{' '}
            and{' '}
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/privacy"
            >
              Privacy Policy
            </Link>
            .
          </span>
        </>
      )}
    </p>
  );
}

function StatusDot({ active, label }: { active: boolean; label: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-sm font-medium',
        !active && 'text-muted-foreground'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-1.5 rounded-full',
          active ? 'bg-emerald-500' : 'bg-muted-foreground/40'
        )}
      />
      {label}
    </span>
  );
}

function Tile({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-card p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

function CheckoutBanner({
  locale,
  onDismiss,
  progress,
}: {
  locale: AccountLocale;
  progress: SetupProgress;
  onDismiss: () => void;
}) {
  const t = COPY[locale];

  return (
    <div
      className="flex items-start gap-3 rounded-xl border bg-muted/40 p-4"
      data-slot="account-checkout-banner"
      role="status"
    >
      <CircleCheckIcon className="mt-0.5 size-5 shrink-0 text-emerald-600" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{t.checkoutTitle}</p>
        <ol className="mt-2 flex flex-col gap-1.5 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
          {SETUP_STEPS.map((step, index) => (
            <li
              key={step}
              className={cn(
                'inline-flex items-center gap-1.5',
                !progress[step] && 'text-muted-foreground'
              )}
              data-state={progress[step] ? 'done' : 'todo'}
            >
              <span className="flex size-5 items-center justify-center rounded-full border bg-background text-xs tabular-nums">
                {progress[step] ? (
                  <CheckIcon className="size-3 text-emerald-600" />
                ) : (
                  index + 1
                )}
              </span>
              {t.steps[step]}
              {index < SETUP_STEPS.length - 1 && (
                <ArrowRightIcon
                  aria-hidden
                  className="hidden size-3 text-muted-foreground sm:inline"
                />
              )}
            </li>
          ))}
        </ol>
      </div>
      <Button
        aria-label={t.dismiss}
        onClick={onDismiss}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <XIcon />
      </Button>
    </div>
  );
}

function SetupItem({
  children,
  index,
  title,
}: {
  children: React.ReactNode;
  index: number;
  title: string;
}) {
  return (
    <li className="flex gap-3">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full border bg-background text-xs tabular-nums">
        {index}
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="font-mono text-xs font-medium">{title}</div>
        {children}
      </div>
    </li>
  );
}

function SetupPanel({
  componentsJson,
  locale,
  onCopied,
  onDone,
  token,
}: {
  componentsJson: string;
  locale: AccountLocale;
  token: string;
  onCopied: () => void;
  onDone: () => void;
}) {
  const t = COPY[locale];
  const [showJson, setShowJson] = React.useState(false);

  return (
    <div
      className="mt-4 rounded-lg border bg-muted/30 p-4"
      data-slot="account-setup-panel"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Badge className="gap-1" variant="outline">
          <CheckIcon className="text-emerald-600" />
          {t.keyCreated}
        </Badge>
        <span className="order-last w-full text-xs text-muted-foreground sm:order-none sm:w-auto sm:flex-1">
          {t.copyOnce}
        </span>
        <Button
          className="ml-auto sm:ml-0"
          onClick={onDone}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t.done}
        </Button>
      </div>
      <ol className="mt-3 space-y-4">
        <SetupItem index={1} title=".env.local">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code
              className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-background px-3 py-1.5 font-mono text-xs whitespace-nowrap [scrollbar-width:none]"
              title={`PLATE_API_KEY=${token}`}
            >
              PLATE_API_KEY=<span>{token}</span>
            </code>
            <CopyButton
              copiedLabel={t.copied}
              label={t.copyEnv}
              onCopied={onCopied}
              text={`PLATE_API_KEY=${token}`}
              variant="default"
            />
          </div>
        </SetupItem>
        <SetupItem index={2} title="components.json">
          <div className="flex flex-col gap-2 sm:flex-row sm:gap-0">
            <CopyButton
              className="w-full sm:w-auto sm:rounded-r-none"
              copiedLabel={t.copied}
              label={t.copyComponents}
              onCopied={onCopied}
              text={componentsJson}
            />
            <Button
              aria-expanded={showJson}
              className="w-full sm:w-auto sm:rounded-l-none sm:border-l-0"
              onClick={() => setShowJson((open) => !open)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t.preview}
              <ChevronDownIcon
                className={cn('transition-transform', showJson && 'rotate-180')}
              />
            </Button>
          </div>
          {showJson && (
            <pre className="max-h-64 overflow-auto rounded-md border bg-background p-3 font-mono text-xs">
              {componentsJson}
            </pre>
          )}
        </SetupItem>
        <SetupItem index={3} title="/whoami">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code
              className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-background px-3 py-1.5 font-mono text-xs whitespace-nowrap [scrollbar-width:none]"
              title={getWhoamiCommand(PLATE_API_URL).replace(
                '$PLATE_API_KEY',
                token
              )}
            >
              {getWhoamiCommand(PLATE_API_URL).replace('$PLATE_API_KEY', token)}
            </code>
            <CopyButton
              copiedLabel={t.copied}
              label={t.copyCommand}
              onCopied={onCopied}
              text={getWhoamiCommand(PLATE_API_URL).replace(
                '$PLATE_API_KEY',
                token
              )}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t.expect200}</p>
        </SetupItem>
      </ol>
    </div>
  );
}

export function AccountPageClient({
  locale = 'en',
}: {
  locale?: AccountLocale;
}) {
  const session = useAccountSession();
  const [initialRevision] = React.useState(session.revision);
  const [authCallbackError, setAuthCallbackError] = React.useState<
    string | null
  >(null);
  const [checkoutSuccess, setCheckoutSuccess] = React.useState(false);
  const [setupProgress, setSetupProgress] = React.useState<SetupProgress>({
    install: false,
    key: false,
    setup: false,
  });

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get('error');
    const isCheckoutSuccess = params.get('checkout') === 'success';
    if (!errorCode && !isCheckoutSuccess) return;

    const formatted = errorCode
      ? formatAuthCallbackError(errorCode, locale)
      : null;
    queueMicrotask(() => {
      if (formatted) setAuthCallbackError(formatted);
      if (isCheckoutSuccess) setCheckoutSuccess(true);
    });
    params.delete('error');
    params.delete('error_description');
    params.delete('checkout');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }, [locale]);

  const markSetupStep = React.useCallback((step: SetupStep) => {
    setSetupProgress((current) =>
      current[step] ? current : { ...current, [step]: true }
    );
  }, []);

  const isPostMountTransition = session.revision !== initialRevision;
  const cachedTransitionData =
    isPostMountTransition && session.status === 'signed-in'
      ? getAccountSessionDataForRevision(session.revision)
      : null;

  return (
    <AccountPageContent
      key={session.revision}
      authCallbackError={authCallbackError}
      checkoutProgress={checkoutSuccess ? setupProgress : null}
      forceFetch={isPostMountTransition}
      initialData={cachedTransitionData}
      locale={locale}
      onClearAuthCallbackError={() => setAuthCallbackError(null)}
      onDismissCheckout={() => setCheckoutSuccess(false)}
      onSetupStep={markSetupStep}
      providers={session.providers}
      providersVerified={session.providersVerified}
      sessionRevision={session.revision}
      skipInitialFetch={
        isPostMountTransition &&
        ((session.status === 'signed-out' && session.providersVerified) ||
          cachedTransitionData !== null)
      }
    />
  );
}

function AccountPageContent({
  authCallbackError,
  checkoutProgress,
  forceFetch,
  initialData,
  locale,
  onClearAuthCallbackError,
  onDismissCheckout,
  onSetupStep,
  providers,
  providersVerified,
  sessionRevision,
  skipInitialFetch,
}: {
  authCallbackError: string | null;
  checkoutProgress: SetupProgress | null;
  forceFetch: boolean;
  initialData: AccountResponse | null;
  locale: AccountLocale;
  providers: AuthProviders;
  providersVerified: boolean;
  sessionRevision: number;
  skipInitialFetch: boolean;
  onClearAuthCallbackError: () => void;
  onDismissCheckout: () => void;
  onSetupStep: (step: SetupStep) => void;
}) {
  const t = COPY[locale];
  const accountPath = locale === 'cn' ? '/cn/account' : '/account';

  const [initialForceFetch] = React.useState(forceFetch);
  const [initialSkipFetch] = React.useState(skipInitialFetch);
  const [state, setState] = React.useState<AccountState>(() => {
    if (initialData) {
      return { data: initialData, status: 'signed-in' };
    }
    if (skipInitialFetch) {
      return { providers, status: 'signed-out' };
    }
    return { status: 'loading' };
  });
  const isMountedRef = React.useRef(true);
  const sessionFetchIdRef = React.useRef(0);
  const keyNameRef = React.useRef<HTMLInputElement>(null);

  const [isLinkingGitHub, setIsLinkingGitHub] = React.useState(false);
  const [linkError, setLinkError] = React.useState<string | null>(null);

  const [keyName, setKeyName] = React.useState('');
  const [keyScopePreset, setKeyScopePreset] = React.useState<ApiKeyScopePreset>(
    'skills:read,verify:run'
  );
  const [keyError, setKeyError] = React.useState<string | null>(null);
  const [isCreatingKey, setIsCreatingKey] = React.useState(false);
  const [revokingKeyId, setRevokingKeyId] = React.useState<string | null>(null);
  const [createdToken, setCreatedToken] = React.useState<{
    token: string;
    userId: string;
  } | null>(null);

  const [inviteUsername, setInviteUsername] = React.useState('');
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [isInviting, setIsInviting] = React.useState(false);
  const [revokingLicenseId, setRevokingLicenseId] = React.useState<
    string | null
  >(null);

  const [isSigningOut, setIsSigningOut] = React.useState(false);
  const [signOutError, setSignOutError] = React.useState<string | null>(null);

  const applyFetchedState = React.useCallback(
    (
      nextState: AccountState,
      options?: { preserveTokenForSameUser?: boolean }
    ) => {
      if (nextState.status === 'signed-in') {
        if (options?.preserveTokenForSameUser) {
          setCreatedToken((current) =>
            current && current.userId === nextState.data.user.id
              ? current
              : null
          );
        } else {
          setCreatedToken(null);
        }
        setState(nextState);
        return;
      }

      if (nextState.status === 'signed-out') {
        setCreatedToken(null);
        setState(nextState);
        return;
      }

      if (!options?.preserveTokenForSameUser) {
        setState(nextState);
      }
    },
    []
  );

  const loadAccount = React.useCallback(async () => {
    sessionFetchIdRef.current += 1;
    const fetchId = sessionFetchIdRef.current;
    setState({ status: 'loading' });
    setCreatedToken(null);
    const nextState = await fetchAccountSession(locale, { force: true });
    if (!isMountedRef.current || fetchId !== sessionFetchIdRef.current) return;
    applyFetchedState(nextState);
  }, [applyFetchedState, locale]);

  const refreshAccountInPlace = React.useCallback(async () => {
    sessionFetchIdRef.current += 1;
    const fetchId = sessionFetchIdRef.current;
    const nextState = await fetchAccountSession(locale, { force: true });
    if (!isMountedRef.current || fetchId !== sessionFetchIdRef.current) return;
    applyFetchedState(nextState, { preserveTokenForSameUser: true });
  }, [applyFetchedState, locale]);

  const requestAccountMutation = React.useCallback(
    async <T extends { error?: string; message?: string }>(
      path: string,
      options: {
        body?: unknown;
        method: 'DELETE' | 'POST';
      }
    ): Promise<
      | { kind: 'network-error' }
      | { kind: 'response'; ok: boolean; payload: T; status: number }
      | { kind: 'stale'; ok?: boolean; status?: number }
    > => {
      try {
        const response = await fetch(`${PLATE_API_URL}${path}`, {
          body:
            options.body === undefined
              ? undefined
              : JSON.stringify(options.body),
          credentials: 'include',
          headers:
            options.body === undefined
              ? undefined
              : { 'Content-Type': 'application/json' },
          method: options.method,
        });
        if (!isMountedRef.current) {
          return {
            kind: 'stale',
            ok: response.ok,
            status: response.status,
          };
        }
        const payload = (await response.json().catch(() => ({}))) as T;
        if (!isMountedRef.current) {
          return {
            kind: 'stale',
            ok: response.ok,
            status: response.status,
          };
        }
        if (response.status === 401) {
          setCreatedToken(null);
          markAccountSessionSignedOut(sessionRevision);
        }
        return {
          kind: 'response',
          ok: response.ok,
          payload,
          status: response.status,
        };
      } catch {
        if (!isMountedRef.current) {
          return { kind: 'stale' };
        }
        return { kind: 'network-error' };
      }
    },
    [sessionRevision]
  );

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sessionFetchIdRef.current += 1;
    };
  }, []);

  React.useEffect(() => {
    if (initialSkipFetch) {
      return undefined;
    }

    sessionFetchIdRef.current += 1;
    const fetchId = sessionFetchIdRef.current;

    void fetchAccountSession(
      locale,
      initialForceFetch ? { force: true } : undefined
    ).then((nextState) => {
      if (!isMountedRef.current || fetchId !== sessionFetchIdRef.current) {
        return;
      }
      applyFetchedState(nextState);
    });
    return () => {
      sessionFetchIdRef.current += 1;
    };
  }, [applyFetchedState, initialForceFetch, initialSkipFetch, locale]);

  const signedInUserId =
    state.status === 'signed-in' ? state.data.user.id : null;
  const visibleCreatedToken =
    signedInUserId && createdToken && createdToken.userId === signedInUserId
      ? createdToken.token
      : null;

  const githubSignInHref = `${PLATE_API_URL}/sign-in?provider=github&returnTo=${encodeURIComponent(accountPath)}`;
  const googleSignInHref = `${PLATE_API_URL}/sign-in?provider=google&returnTo=${encodeURIComponent(accountPath)}`;

  const handleLinkGitHub = async () => {
    setLinkError(null);
    onClearAuthCallbackError();
    setIsLinkingGitHub(true);
    try {
      const returnUrl = `${window.location.origin}${accountPath}`;
      const result = await requestAccountMutation<{
        error?: string;
        message?: string;
        url?: string;
      }>('/auth/link-social', {
        body: {
          callbackURL: returnUrl,
          disableRedirect: true,
          errorCallbackURL: returnUrl,
          provider: 'github',
        },
        method: 'POST',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setLinkError(t.errApiReach);
        return;
      }
      if (!result.ok || !result.payload.url) {
        setLinkError(
          result.payload.error ?? result.payload.message ?? t.errLink
        );
        return;
      }
      window.location.assign(result.payload.url);
    } finally {
      setIsLinkingGitHub(false);
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    setSignOutError(null);
    try {
      const result = await requestAccountMutation('/sign-out', {
        body: {},
        method: 'POST',
      });
      if (result.kind === 'stale') {
        if (result.ok || result.status === 401) {
          const markedSignedOut = markAccountSessionSignedOut(sessionRevision);
          if (!markedSignedOut && result.ok) {
            void ensureAccountSession({ force: true });
          }
        }
        return;
      }
      if (result.kind === 'network-error') {
        setSignOutError(t.errApiReach);
        return;
      }
      if (result.status === 401) {
        return;
      }
      if (!result.ok) {
        setSignOutError(t.errSignOut);
        return;
      }
      const markedSignedOut = markAccountSessionSignedOut(sessionRevision);
      if (!markedSignedOut) {
        void ensureAccountSession({ force: true });
      }
    } finally {
      setIsSigningOut(false);
    }
  };

  const handleCreateKey = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ownerUserId =
      state.status === 'signed-in' ? state.data.user.id : null;
    if (!ownerUserId) return;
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
      const result = await requestAccountMutation<{
        apiKey?: ApiKey;
        error?: string;
        token?: string;
      }>('/api-keys', {
        body: bodyPayload,
        method: 'POST',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setKeyError(t.errApiReach);
        return;
      }
      const { apiKey, token } = result.payload;
      if (!result.ok || !token) {
        setKeyError(result.payload.error ?? t.errCreateKey);
        return;
      }
      const mintedKey: ApiKey = apiKey ?? {
        createdAt: new Date().toISOString(),
        id: `pending:${token.slice(0, 14)}`,
        keyPrefix: token.slice(0, 14),
        lastUsedAt: null,
        name: bodyPayload.name,
        scopes: bodyPayload.scopes ?? '',
      };
      setState((current) =>
        current.status === 'signed-in' && current.data.user.id === ownerUserId
          ? {
              ...current,
              data: {
                ...current.data,
                apiKeys: [
                  mintedKey,
                  ...current.data.apiKeys.filter(
                    (key) => key.id !== mintedKey.id
                  ),
                ],
              },
            }
          : current
      );
      setCreatedToken({ token, userId: ownerUserId });
      setKeyName('');
      onSetupStep('key');
      await refreshAccountInPlace();
    } finally {
      setIsCreatingKey(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    setKeyError(null);
    setRevokingKeyId(id);
    try {
      const result = await requestAccountMutation(`/api-keys/${id}`, {
        method: 'DELETE',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setKeyError(t.errApiReach);
        return;
      }
      if (!result.ok) {
        setKeyError(result.payload.error ?? t.errRevokeKey);
        return;
      }
      await refreshAccountInPlace();
    } finally {
      setRevokingKeyId(null);
    }
  };

  const inviteMember = async (rawUsername: string) => {
    setInviteError(null);
    const username = rawUsername.trim().replace(/^@/, '');
    if (!username) {
      setInviteError(t.errEnterGithub);
      return;
    }
    setIsInviting(true);
    try {
      const result = await requestAccountMutation('/licenses', {
        body: { githubUsername: username },
        method: 'POST',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setInviteError(t.errApiReach);
        return;
      }
      if (!result.ok) {
        setInviteError(result.payload.error ?? t.errInvite);
        return;
      }
      setInviteUsername('');
      await refreshAccountInPlace();
    } finally {
      setIsInviting(false);
    }
  };

  const handleRevokeLicense = async (id: string) => {
    setInviteError(null);
    setRevokingLicenseId(id);
    try {
      const result = await requestAccountMutation(`/licenses/${id}`, {
        method: 'DELETE',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setInviteError(t.errApiReach);
        return;
      }
      if (!result.ok) {
        setInviteError(result.payload.error ?? t.errRevokeSeat);
        return;
      }
      await refreshAccountInPlace();
    } finally {
      setRevokingLicenseId(null);
    }
  };

  const account = state.status === 'signed-in' ? state.data : null;
  const entitlement = account?.entitlement;
  const seatActive =
    state.status === 'signed-in'
      ? (state.data.orgSeats?.active ?? state.data.licenses.length)
      : 0;
  const seatCap =
    state.status === 'signed-in' ? (state.data.orgSeats?.cap ?? 25) : 0;
  const showBusinessLoyalty = Boolean(
    entitlement?.isFoundingPlus &&
    !entitlement.hasBusinessModules &&
    entitlement.tier !== 'pro'
  );
  const businessLoyaltyHref = showBusinessLoyalty
    ? getTierCheckoutHref('business')
    : null;
  const showProUpgrade = Boolean(
    entitlement?.isFoundingPlus && !entitlement.unlimitedOrgDevs
  );
  const businessActive = Boolean(
    entitlement?.hasBusinessModules || entitlement?.hasPlateVerifyCi
  );
  const githubUsername = account?.user.githubUsername ?? null;
  const displayName = account ? account.user.name || account.user.email : '';
  const initials = displayName
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="container-wrapper">
      <div className="container flex max-w-6xl flex-col gap-4 py-8 md:py-12">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">
            {t.heading}
          </h1>
          <Button asChild size="sm" variant="outline">
            <Link href={hrefWithLocale('/pricing', locale)}>
              {t.viewPricing}
              <ArrowRightIcon />
            </Link>
          </Button>
        </div>

        {authCallbackError && (
          <div
            className="flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            data-slot="account-auth-error"
            role="alert"
          >
            <span>{authCallbackError}</span>
            <Button
              className="h-auto px-2 py-0.5 text-xs text-destructive hover:text-destructive"
              onClick={onClearAuthCallbackError}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t.dismiss}
            </Button>
          </div>
        )}

        {state.status === 'loading' && (
          <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
            {t.checkingSession}
          </div>
        )}

        {state.status === 'signed-out' && (
          <div
            className="mx-auto mt-4 flex w-full max-w-[400px] flex-col gap-3 rounded-xl border bg-card p-6"
            data-slot="account-signin-card"
          >
            <div className="text-center">
              <h2 className="text-lg font-semibold tracking-tight">
                {t.signInHeading}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {t.signInLead}
              </p>
            </div>
            <Button asChild className="w-full">
              <a href={githubSignInHref}>
                <Icons.gitHub />
                {t.continueGitHub}
              </a>
            </Button>
            {state.providers.google ? (
              <Button asChild className="w-full" variant="outline">
                <a href={googleSignInHref}>
                  <Icons.google />
                  {t.continueGoogle}
                </a>
              </Button>
            ) : (
              <>
                <Button
                  className="w-full"
                  disabled
                  title={t.googleUnavailable}
                  type="button"
                  variant="outline"
                >
                  <Icons.google />
                  {t.continueGoogle}
                </Button>
                <p className="text-center text-xs text-muted-foreground">
                  {t.googleUnavailable}
                </p>
              </>
            )}
            <SignInConsentNotice locale={locale} />
            <div className="space-y-1 border-t pt-3 text-xs leading-relaxed text-muted-foreground">
              <p>{t.signInManagers}</p>
              <p>{t.signInFounding}</p>
            </div>
          </div>
        )}

        {state.status === 'error' && (
          <div
            className="mx-auto mt-4 flex w-full max-w-[400px] flex-col gap-3 rounded-xl border bg-card p-6"
            data-slot="account-error-card"
            role="alert"
          >
            <div className="text-center">
              <h2 className="text-lg font-semibold tracking-tight">
                {t.errorHeading}
              </h2>
              <p className="mt-1 text-sm text-pretty text-muted-foreground">
                {state.error}
              </p>
            </div>
            <Button
              className="w-full"
              onClick={() => void loadAccount()}
              type="button"
            >
              <RefreshCwIcon />
              {t.retry}
            </Button>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button asChild size="sm" variant="outline">
                <a href={githubSignInHref}>
                  <Icons.gitHub />
                  {t.continueGitHub}
                </a>
              </Button>
              {!providersVerified || providers.google ? (
                <Button asChild size="sm" variant="outline">
                  <a href={googleSignInHref}>
                    <Icons.google />
                    {t.continueGoogle}
                  </a>
                </Button>
              ) : (
                <Button
                  disabled
                  size="sm"
                  title={t.googleUnavailable}
                  type="button"
                  variant="outline"
                >
                  <Icons.google />
                  {t.continueGoogle}
                </Button>
              )}
            </div>
            <SignInConsentNotice locale={locale} />
          </div>
        )}

        {account && entitlement && (
          <>
            {checkoutProgress && (
              <CheckoutBanner
                locale={locale}
                onDismiss={onDismissCheckout}
                progress={{
                  ...checkoutProgress,
                  key: checkoutProgress.key || account.apiKeys.length > 0,
                }}
              />
            )}

            <section className="overflow-hidden rounded-xl border bg-card">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3 p-5">
                <Avatar className="size-11 border">
                  {account.user.image && (
                    <AvatarImage alt="" src={account.user.image} />
                  )}
                  <AvatarFallback className="font-semibold text-foreground">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1 basis-48">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold tracking-tight break-words">
                      {displayName}
                    </h2>
                    <Badge variant="secondary">
                      {PLAN_LABELS[entitlement.tier]}
                    </Badge>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <span className="break-all">
                      {githubUsername ? `@${githubUsername}` : 'Google'} ·{' '}
                      {account.user.email}
                    </span>
                    {!githubUsername && (
                      <Badge className="font-normal" variant="outline">
                        {t.noGithub}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!githubUsername && (
                    <Button
                      data-slot="link-github-button"
                      disabled={isLinkingGitHub}
                      onClick={() => void handleLinkGitHub()}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Link2Icon />
                      {isLinkingGitHub ? t.linkingGitHub : t.linkGitHub}
                    </Button>
                  )}
                  {account.hasStripeCustomer && account.stripeEnabled && (
                    <Button asChild size="sm" variant="outline">
                      <a href={`${PLATE_API_URL}/portal`}>
                        <CreditCardIcon />
                        {t.manageBilling}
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
                    <LogOutIcon />
                    {isSigningOut ? t.signingOut : t.signOut}
                  </Button>
                </div>
              </div>

              {(businessLoyaltyHref || showProUpgrade) && (
                <div className="flex flex-wrap gap-2 px-5 pb-4">
                  {businessLoyaltyHref && (
                    <Button asChild size="sm">
                      <a href={businessLoyaltyHref}>
                        {t.upgradeBusinessLoyalty}
                        <ArrowUpRightIcon />
                      </a>
                    </Button>
                  )}
                  {showProUpgrade && (
                    <Button asChild size="sm" variant="outline">
                      <a href={getTierCheckoutHref('pro')}>
                        {(entitlement.proUpgradeCreditUsd ?? 0) > 0
                          ? t.upgradeProCredit
                          : t.upgradeProOrg}
                        <ArrowUpRightIcon />
                      </a>
                    </Button>
                  )}
                </div>
              )}
              {(linkError || signOutError) && (
                <p className="px-5 pb-3 text-xs text-destructive" role="alert">
                  {linkError ?? signOutError}
                </p>
              )}

              <div className="grid grid-cols-2 gap-px border-t bg-border md:grid-cols-4">
                {entitlement.hasProBlueprints ? (
                  <Tile label={t.apiKeysTile}>
                    <span className="text-sm font-medium tabular-nums">
                      {account.apiKeys.length}
                    </span>
                    {account.apiKeys.length === 0 && (
                      <button
                        className="w-fit cursor-pointer text-left text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => keyNameRef.current?.focus()}
                        type="button"
                      >
                        {t.mintFirst}
                      </button>
                    )}
                  </Tile>
                ) : (
                  <a
                    className="flex min-w-0 flex-col gap-1 bg-primary p-4 text-primary-foreground hover:bg-primary/90"
                    href="#upgrade"
                  >
                    <span className="text-xs opacity-70">{t.upgradeTile}</span>
                    <span className="text-sm font-medium">
                      {PRO_CTA_LABEL[locale]}
                    </span>
                    <span className="text-xs opacity-70">$1,490/yr →</span>
                  </a>
                )}
                <Tile label="Pro">
                  <StatusDot
                    active={entitlement.hasProBlueprints}
                    label={
                      entitlement.hasProBlueprints ? t.active : t.notActive
                    }
                  />
                </Tile>
                <Tile label="Business">
                  <StatusDot
                    active={businessActive}
                    label={businessActive ? t.active : t.notActive}
                  />
                  {!businessActive && entitlement.hasProBlueprints && (
                    <Link
                      className="w-fit text-xs text-muted-foreground hover:text-foreground"
                      href={hrefWithLocale(
                        '/pricing#business-deliverables',
                        locale
                      )}
                    >
                      {t.addBusiness}
                    </Link>
                  )}
                </Tile>
                <Tile label={t.seatsTile}>
                  <span
                    className={cn(
                      'text-sm font-medium tabular-nums',
                      !entitlement.unlimitedOrgDevs && 'text-muted-foreground'
                    )}
                  >
                    {entitlement.hasProBlueprints &&
                    !entitlement.unlimitedOrgDevs
                      ? t.soloDev
                      : `${seatActive} / ${seatCap}`}
                  </span>
                </Tile>
              </div>
            </section>

            {entitlement.hasProBlueprints ? (
              <>
                <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
                  <section className="rounded-xl border bg-card p-5" id="keys">
                    <h2 className="text-base font-semibold tracking-tight">
                      {t.keysHeading}
                    </h2>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {t.keysLead}
                    </p>
                    <form
                      className="mt-4 flex flex-col gap-2 sm:flex-row"
                      onSubmit={(event) => void handleCreateKey(event)}
                    >
                      <Input
                        ref={keyNameRef}
                        aria-label={t.keyName}
                        className="pointer-coarse:text-base"
                        id="key-name"
                        maxLength={64}
                        onChange={(event) => setKeyName(event.target.value)}
                        placeholder={t.keyPlaceholder}
                        value={keyName}
                      />
                      {entitlement.hasPlateVerifyCi && (
                        <Select
                          onValueChange={(value) =>
                            setKeyScopePreset(value as ApiKeyScopePreset)
                          }
                          value={keyScopePreset}
                        >
                          <SelectTrigger
                            aria-label={t.keyScopeLabel}
                            className="w-full min-w-0 shrink-0 sm:w-44"
                          >
                            <SelectValue>
                              {keyScopePreset === 'skills:read,verify:run'
                                ? t.keyScopeAllShort
                                : keyScopePreset === 'skills:read'
                                  ? t.keyScopeSkillsShort
                                  : t.keyScopeVerifyShort}
                            </SelectValue>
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
                      <p className="mt-2 text-xs text-destructive">
                        {keyError}
                      </p>
                    )}

                    {visibleCreatedToken && (
                      <SetupPanel
                        componentsJson={getComponentsJsonSnippet(
                          PLATE_API_URL,
                          entitlement.hasBusinessModules
                        )}
                        locale={locale}
                        onCopied={() => onSetupStep('setup')}
                        onDone={() => setCreatedToken(null)}
                        token={visibleCreatedToken}
                      />
                    )}

                    <ul className="mt-4 divide-y rounded-lg border">
                      {account.apiKeys.length === 0 ? (
                        <li className="p-4 text-sm text-muted-foreground">
                          {t.noKeys}
                        </li>
                      ) : (
                        account.apiKeys.map((key) => (
                          <li
                            key={key.id}
                            className="flex items-center gap-2 py-2 pr-2 pl-3"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-medium">
                                  {key.name}
                                </span>
                                <code className="font-mono text-xs text-muted-foreground">
                                  {key.keyPrefix}...
                                </code>
                                {entitlement.hasPlateVerifyCi && key.scopes && (
                                  <Badge
                                    className="font-mono font-normal"
                                    variant="outline"
                                  >
                                    {key.scopes}
                                  </Badge>
                                )}
                              </div>
                              <p className="text-xs text-muted-foreground">
                                {t.created} {formatDate(key.createdAt, locale)}{' '}
                                · {t.lastUsed}:{' '}
                                {key.lastUsedAt
                                  ? formatDate(key.lastUsedAt, locale)
                                  : t.neverUsed}
                              </p>
                            </div>
                            <Button
                              disabled={
                                revokingKeyId === key.id ||
                                key.id.startsWith('pending:')
                              }
                              onClick={() => void handleRevokeKey(key.id)}
                              size="sm"
                              type="button"
                              variant="ghost"
                            >
                              <Trash2Icon />
                              {t.revoke}
                            </Button>
                          </li>
                        ))
                      )}
                    </ul>
                  </section>

                  <section
                    className={cn(
                      'rounded-xl border bg-card p-5',
                      !githubUsername &&
                        entitlement.unlimitedOrgDevs &&
                        'max-lg:order-first'
                    )}
                    id="seats"
                  >
                    <h2 className="text-base font-semibold tracking-tight">
                      {t.seatsHeading}
                    </h2>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {t.seatsLead[0]}{' '}
                      <code className="font-mono text-xs whitespace-nowrap text-foreground">
                        plate-plus
                      </code>{' '}
                      {t.seatsLead[1]}
                    </p>

                    {entitlement.unlimitedOrgDevs ? (
                      <>
                        <form
                          className="mt-4 flex gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void inviteMember(inviteUsername);
                          }}
                        >
                          <div className="relative min-w-0 flex-1">
                            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
                              @
                            </span>
                            <Input
                              aria-label={t.inviteLabel}
                              className="pl-7 pointer-coarse:text-base"
                              onChange={(event) =>
                                setInviteUsername(event.target.value)
                              }
                              placeholder={t.inviteLabel}
                              value={inviteUsername}
                            />
                          </div>
                          <Button
                            className="shrink-0"
                            disabled={isInviting}
                            type="submit"
                            variant={githubUsername ? 'outline' : 'default'}
                          >
                            {isInviting ? t.inviting : t.invite}
                          </Button>
                        </form>
                        {!githubUsername && (
                          <p className="mt-2 text-xs text-muted-foreground">
                            {t.googleManagerNote}
                          </p>
                        )}
                        {inviteError && (
                          <p className="mt-2 text-xs text-destructive">
                            {inviteError}
                          </p>
                        )}
                        <ul className="mt-4 divide-y rounded-lg border">
                          {account.licenses.length === 0 ? (
                            <li className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm text-muted-foreground">
                              {t.noSeats}
                              {githubUsername && (
                                <Button
                                  disabled={isInviting}
                                  onClick={() =>
                                    void inviteMember(githubUsername)
                                  }
                                  size="sm"
                                  type="button"
                                  variant="outline"
                                >
                                  {t.addSelf}
                                  {githubUsername}
                                </Button>
                              )}
                            </li>
                          ) : (
                            account.licenses.map((lic) => (
                              <li
                                key={lic.id}
                                className="flex items-center justify-between gap-2 py-2.5 pr-2 pl-3"
                              >
                                <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                                  <span className="min-w-0 truncate text-sm font-medium">
                                    @{lic.githubUsername}
                                  </span>
                                  <Badge
                                    className="w-fit shrink-0 font-normal"
                                    variant="outline"
                                  >
                                    {lic.invitationSentAt
                                      ? `${t.invited} ${formatDate(lic.invitationSentAt, locale)}`
                                      : t.pending}
                                  </Badge>
                                </div>
                                <Button
                                  disabled={revokingLicenseId === lic.id}
                                  onClick={() =>
                                    void handleRevokeLicense(lic.id)
                                  }
                                  size="sm"
                                  type="button"
                                  variant="ghost"
                                >
                                  <Trash2Icon />
                                  {t.revoke}
                                </Button>
                              </li>
                            ))
                          )}
                        </ul>
                        <p className="mt-3 text-xs text-muted-foreground">
                          {t.seatsCap(seatCap)}
                        </p>
                      </>
                    ) : (
                      <p className="mt-4 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
                        {t.soloNote}
                      </p>
                    )}
                  </section>
                </div>

                <UnlockedCatalog
                  apiKeyCount={account.apiKeys.length}
                  apiUrl={PLATE_API_URL}
                  entitlement={entitlement}
                  locale={locale}
                  onInstallCopied={() => onSetupStep('install')}
                />
              </>
            ) : (
              <UpgradeCard locale={locale} />
            )}
          </>
        )}
      </div>
    </div>
  );
}
