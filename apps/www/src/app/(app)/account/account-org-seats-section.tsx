'use client';

import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AccountResponse } from '@/lib/account-session';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import type { AccountLocale } from './account-catalog';
import { COPY, formatDate, PLATE_GITHUB_ORG } from './account-page-copy';
import { InlineRevokeConfirm } from './account-section-primitives';

export function AccountOrgSeatsSection({
  account,
  inviteError,
  inviteUsername,
  isInviting,
  isPrimaryAction = false,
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
  isPrimaryAction?: boolean;
  onInviteMember: (username: string) => void;
  onInviteUsernameChange: (value: string) => void;
  onRevokeLicense: (id: string) => void;
}) {
  const t = COPY[locale];
  const { entitlement } = account;
  const [capBefore, capAfter] = t.seatsCap(seatCap);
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
        {(entitlement.unlimitedOrgDevs ? t.seatsLead : t.seatsLeadSolo)[0]}{' '}
        <code className="font-mono text-xs whitespace-nowrap text-foreground">
          {PLATE_GITHUB_ORG}
        </code>{' '}
        {(entitlement.unlimitedOrgDevs ? t.seatsLead : t.seatsLeadSolo)[1]}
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
          <ul className="mt-4 divide-y rounded-lg border">
            {account.licenses.length === 0 ? (
              <li className="flex flex-wrap items-center justify-between gap-2 py-2 pr-2 pl-4 text-sm text-muted-foreground">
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
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 sm:flex-nowrap sm:py-2 sm:pr-2 sm:pl-4"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-0.5 sm:flex-row sm:items-center">
                    <span
                      className="truncate text-sm font-medium sm:flex-1"
                      title={`@${lic.githubUsername}`}
                    >
                      @{lic.githubUsername}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums sm:w-40 sm:shrink-0">
                      {lic.invitationSentAt ? (
                        `${t.invited} ${formatDate(lic.invitationSentAt, locale)}`
                      ) : (
                        <Badge variant="secondary">{t.pending}</Badge>
                      )}
                    </span>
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
        <p className="mt-4 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
          {t.soloNote}
        </p>
      )}
    </section>
  );
}
