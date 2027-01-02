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
  QUICKSTART_MIGRATE_SOURCES,
  QUICKSTART_MODES,
  QUICKSTART_SETUPS,
  type QuickstartFrameworkId,
  type QuickstartMigrateFrom,
  type QuickstartMode,
  type QuickstartSetupId,
  buildSetupPrompt,
} from '@/lib/setup-prompts';
import { cn } from '@/lib/utils';

const i18n = {
  cn: {
    copied: '已复制',
    copyPrompt: '复制提示词',
    descriptions: {
      migrate:
        '选择迁移来源和配置，将此提示词粘贴到编程智能体中，即可将代码和已存内容迁移到 Plate 并验证构建。',
      new: '选择你的框架和配置，将此提示词粘贴到编程智能体中，即可安装 Plate、配置本地文档并验证构建。',
    },
    framework: '框架',
    from: '来源',
    mode: '模式',
    modes: { migrate: '迁移', new: '新建' },
    pasteHint: '粘贴到你的编程智能体。',
    setup: '配置',
    title: '快速开始提示词',
  },
  en: {
    copied: 'Copied',
    copyPrompt: 'Copy Prompt',
    descriptions: {
      migrate:
        'Pick your current editor and setup, then paste this prompt into your coding agent to move your code and stored content to Plate and verify the build.',
      new: 'Pick your framework and setup, then paste this prompt into your coding agent to install Plate, wire local docs, and verify the build.',
    },
    framework: 'Framework',
    from: 'From',
    mode: 'Mode',
    modes: { migrate: 'Migrate', new: 'New' },
    pasteHint: 'Paste into your coding agent.',
    setup: 'Setup',
    title: 'Quickstart prompt',
  },
} as const;

type QuickstartSelection = {
  framework: QuickstartFrameworkId;
  from: QuickstartMigrateFrom;
  mode: QuickstartMode;
  setup: QuickstartSetupId;
};

type QuickstartDefaults = {
  defaultFrom?: QuickstartMigrateFrom;
  defaultMode?: QuickstartMode;
};

function useQuickstartSelection({
  defaultFrom = 'v53',
  defaultMode = 'new',
}: QuickstartDefaults) {
  return React.useState<QuickstartSelection>({
    framework: 'next',
    from: defaultFrom,
    mode: defaultMode,
    setup: 'plate-ui',
  });
}

function RadioCards<T extends string>({
  className,
  items,
  legend,
  onValueChange,
  value,
}: {
  className?: string;
  items: ReadonlyArray<{ id: T; label: string }>;
  legend: string;
  onValueChange: (value: T) => void;
  value: T;
}) {
  const idPrefix = React.useId();

  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
        {legend}
      </legend>
      <RadioGroup
        aria-label={legend}
        className={cn('grid grid-cols-2 gap-1.5', className)}
        value={value}
        onValueChange={(next) => onValueChange(next as T)}
      >
        {items.map((item) => {
          const id = `${idPrefix}-${item.id}`;
          const active = value === item.id;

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
              <RadioGroupItem id={id} value={item.id} className="size-3.5" />
              <span>{item.label}</span>
            </label>
          );
        })}
      </RadioGroup>
    </fieldset>
  );
}

function PromptPickerBody({
  onSelectionChange,
  selection,
}: {
  onSelectionChange: (selection: QuickstartSelection) => void;
  selection: QuickstartSelection;
}) {
  const locale = useLocale();
  const content = i18n[locale];
  const { copyToClipboard, isCopied: copied, reset } = useCopyToClipboard();
  const prompt = React.useMemo(() => buildSetupPrompt(selection), [selection]);

  const handleCopy = () => {
    copyToClipboard(prompt);
  };

  const select = (change: Partial<QuickstartSelection>) => {
    reset();
    onSelectionChange({ ...selection, ...change });
  };

  return (
    <div className="flex flex-col gap-4">
      <RadioCards
        items={QUICKSTART_MODES.map(({ id }) => ({
          id,
          label: content.modes[id],
        }))}
        legend={content.mode}
        value={selection.mode}
        onValueChange={(mode) => select({ mode })}
      />

      <div
        className={cn(
          'grid gap-3',
          selection.mode === 'migrate'
            ? 'sm:grid-cols-[3fr_1fr]'
            : 'sm:grid-cols-2'
        )}
      >
        {selection.mode === 'migrate' ? (
          <RadioCards
            className="sm:grid-cols-3"
            items={QUICKSTART_MIGRATE_SOURCES}
            legend={content.from}
            value={selection.from}
            onValueChange={(from) => select({ from })}
          />
        ) : (
          <RadioCards
            items={QUICKSTART_FRAMEWORKS}
            legend={content.framework}
            value={selection.framework}
            onValueChange={(framework) => select({ framework })}
          />
        )}

        <RadioCards
          className={
            selection.mode === 'migrate' ? 'sm:grid-cols-1' : undefined
          }
          items={QUICKSTART_SETUPS}
          legend={content.setup}
          value={selection.setup}
          onValueChange={(setup) => select({ setup })}
        />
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
  defaultFrom,
  defaultMode,
  hideOnHome = false,
  label = 'Copy Prompt',
  labelCn = '复制提示词',
  showIcon = true,
  size = 'sm',
  variant = 'outline',
}: QuickstartDefaults & {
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
  const [selection, setSelection] = useQuickstartSelection({
    defaultFrom,
    defaultMode,
  });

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
          <DialogDescription>
            {content.descriptions[selection.mode]}
          </DialogDescription>
        </DialogHeader>
        <PromptPickerBody
          selection={selection}
          onSelectionChange={setSelection}
        />
      </DialogContent>
    </Dialog>
  );
}

export function QuickstartPrompt({
  className,
  defaultFrom,
  defaultMode,
}: QuickstartDefaults & { className?: string }) {
  const [selection, setSelection] = useQuickstartSelection({
    defaultFrom,
    defaultMode,
  });

  return (
    <div
      className={cn(
        'my-6 rounded-xl border bg-card p-4 text-card-foreground',
        className
      )}
    >
      <PromptPickerBody
        selection={selection}
        onSelectionChange={setSelection}
      />
    </div>
  );
}
