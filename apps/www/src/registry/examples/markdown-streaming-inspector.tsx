'use client';
import { cn } from 'cn';
import {
  ChevronFirstIcon,
  ChevronLastIcon,
  RotateCcwIcon,
  SquareIcon,
} from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  chunkSizeOptions,
  type MarkdownStreamPlayer,
  previewOptions,
  speedOptions,
  splitChunksByLinebreak,
} from '@/registry/examples/values/markdown-streaming-value';

/** Developer controls for the streaming demo: pacing, chunking and tokens. */
export function StreamInspector({ player }: { player: MarkdownStreamPlayer }) {
  const { chunks, navigate, position, status } = player;
  const active = status === 'streaming' || status === 'paused';

  return (
    <div className="flex flex-col gap-3 border-t bg-muted/20 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Choice
          label="Preview"
          options={previewOptions}
          value={player.preview}
          onChange={player.selectPreview}
        />
        <Choice
          label="Chunk delay"
          options={speedOptions}
          value={player.delay}
          onChange={player.selectDelay}
        />
        <Choice
          label="Chunk size"
          options={chunkSizeOptions}
          value={player.chunkSize}
          onChange={player.selectChunkSize}
        />
        <div className="flex items-center gap-1">
          <IconButton
            aria-label="Previous chunk"
            onClick={() => navigate(position - 1)}
          >
            <ChevronFirstIcon />
          </IconButton>
          <IconButton
            aria-label="Stop streaming"
            disabled={!active}
            onClick={player.stop}
          >
            <SquareIcon />
          </IconButton>
          <IconButton
            aria-label="Next chunk"
            onClick={() => navigate(position + 1)}
          >
            <ChevronLastIcon />
          </IconButton>
          <IconButton aria-label="Reset streaming" onClick={player.reset}>
            <RotateCcwIcon />
          </IconButton>
        </div>
        <span className="ms-auto text-xs text-muted-foreground tabular-nums">
          Chunks ({position}/{chunks.length})
        </span>
      </div>

      <Tabs defaultValue="source">
        <TabsList>
          <TabsTrigger value="source">Source</TabsTrigger>
          <TabsTrigger value="tokens">Token stream</TabsTrigger>
        </TabsList>
        <TabsContent className="mt-1" value="source">
          <textarea
            aria-label="Markdown source"
            className="h-60 w-full resize-y rounded-lg border bg-background p-3 font-mono text-xs leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            spellCheck={false}
            value={player.source}
            onChange={(e) => player.editSource(e.target.value)}
          />
        </TabsContent>
        <TabsContent className="mt-1" value="tokens">
          <div
            aria-label="Tokens"
            className="h-60 overflow-y-auto rounded-lg border bg-background p-2 font-mono text-xs"
          >
            {splitChunksByLinebreak(chunks).map((row) => (
              <div className="flex flex-wrap gap-1 py-0.5" key={row[0].index}>
                {row.map((chunk) => (
                  <button
                    className={cn(
                      'rounded-md border border-transparent bg-muted px-1.5 py-0.5 text-muted-foreground transition-colors hover:border-border hover:text-foreground',
                      chunk.index < position &&
                        'border-primary/30 bg-primary/15 text-primary'
                    )}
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
    </div>
  );
}

function Choice({
  label,
  onChange,
  options,
  ...props
}: {
  label: string;
  options: ReadonlyArray<readonly [number | string, string]>;
  onChange: (value: string) => void;
} & Omit<ComponentProps<typeof NativeSelect>, 'onChange'>) {
  return (
    <NativeSelect
      aria-label={label}
      size="sm"
      onChange={(e) => onChange(e.target.value)}
      {...props}
    >
      {options.map(([value, text]) => (
        <NativeSelectOption key={value} value={value}>
          {text}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

function IconButton(props: ComponentProps<typeof Button>) {
  return <Button size="icon-sm" variant="outline" {...props} />;
}
