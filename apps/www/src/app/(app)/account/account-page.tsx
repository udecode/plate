'use client';

import {
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  LogOutIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  UserPlusIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Icons } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';

type PlanTier =
  | 'business'
  | 'enterprise'
  | 'founding_plus_personal'
  | 'founding_plus_team'
  | 'free'
  | 'pro';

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
  | { status: 'loading' }
  | { status: 'signed-out' };

const PLATE_API_URL = (
  process.env.NEXT_PUBLIC_PLATE_API_URL || 'https://api.platejs.org'
).replace(/\/$/, '');

const PLAN_LABELS: Record<PlanTier, string> = {
  business: 'Business',
  enterprise: 'Enterprise',
  founding_plus_personal: 'Founding Plus (Personal)',
  founding_plus_team: 'Founding Plus (Team)',
  free: 'Free (MIT)',
  pro: 'Pro',
};

function formatDate(value: string | null): string {
  if (!value) return 'Never';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Unknown';
  return parsed.toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

async function fetchAccountState(): Promise<AccountState> {
  try {
    const response = await fetch(`${PLATE_API_URL}/account`, {
      credentials: 'include',
    });
    if (response.status === 401) {
      return { status: 'signed-out' };
    }
    if (!response.ok) {
      return {
        error: `Account API returned HTTP ${response.status}.`,
        status: 'error',
      };
    }
    const data = (await response.json()) as AccountResponse;
    return { data, status: 'signed-in' };
  } catch {
    return {
      error:
        'Could not reach api.platejs.org. Sign in again or retry once the API is reachable.',
      status: 'error',
    };
  }
}

export function AccountPageClient() {
  const [state, setState] = React.useState<AccountState>({ status: 'loading' });
  const [keyName, setKeyName] = React.useState('');
  const [keyError, setKeyError] = React.useState<string | null>(null);
  const [isCreatingKey, setIsCreatingKey] = React.useState(false);
  const [createdToken, setCreatedToken] = React.useState<string | null>(null);

  const [inviteUsername, setInviteUsername] = React.useState('');
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [isInviting, setIsInviting] = React.useState(false);

  const [isSigningOut, setIsSigningOut] = React.useState(false);
  const { copyToClipboard: copyToken, isCopied: isTokenCopied } =
    useCopyToClipboard();

  const loadAccount = React.useCallback(async () => {
    setState({ status: 'loading' });
    setState(await fetchAccountState());
  }, []);

  React.useEffect(() => {
    let active = true;
    void fetchAccountState().then((nextState) => {
      if (active) {
        setState(nextState);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const signInHref = `${PLATE_API_URL}/sign-in?returnTo=/account`;

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await fetch(`${PLATE_API_URL}/sign-out`, {
        body: '{}',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      setCreatedToken(null);
      setState({ status: 'signed-out' });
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
      const response = await fetch(`${PLATE_API_URL}/api-keys`, {
        body: JSON.stringify({ name: keyName.trim() || 'Default key' }),
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        token?: string;
      };
      if (!response.ok || !payload.token) {
        setKeyError(payload.error ?? 'Could not create API key.');
        return;
      }
      setCreatedToken(payload.token);
      setKeyName('');
      await loadAccount();
    } finally {
      setIsCreatingKey(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    setKeyError(null);
    const response = await fetch(`${PLATE_API_URL}/api-keys/${id}`, {
      credentials: 'include',
      method: 'DELETE',
    });
    if (!response.ok) {
      setKeyError('Could not revoke API key.');
      return;
    }
    await loadAccount();
  };

  const handleInviteMember = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    setInviteError(null);
    const username = inviteUsername.trim().replace(/^@/, '');
    if (!username) {
      setInviteError('Enter a GitHub username.');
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
        setInviteError(payload.error ?? 'Could not send GitHub org invite.');
        return;
      }
      setInviteUsername('');
      await loadAccount();
    } finally {
      setIsInviting(false);
    }
  };

  const handleRevokeLicense = async (id: string) => {
    setInviteError(null);
    const response = await fetch(`${PLATE_API_URL}/licenses/${id}`, {
      credentials: 'include',
      method: 'DELETE',
    });
    if (!response.ok) {
      setInviteError('Could not revoke org seat.');
      return;
    }
    await loadAccount();
  };

  return (
    <div className="container-wrapper">
      <div className="container max-w-4xl py-10 md:py-16">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <Badge className="mb-3" variant="outline">
              Plate Account
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
              Account & org access
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              Sign in with GitHub to inspect your Founding Plus or org plan,
              manage team GitHub seats, and create API keys. Public docs and
              pricing stay 100% static with zero auth overhead.
            </p>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href="/pricing">
              View pricing
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </Button>
        </div>

        {state.status === 'loading' && (
          <div className="mt-8 rounded-xl border bg-card p-6 text-sm text-muted-foreground">
            Checking your session on api.platejs.org...
          </div>
        )}

        {state.status === 'signed-out' && (
          <div className="mt-8 rounded-xl border bg-card p-6 md:p-8">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="max-w-xl">
                <h2 className="text-lg font-semibold tracking-tight">
                  Sign in with GitHub
                </h2>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Existing Plate Plus buyers automatically retain lifetime
                  Founding Plus access with unlimited org developer seats. Plate
                  v53 Plus resources also remain live at{' '}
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
              <Button asChild className="shrink-0" size="default">
                <a href={signInHref}>
                  <Icons.gitHub className="size-4" />
                  Continue with GitHub
                </a>
              </Button>
            </div>
          </div>
        )}

        {state.status === 'error' && (
          <div className="mt-8 rounded-xl border bg-card p-6">
            <p className="text-sm text-foreground">{state.error}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                onClick={() => void loadAccount()}
                size="sm"
                type="button"
                variant="outline"
              >
                <RefreshCwIcon className="size-3.5" />
                Retry
              </Button>
              <Button asChild size="sm">
                <a href={signInHref}>
                  <Icons.gitHub className="size-3.5" />
                  Sign in with GitHub
                </a>
              </Button>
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
                    {state.data.entitlement.isFoundingPlus && (
                      <Badge variant="outline">
                        <SparklesIcon className="mr-1 size-3" />
                        20% Business loyalty discount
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

                <Button
                  disabled={isSigningOut}
                  onClick={() => void handleSignOut()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <LogOutIcon className="size-3.5" />
                  {isSigningOut ? 'Signing out...' : 'Sign out'}
                </Button>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-3 border-t pt-5 sm:grid-cols-3">
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    Pro blueprints & skills
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {state.data.entitlement.hasProBlueprints
                      ? 'Active'
                      : 'Not active'}
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    Org GitHub seats
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {state.data.entitlement.unlimitedOrgDevs
                      ? 'Unlimited org devs'
                      : 'Free tier'}
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    Billing & checkout
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {state.data.stripeEnabled
                      ? 'Stripe billing enabled'
                      : 'Paid checkout not enabled yet'}
                  </div>
                </div>
              </div>
            </section>

            <section className="rounded-xl border bg-card p-6">
              <div className="flex items-center gap-2">
                <KeyRoundIcon className="size-4 text-muted-foreground" />
                <h2 className="text-base font-semibold tracking-tight">
                  Org API keys
                </h2>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                Used to authenticate private Pro and Business skill registries
                and CI runners. Keys are SHA-256 hashed at rest and shown once.
              </p>

              {createdToken && (
                <div className="mt-4 rounded-lg border border-foreground/20 bg-muted/40 p-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xs font-medium text-foreground">
                        Copy this API key now. It will not be shown again.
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
                      {isTokenCopied ? 'Copied' : 'Copy key'}
                    </Button>
                  </div>
                </div>
              )}

              {state.data.entitlement.hasProBlueprints ? (
                <>
                  <div className="mt-4 rounded-lg border bg-muted/30 p-3.5 text-xs">
                    <p className="font-medium text-foreground">
                      Configure your project
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      Set <code>PLATE_API_KEY</code> in <code>.env.local</code>,
                      add <code>@plate-pro</code> to{' '}
                      <code>components.json</code> (
                      <code>{`${PLATE_API_URL}/r/{name}.json`}</code> with{' '}
                      <code>Authorization: Bearer ${'{PLATE_API_KEY}'}</code>
                      ), and sync Pro skills:
                    </p>
                    <code className="mt-2 block overflow-x-auto rounded bg-background px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                      {`npx @platejs/cli skills sync --registry ${PLATE_API_URL}/skills/pro --token-env PLATE_API_KEY`}
                    </code>
                  </div>

                  <form
                    className="mt-4 flex flex-col gap-2 sm:flex-row"
                    onSubmit={(event) => void handleCreateKey(event)}
                  >
                    <Input
                      aria-label="API key name"
                      maxLength={64}
                      onChange={(event) => setKeyName(event.target.value)}
                      placeholder="Key name (e.g. CI or local dev)"
                      value={keyName}
                    />
                    <Button
                      className="shrink-0"
                      disabled={isCreatingKey}
                      size="sm"
                      type="submit"
                    >
                      {isCreatingKey ? 'Creating...' : 'Create API key'}
                    </Button>
                  </form>
                  {keyError && (
                    <p className="mt-2 text-xs text-destructive">{keyError}</p>
                  )}

                  <div className="mt-4 divide-y rounded-lg border">
                    {state.data.apiKeys.length === 0 ? (
                      <p className="p-4 text-sm text-muted-foreground">
                        No active API keys yet.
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
                              Scopes: {key.scopes} · Created{' '}
                              {formatDate(key.createdAt)}
                            </p>
                          </div>
                          <Button
                            onClick={() => void handleRevokeKey(key.id)}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <Trash2Icon className="size-3.5" />
                            Revoke
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <div className="mt-4 rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
                  Pro, Business, or Founding Plus access is required to issue
                  org API keys.
                </div>
              )}
            </section>

            <section className="rounded-xl border bg-card p-6">
              <div className="flex items-center gap-2">
                <UserPlusIcon className="size-4 text-muted-foreground" />
                <h2 className="text-base font-semibold tracking-tight">
                  Org GitHub seats (plate-plus)
                </h2>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                Invite teammates in your organization to the private GitHub org.
                Flat per-org pricing includes unlimited developers.
              </p>

              {state.data.entitlement.unlimitedOrgDevs ? (
                <>
                  <form
                    className="mt-4 flex flex-col gap-2 sm:flex-row"
                    onSubmit={(event) => void handleInviteMember(event)}
                  >
                    <Input
                      aria-label="Teammate GitHub username"
                      onChange={(event) =>
                        setInviteUsername(event.target.value)
                      }
                      placeholder="GitHub username (e.g. octocat)"
                      value={inviteUsername}
                    />
                    <Button
                      className="shrink-0"
                      disabled={isInviting}
                      size="sm"
                      type="submit"
                    >
                      {isInviting ? 'Inviting...' : 'Send invite'}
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
                        No teammates invited yet.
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
                              Invited {formatDate(lic.invitationSentAt)}
                            </p>
                          </div>
                          <Button
                            onClick={() => void handleRevokeLicense(lic.id)}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <Trash2Icon className="size-3.5" />
                            Revoke
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <div className="mt-4 rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
                  Pro, Business, or Founding Plus access is required to invite
                  org teammates.
                </div>
              )}
            </section>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <ShieldCheckIcon className="size-3.5 shrink-0" />
              <span>
                Installed MIT and copied code keeps running in your repo forever
                even if a subscription ends.
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
