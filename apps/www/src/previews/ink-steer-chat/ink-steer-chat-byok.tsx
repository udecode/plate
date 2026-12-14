'use client';

import { cn } from 'cn';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import type { InkSteerByokConfig } from './ink-steer-chat-engine';

export type InkSteerByokState = InkSteerByokConfig &
  Readonly<{ enabled: boolean }>;

export const DEFAULT_BYOK: InkSteerByokState = {
  apiKey: '',
  enabled: false,
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

export const InkSteerByokContext = React.createContext<
  Readonly<{
    byok: InkSteerByokState;
    setByok: React.Dispatch<React.SetStateAction<InkSteerByokState>>;
  }>
>({ byok: DEFAULT_BYOK, setByok: () => {} });

/**
 * Sparkles button and popover for an optional OpenAI-compatible endpoint. Off
 * by default: offline rewrites answer the steer, and a model reply passes the
 * same validator.
 */
export function InkSteerByokPopover() {
  const { byok, setByok } = React.useContext(InkSteerByokContext);
  const id = React.useId();
  const set = (patch: Partial<InkSteerByokState>) =>
    setByok((current) => ({ ...current, ...patch }));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label="Model settings"
          className={cn(
            'relative size-7 rounded-full text-muted-foreground extend-touch-target',
            byok.enabled && 'text-violet-700 dark:text-violet-300'
          )}
          data-slot="ink-steer-byok-trigger"
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <PlateAiIcon className="size-3.5" />
          {byok.enabled && (
            <span className="absolute top-1 right-1 size-1.5 rounded-full bg-violet-500" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-medium">Bring your own model</p>
            <p className="text-xs text-muted-foreground">
              Off: offline rewrites answer your ink. Replies pass the same
              validator either way.
            </p>
          </div>
          <Switch
            aria-label="Use your model"
            checked={byok.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs" htmlFor={`${id}-endpoint`}>
            Endpoint
          </Label>
          <Input
            className="h-8 text-xs"
            id={`${id}-endpoint`}
            value={byok.endpoint}
            onChange={(event) => set({ endpoint: event.target.value })}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-xs" htmlFor={`${id}-model`}>
              Model
            </Label>
            <Input
              className="h-8 text-xs"
              id={`${id}-model`}
              value={byok.model}
              onChange={(event) => set({ model: event.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs" htmlFor={`${id}-key`}>
              API key
            </Label>
            <Input
              autoComplete="off"
              className="h-8 text-xs"
              id={`${id}-key`}
              placeholder="sk-…"
              type="password"
              value={byok.apiKey}
              onChange={(event) => set({ apiKey: event.target.value })}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The key stays in this tab and is sent only to your endpoint.
        </p>
      </PopoverContent>
    </Popover>
  );
}
