import type {
  AccountResponse,
  AuthProviders,
  PlanTier,
} from '@/lib/account-session';

export type ApiKey = AccountResponse['apiKeys'][number];

export type ApiKeyScopePreset =
  | 'skills:read'
  | 'skills:read,verify:run'
  | 'verify:run';

export type AccountState =
  | { data: AccountResponse; status: 'signed-in' }
  | { error: string; status: 'error' }
  | { providers: AuthProviders; status: 'signed-out' }
  | { status: 'loading' };

export type SetupStep = 'install' | 'invite' | 'key' | 'setup';

export type SetupCopyTarget = 'components' | 'env';

export type SetupProgress = Record<SetupStep, boolean>;

export type AccountPrimaryAction =
  | 'banner-refresh'
  | 'banner-step'
  | 'create-api-key'
  | 'invite-seat'
  | 'none'
  | 'setup-copy-components'
  | 'setup-copy-env'
  | 'upgrade-pro';

export type TemplateSeatStatus =
  | 'invited-self'
  | 'needs-github-link'
  | 'needs-seat'
  | 'pending-invite'
  | 'ready';

export type AccountSeatState = Readonly<{
  canAddSelf: boolean;
  githubUsername: string | null;
  hasOwnerGithubInvite: boolean;
  hasSelfSeat: boolean;
  seatActive: number;
  seatCap: number;
  seatTileMuted: boolean;
  seatTileValue: string;
  selfSeatLicense: AccountResponse['licenses'][number] | null;
  showOwnerSeatRow: boolean;
  templateSeatStatus: TemplateSeatStatus;
}>;

export type AccountProfileActions = Readonly<{
  businessActive: boolean;
  isSoloPlan: boolean;
  showBusinessLoyalty: boolean;
  showBusinessTileUpgrade: boolean;
  showFounderSetupCall: boolean;
  showHeaderLinkGitHub: boolean;
  showProUpgrade: boolean;
}>;

export function resolveAccountProfileActions(
  account: AccountResponse
): AccountProfileActions {
  const { entitlement } = account;
  const githubUsername = account.user.githubUsername?.trim() || null;
  const businessActive = Boolean(
    entitlement.hasBusinessModules || entitlement.hasPlateVerifyCi
  );
  const isSoloPlan = Boolean(
    entitlement.hasProBlueprints && !entitlement.unlimitedOrgDevs
  );
  const showBusinessLoyalty = Boolean(
    entitlement.isFoundingPlus &&
    !entitlement.hasBusinessModules &&
    entitlement.tier !== 'pro'
  );
  const showBusinessTileUpgrade = Boolean(
    !businessActive && entitlement.hasProBlueprints && !showBusinessLoyalty
  );
  const showFounderSetupCall = Boolean(
    entitlement.unlimitedOrgDevs &&
    !account.apiKeys.some((key) => Boolean(key.lastUsedAt))
  );
  const showProUpgrade = Boolean(
    entitlement.isFoundingPlus && !entitlement.unlimitedOrgDevs
  );
  const showHeaderLinkGitHub = Boolean(
    !githubUsername && !entitlement.hasProBlueprints
  );

  return {
    businessActive,
    isSoloPlan,
    showBusinessLoyalty,
    showBusinessTileUpgrade,
    showFounderSetupCall,
    showHeaderLinkGitHub,
    showProUpgrade,
  };
}

export function resolveAccountSeatState(
  account: AccountResponse
): AccountSeatState {
  const { entitlement } = account;
  const githubUsername = account.user.githubUsername?.trim() || null;
  const normalizedGithubUsername = githubUsername?.toLowerCase() ?? null;
  const selfSeatLicense = normalizedGithubUsername
    ? (account.licenses.find(
        (lic) =>
          lic.githubUsername.trim().toLowerCase() === normalizedGithubUsername
      ) ?? null)
    : null;
  const hasOwnerGithubInvite = Boolean(
    normalizedGithubUsername && account.user.githubInvitationSent
  );
  const hasSelfSeat = Boolean(selfSeatLicense || hasOwnerGithubInvite);
  const canAddSelf = Boolean(
    entitlement.unlimitedOrgDevs && githubUsername && !hasSelfSeat
  );
  const showOwnerSeatRow = Boolean(
    entitlement.unlimitedOrgDevs &&
    hasOwnerGithubInvite &&
    !selfSeatLicense &&
    githubUsername
  );
  const isSoloPlan = Boolean(
    entitlement.hasProBlueprints && !entitlement.unlimitedOrgDevs
  );
  const seatCap = entitlement.unlimitedOrgDevs
    ? (account.orgSeats?.cap ?? 25)
    : isSoloPlan
      ? 1
      : 0;
  const seatActive = entitlement.unlimitedOrgDevs
    ? Math.max(
        account.orgSeats?.active ?? account.licenses.length,
        account.licenses.length + (showOwnerSeatRow ? 1 : 0)
      )
    : isSoloPlan
      ? githubUsername
        ? 1
        : 0
      : 0;
  const seatTileValue = isSoloPlan
    ? `${seatActive} / 1`
    : entitlement.unlimitedOrgDevs
      ? `${seatActive} / ${seatCap}`
      : '0';
  const seatTileMuted = Boolean(
    !entitlement.unlimitedOrgDevs && !(isSoloPlan && githubUsername)
  );

  let templateSeatStatus: TemplateSeatStatus;
  if (!entitlement.unlimitedOrgDevs) {
    templateSeatStatus = !normalizedGithubUsername
      ? 'needs-github-link'
      : hasOwnerGithubInvite
        ? 'invited-self'
        : 'ready';
  } else if (normalizedGithubUsername) {
    if (selfSeatLicense) {
      templateSeatStatus = selfSeatLicense.invitationSentAt
        ? 'invited-self'
        : 'pending-invite';
    } else if (hasOwnerGithubInvite) {
      templateSeatStatus = 'invited-self';
    } else {
      templateSeatStatus = 'needs-seat';
    }
  } else {
    templateSeatStatus = 'needs-seat';
  }

  return {
    canAddSelf,
    githubUsername,
    hasOwnerGithubInvite,
    hasSelfSeat,
    seatActive,
    seatCap,
    seatTileMuted,
    seatTileValue,
    selfSeatLicense,
    showOwnerSeatRow,
    templateSeatStatus,
  };
}

export type SetupCopyTransition = Readonly<{
  completedSetup: boolean;
  copiedComponents: boolean;
  copiedEnvToken: string | null;
}>;

export function resolveSetupCopyTransition(input: {
  copiedComponents: boolean;
  copiedEnvToken: string | null;
  target: SetupCopyTarget;
  visibleCreatedToken: string | null;
}): SetupCopyTransition {
  const copiedEnvToken =
    input.target === 'env' && input.visibleCreatedToken
      ? input.visibleCreatedToken
      : input.copiedEnvToken;
  const copiedComponents =
    input.target === 'components' ? true : input.copiedComponents;
  const hasCopiedEnv = Boolean(
    !input.visibleCreatedToken || copiedEnvToken === input.visibleCreatedToken
  );

  return {
    completedSetup: hasCopiedEnv && copiedComponents,
    copiedComponents,
    copiedEnvToken,
  };
}

export function resolveAccountPrimaryAction(input: {
  hasCopiedComponents: boolean;
  hasCopiedEnv: boolean;
  hasCreatedToken: boolean;
  hasExistingKeys: boolean;
  hasProBlueprints: boolean;
  isConfirmingCheckout: boolean;
  isGoogleOrgManager: boolean;
  isPendingCheckoutBanner: boolean;
  isSetupOpen: boolean;
  showBannerStepAction: boolean;
}): AccountPrimaryAction {
  if (input.isConfirmingCheckout) return 'none';
  if (input.isPendingCheckoutBanner) return 'banner-refresh';
  if (!input.hasProBlueprints) return 'upgrade-pro';
  if (input.hasCreatedToken) {
    if (!input.hasCopiedEnv) return 'setup-copy-env';
    if (!input.hasCopiedComponents) return 'setup-copy-components';
  }
  if (input.showBannerStepAction) return 'banner-step';
  if (
    input.isSetupOpen &&
    input.hasExistingKeys &&
    !input.hasCopiedComponents
  ) {
    return 'setup-copy-components';
  }
  if (input.isGoogleOrgManager && !input.isSetupOpen) return 'invite-seat';
  return 'create-api-key';
}

export const SETUP_STEPS: readonly SetupStep[] = ['key', 'setup', 'install'];

export const SETUP_STEPS_WITH_INVITE: readonly SetupStep[] = [
  'key',
  'setup',
  'invite',
  'install',
];

export function getCheckoutSetupSteps(
  hasPendingInvite: boolean
): readonly SetupStep[] {
  return hasPendingInvite ? SETUP_STEPS_WITH_INVITE : SETUP_STEPS;
}

export const PLATE_GITHUB_ORG = 'plate-plus';

export const GITHUB_ORG_INVITATION_URL = `https://github.com/orgs/${PLATE_GITHUB_ORG}/invitation`;

export type CheckoutActionStep = Exclude<SetupStep, 'key'>;

export type AccountCheckoutState = Readonly<{
  activeStep: SetupStep | undefined;
  bannerActionStep: CheckoutActionStep | null;
  effectiveProgress: SetupProgress | null;
  hasPendingGitHubInvite: boolean;
  inviteHref: string | undefined;
  isSetupVisible: boolean;
  showBannerStepAction: boolean;
  steps: readonly SetupStep[];
}>;

export function resolveAccountCheckoutState(input: {
  account: AccountResponse | null;
  checkoutProgress: SetupProgress | null;
  checkoutTargetActive: boolean;
  isSetupOpen: boolean;
  seatState: AccountSeatState | null;
  visibleCreatedToken: string | null;
}): AccountCheckoutState {
  const hasPendingGitHubInvite =
    input.seatState?.templateSeatStatus === 'invited-self';
  const steps = getCheckoutSetupSteps(hasPendingGitHubInvite);
  const effectiveProgress =
    input.checkoutProgress && input.account
      ? {
          ...input.checkoutProgress,
          key: input.checkoutProgress.key || input.account.apiKeys.length > 0,
        }
      : null;
  const activeStep =
    effectiveProgress && input.checkoutTargetActive
      ? steps.find((step) => !effectiveProgress[step])
      : undefined;
  const isSetupVisible =
    input.isSetupOpen || Boolean(input.visibleCreatedToken);
  const bannerActionStep: CheckoutActionStep | null =
    activeStep &&
    activeStep !== 'key' &&
    !(activeStep === 'setup' && isSetupVisible)
      ? activeStep
      : null;
  const showBannerStepAction = bannerActionStep !== null;

  return {
    activeStep,
    bannerActionStep,
    effectiveProgress,
    hasPendingGitHubInvite,
    inviteHref: hasPendingGitHubInvite ? GITHUB_ORG_INVITATION_URL : undefined,
    isSetupVisible,
    showBannerStepAction,
    steps,
  };
}

export const PLAN_LABELS: Record<PlanTier, string> = {
  business: 'Business',
  enterprise: 'Enterprise',
  founding_plus_personal: 'Founding Plus (Personal)',
  founding_plus_team: 'Founding Plus (Teams)',
  free: 'Free (MIT)',
  pro: 'Pro',
};

export function resolveAccountPlanLabel(
  entitlement: AccountResponse['entitlement']
): string {
  if (entitlement.isFoundingPlus && !entitlement.unlimitedOrgDevs) {
    return PLAN_LABELS.founding_plus_personal;
  }
  return PLAN_LABELS[entitlement.tier];
}
