'use client';

import { Check, Terminal } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { useConfig } from '@/hooks/use-config';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { getRegistryInstallCommand } from '@/lib/registry-install';
import { cn } from '@/lib/utils';

import { CodeBlockWrapper } from './code-block-wrapper';

export function ComponentSource({
  children,
  className,
  full: initialFull,
  internal,
  name,
  src: _src,
  title: _title,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  full?: boolean;
  internal?: boolean;
  name?: string;
  open?: boolean;
  src?: string;
  title?: string;
}) {
  const full = initialFull ?? false;
  const [config] = useConfig();
  const packageManager = config.packageManager || 'pnpm';

  const installCommand = name
    ? getRegistryInstallCommand(name, packageManager)
    : null;
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const headerActions =
    !internal && installCommand ? (
      <Button
        aria-label={`Copy ${installCommand}`}
        className="h-7 gap-1.5 rounded-md bg-code px-2 font-mono text-xs text-foreground/70 shadow-none hover:bg-muted hover:text-code-foreground dark:text-muted-foreground"
        size="sm"
        title={installCommand}
        type="button"
        variant="ghost"
        onClick={() => {
          copyToClipboard(installCommand);
        }}
      >
        {isCopied ? (
          <Check className="size-3.5" />
        ) : (
          <Terminal className="size-3.5" />
        )}
        <span className="hidden sm:inline">CLI</span>
      </Button>
    ) : null;

  return (
    <div className="mt-4 mb-6">
      <CodeBlockWrapper
        className={cn('overflow-hidden rounded-lg', className)}
        expandButtonTitle="Expand"
        full={full}
        headerActions={headerActions}
        {...props}
      >
        {children}
      </CodeBlockWrapper>
    </div>
  );
}
