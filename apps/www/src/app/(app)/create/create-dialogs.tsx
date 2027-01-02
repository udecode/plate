'use client';

import * as React from 'react';
import { isPresetCode } from 'shadcn/preset';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useRestoreFocus } from '@/hooks/use-restore-focus';
import { cn } from '@/lib/utils';

const PRESET_EXAMPLE = 'b2D0wqNxT';

const PRESET_IN_TEXT = /(?:--preset[\s=]+["']?|[?&]preset=)([A-Za-z0-9]+)/i;

function readPresetInput(value: string) {
  const input = value.trim();
  const preset = PRESET_IN_TEXT.exec(input)?.[1] ?? input;

  return isPresetCode(preset) ? preset : null;
}

export function OpenPreset({
  onOpen,
  onOpenChange,
  open,
}: {
  onOpen: (preset: string) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const [input, setInput] = React.useState('');
  const restoreFocus = useRestoreFocus();
  const preset = readPresetInput(input);
  const invalid = input.trim().length > 0 && preset === null;
  const extracted = preset !== null && preset !== input.trim();
  const changeOpen = (next: boolean) => {
    onOpenChange(next);
    if (!next) setInput('');
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent {...restoreFocus}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!preset) return;
            onOpen(preset);
            changeOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>Open Preset</DialogTitle>
            <DialogDescription>
              Paste a preset code, a create command, or a /create link to load a
              saved configuration.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <label className="sr-only" htmlFor="preset-code">
              Preset code
            </label>
            <Input
              aria-describedby={
                invalid || extracted ? 'preset-code-hint' : undefined
              }
              aria-invalid={invalid}
              autoCapitalize="none"
              autoCorrect="off"
              className="h-10 font-mono text-base md:h-8 md:text-sm pointer-coarse:h-10 pointer-coarse:text-base"
              id="preset-code"
              onChange={(event) => setInput(event.target.value)}
              placeholder={PRESET_EXAMPLE}
              spellCheck={false}
              value={input}
            />
            <p
              aria-live="polite"
              className={cn(
                'text-xs',
                invalid || extracted ? 'mt-2' : 'sr-only',
                invalid ? 'text-destructive' : 'text-muted-foreground'
              )}
              id="preset-code-hint"
            >
              {invalid ? (
                'No preset code found. Codes look like b2D0wqNxT.'
              ) : extracted ? (
                <>
                  Found preset{' '}
                  <span className="font-mono text-foreground">{preset}</span>
                </>
              ) : null}
            </p>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={!preset} type="submit">
              Open
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetDialog({
  onOpenChange,
  onReset,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  onReset: () => void;
  open: boolean;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Reset to defaults?</AlertDialogTitle>
          <AlertDialogDescription>
            This will reset all customization options to their default values.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onReset}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
