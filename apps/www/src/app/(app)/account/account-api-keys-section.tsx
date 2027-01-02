'use client';

import * as React from 'react';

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
import { getFounderSetupCallHref } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import {
  type AccountLocale,
  getComponentsJsonSnippet,
} from './account-catalog';
import {
  type AccountPrimaryAction,
  type ApiKeyScopePreset,
  COPY,
  formatDate,
  resolveAccountProfileActions,
  type SetupCopyTarget,
} from './account-page-copy';
import {
  AccountSectionHeader,
  InlineRevokeConfirm,
} from './account-section-primitives';
import { SetupPanel } from './account-setup-panel';

export function AccountApiKeysSection({
  account,
  isCreatingKey,
  isSetupOpen,
  keyError,
  keyName,
  keyScopePreset,
  locale,
  onCloseSetup,
  onCreateKey,
  onKeyNameChange,
  onKeyScopePresetChange,
  onRevokeKey,
  onSetupCopied,
  onToggleSetup,
  primaryAction,
  revokingKeyId,
  visibleCreatedToken,
}: {
  account: AccountResponse;
  isCreatingKey: boolean;
  isSetupOpen: boolean;
  keyError: string | null;
  keyName: string;
  keyScopePreset: ApiKeyScopePreset;
  locale: AccountLocale;
  primaryAction: AccountPrimaryAction;
  revokingKeyId: string | null;
  visibleCreatedToken: string | null;
  onCloseSetup: () => void;
  onCreateKey: (event: React.SubmitEvent<HTMLFormElement>) => void;
  onKeyNameChange: (value: string) => void;
  onKeyScopePresetChange: (value: ApiKeyScopePreset) => void;
  onRevokeKey: (id: string) => void;
  onSetupCopied: (target: SetupCopyTarget) => void;
  onToggleSetup: () => void;
}) {
  const t = COPY[locale];
  const { entitlement } = account;
  const [armedKeyId, setArmedKeyId] = React.useState<string | null>(null);
  const { showFounderSetupCall } = resolveAccountProfileActions(account);

  return (
    <section
      className="scroll-mt-20 rounded-xl border bg-card p-5 outline-none"
      id="keys"
      tabIndex={-1}
    >
      <AccountSectionHeader
        action={
          !visibleCreatedToken && (
            <Button
              aria-expanded={isSetupOpen}
              className="extend-touch-target"
              onClick={onToggleSetup}
              size="sm"
              type="button"
              variant="outline"
            >
              {isSetupOpen ? t.setupHide : t.setupGuide}
            </Button>
          )
        }
        heading={t.keysHeading}
        lead={entitlement.hasPlateVerifyCi ? t.keysLeadVerify : t.keysLead}
      />
      <form
        className="mt-4 flex flex-col gap-2 sm:flex-row"
        onSubmit={onCreateKey}
      >
        <Input
          aria-label={t.keyName}
          className="max-sm:h-11 max-sm:text-base pointer-coarse:h-11 pointer-coarse:text-base"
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
              className="w-full min-w-0 shrink-0 max-sm:data-[size=default]:h-11 sm:w-52 pointer-coarse:data-[size=default]:h-11"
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
        <Button
          className="shrink-0 max-sm:h-11 sm:min-w-33 pointer-coarse:h-11"
          disabled={isCreatingKey}
          type="submit"
          variant={primaryAction === 'create-api-key' ? 'default' : 'outline'}
        >
          {isCreatingKey ? t.creatingKey : t.createKey}
        </Button>
      </form>
      {keyError && <p className="mt-2 text-xs text-destructive">{keyError}</p>}

      {(visibleCreatedToken || isSetupOpen) && (
        <SetupPanel
          componentsJson={getComponentsJsonSnippet(
            PLATE_API_URL,
            entitlement.hasBusinessModules
          )}
          locale={locale}
          onCopied={onSetupCopied}
          onDone={onCloseSetup}
          primaryCopyTarget={
            primaryAction === 'setup-copy-env'
              ? 'env'
              : primaryAction === 'setup-copy-components'
                ? 'components'
                : 'none'
          }
          token={visibleCreatedToken}
        />
      )}

      <ul className="mt-4 divide-y rounded-lg border">
        {account.apiKeys.length === 0 ? (
          <li className="px-4 py-3 text-sm text-muted-foreground">
            {t.noKeys}
          </li>
        ) : (
          account.apiKeys.map((key) => {
            const isArmed = armedKeyId === key.id;
            const hasScopes = Boolean(
              entitlement.hasPlateVerifyCi && key.scopes
            );
            return (
              <li
                key={key.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 pr-2 pl-4 lg:flex-nowrap lg:py-2"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-x-3 xl:flex-row xl:items-center">
                  <span
                    className="text-sm font-medium wrap-anywhere sm:truncate"
                    title={key.name}
                  >
                    {key.name}
                  </span>
                  <code className="shrink-0 font-mono text-xs text-muted-foreground">
                    {key.keyPrefix}...
                  </code>
                </div>
                <div
                  className={cn(
                    'order-2 flex w-full flex-wrap items-center gap-x-4 gap-y-1 pb-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums lg:order-none lg:w-auto lg:flex-nowrap lg:pb-0',
                    isArmed && !hasScopes && 'lg:hidden'
                  )}
                >
                  {hasScopes && (
                    <span className="flex w-full flex-wrap gap-1.5 sm:w-52">
                      {key.scopes.split(',').map((scope) => (
                        <Badge
                          key={scope}
                          className="font-mono font-normal"
                          variant="outline"
                        >
                          {scope}
                        </Badge>
                      ))}
                    </span>
                  )}
                  <span
                    className={cn(
                      'max-sm:basis-full lg:w-36',
                      isArmed && 'lg:hidden'
                    )}
                  >
                    {t.created} {formatDate(key.createdAt, locale)}
                  </span>
                  <span
                    className={cn(
                      'max-sm:basis-full lg:w-40',
                      isArmed && 'lg:hidden'
                    )}
                  >
                    {key.lastUsedAt
                      ? `${t.lastUsed} ${formatDate(key.lastUsedAt, locale)}`
                      : t.neverUsed}
                  </span>
                </div>
                <InlineRevokeConfirm
                  armed={isArmed}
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
            );
          })
        )}
      </ul>
      {showFounderSetupCall && (
        <p
          className="mt-3 text-xs text-muted-foreground"
          data-slot="account-founder-setup"
        >
          {t.founderSetupLead}{' '}
          <a
            className="font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground"
            href={getFounderSetupCallHref()}
          >
            {t.founderSetupLink}
          </a>
          {locale === 'cn' ? '。' : '.'}
        </p>
      )}
    </section>
  );
}
