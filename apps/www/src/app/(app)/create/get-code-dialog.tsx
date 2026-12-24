'use client';

import * as React from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRestoreFocus } from '@/hooks/use-restore-focus';
import {
  getPlateAddCommand,
  getPlateCreateCommand,
  getPlateCreatePreset,
  getPlateCreatePrompt,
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

import { baseLabel, toLabel } from './create-samples';
import {
  Chip,
  ChipGroup,
  CodeBlock,
  CopyCta,
  EditorChips,
  OutputControls,
  type OutputMode,
  ToggleRow,
} from './get-code-controls';

export { CliBar, CopyButton } from './cli-bar';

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
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4 sm:p-6 sm:pb-5">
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
                  <Chip
                    key={item.value}
                    active={template === item.value}
                    onClick={() => setTemplate(item.value)}
                  >
                    {item.label}
                  </Chip>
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
        <div className="shrink-0 border-t bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
          <CopyCta label={copyLabelText} text={copyText} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
