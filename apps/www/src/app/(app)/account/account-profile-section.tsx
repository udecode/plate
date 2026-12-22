import {
  ArrowUpRightIcon,
  CreditCardIcon,
  Link2Icon,
  LogOutIcon,
} from 'lucide-react';
import Link from 'next/link';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { type AccountResponse, PLATE_API_URL } from '@/lib/account-session';
import { getTierCheckoutHref, PRICING_CHECKOUT_FLAGS } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { AccountLocale } from './account-catalog';
import { COPY, PLAN_LABELS } from './account-page-copy';
import { StatusDot, Tile } from './account-section-primitives';

export function AccountProfileSection({
  account,
  demoteUpsell,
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
  demoteUpsell?: boolean;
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
  const showEmailUpgradeNote = Boolean(
    (showProUpgrade && !PRICING_CHECKOUT_FLAGS.proStripeHandoff) ||
    (businessLoyaltyHref && !PRICING_CHECKOUT_FLAGS.businessStripeHandoff)
  );
  const showBilling = Boolean(
    account.hasStripeCustomer && account.stripeEnabled
  );
  const businessActive = Boolean(
    entitlement.hasBusinessModules || entitlement.hasPlateVerifyCi
  );
  const isSoloPlan =
    entitlement.hasProBlueprints && !entitlement.unlimitedOrgDevs;
  const githubUsername = account.user.githubUsername ?? null;
  const hasActions =
    showBusinessLoyalty || showProUpgrade || showBilling || !githubUsername;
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
              <Badge variant="secondary">{PLAN_LABELS[entitlement.tier]}</Badge>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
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
          <div className="order-last flex w-full flex-wrap gap-2 *:max-sm:grow lg:order-none lg:w-auto">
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
            {showBilling && (
              <Button asChild size="sm" variant="outline">
                <a href={`${PLATE_API_URL}/portal`}>
                  <CreditCardIcon />
                  {t.manageBilling}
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
            {businessLoyaltyHref && (
              <Button
                asChild
                className="max-sm:order-first"
                size="sm"
                variant={demoteUpsell ? 'outline' : 'default'}
              >
                <a href={businessLoyaltyHref}>
                  {t.upgradeBusinessLoyalty}
                  <ArrowUpRightIcon />
                </a>
              </Button>
            )}
          </div>
        )}
        <Button
          className="ml-auto"
          disabled={isSigningOut}
          onClick={onSignOut}
          size="sm"
          type="button"
          variant="outline"
        >
          <LogOutIcon />
          <span className="max-sm:sr-only">
            {isSigningOut ? t.signingOut : t.signOut}
          </span>
        </Button>
      </div>

      {showEmailUpgradeNote && (
        <p className="-mt-2 px-5 pb-4 text-xs text-muted-foreground lg:text-right">
          {t.emailCheckoutNote}
        </p>
      )}

      {(linkError || signOutError) && (
        <p className="px-5 pb-4 text-xs text-destructive" role="alert">
          {linkError ?? signOutError}
        </p>
      )}

      <div className="grid grid-cols-2 gap-px border-t bg-border md:grid-cols-4">
        <Tile
          hint={
            entitlement.hasProBlueprints &&
            account.apiKeys.length === 0 && (
              <button
                className="w-fit cursor-pointer text-left text-xs text-muted-foreground hover:text-foreground"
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
        <Tile label="Pro">
          <StatusDot
            active={entitlement.hasProBlueprints}
            label={entitlement.hasProBlueprints ? t.active : t.notActive}
          />
        </Tile>
        <Tile
          hint={
            !businessActive &&
            entitlement.hasProBlueprints && (
              <Link
                className="w-fit text-xs text-muted-foreground hover:text-foreground"
                href={hrefWithLocale('/pricing#business-deliverables', locale)}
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
              !entitlement.unlimitedOrgDevs && 'text-muted-foreground'
            )}
          >
            {isSoloPlan ? t.soloDev : `${seatActive} / ${seatCap}`}
          </span>
        </Tile>
      </div>
    </section>
  );
}
