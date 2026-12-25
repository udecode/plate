'use client';

import { CheckIcon, ClipboardIcon, TerminalIcon } from 'lucide-react';
import * as React from 'react';

import { copyToClipboardWithMeta } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useConfig } from '@/hooks/use-config';
import { cn } from '@/lib/utils';
import type { NpmCommands } from '@/types/unist';

function renderCommandTokens(value: string) {
  const nodes: React.ReactNode[] = [];
  let offset = 0;

  for (const part of value.split(/(\s+)/u)) {
    if (part && !/^\s+$/u.test(part) && part.length <= 34) {
      nodes.push(
        <span key={`${offset}:${part}`} className="whitespace-nowrap">
          {part}
        </span>
      );
    } else if (part) {
      nodes.push(part);
    }
    offset += part.length;
  }

  return nodes;
}

export function CodeBlockCommand({
  __bunCommand__,
  __npmCommand__,
  __pnpmCommand__,
  __yarnCommand__,
  className,
  copyCommands,
  ...props
}: React.HTMLAttributes<HTMLDivElement> &
  NpmCommands & {
    copyCommands?: NpmCommands;
    'data-language'?: string;
    'data-theme'?: string;
  }) {
  const [config, setConfig] = useConfig();
  const [hasCopied, setHasCopied] = React.useState(false);
  React.useEffect(() => {
    if (hasCopied) {
      const timer = setTimeout(() => {
        setHasCopied(false);
      }, 2000);
      return () => {
        clearTimeout(timer);
      };
    }

    return undefined;
  }, [hasCopied]);
  const packageManager = config.packageManager || 'pnpm';
  const tabs = {
    pnpm: __pnpmCommand__,
    npm: __npmCommand__,
    yarn: __yarnCommand__,
    bun: __bunCommand__,
  };
  const clipboardTabs = {
    pnpm: copyCommands?.__pnpmCommand__ ?? __pnpmCommand__,
    npm: copyCommands?.__npmCommand__ ?? __npmCommand__,
    yarn: copyCommands?.__yarnCommand__ ?? __yarnCommand__,
    bun: copyCommands?.__bunCommand__ ?? __bunCommand__,
  };
  const copyCommand = async () => {
    const command = clipboardTabs[packageManager];
    if (!command) {
      return;
    }
    const innerHasCopied = await copyToClipboardWithMeta(command, {
      name: 'copy_npm_command',
      properties: {
        command,
        pm: packageManager,
      },
    });

    if (innerHasCopied) {
      setHasCopied(true);
    }
  };
  return (
    <div
      className={cn(
        'relative mt-6 w-full min-w-0 max-w-full overflow-hidden rounded-lg bg-code text-code-foreground',
        className
      )}
      {...props}
    >
      <Tabs
        className="min-w-0 gap-0"
        value={packageManager}
        onValueChange={(value) => {
          setConfig({
            ...config,
            packageManager: value as 'bun' | 'npm' | 'pnpm' | 'yarn',
          });
        }}
      >
        <div className="flex items-center gap-2 border-b border-border/50 py-1 pr-10 pl-3">
          <div className="flex size-4 shrink-0 items-center justify-center rounded-[1px] bg-foreground opacity-70 max-sm:hidden">
            <TerminalIcon className="size-3 text-code" />
          </div>
          <TabsList className="-mx-1 no-scrollbar min-w-0 justify-start overflow-x-auto rounded-none bg-transparent px-1 py-0">
            {Object.entries(tabs).map(([key]) => (
              <TabsTrigger
                key={key}
                className="h-7 border border-transparent pt-0.5 shadow-none data-[state=active]:border-input data-[state=active]:!bg-background data-[state=active]:shadow-none"
                value={key}
              >
                {key}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="no-scrollbar min-w-0 overflow-x-auto">
          {Object.entries(tabs).map(([key, value]) => (
            <TabsContent
              key={key}
              className="mt-0 min-w-full px-4 py-3.5"
              value={key}
            >
              <pre className="break-words whitespace-pre-wrap">
                <code
                  className="relative font-mono text-[0.8125rem] leading-relaxed sm:text-sm"
                  data-language="bash"
                >
                  {typeof value === 'string'
                    ? renderCommandTokens(value)
                    : value}
                </code>
              </pre>
            </TabsContent>
          ))}
        </div>
      </Tabs>
      <Button
        data-slot="copy-button"
        data-copied={hasCopied}
        size="icon"
        variant="ghost"
        className="absolute top-2 right-2 z-10 size-7 bg-code text-code-foreground/70 hover:bg-muted hover:text-code-foreground focus-visible:text-code-foreground [&_svg]:!size-3.5"
        onClick={copyCommand}
      >
        <span className="sr-only">Copy</span>
        {hasCopied ? <CheckIcon /> : <ClipboardIcon />}
      </Button>
    </div>
  );
}
