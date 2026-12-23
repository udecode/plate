'use client';

import { Check, Copy } from 'lucide-react';
import * as React from 'react';

import { buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRestoreFocus } from '@/hooks/use-restore-focus';
import {
  getPlateAddCommand,
  getPlateCreateCommand,
  getPlateCreatePreset,
  getPlateCreatePrompt,
  PLATE_CREATE_ADDON_KITS,
  PLATE_CREATE_EDITORS,
  PLATE_CREATE_PACKAGE_MANAGERS,
  PLATE_CREATE_TEMPLATES,
  type PlateCreateAddonKit,
  type PlateCreateConfig,
  type PlateCreatePackageManager,
  type PlateCreateTemplate,
} from '@/lib/plate-create';
import {
  formatPlateCreateThemeCss,
  type PlateCreateTheme,
} from '@/lib/plate-create-theme-shared';
import { cn } from '@/lib/utils';

import { baseLabel, toLabel } from './create-samples';

type CopyState = 'copied' | 'failed' | 'idle';

const focusRing =
  'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background focus-visible:outline-none';

export function CopyButton({
  children,
  text,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children'> & {
  children: (state: CopyState) => React.ReactNode;
  text: string;
}) {
  const [state, setState] = React.useState<CopyState>('idle');
  const resetTimer = React.useRef<number | undefined>(undefined);

  React.useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  return (
    <>
      <button
        data-state={state}
        type="button"
        onClick={async () => {
          window.clearTimeout(resetTimer.current);

          let next: CopyState = 'copied';

          try {
            await navigator.clipboard.writeText(text);
          } catch {
            next = 'failed';
          }

          setState(next);
          resetTimer.current = window.setTimeout(() => setState('idle'), 2000);
        }}
        {...props}
      >
        {children(state)}
      </button>
      <span aria-live="polite" className="sr-only">
        {state === 'copied'
          ? 'Copied'
          : state === 'failed'
            ? 'Copy failed'
            : ''}
      </span>
    </>
  );
}

/** Stacks the idle and copied labels in one cell, so the wider one sets the width. */
function CopyLabel({ idle, state }: { idle: string; state: CopyState }) {
  if (state === 'failed') return 'Copy failed';

  return (
    <span className="grid text-start *:col-start-1 *:row-start-1">
      <span className={cn(state === 'copied' && 'invisible')}>{idle}</span>
      <span className={cn(state === 'idle' && 'invisible')}>Copied</span>
    </span>
  );
}

const CopyIcon = ({ state }: { state: CopyState }) =>
  state === 'copied' ? (
    <Check aria-hidden="true" className="size-3.5" />
  ) : (
    <Copy aria-hidden="true" className="size-3.5" />
  );

export function CliBar({
  className,
  config,
}: {
  className?: string;
  config: PlateCreateConfig;
}) {
  const editor =
    PLATE_CREATE_EDITORS.find((item) => item.name === config.editor) ??
    PLATE_CREATE_EDITORS[0];
  const preset = getPlateCreatePreset(config);
  const command = getPlateCreateCommand(config);

  return (
    <div
      className={cn('flex min-w-0 items-center gap-2 px-2', className)}
      data-slot="cli-bar"
    >
      <span className="flex shrink-0 items-center gap-1.5 ps-1">
        <span className="text-sm font-medium">{editor.shortTitle}</span>
        <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]/none text-muted-foreground ring-1 ring-border">
          {preset}
        </span>
      </span>
      <code
        className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
        title={command}
      >
        {command}
      </code>
      <CopyButton
        aria-label="Copy command"
        className={cn(
          buttonVariants({ size: 'sm', variant: 'ghost' }),
          'h-7 shrink-0 gap-1.5 px-2 text-xs data-[state=failed]:text-destructive pointer-coarse:min-h-11 pointer-coarse:px-3',
          focusRing
        )}
        text={command}
      >
        {(state) => (
          <span className="grid place-items-center *:col-start-1 *:row-start-1">
            <span
              className={cn(
                'inline-flex items-center gap-1.5',
                state !== 'idle' && 'invisible'
              )}
            >
              <Copy aria-hidden="true" className="size-3.5" />
              Copy
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1.5',
                state !== 'copied' && 'invisible'
              )}
            >
              <Check aria-hidden="true" className="size-3.5" />
              Copied
            </span>
            {state === 'failed' && (
              <span className="inline-flex items-center gap-1.5">
                <Copy aria-hidden="true" className="size-3.5" />
                Copy failed
              </span>
            )}
          </span>
        )}
      </CopyButton>
    </div>
  );
}

const chip = (active: boolean) =>
  cn(
    'inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs transition-colors pointer-coarse:min-h-11 pointer-coarse:px-3.5 pointer-coarse:text-sm',
    focusRing,
    active
      ? 'bg-secondary font-medium text-foreground shadow-2xs ring-1 ring-foreground/25'
      : 'bg-transparent text-muted-foreground ring-1 ring-border hover:bg-muted/60 hover:text-foreground'
  );

const segment = (active: boolean) =>
  cn(
    'h-6 cursor-pointer rounded-md border border-transparent px-2 text-xs transition-colors pointer-coarse:min-h-11 pointer-coarse:px-3',
    focusRing,
    active
      ? 'bg-background font-medium text-foreground shadow-sm dark:border-input dark:bg-input/30'
      : 'text-muted-foreground hover:text-foreground'
  );

function ChipGroup({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  const labelId = React.useId();

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="text-xs font-medium text-muted-foreground" id={labelId}>
        {label}
      </div>
      <div
        aria-labelledby={labelId}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
        role="group"
      >
        {children}
      </div>
    </div>
  );
}

function Segmented<T extends string>({
  items,
  label,
  mono,
  onChange,
  value,
}: {
  items: ReadonlyArray<{ label: string; value: T }>;
  label: string;
  mono?: boolean;
  onChange: (value: T) => void;
  value: T;
}) {
  return (
    <div
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5"
      role="group"
    >
      {items.map((item) => (
        <button
          key={item.value}
          aria-pressed={value === item.value}
          className={cn(segment(value === item.value), mono && 'font-mono')}
          onClick={() => onChange(item.value)}
          type="button"
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function ToggleRow({
  checked,
  label,
  onCheckedChange,
}: {
  checked: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = React.useId();

  return (
    <div className="flex items-center gap-2.5 pointer-coarse:min-h-11">
      <Switch checked={checked} id={id} onCheckedChange={onCheckedChange} />
      <label className="cursor-pointer text-sm" htmlFor={id}>
        {label}
      </label>
    </div>
  );
}

function splitCommandUnits(
  command: string
): Array<{ id: string; text: string }> {
  const tokens = command.split(' ');
  const units: Array<{ id: string; text: string }> = [];
  const seen = new Map<string, number>();

  const pushUnit = (text: string) => {
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    units.push({ id: `${text}#${count}`, text });
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const next = tokens[i + 1];

    if (token.startsWith('--') && next && !next.startsWith('-')) {
      pushUnit(`${token} ${next}`);
      i += 1;
    } else {
      pushUnit(token);
    }
  }

  return units;
}

function CodeBlock({ prompt, text }: { prompt?: boolean; text: string }) {
  if (prompt) {
    return (
      <pre
        className="max-h-56 min-w-0 overflow-y-auto rounded-lg border bg-muted/50 px-3 py-2.5 font-mono text-xs/relaxed [overflow-wrap:anywhere] whitespace-pre-wrap"
        data-slot="get-code-output"
      >
        <code>{text}</code>
      </pre>
    );
  }

  const units = splitCommandUnits(text);

  return (
    <pre
      className="min-w-0 overflow-x-auto rounded-lg border bg-muted/50 px-3 py-2.5 font-mono text-xs/relaxed whitespace-normal select-all"
      data-slot="get-code-output"
    >
      <code>
        {units.map((unit, index) => (
          <React.Fragment key={unit.id}>
            {index > 0 ? ' ' : null}
            <span className="inline-block whitespace-nowrap">{unit.text}</span>
          </React.Fragment>
        ))}
      </code>
    </pre>
  );
}

function CopyCta({ label, text }: { label: string; text: string }) {
  return (
    <CopyButton
      className={cn(
        buttonVariants({ variant: 'default' }),
        'h-10 w-full data-[state=failed]:bg-destructive'
      )}
      text={text}
    >
      {(state) => (
        <>
          <CopyIcon state={state} />
          <CopyLabel idle={label} state={state} />
        </>
      )}
    </CopyButton>
  );
}

type OutputMode = 'command' | 'prompt';

const OUTPUT_MODES = [
  { label: 'Command', value: 'command' },
  { label: 'Prompt', value: 'prompt' },
] as const;

const PACKAGE_MANAGER_ITEMS = PLATE_CREATE_PACKAGE_MANAGERS.map((pm) => ({
  label: pm,
  value: pm,
}));

function OutputControls({
  addonKits,
  output,
  packageManager,
  setAddonKits,
  setOutput,
  setPackageManager,
}: {
  addonKits: readonly PlateCreateAddonKit[];
  output: OutputMode;
  packageManager: PlateCreatePackageManager;
  setAddonKits: (kits: PlateCreateAddonKit[]) => void;
  setOutput: (output: OutputMode) => void;
  setPackageManager: (pm: PlateCreatePackageManager) => void;
}) {
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Segmented
          items={OUTPUT_MODES}
          label="Output"
          onChange={setOutput}
          value={output}
        />
        <Segmented
          items={PACKAGE_MANAGER_ITEMS}
          label="Package manager"
          mono
          onChange={setPackageManager}
          value={packageManager}
        />
      </div>
      {output === 'prompt' && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <ChipGroup label="Add-on Kits">
            {PLATE_CREATE_ADDON_KITS.map((kit) => {
              const active = addonKits.includes(kit.name);

              return (
                <button
                  key={kit.name}
                  aria-pressed={active}
                  className={cn(chip(active), 'rounded-full')}
                  onClick={() =>
                    setAddonKits(
                      active
                        ? addonKits.filter((name) => name !== kit.name)
                        : [...addonKits, kit.name]
                    )
                  }
                  type="button"
                >
                  {active && <Check aria-hidden="true" className="size-3" />}
                  {kit.label}
                </button>
              );
            })}
          </ChipGroup>
          <p className="text-xs text-muted-foreground">
            Prompt-only: coding agent installs @plate/* kits and wires them via
            skills/plate.
          </p>
        </div>
      )}
    </>
  );
}

function EditorChips({
  config,
  onPick,
}: {
  config: PlateCreateConfig;
  onPick: (patch: Partial<PlateCreateConfig>) => void;
}) {
  return (
    <ChipGroup label="Editor">
      {PLATE_CREATE_EDITORS.map((item) => (
        <button
          key={item.name}
          aria-pressed={config.editor === item.name}
          className={chip(config.editor === item.name)}
          onClick={() => onPick({ editor: item.name })}
          title={item.description}
          type="button"
        >
          {item.shortTitle}
        </button>
      ))}
    </ChipGroup>
  );
}

type GetCodeTab = 'add' | 'create' | 'theme';

const TAB_DESCRIPTIONS: Record<GetCodeTab, string> = {
  add: 'Add this editor to an app that already has shadcn set up.',
  create: 'Create a new project with this editor, preset, and framework.',
  theme: 'Paste these tokens into your global CSS.',
};

export function GetCodeDialog({
  config,
  onOpenChange,
  onPick,
  open,
  theme,
}: {
  config: PlateCreateConfig;
  onOpenChange: (open: boolean) => void;
  onPick: (patch: Partial<PlateCreateConfig>) => void;
  open: boolean;
  theme: PlateCreateTheme;
}) {
  const [tab, setTab] = React.useState<GetCodeTab>('create');
  const [output, setOutput] = React.useState<OutputMode>('command');
  const [packageManager, setPackageManager] =
    React.useState<PlateCreatePackageManager>('npm');
  const [template, setTemplate] = React.useState<PlateCreateTemplate>('next');
  const [applyTheme, setApplyTheme] = React.useState(false);
  const [addonKits, setAddonKits] = React.useState<PlateCreateAddonKit[]>([]);
  const restoreFocus = useRestoreFocus();
  const preset = getPlateCreatePreset(config);
  const createTemplate = template === 'next' ? undefined : template;
  const createText =
    output === 'command'
      ? getPlateCreateCommand(config, {
          packageManager,
          template: createTemplate,
        })
      : getPlateCreatePrompt(config, {
          addonKits,
          mode: 'create',
          packageManager,
          template: createTemplate,
        });
  const addText =
    output === 'command'
      ? getPlateAddCommand(config, { applyTheme, packageManager })
      : getPlateCreatePrompt(config, {
          addonKits,
          applyTheme,
          mode: 'add',
          packageManager,
        });
  const css = React.useMemo(() => formatPlateCreateThemeCss(theme), [theme]);
  const copyLabelText =
    tab === 'theme'
      ? 'Copy CSS'
      : output === 'command'
        ? 'Copy Command'
        : 'Copy Prompt';
  const copyText =
    tab === 'create' ? createText : tab === 'add' ? addText : css;
  const outputControls = (
    <OutputControls
      addonKits={addonKits}
      output={output}
      packageManager={packageManager}
      setAddonKits={setAddonKits}
      setOutput={setOutput}
      setPackageManager={setPackageManager}
    />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex min-w-0 flex-col gap-0 overflow-hidden p-0 max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-0 max-sm:max-h-[88dvh] max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-t-2xl max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0 sm:top-[10dvh] sm:max-h-[calc(90dvh-1rem)] sm:max-w-2xl sm:translate-y-0"
        {...restoreFocus}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4 sm:p-6 sm:pb-4">
          <DialogHeader className="text-left">
            <DialogTitle>Get Code</DialogTitle>
            <DialogDescription>{TAB_DESCRIPTIONS[tab]}</DialogDescription>
          </DialogHeader>
          <Tabs
            className="min-w-0 gap-4"
            onValueChange={(value) => setTab(value as GetCodeTab)}
            value={tab}
          >
            <TabsList className="w-full pointer-coarse:h-12">
              <TabsTrigger value="create">New Project</TabsTrigger>
              <TabsTrigger value="add">Existing App</TabsTrigger>
              <TabsTrigger value="theme">Theme</TabsTrigger>
            </TabsList>
            <TabsContent className="flex min-w-0 flex-col gap-4" value="create">
              <EditorChips config={config} onPick={onPick} />
              <ChipGroup label="Framework">
                {PLATE_CREATE_TEMPLATES.map((item) => (
                  <button
                    key={item.value}
                    aria-pressed={template === item.value}
                    className={chip(template === item.value)}
                    onClick={() => setTemplate(item.value)}
                    type="button"
                  >
                    {item.label}
                  </button>
                ))}
              </ChipGroup>
              <ToggleRow
                checked={config.rtl}
                label="Enable RTL support"
                onCheckedChange={(rtl) => onPick({ rtl })}
              />
              {outputControls}
              <CodeBlock prompt={output === 'prompt'} text={createText} />
              <p className="min-w-0 truncate text-xs text-muted-foreground">
                {baseLabel(config.base)} · {toLabel(config.style)} ·{' '}
                <span className="font-mono text-foreground">{preset}</span>
              </p>
            </TabsContent>
            <TabsContent className="flex min-w-0 flex-col gap-4" value="add">
              <EditorChips config={config} onPick={onPick} />
              <p className="text-xs text-muted-foreground">
                Uses your project&apos;s components.json base, style &amp;
                icons.
              </p>
              <ToggleRow
                checked={applyTheme}
                label="Also apply preset theme"
                onCheckedChange={setApplyTheme}
              />
              {outputControls}
              <CodeBlock prompt={output === 'prompt'} text={addText} />
              {applyTheme && (
                <p className="min-w-0 truncate text-xs text-muted-foreground">
                  Theme preset{' '}
                  <span className="font-mono text-foreground">{preset}</span>
                </p>
              )}
            </TabsContent>
            <TabsContent className="flex min-w-0 flex-col gap-4" value="theme">
              <pre
                className="max-h-72 min-w-0 overflow-auto rounded-lg border bg-muted/50 px-3 py-2.5 font-mono text-xs/relaxed"
                data-slot="get-code-output"
              >
                <code>{css}</code>
              </pre>
            </TabsContent>
          </Tabs>
        </div>
        <div className="shrink-0 bg-background px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] max-sm:border-t sm:px-6 sm:pt-0 sm:pb-6">
          <CopyCta label={copyLabelText} text={copyText} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
