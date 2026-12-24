'use client';

import { ArrowUpRightIcon, Link2Icon } from 'lucide-react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AccountResponse } from '@/lib/account-session';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import type { AccountLocale } from './account-catalog';
import {
  type AccountSeatState,
  COPY,
  formatDate,
  PLATE_GITHUB_ORG,
} from './account-page-copy';
import { InlineRevokeConfirm } from './account-section-primitives';

const GITHUB_ORG_INVITATION_URL = `https://github.com/orgs/${PLATE_GITHUB_ORG}/invitation`;

function SeatRow({
  acceptHref,
  acceptLabel,
  action,
  handle,
  slot,
  status,
}: {
  handle: string;
  status: React.ReactNode;
  acceptHref?: string;
  acceptLabel?: string;
  action?: React.ReactNode;
  slot?: string;
}) {
  const hasTrailingControl = Boolean(action || acceptHref);
  const stackAcceptOnMobile = Boolean(action && acceptHref);

  return (
    <li
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:flex-nowrap sm:py-2',
        hasTrailingControl && 'sm:pr-2 sm:pl-4'
      )}
      data-slot={slot}
    >
      <div
        className={cn(
          'flex min-w-0 flex-1 gap-x-4 gap-y-0.5 sm:flex-row sm:items-center',
          hasTrailingControl ? 'flex-col' : 'items-center justify-between'
        )}
      >
        <span
          className="text-sm font-medium wrap-anywhere sm:flex-1 sm:truncate"
          title={`@${handle}`}
        >
          @{handle}
        </span>
        <span
          className={cn(
            'text-xs whitespace-nowrap text-muted-foreground tabular-nums sm:shrink-0',
            hasTrailingControl && 'sm:text-right'
          )}
        >
          {status}
        </span>
      </div>
      {acceptHref && acceptLabel && (
        <div
          className={cn(
            'shrink-0',
            stackAcceptOnMobile &&
              'order-2 basis-full sm:order-none sm:basis-auto'
          )}
        >
          <Button asChild size="xs" variant="outline">
            <a href={acceptHref} rel="noreferrer" target="_blank">
              {acceptLabel}
              <ArrowUpRightIcon aria-hidden className="size-3" />
            </a>
          </Button>
        </div>
      )}
      {action}
    </li>
  );
}

export function AccountOrgSeatsSection({
  account,
  inviteError,
  inviteUsername,
  isInviting,
  isLinkingGitHub,
  isPrimaryAction = false,
  linkError,
  locale,
  onInviteMember,
  onInviteUsernameChange,
  onLinkGitHub,
  onRevokeLicense,
  revokingLicenseId,
  seatCap,
  seatState,
}: {
  account: AccountResponse;
  inviteError: string | null;
  inviteUsername: string;
  isInviting: boolean;
  isLinkingGitHub: boolean;
  linkError: string | null;
  locale: AccountLocale;
  revokingLicenseId: string | null;
  seatCap: number;
  seatState: AccountSeatState;
  isPrimaryAction?: boolean;
  onInviteMember: (username: string) => void;
  onInviteUsernameChange: (value: string) => void;
  onLinkGitHub: () => void;
  onRevokeLicense: (id: string) => void;
}) {
  const t = COPY[locale];
  const { entitlement } = account;
  const [capBefore, capAfter] = t.seatsCap(seatCap);
  const { canAddSelf, githubUsername, hasOwnerGithubInvite, selfSeatLicense } =
    seatState;
  const showOwnerSeatRow = Boolean(
    hasOwnerGithubInvite && !selfSeatLicense && githubUsername
  );
  const [armedLicenseId, setArmedLicenseId] = React.useState<string | null>(
    null
  );

  return (
    <section
      className={cn(
        'scroll-mt-20 rounded-xl border bg-card p-5',
        !githubUsername && entitlement.unlimitedOrgDevs && 'order-first'
      )}
      id="seats"
    >
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">
            {t.seatsHeading}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {(entitlement.unlimitedOrgDevs ? t.seatsLead : t.seatsLeadSolo)[0]}{' '}
            <code className="font-mono text-xs whitespace-nowrap text-foreground">
              {PLATE_GITHUB_ORG}
            </code>{' '}
            {(entitlement.unlimitedOrgDevs ? t.seatsLead : t.seatsLeadSolo)[1]}
          </p>
        </div>
        {canAddSelf && githubUsername && (
          <Button
            className="shrink-0"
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
        {entitlement.unlimitedOrgDevs && !githubUsername && (
          <Button
            className="shrink-0"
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
      </div>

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
              variant={isPrimaryAction ? 'default' : 'outline'}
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
          {linkError && (
            <p className="mt-2 text-xs text-destructive" role="alert">
              {linkError}
            </p>
          )}
          <ul className="mt-4 divide-y rounded-lg border">
            {showOwnerSeatRow && githubUsername && (
              <SeatRow
                acceptHref={GITHUB_ORG_INVITATION_URL}
                acceptLabel={t.acceptGitHubInvite}
                handle={githubUsername}
                slot="account-owner-seat-row"
                status={<Badge variant="secondary">{t.ownerSeat}</Badge>}
              />
            )}
            {account.licenses.length === 0 && !showOwnerSeatRow ? (
              <li className="px-4 py-3 text-sm text-muted-foreground">
                {t.noSeats}
              </li>
            ) : (
              account.licenses.map((lic) => (
                <SeatRow
                  key={lic.id}
                  acceptHref={
                    selfSeatLicense?.id === lic.id && lic.invitationSentAt
                      ? GITHUB_ORG_INVITATION_URL
                      : undefined
                  }
                  acceptLabel={t.acceptGitHubInvite}
                  action={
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
                  }
                  handle={lic.githubUsername}
                  status={
                    selfSeatLicense?.id === lic.id ? (
                      <Badge variant="secondary">{t.ownerSeat}</Badge>
                    ) : lic.invitationSentAt ? (
                      `${t.invited} ${formatDate(lic.invitationSentAt, locale)}`
                    ) : (
                      t.pending
                    )
                  }
                />
              ))
            )}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground tabular-nums">
            {capBefore}{' '}
            <a
              className="underline underline-offset-4 hover:text-foreground"
              href={`mailto:${PLATE_SALES_EMAIL}`}
            >
              {PLATE_SALES_EMAIL}
            </a>{' '}
            {capAfter}
          </p>
        </>
      ) : (
        <>
          {githubUsername ? (
            <ul className="mt-4 divide-y rounded-lg border">
              <SeatRow
                acceptHref={
                  hasOwnerGithubInvite ? GITHUB_ORG_INVITATION_URL : undefined
                }
                acceptLabel={t.acceptGitHubInvite}
                handle={githubUsername}
                slot="account-solo-seat-row"
                status={<Badge variant="secondary">{t.ownerSeat}</Badge>}
              />
            </ul>
          ) : (
            <div
              className="mt-4 flex flex-col items-start justify-between gap-3 rounded-lg border bg-muted/40 p-4 sm:flex-row sm:items-center"
              data-slot="account-solo-link-callout"
            >
              <p className="text-sm text-foreground">
                {t.linkGitHubToClaimSeat}
              </p>
              <Button
                className="shrink-0"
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
            </div>
          )}
          {linkError && (
            <p className="mt-2 text-xs text-destructive" role="alert">
              {linkError}
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">{t.soloNote}</p>
        </>
      )}
    </section>
  );
}
