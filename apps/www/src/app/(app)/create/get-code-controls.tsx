'use client';

import { Check, Copy } from 'lucide-react';
import * as React from 'react';

import { buttonVariants } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  PLATE_CREATE_ADDON_KITS,
  PLATE_CREATE_EDITORS,
  PLATE_CREATE_PACKAGE_MANAGERS,
  type PlateCreateAddonKit,
  type PlateCreateConfig,
  type PlateCreatePackageManager,
} from '@/lib/plate-create';
import { cn } from '@/lib/utils';

import { CopyButton, type CopyState, focusRing } from './cli-bar';

export type OutputMode = 'command' | 'prompt';

const OUTPUT_MODES = [
  { label: 'Command', value: 'command' },
  { label: 'Prompt', value: 'prompt' },
] as const;

const PACKAGE_MANAGER_ITEMS = PLATE_CREATE_PACKAGE_MANAGERS.map((pm) => ({
  label: pm,
  value: pm,
}));

export function Chip({
  active,
  className,
  ...props
}: React.ComponentProps<'button'> & { active: boolean }) {
  return (
    <button
      aria-pressed={active}
      className={cn(
        'inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs transition-colors pointer-coarse:min-h-11 pointer-coarse:px-3.5 pointer-coarse:text-sm',
        focusRing,
        active
          ? 'bg-secondary font-medium text-foreground shadow-2xs ring-1 ring-foreground/45 dark:ring-foreground/40'
          : 'bg-transparent text-muted-foreground ring-1 ring-border hover:bg-muted/60 hover:text-foreground',
        className
      )}
      type="button"
      {...props}
    />
  );
}

export function ChipGroup({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  const labelId = React.useId();

  return (
    <div className="flex min-w-0 flex-col gap-2">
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
      {items.map((item) => {
        const active = value === item.value;

        return (
          <button
            key={item.value}
            aria-pressed={active}
            className={cn(
              'h-6 cursor-pointer rounded-md border border-transparent px-2 text-xs transition-colors pointer-coarse:min-h-11 pointer-coarse:px-2.5',
              focusRing,
              active
                ? 'bg-background font-medium text-foreground shadow-sm dark:border-input dark:bg-input/30'
                : 'text-muted-foreground hover:text-foreground',
              mono && 'font-mono'
            )}
            onClick={() => onChange(item.value)}
            type="button"
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function ToggleRow({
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

export function CodeBlock({
  prompt,
  text,
}: {
  prompt?: boolean;
  text: string;
}) {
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

export function OutputControls({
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
        <div className="flex min-w-0 flex-col gap-2">
          <ChipGroup label="Add-on Kits">
            {PLATE_CREATE_ADDON_KITS.map((kit) => {
              const active = addonKits.includes(kit.name);

              return (
                <Chip
                  key={kit.name}
                  active={active}
                  className="rounded-full"
                  onClick={() =>
                    setAddonKits(
                      active
                        ? addonKits.filter((name) => name !== kit.name)
                        : [...addonKits, kit.name]
                    )
                  }
                >
                  {active && <Check aria-hidden="true" className="size-3" />}
                  {kit.label}
                </Chip>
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

export function EditorChips({
  config,
  onPick,
}: {
  config: PlateCreateConfig;
  onPick: (patch: Partial<PlateCreateConfig>) => void;
}) {
  return (
    <ChipGroup label="Editor">
      {PLATE_CREATE_EDITORS.map((item) => (
        <Chip
          key={item.name}
          active={config.editor === item.name}
          onClick={() => onPick({ editor: item.name })}
          title={item.description}
        >
          {item.shortTitle}
        </Chip>
      ))}
    </ChipGroup>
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

export function CopyCta({ label, text }: { label: string; text: string }) {
  return (
    <CopyButton
      className={cn(
        buttonVariants({ variant: 'default' }),
        'h-10 w-full data-[state=failed]:bg-destructive'
      )}
      text={text}
    >
      {(state) => {
        const Icon = state === 'copied' ? Check : Copy;

        return (
          <>
            <Icon aria-hidden="true" className="size-3.5" />
            <CopyLabel idle={label} state={state} />
          </>
        );
      }}
    </CopyButton>
  );
}
