'use client';

import { CheckIcon, ChevronDownIcon } from 'lucide-react';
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
import { cn } from '@/lib/utils';

import {
  type AccountLocale,
  getComponentsJsonSnippet,
  getWhoamiCommand,
} from './account-catalog';
import { type ApiKeyScopePreset, COPY, formatDate } from './account-page-copy';
import { InlineRevokeConfirm } from './account-section-primitives';
import { CopyButton } from './catalog-primitives';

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
          <CheckIcon className="text-emerald-600 dark:text-emerald-400" />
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
          <li className="px-4 py-3 text-sm text-muted-foreground">
            {t.noKeys}
          </li>
        ) : (
          account.apiKeys.map((key) => (
            <li
              key={key.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 pr-2 pl-4 lg:flex-nowrap"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-x-3 xl:flex-row xl:items-center">
                <span className="truncate text-sm font-medium" title={key.name}>
                  {key.name}
                </span>
                <code className="shrink-0 font-mono text-xs text-muted-foreground">
                  {key.keyPrefix}...
                </code>
              </div>
              <div className="order-2 flex w-full flex-wrap items-center gap-x-4 gap-y-1 pb-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums lg:order-none lg:w-auto lg:flex-nowrap lg:pb-0">
                {entitlement.hasPlateVerifyCi && key.scopes && (
                  <span className="flex w-full gap-1.5 sm:w-52">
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
                <span className="lg:w-36">
                  {t.created} {formatDate(key.createdAt, locale)}
                </span>
                <span className="lg:w-40">
                  {key.lastUsedAt
                    ? `${t.lastUsed} ${formatDate(key.lastUsedAt, locale)}`
                    : t.neverUsed}
                </span>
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
