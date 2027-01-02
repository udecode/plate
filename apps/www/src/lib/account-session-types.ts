import type { AccountLocale } from '@/app/(app)/account/account-catalog';

export type PlanTier =
  | 'business'
  | 'enterprise'
  | 'founding_plus_personal'
  | 'founding_plus_team'
  | 'free'
  | 'pro';

export type AuthProviders = {
  github: boolean;
  google: boolean;
};

export type AccountResponse = {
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
  orgSeats?: {
    active: number;
    cap: number;
  };
  providers?: AuthProviders;
  sessionAuthMethod?: string | null;
  stripeEnabled: boolean;
  user: {
    email: string;
    foundingPlusKind: 'personal' | 'team' | null;
    githubInvitationSent?: boolean;
    githubUsername: string | null;
    id: string;
    image: string | null;
    isFoundingPlus: boolean;
    name: string | null;
    planTier: PlanTier;
  };
};

export type AccountSessionResponse =
  | ({ authenticated: true } & AccountResponse)
  | {
      authenticated: false;
      providers?: AuthProviders;
      user: null;
    };

export type AccountSessionFetchResult =
  | { data: AccountResponse; status: 'signed-in' }
  | { error: string; status: 'error' }
  | { providers: AuthProviders; status: 'signed-out' };

export type AccountSessionStatus = 'signed-in' | 'signed-out' | 'unknown';

export type AccountSessionSnapshot = Readonly<{
  authenticated: boolean;
  providers: AuthProviders;
  providersVerified: boolean;
  revision: number;
  status: AccountSessionStatus;
}>;

type StoredSessionHint = {
  authenticated: boolean;
  updatedAt: number;
  userId?: string;
};

export type RawSessionOutcome =
  | { data: AccountResponse; kind: 'signed-in' }
  | { kind: 'http-error'; status: number }
  | { kind: 'network-error' }
  | { kind: 'signed-out'; providers: AuthProviders };

export const PLATE_API_URL = (
  process.env.NEXT_PUBLIC_PLATE_API_URL || 'https://api.platejs.org'
).replace(/\/$/, '');

export const ACCOUNT_SESSION_STORAGE_KEY = 'plate.account.session.v1';

const STORAGE_HINT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STORAGE_HINT_REFRESH_INTERVAL_MS = 60 * 60 * 1000;

export const DEFAULT_AUTH_PROVIDERS: AuthProviders = Object.freeze({
  github: true,
  google: false,
});

function isPlateHost(hostname: string): boolean {
  return hostname === 'platejs.org' || hostname.endsWith('.platejs.org');
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export function canAutoProbeAccountSession(
  pageOrigin: string,
  apiUrl = PLATE_API_URL
): boolean {
  try {
    const page = new URL(pageOrigin);
    const api = new URL(apiUrl);

    if (page.origin === api.origin) return true;
    if (
      page.protocol === 'https:' &&
      api.protocol === 'https:' &&
      isPlateHost(page.hostname) &&
      isPlateHost(api.hostname)
    ) {
      return true;
    }
    if (
      api.protocol === 'http:' &&
      isLocalHost(api.hostname) &&
      isLocalHost(page.hostname)
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

export function getAccountNavLabel(
  locale: AccountLocale,
  authenticated: boolean
): string {
  if (authenticated) {
    return locale === 'cn' ? '账户' : 'Account';
  }

  return locale === 'cn' ? '登录' : 'Sign in';
}

export function normalizeAuthProviders(raw: unknown): AuthProviders {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_AUTH_PROVIDERS;
  }
  const candidate = raw as Partial<AuthProviders>;
  return {
    github: candidate.github ?? true,
    google: Boolean(candidate.google),
  };
}

export function parseStoredSessionHint(
  raw: string | null
): StoredSessionHint | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSessionHint>;
    if (
      typeof parsed.authenticated !== 'boolean' ||
      typeof parsed.updatedAt !== 'number' ||
      !Number.isFinite(parsed.updatedAt)
    ) {
      return null;
    }
    if (Date.now() - parsed.updatedAt > STORAGE_HINT_MAX_AGE_MS) {
      return null;
    }
    const userId =
      typeof parsed.userId === 'string' && parsed.userId.length > 0
        ? parsed.userId
        : undefined;
    return {
      authenticated: parsed.authenticated,
      updatedAt: parsed.updatedAt,
      ...(parsed.authenticated && userId ? { userId } : {}),
    };
  } catch {
    return null;
  }
}

export function readStoredSessionHint(): StoredSessionHint | null {
  if (typeof window === 'undefined') return null;
  try {
    return parseStoredSessionHint(
      window.localStorage.getItem(ACCOUNT_SESSION_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

export function writeStoredSessionHint(
  authenticated: boolean,
  now: number,
  userId: string | null
) {
  if (typeof window === 'undefined') return;
  try {
    const normalizedUserId = authenticated && userId ? userId : undefined;
    const existing = readStoredSessionHint();
    if (
      existing &&
      existing.authenticated === authenticated &&
      existing.userId === normalizedUserId &&
      Math.abs(now - existing.updatedAt) < STORAGE_HINT_REFRESH_INTERVAL_MS
    ) {
      return;
    }
    const payload: StoredSessionHint = normalizedUserId
      ? { authenticated, updatedAt: now, userId: normalizedUserId }
      : { authenticated, updatedAt: now };
    window.localStorage.setItem(
      ACCOUNT_SESSION_STORAGE_KEY,
      JSON.stringify(payload)
    );
  } catch {
    // Storage writes throw in restricted or private browsing contexts.
  }
}
