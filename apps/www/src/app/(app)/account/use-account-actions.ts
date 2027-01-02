'use client';

import * as React from 'react';

import {
  type AccountResponse,
  ensureAccountSession,
  markAccountSessionSignedOut,
} from '@/lib/account-session';

import type { AccountLocale } from './account-catalog';
import {
  type AccountState,
  type ApiKey,
  type ApiKeyScopePreset,
  COPY,
  type SetupStep,
} from './account-page-copy';
import type { AccountMutationResult } from './use-account-session-state';

export function useAccountActions({
  account,
  accountPath,
  locale,
  onClearAuthCallbackError,
  onSetupStep,
  refreshAccountInPlace,
  requestAccountMutation,
  sessionRevision,
  setCreatedToken,
  setState,
}: {
  account: AccountResponse | null;
  accountPath: string;
  locale: AccountLocale;
  sessionRevision: number;
  onClearAuthCallbackError: () => void;
  onSetupStep: (step: SetupStep) => void;
  refreshAccountInPlace: () => Promise<void>;
  requestAccountMutation: <T extends { error?: string; message?: string }>(
    path: string,
    options: { body?: unknown; method: 'DELETE' | 'POST' }
  ) => Promise<AccountMutationResult<T>>;
  setCreatedToken: React.Dispatch<
    React.SetStateAction<{ token: string; userId: string } | null>
  >;
  setState: React.Dispatch<React.SetStateAction<AccountState>>;
}) {
  const t = COPY[locale];

  const [isLinkingGitHub, setIsLinkingGitHub] = React.useState(false);
  const [linkError, setLinkError] = React.useState<string | null>(null);

  const [keyName, setKeyName] = React.useState('');
  const [keyScopePreset, setKeyScopePreset] = React.useState<ApiKeyScopePreset>(
    'skills:read,verify:run'
  );
  const [keyError, setKeyError] = React.useState<string | null>(null);
  const [isCreatingKey, setIsCreatingKey] = React.useState(false);
  const [revokingKeyId, setRevokingKeyId] = React.useState<string | null>(null);

  const [inviteUsername, setInviteUsername] = React.useState('');
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [isInviting, setIsInviting] = React.useState(false);
  const [revokingLicenseId, setRevokingLicenseId] = React.useState<
    string | null
  >(null);

  const [isSigningOut, setIsSigningOut] = React.useState(false);
  const [signOutError, setSignOutError] = React.useState<string | null>(null);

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

  const handleCreateKey = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!account) return;
    const ownerUserId = account.user.id;
    setKeyError(null);
    setCreatedToken(null);
    setIsCreatingKey(true);
    try {
      const bodyPayload: { name: string; scopes?: string } = {
        name: keyName.trim() || 'Default key',
      };
      if (account.entitlement.hasPlateVerifyCi) {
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

  return {
    handleCreateKey,
    handleLinkGitHub,
    handleRevokeKey,
    handleRevokeLicense,
    handleSignOut,
    inviteError,
    inviteMember,
    inviteUsername,
    isCreatingKey,
    isInviting,
    isLinkingGitHub,
    isSigningOut,
    keyError,
    keyName,
    keyScopePreset,
    linkError,
    revokingKeyId,
    revokingLicenseId,
    setInviteUsername,
    setKeyName,
    setKeyScopePreset,
    signOutError,
  };
}
