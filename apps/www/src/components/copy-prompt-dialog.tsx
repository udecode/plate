'use client';

import { CheckIcon, CopyIcon, TerminalIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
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
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { useOverlayOpen } from '@/hooks/use-overlay-open';
import { useLocale } from '@/hooks/useLocale';
import {
  QUICKSTART_FRAMEWORKS,
  QUICKSTART_SETUPS,
  type QuickstartFrameworkId,
  type QuickstartSetupId,
  buildSetupPrompt,
} from '@/lib/setup-prompts';
import { cn } from '@/lib/utils';

const i18n = {
  cn: {
    copied: '已复制',
    copyPrompt: '复制提示词',
    description:
      '选择你的框架和配置，将此提示词粘贴到编程智能体中，即可安装 Plate、配置本地文档并验证构建。',
    framework: '框架',
    pasteHint: '粘贴到你的编程智能体。',
    setup: '配置',
    title: '快速开始提示词',
  },
  en: {
    copied: 'Copied',
    copyPrompt: 'Copy Prompt',
    description:
      'Pick your framework and setup, then paste this prompt into your coding agent to install Plate, wire local docs, and verify the build.',
    framework: 'Framework',
    pasteHint: 'Paste into your coding agent.',
    setup: 'Setup',
    title: 'Quickstart prompt',
  },
} as const;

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
  const locale = useLocale();
  const content = i18n[locale];
  const { copyToClipboard, isCopied: copied, reset } = useCopyToClipboard();
  const idPrefix = React.useId();
  const prompt = React.useMemo(
    () => buildSetupPrompt({ framework, setup }),
    [framework, setup]
  );

  const handleCopy = () => {
    copyToClipboard(prompt);
  };

  const handleFrameworkChange = (value: string) => {
    reset();
    onFrameworkChange(value as QuickstartFrameworkId);
  };

  const handleSetupChange = (value: string) => {
    reset();
    onSetupChange(value as QuickstartSetupId);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <fieldset className="flex flex-col gap-2">
          <legend className="text-xs font-medium text-muted-foreground">
            {content.framework}
          </legend>
          <RadioGroup
            className="grid grid-cols-2 gap-1.5"
            value={framework}
            onValueChange={handleFrameworkChange}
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
            {content.setup}
          </legend>
          <RadioGroup
            className="grid grid-cols-2 gap-1.5"
            value={setup}
            onValueChange={handleSetupChange}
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
        <p className="text-xs text-muted-foreground">{content.pasteHint}</p>
        <Button size="sm" onClick={handleCopy} className="shrink-0 gap-1.5">
          {copied ? (
            <>
              <CheckIcon className="size-3.5" />
              {content.copied}
            </>
          ) : (
            <>
              <CopyIcon className="size-3.5" />
              {content.copyPrompt}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

export function CopyPromptDialog({
  className,
  hideOnHome = false,
  label = 'Copy Prompt',
  labelCn = '复制提示词',
  showIcon = true,
  size = 'sm',
  variant = 'outline',
}: {
  className?: string;
  hideOnHome?: boolean;
  label?: string;
  labelCn?: string;
  showIcon?: boolean;
  size?: React.ComponentProps<typeof Button>['size'];
  variant?: React.ComponentProps<typeof Button>['variant'];
}) {
  const locale = useLocale();
  const content = i18n[locale];
  const pathname = usePathname();
  const [open, setOpen] = useOverlayOpen();
  const [framework, setFramework] =
    React.useState<QuickstartFrameworkId>('next');
  const [setup, setSetup] = React.useState<QuickstartSetupId>('plate-ui');

  if (hideOnHome && (pathname === '/' || pathname === '/cn')) {
    return null;
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size={size}
          variant={variant}
          className={cn('gap-1.5', className)}
        >
          {showIcon ? <TerminalIcon className="size-3.5" /> : null}
          <span>{locale === 'cn' ? labelCn : label}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{content.title}</DialogTitle>
          <DialogDescription>{content.description}</DialogDescription>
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
