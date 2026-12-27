import {
  ArrowUpRightIcon,
  Link2Icon,
  LogOutIcon,
  MailIcon,
} from 'lucide-react';
import Link from 'next/link';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { AccountResponse } from '@/lib/account-session';
import { getTierCheckoutHref } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { AccountLocale } from './account-catalog';
import {
  type AccountSeatState,
  COPY,
  resolveAccountPlanLabel,
  resolveAccountProfileActions,
} from './account-page-copy';
import { StatusDot, Tile } from './account-section-primitives';

const TILE_HINT =
  'extend-touch-target w-fit text-xs text-muted-foreground hover:text-foreground pointer-coarse:after:-inset-y-3.5';

export function AccountProfileSection({
  account,
  isLinkingGitHub,
  isSigningOut,
  linkError,
  locale,
  onFocusKeyName,
  onLinkGitHub,
  onSignOut,
  seatState,
  signOutError,
}: {
  account: AccountResponse;
  isLinkingGitHub: boolean;
  isSigningOut: boolean;
  linkError: string | null;
  locale: AccountLocale;
  seatState: AccountSeatState;
  signOutError: string | null;
  onFocusKeyName: () => void;
  onLinkGitHub: () => void;
  onSignOut: () => void;
}) {
  const t = COPY[locale];
  const { entitlement } = account;
  const {
    businessActive,
    isSoloPlan,
    showBusinessLoyalty,
    showBusinessTileUpgrade,
    showHeaderLinkGitHub,
    showProUpgrade,
  } = resolveAccountProfileActions(account);
  const proUpgradeCreditUsd = entitlement.proUpgradeCreditUsd ?? 0;
  const proUpgradeHref = showProUpgrade ? getTierCheckoutHref('pro') : null;
  const isProEmailCheckout = Boolean(proUpgradeHref?.startsWith('mailto:'));
  const businessLoyaltyHref = showBusinessLoyalty
    ? getTierCheckoutHref('business')
    : null;
  const isBusinessEmailCheckout = Boolean(
    businessLoyaltyHref?.startsWith('mailto:')
  );
  const { githubUsername } = seatState;
  const hasActions =
    showBusinessLoyalty || showProUpgrade || showHeaderLinkGitHub;
  const displayName = account.user.name || account.user.email;
  const initials = displayName
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-4 p-5">
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-3 pr-2 sm:gap-4">
          <Avatar className="size-10 shrink-0 border sm:size-11">
            {account.user.image && (
              <AvatarImage alt="" src={account.user.image} />
            )}
            <AvatarFallback className="font-semibold text-foreground">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2 className="text-lg font-semibold tracking-tight wrap-anywhere">
                {displayName}
              </h2>
              <Badge variant="secondary">
                {resolveAccountPlanLabel(entitlement)}
              </Badge>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span>{githubUsername ? `@${githubUsername}` : 'Google'}</span>
              <span className="min-w-0 wrap-anywhere">
                {account.user.email}
              </span>
              {!githubUsername && (
                <Badge className="font-normal" variant="outline">
                  {t.noGithub}
                </Badge>
              )}
            </div>
          </div>
        </div>
        {hasActions && (
          <div className="order-last flex w-full flex-wrap gap-2 *:max-sm:h-11 *:max-sm:grow lg:order-none lg:w-auto">
            {showHeaderLinkGitHub && (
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
            {proUpgradeHref && (
              <Button asChild size="sm" variant="outline">
                <a href={proUpgradeHref}>
                  {isProEmailCheckout && <MailIcon />}
                  {isProEmailCheckout
                    ? proUpgradeCreditUsd > 0
                      ? t.emailUpgradeProCredit(proUpgradeCreditUsd)
                      : t.emailUpgradeProOrg
                    : proUpgradeCreditUsd > 0
                      ? t.upgradeProCredit(proUpgradeCreditUsd)
                      : t.upgradeProOrg}
                  {!isProEmailCheckout && <ArrowUpRightIcon />}
                </a>
              </Button>
            )}
            {businessLoyaltyHref && (
              <Button asChild size="sm" variant="outline">
                <a href={businessLoyaltyHref}>
                  {isBusinessEmailCheckout && <MailIcon />}
                  {isBusinessEmailCheckout
                    ? t.emailUpgradeBusinessLoyalty
                    : t.upgradeBusinessLoyalty}
                  {!isBusinessEmailCheckout && <ArrowUpRightIcon />}
                </a>
              </Button>
            )}
          </div>
        )}
        <Button
          className="extend-touch-target -mr-2 ml-auto text-muted-foreground"
          disabled={isSigningOut}
          onClick={onSignOut}
          size="sm"
          type="button"
          variant="ghost"
        >
          <LogOutIcon />
          <span className="max-sm:sr-only">
            {isSigningOut ? t.signingOut : t.signOut}
          </span>
        </Button>
      </div>

      {((showHeaderLinkGitHub && linkError) || signOutError) && (
        <p className="px-5 pb-4 text-xs text-destructive" role="alert">
          {(showHeaderLinkGitHub ? linkError : null) ?? signOutError}
        </p>
      )}

      <div className="grid grid-cols-2 gap-px border-t bg-border md:grid-cols-4">
        <Tile
          hint={
            entitlement.hasProBlueprints &&
            account.apiKeys.length === 0 && (
              <button
                className={cn(TILE_HINT, 'cursor-pointer text-left')}
                onClick={onFocusKeyName}
                type="button"
              >
                {t.mintFirst}
              </button>
            )
          }
          label={t.apiKeysTile}
        >
          <span
            className={cn(
              !entitlement.hasProBlueprints && 'text-muted-foreground'
            )}
          >
            {account.apiKeys.length}
          </span>
        </Tile>
        <Tile label={isSoloPlan ? t.proModulesTile : 'Pro'}>
          <StatusDot
            active={entitlement.hasProBlueprints}
            label={
              entitlement.hasProBlueprints
                ? isSoloPlan
                  ? t.included
                  : t.active
                : t.notActive
            }
          />
        </Tile>
        <Tile
          hint={
            showBusinessTileUpgrade && (
              <Link
                className={TILE_HINT}
                href={hrefWithLocale(
                  '/pricing?tier=business#business-deliverables',
                  locale
                )}
              >
                {t.addBusiness}
              </Link>
            )
          }
          label="Business"
        >
          <StatusDot
            active={businessActive}
            label={businessActive ? t.active : t.notActive}
          />
        </Tile>
        <Tile label={t.seatsTile}>
          <span
            className={cn(
              'tabular-nums',
              seatState.seatTileMuted && 'text-muted-foreground'
            )}
          >
            {seatState.seatTileValue}
          </span>
        </Tile>
      </div>
    </section>
  );
}
