'use client';

import { CheckIcon, ChevronDownIcon } from 'lucide-react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PLATE_API_URL } from '@/lib/account-session';
import { cn } from '@/lib/utils';

import { type AccountLocale, getWhoamiCommand } from './account-catalog';
import { COPY, type SetupCopyTarget } from './account-page-copy';
import { CopyButton } from './catalog-primitives';

const KEY_PLACEHOLDER = '<your-api-key>';

function SetupItem({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="font-mono text-xs font-medium text-muted-foreground">
        {title}
      </div>
      {children}
    </div>
  );
}

export function SetupPanel({
  componentsJson,
  locale,
  onCopied,
  onDone,
  primaryCopyTarget = 'none',
  token,
}: {
  componentsJson: string;
  locale: AccountLocale;
  /** The one-time token of a key minted just now, or null for placeholders. */
  token: string | null;
  primaryCopyTarget?: 'components' | 'env' | 'none';
  onCopied: (target: SetupCopyTarget) => void;
  onDone: () => void;
}) {
  const t = COPY[locale];
  const [showJson, setShowJson] = React.useState(false);
  const envValue = token ?? KEY_PLACEHOLDER;
  const envLine = `PLATE_API_KEY=${envValue}`;
  const whoamiCommand = `set -a; . ./.env.local; set +a; ${getWhoamiCommand(PLATE_API_URL)}`;

  return (
    <div
      className="mt-4 rounded-lg border bg-muted/30 p-4"
      data-slot="account-setup-panel"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {token ? (
          <>
            <Badge className="gap-1" variant="outline">
              <CheckIcon className="text-emerald-600 dark:text-emerald-400" />
              {t.keyCreated}
            </Badge>
            <span className="order-last w-full text-xs text-muted-foreground sm:order-none sm:w-auto sm:flex-1">
              {t.copyOnce}
            </span>
            <Button
              className="extend-touch-target ml-auto sm:ml-0"
              onClick={onDone}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t.done}
            </Button>
          </>
        ) : (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h3 className="text-sm font-medium">{t.setupHeading}</h3>
            <span className="text-xs text-muted-foreground">
              {t.setupPlaceholderHint}
            </span>
          </div>
        )}
      </div>
      <div className="mt-3 space-y-4">
        <SetupItem title=".env.local">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code
              className="min-w-0 flex-1 rounded-md border bg-background px-3 py-1.5 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap"
              title={envLine}
            >
              PLATE_API_KEY=<span>{envValue}</span>
            </code>
            <CopyButton
              className="w-full max-sm:h-11 sm:w-36 pointer-coarse:h-11"
              copiedLabel={t.copied}
              label={t.copyEnv}
              onCopied={() => onCopied('env')}
              text={envLine}
              variant={primaryCopyTarget === 'env' ? 'default' : 'outline'}
            />
          </div>
        </SetupItem>
        <SetupItem title="components.json">
          <div className="flex flex-col gap-2 sm:flex-row sm:gap-0">
            <CopyButton
              className="w-full max-sm:h-11 sm:w-auto sm:rounded-r-none pointer-coarse:h-11 pointer-coarse:after:inset-x-0"
              copiedLabel={t.copied}
              label={t.copyComponents}
              onCopied={() => onCopied('components')}
              text={componentsJson}
              variant={
                primaryCopyTarget === 'components' ? 'default' : 'outline'
              }
            />
            <Button
              aria-expanded={showJson}
              className="w-full max-sm:h-11 sm:w-auto sm:rounded-l-none sm:border-l-0 pointer-coarse:h-11"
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
          <p className="text-xs text-muted-foreground">
            {t.copyComponentsHint}
          </p>
          {showJson && (
            <pre className="max-h-64 overflow-auto rounded-md border bg-background p-3 font-mono text-xs">
              {componentsJson}
            </pre>
          )}
        </SetupItem>
        <SetupItem title={t.verifyAccess}>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code
              className="min-w-0 flex-1 rounded-md border bg-background px-3 py-1.5 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap"
              title={whoamiCommand}
            >
              {whoamiCommand}
            </code>
            <CopyButton
              className="w-full max-sm:h-11 sm:w-36 pointer-coarse:h-11"
              copiedLabel={t.copied}
              label={t.copyCommand}
              text={whoamiCommand}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t.expect200}</p>
        </SetupItem>
      </div>
    </div>
  );
}
