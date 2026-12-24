'use client';
import { cn } from 'cn';
import { SlidersHorizontalIcon } from 'lucide-react';
import {
  type ComponentProps,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import {
  chunkSizeOptions,
  type MarkdownStreamPlayer,
  previewOptions,
  speedOptions,
  splitChunksByLinebreak,
} from './values/markdown-streaming-value';

/** Source and token panes that share the streaming demo's workspace. */
export function StreamInspector({ player }: { player: MarkdownStreamPlayer }) {
  const { chunks, navigate, position, status } = player;
  const active = status === 'streaming' || status === 'paused';
  const [tab, setTab] = useState('source');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const tokensRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const container = tokensRef.current;

    if (tab !== 'tokens' || !container) return;
    if (position <= 0) {
      container.scrollTop = 0;
      return;
    }

    const activeToken = container.querySelector<HTMLElement>(
      '[data-token-active]'
    );

    if (!activeToken) return;

    const containerRect = container.getBoundingClientRect();
    const tokenRect = activeToken.getBoundingClientRect();
    const top = tokenRect.top - containerRect.top + container.scrollTop;
    const bottom = top + tokenRect.height;

    if (bottom > container.scrollTop + container.clientHeight - 12) {
      container.scrollTop = bottom - container.clientHeight + 16;
    } else if (top < container.scrollTop + 8) {
      container.scrollTop = Math.max(0, top - 12);
    }
  }, [position, tab]);

  return (
    <Tabs
      className="min-h-0 min-w-0 gap-0 border-t bg-muted/20 @2xl:border-s @2xl:border-t-0"
      value={tab}
      onValueChange={setTab}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <TabsList className="group-data-[orientation=horizontal]/tabs:h-8">
          <TabsTrigger value="source">Source</TabsTrigger>
          <TabsTrigger value="tokens">Token stream</TabsTrigger>
        </TabsList>
        <span className="ms-auto min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          <span className="sr-only">Chunks </span>
          {position}/{chunks.length}
        </span>
        <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
          <PopoverTrigger asChild>
            <Button
              aria-label="Stream settings"
              className="text-muted-foreground"
              size="icon-sm"
              variant="ghost"
            >
              <SlidersHorizontalIcon />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="flex w-80 flex-col gap-3">
            <Setting
              label="Preview"
              options={previewOptions}
              value={player.preview}
              onChange={player.selectPreview}
            />
            <Setting
              label="Speed"
              options={speedOptions}
              value={player.delay}
              onChange={player.selectDelay}
            />
            <Setting
              label="Chunk size"
              options={chunkSizeOptions}
              value={player.chunkSize}
              onChange={player.selectChunkSize}
            />
            <div className="flex items-center justify-end gap-1 border-t pt-2">
              <Button
                aria-label="Stop streaming"
                className="text-muted-foreground"
                disabled={!active}
                size="sm"
                variant="ghost"
                onClick={() => {
                  player.stop();
                  setSettingsOpen(false);
                }}
              >
                Stop
              </Button>
              <Button
                className="text-muted-foreground"
                size="sm"
                variant="ghost"
                onClick={() => {
                  player.reset();
                  setSettingsOpen(false);
                }}
              >
                Reset stream
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <TabsContent className="min-h-0" value="source">
        <textarea
          aria-label="Markdown source"
          className="block size-full resize-none p-3 font-mono text-base leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:text-xs"
          spellCheck={false}
          value={player.source}
          onChange={(e) => player.editSource(e.target.value)}
        />
      </TabsContent>
      <TabsContent
        ref={tokensRef}
        className="min-h-0 overflow-y-auto p-3 font-mono text-sm sm:text-xs"
        value="tokens"
      >
        <div aria-label="Tokens">
          {splitChunksByLinebreak(chunks).map((row) => (
            <div className="flex flex-wrap gap-1 py-0.5" key={row[0].index}>
              {row.map((chunk) => (
                <button
                  className={cn(
                    'rounded-md border border-transparent bg-muted px-1.5 py-0.5 text-muted-foreground transition-colors hover:border-border hover:text-foreground',
                    chunk.index < position &&
                      'border-primary/30 bg-primary/15 text-primary',
                    chunk.index === position - 1 &&
                      'border-primary/60 bg-primary/20 font-medium text-foreground'
                  )}
                  data-token-active={
                    chunk.index === position - 1 ? '' : undefined
                  }
                  key={chunk.index}
                  type="button"
                  onClick={() => navigate(chunk.index + 1)}
                >
                  {chunk.text.replaceAll('\n', '⤶').replaceAll(' ', '␣')}
                </button>
              ))}
            </div>
          ))}
        </div>
      </TabsContent>
    </Tabs>
  );
}

function Setting({
  label,
  ...props
}: { label: string } & ComponentProps<typeof OptionSelect>) {
  const id = useId();

  return (
    <div className="flex items-center justify-between gap-3">
      <Label
        className="shrink-0 whitespace-nowrap text-muted-foreground"
        htmlFor={id}
      >
        {label}
      </Label>
      <OptionSelect className="w-44" id={id} {...props} />
    </div>
  );
}

/** A small Select over `[value, label]` pairs. */
export function OptionSelect({
  onChange,
  options,
  value,
  ...props
}: {
  options: ReadonlyArray<readonly [number | string, string]>;
  value: number | string;
  onChange: (value: string) => void;
} & Omit<ComponentProps<typeof SelectTrigger>, 'onChange' | 'value'>) {
  return (
    <Select value={String(value)} onValueChange={onChange}>
      <SelectTrigger size="sm" {...props}>
        {/* Radix reads the label from mounted items, so server HTML needs it here. */}
        <SelectValue>
          {options.find(([option]) => option === value)?.[1]}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map(([option, text]) => (
          <SelectItem key={option} value={String(option)}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
