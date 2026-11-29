'use client';

import { CheckIcon, CopyIcon, TerminalIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  QUICKSTART_FRAMEWORKS,
  QUICKSTART_SETUPS,
  type QuickstartFrameworkId,
  type QuickstartSetupId,
  buildSetupPrompt,
} from '@/lib/setup-prompts';
import { cn } from '@/lib/utils';

function copyText(value: string) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(value);
  }

  return Promise.resolve();
}

function PromptPickerBody({
  framework,
  onFrameworkChange,
  onSetupChange,
  setup,
}: {
  framework: QuickstartFrameworkId;
  onFrameworkChange: (value: QuickstartFrameworkId) => void;
  onSetupChange: (value: QuickstartSetupId) => void;
  setup: QuickstartSetupId;
}) {
  const [copied, setCopied] = React.useState(false);
  const idPrefix = React.useId();
  const prompt = React.useMemo(
    () => buildSetupPrompt({ framework, setup }),
    [framework, setup]
  );

  React.useEffect(() => {
    if (!copied) return undefined;
    const timeout = window.setTimeout(() => setCopied(false), 2000);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [copied]);

  const handleCopy = () => {
    void copyText(prompt).then(() => setCopied(true));
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <fieldset className="flex flex-col gap-2">
          <legend className="text-xs font-medium text-muted-foreground">
            Framework
          </legend>
          <RadioGroup
            className="grid grid-cols-2 gap-1.5"
            value={framework}
            onValueChange={(value) =>
              onFrameworkChange(value as QuickstartFrameworkId)
            }
          >
            {QUICKSTART_FRAMEWORKS.map((item) => {
              const id = `${idPrefix}-fw-${item.id}`;
              const active = framework === item.id;

              return (
                <label
                  key={item.id}
                  htmlFor={id}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                    active
                      ? 'border-foreground bg-accent text-foreground'
                      : 'border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                  )}
                >
                  <RadioGroupItem
                    id={id}
                    value={item.id}
                    className="size-3.5"
                  />
                  <span>{item.label}</span>
                </label>
              );
            })}
          </RadioGroup>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-xs font-medium text-muted-foreground">
            Setup
          </legend>
          <RadioGroup
            className="grid grid-cols-2 gap-1.5"
            value={setup}
            onValueChange={(value) => onSetupChange(value as QuickstartSetupId)}
          >
            {QUICKSTART_SETUPS.map((item) => {
              const id = `${idPrefix}-setup-${item.id}`;
              const active = setup === item.id;

              return (
                <label
                  key={item.id}
                  htmlFor={id}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                    active
                      ? 'border-foreground bg-accent text-foreground'
                      : 'border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                  )}
                >
                  <RadioGroupItem
                    id={id}
                    value={item.id}
                    className="size-3.5"
                  />
                  <span>{item.label}</span>
                </label>
              );
            })}
          </RadioGroup>
        </fieldset>
      </div>

      <div className="relative rounded-lg border bg-muted/40">
        <pre className="max-h-64 overflow-auto p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
          {prompt}
        </pre>
      </div>

      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Paste into Claude Code, Codex, Cursor, or your coding agent.
        </p>
        <Button size="sm" onClick={handleCopy} className="shrink-0 gap-1.5">
          {copied ? (
            <>
              <CheckIcon className="size-3.5" />
              Copied
            </>
          ) : (
            <>
              <CopyIcon className="size-3.5" />
              Copy Prompt
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

export function CopyPromptDialog({
  className,
  label = 'Copy Prompt',
  showIcon = true,
  size = 'sm',
  variant = 'outline',
}: {
  className?: string;
  label?: string;
  showIcon?: boolean;
  size?: React.ComponentProps<typeof Button>['size'];
  variant?: React.ComponentProps<typeof Button>['variant'];
}) {
  const [framework, setFramework] =
    React.useState<QuickstartFrameworkId>('next');
  const [setup, setSetup] = React.useState<QuickstartSetupId>('plate-ui');

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size={size}
          variant={variant}
          className={cn('gap-1.5', className)}
        >
          {showIcon ? <TerminalIcon className="size-3.5" /> : null}
          <span>{label}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Quickstart prompt</DialogTitle>
          <DialogDescription>
            Pick your framework and setup, then paste this prompt into your
            coding agent to install Plate, wire local docs, and verify the
            build.
          </DialogDescription>
        </DialogHeader>
        <PromptPickerBody
          framework={framework}
          setup={setup}
          onFrameworkChange={setFramework}
          onSetupChange={setSetup}
        />
      </DialogContent>
    </Dialog>
  );
}

export function QuickstartPrompt({ className }: { className?: string }) {
  const [framework, setFramework] =
    React.useState<QuickstartFrameworkId>('next');
  const [setup, setSetup] = React.useState<QuickstartSetupId>('plate-ui');

  return (
    <div
      className={cn(
        'my-6 rounded-xl border bg-card p-4 text-card-foreground',
        className
      )}
    >
      <PromptPickerBody
        framework={framework}
        setup={setup}
        onFrameworkChange={setFramework}
        onSetupChange={setSetup}
      />
    </div>
  );
}
