'use client';

import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CreditCardIcon,
  Link2Icon,
  LogOutIcon,
  Trash2Icon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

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
import { type AccountResponse, PLATE_API_URL } from '@/lib/account-session';
import { getTierCheckoutHref } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  type AccountLocale,
  getComponentsJsonSnippet,
  getWhoamiCommand,
} from './account-catalog';
import {
  type ApiKeyScopePreset,
  COPY,
  formatDate,
  PLAN_LABELS,
  PLATE_GITHUB_ORG,
} from './account-page-copy';
import { CopyButton, PRO_CTA_LABEL } from './unlocked-catalog';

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

function InlineRevokeConfirm({
  armed,
  cancelLabel,
  confirmLabel,
  disabled,
  onArm,
  onCancel,
  onConfirm,
  revokeLabel,
}: {
  armed: boolean;
  cancelLabel: string;
  confirmLabel: string;
  disabled: boolean;
  onArm: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  revokeLabel: string;
}) {
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  const revokeRef = React.useRef<HTMLButtonElement>(null);
  const returnFocusRef = React.useRef(false);

  React.useEffect(() => {
    if (armed) {
      cancelRef.current?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      revokeRef.current?.focus();
    }
  }, [armed]);

  const handleCancel = () => {
    returnFocusRef.current = true;
    onCancel();
  };

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {armed ? (
        <>
          <Button
            disabled={disabled}
            onClick={onConfirm}
            onKeyDown={(event) => {
              if (event.key === 'Escape') handleCancel();
            }}
            size="sm"
            type="button"
            variant="destructive"
          >
            {confirmLabel}
          </Button>
          <Button
            ref={cancelRef}
            onClick={handleCancel}
            onKeyDown={(event) => {
              if (event.key === 'Escape') handleCancel();
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {cancelLabel}
          </Button>
        </>
      ) : (
        <Button
          ref={revokeRef}
          disabled={disabled}
          onClick={onArm}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Trash2Icon />
          {revokeLabel}
        </Button>
      )}
    </div>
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
              className="min-w-0 flex-1 [scrollbar-width:none] overflow-x-auto rounded-md border bg-background px-3 py-1.5 font-mono text-xs whitespace-nowrap"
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
              className="min-w-0 flex-1 [scrollbar-width:none] overflow-x-auto rounded-md border bg-background px-3 py-1.5 font-mono text-xs whitespace-nowrap"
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

export function AccountProfileSection({
  account,
  isLinkingGitHub,
  isSigningOut,
  linkError,
  locale,
  onFocusKeyName,
  onLinkGitHub,
  onSignOut,
  seatActive,
  seatCap,
  signOutError,
}: {
  account: AccountResponse;
  isLinkingGitHub: boolean;
  isSigningOut: boolean;
  linkError: string | null;
  locale: AccountLocale;
  seatActive: number;
  seatCap: number;
  signOutError: string | null;
  onFocusKeyName: () => void;
  onLinkGitHub: () => void;
  onSignOut: () => void;
}) {
  const t = COPY[locale];
  const { entitlement } = account;
  const showBusinessLoyalty = Boolean(
    entitlement.isFoundingPlus &&
    !entitlement.hasBusinessModules &&
    entitlement.tier !== 'pro'
  );
  const businessLoyaltyHref = showBusinessLoyalty
    ? getTierCheckoutHref('business')
    : null;
  const showProUpgrade = Boolean(
    entitlement.isFoundingPlus && !entitlement.unlimitedOrgDevs
  );
  const businessActive = Boolean(
    entitlement.hasBusinessModules || entitlement.hasPlateVerifyCi
  );
  const githubUsername = account.user.githubUsername ?? null;
  const displayName = account.user.name || account.user.email;
  const initials = displayName
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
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
            <Badge variant="secondary">{PLAN_LABELS[entitlement.tier]}</Badge>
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
              onClick={onLinkGitHub}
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
            onClick={onSignOut}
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
                onClick={onFocusKeyName}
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
            <span className="text-sm font-medium">{PRO_CTA_LABEL[locale]}</span>
            <span className="text-xs opacity-70">$1,490/yr →</span>
          </a>
        )}
        <Tile label="Pro">
          <StatusDot
            active={entitlement.hasProBlueprints}
            label={entitlement.hasProBlueprints ? t.active : t.notActive}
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
              href={hrefWithLocale('/pricing#business-deliverables', locale)}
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
            {entitlement.hasProBlueprints && !entitlement.unlimitedOrgDevs
              ? t.soloDev
              : `${seatActive} / ${seatCap}`}
          </span>
        </Tile>
      </div>
    </section>
  );
}

export function AccountApiKeysSection({
  account,
  isCreatingKey,
  keyError,
  keyName,
  keyNameRef,
  keyScopePreset,
  locale,
  onCreateKey,
  onDismissCreatedToken,
  onKeyNameChange,
  onKeyScopePresetChange,
  onRevokeKey,
  onSetupCopied,
  revokingKeyId,
  visibleCreatedToken,
}: {
  account: AccountResponse;
  isCreatingKey: boolean;
  keyError: string | null;
  keyName: string;
  keyNameRef: React.RefObject<HTMLInputElement | null>;
  keyScopePreset: ApiKeyScopePreset;
  locale: AccountLocale;
  revokingKeyId: string | null;
  visibleCreatedToken: string | null;
  onCreateKey: (event: React.SubmitEvent<HTMLFormElement>) => void;
  onDismissCreatedToken: () => void;
  onKeyNameChange: (value: string) => void;
  onKeyScopePresetChange: (value: ApiKeyScopePreset) => void;
  onRevokeKey: (id: string) => void;
  onSetupCopied: () => void;
}) {
  const t = COPY[locale];
  const { entitlement } = account;
  const [armedKeyId, setArmedKeyId] = React.useState<string | null>(null);

  return (
    <section className="rounded-xl border bg-card p-5" id="keys">
      <h2 className="text-base font-semibold tracking-tight">
        {t.keysHeading}
      </h2>
      <p className="mt-0.5 text-sm text-muted-foreground">{t.keysLead}</p>
      <form
        className="mt-4 flex flex-col gap-2 sm:flex-row"
        onSubmit={onCreateKey}
      >
        <Input
          ref={keyNameRef}
          aria-label={t.keyName}
          className="pointer-coarse:text-base"
          id="key-name"
          maxLength={64}
          onChange={(event) => onKeyNameChange(event.target.value)}
          placeholder={t.keyPlaceholder}
          value={keyName}
        />
        {entitlement.hasPlateVerifyCi && (
          <Select
            onValueChange={(value) =>
              onKeyScopePresetChange(value as ApiKeyScopePreset)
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
              <SelectItem value="skills:read">{t.keyScopeSkills}</SelectItem>
              <SelectItem value="verify:run">{t.keyScopeVerify}</SelectItem>
            </SelectContent>
          </Select>
        )}
        <Button className="shrink-0" disabled={isCreatingKey} type="submit">
          {isCreatingKey ? t.creatingKey : t.createKey}
        </Button>
      </form>
      {keyError && <p className="mt-2 text-xs text-destructive">{keyError}</p>}

      {visibleCreatedToken && (
        <SetupPanel
          componentsJson={getComponentsJsonSnippet(
            PLATE_API_URL,
            entitlement.hasBusinessModules
          )}
          locale={locale}
          onCopied={onSetupCopied}
          onDone={onDismissCreatedToken}
          token={visibleCreatedToken}
        />
      )}

      <ul className="mt-4 divide-y rounded-lg border">
        {account.apiKeys.length === 0 ? (
          <li className="p-4 text-sm text-muted-foreground">{t.noKeys}</li>
        ) : (
          account.apiKeys.map((key) => (
            <li
              key={key.id}
              className="flex flex-wrap items-center gap-2 py-2 pr-2 pl-3"
            >
              <div className="min-w-0 flex-1 basis-48">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{key.name}</span>
                  <code className="font-mono text-xs text-muted-foreground">
                    {key.keyPrefix}...
                  </code>
                  {entitlement.hasPlateVerifyCi && key.scopes && (
                    <Badge className="font-mono font-normal" variant="outline">
                      {key.scopes}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t.created} {formatDate(key.createdAt, locale)} · {t.lastUsed}
                  :{' '}
                  {key.lastUsedAt
                    ? formatDate(key.lastUsedAt, locale)
                    : t.neverUsed}
                </p>
              </div>
              <InlineRevokeConfirm
                armed={armedKeyId === key.id}
                cancelLabel={t.cancel}
                confirmLabel={t.confirmRevoke}
                disabled={
                  revokingKeyId === key.id || key.id.startsWith('pending:')
                }
                onArm={() => setArmedKeyId(key.id)}
                onCancel={() => setArmedKeyId(null)}
                onConfirm={() => {
                  setArmedKeyId(null);
                  onRevokeKey(key.id);
                }}
                revokeLabel={t.revoke}
              />
            </li>
          ))
        )}
      </ul>
    </section>
  );
}

export function AccountOrgSeatsSection({
  account,
  inviteError,
  inviteUsername,
  isInviting,
  locale,
  onInviteMember,
  onInviteUsernameChange,
  onRevokeLicense,
  revokingLicenseId,
  seatCap,
}: {
  account: AccountResponse;
  inviteError: string | null;
  inviteUsername: string;
  isInviting: boolean;
  locale: AccountLocale;
  revokingLicenseId: string | null;
  seatCap: number;
  onInviteMember: (username: string) => void;
  onInviteUsernameChange: (value: string) => void;
  onRevokeLicense: (id: string) => void;
}) {
  const t = COPY[locale];
  const { entitlement } = account;
  const githubUsername = account.user.githubUsername ?? null;
  const [armedLicenseId, setArmedLicenseId] = React.useState<string | null>(
    null
  );

  return (
    <section
      className={cn(
        'rounded-xl border bg-card p-5',
        !githubUsername && entitlement.unlimitedOrgDevs && 'order-first'
      )}
      id="seats"
    >
      <h2 className="text-base font-semibold tracking-tight">
        {t.seatsHeading}
      </h2>
      <p className="mt-0.5 text-sm text-muted-foreground">
        {t.seatsLead[0]}{' '}
        <code className="font-mono text-xs whitespace-nowrap text-foreground">
          {PLATE_GITHUB_ORG}
        </code>{' '}
        {t.seatsLead[1]}
      </p>

      {entitlement.unlimitedOrgDevs ? (
        <>
          <form
            className="mt-4 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              onInviteMember(inviteUsername);
            }}
          >
            <div className="relative min-w-0 flex-1">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
                @
              </span>
              <Input
                aria-label={t.inviteLabel}
                className="pl-7 pointer-coarse:text-base"
                onChange={(event) => onInviteUsernameChange(event.target.value)}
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
            <p className="mt-2 text-xs text-destructive">{inviteError}</p>
          )}
          <ul className="mt-4 divide-y rounded-lg border">
            {account.licenses.length === 0 ? (
              <li className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm text-muted-foreground">
                {t.noSeats}
                {githubUsername && (
                  <Button
                    disabled={isInviting}
                    onClick={() => onInviteMember(githubUsername)}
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
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 pr-2 pl-3"
                >
                  <div className="flex min-w-0 flex-1 basis-44 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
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
                  <InlineRevokeConfirm
                    armed={armedLicenseId === lic.id}
                    cancelLabel={t.cancel}
                    confirmLabel={t.confirmRevoke}
                    disabled={revokingLicenseId === lic.id}
                    onArm={() => setArmedLicenseId(lic.id)}
                    onCancel={() => setArmedLicenseId(null)}
                    onConfirm={() => {
                      setArmedLicenseId(null);
                      onRevokeLicense(lic.id);
                    }}
                    revokeLabel={t.revoke}
                  />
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
  );
}
