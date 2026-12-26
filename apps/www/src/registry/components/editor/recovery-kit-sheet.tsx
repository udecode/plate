'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  LifeBuoyIcon,
  PrinterIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  encodeQrMatrix,
  normalizeRecoveryPhrase,
  validateRecoveryPhrase,
} from 'platejs/labs/e2ee-vault';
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
import { Input } from '@/components/ui/input';

const QR_MARGIN = 4;

// Prints only the open kit: everything else on the page is hidden on paper.
const PRINT_CSS = `@media print {
  body * { visibility: hidden !important; }
  [data-recovery-kit-print], [data-recovery-kit-print] * { visibility: visible !important; }
  [data-recovery-kit-print] { position: fixed !important; inset: 0 !important; max-width: none !important; transform: none !important; border: 0 !important; box-shadow: none !important; background: #fff !important; color: #000 !important; }
}`;

/** QR code drawn as one SVG path, dark on white in both themes. */
export function QrCode({
  className,
  label,
  value,
}: {
  className?: string;
  label: string;
  value: string;
}) {
  const matrix = encodeQrMatrix(value, 'M');
  const view = matrix.size + QR_MARGIN * 2;
  const path = matrix.modules
    .flatMap((row, r) =>
      row.flatMap((dark, c) =>
        dark ? [`M${c + QR_MARGIN},${r + QR_MARGIN}h1v1h-1z`] : []
      )
    )
    .join('');

  return (
    <svg
      aria-label={label}
      className={className}
      role="img"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${view} ${view}`}
    >
      <rect fill="#ffffff" height={view} width={view} />
      <path d={path} fill="#09090b" />
    </svg>
  );
}

/**
 * Render inside overlay content whose own trigger may be hidden: when the
 * content unmounts, focus moves to `to` if that element is visible.
 */
export function ReturnFocus({
  to,
}: {
  to: React.RefObject<HTMLElement | null>;
}) {
  const mounted = React.useRef(false);

  React.useEffect(() => {
    const target = to.current;

    mounted.current = true;

    return () => {
      mounted.current = false;
      // The overlay restores focus in its own timer after unmount. Strict Mode
      // also runs this cleanup once at mount, when the overlay is still open.
      setTimeout(() => {
        if (!mounted.current && target?.offsetParent) target.focus();
      }, 0);
    };
  }, [to]);

  return null;
}

/**
 * Printable recovery kit for an E2EE room: the 12-word recovery phrase, its
 * QR code, the space ID, the offline restore command, and a check that the
 * owner wrote the words down correctly. Client-only: the phrase never leaves
 * the browser.
 */
export function RecoveryKitSheet({
  archiveName,
  className,
  onOpenChange,
  open,
  phrase,
  returnFocusRef,
  spaceId,
}: {
  archiveName?: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
  phrase: string;
  /** Gets focus on close when the built-in trigger is hidden. */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  spaceId: string;
}) {
  const [draft, setDraft] = React.useState('');
  const [check, setCheck] = React.useState<'match' | 'mismatch' | null>(null);
  const words = phrase.split(' ');
  const file = archiveName ?? `${spaceId}.platevault.enc`;

  const verify = async () => {
    const result = await validateRecoveryPhrase(draft);

    setCheck(
      result.ok &&
        normalizeRecoveryPhrase(result.phrase) ===
          normalizeRecoveryPhrase(phrase)
        ? 'match'
        : 'mismatch'
    );
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogTrigger asChild>
        <Button
          aria-label="Recovery kit"
          className={cn('px-2', className)}
          size="sm"
          variant="ghost"
        >
          <LifeBuoyIcon data-icon="inline-start" />
          <span className="hidden sm:inline">Recovery</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        data-recovery-kit-print=""
        data-slot="recovery-kit-sheet"
      >
        <style>{PRINT_CSS}</style>
        {returnFocusRef && <ReturnFocus to={returnFocusRef} />}
        <DialogHeader>
          <DialogTitle>Recovery kit</DialogTitle>
          <DialogDescription>
            These 12 words open every encrypted archive of this room. Print them
            or write them down, and keep them offline.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 sm:flex-row">
          <ol className="grid flex-1 grid-flow-col grid-cols-2 grid-rows-6 gap-x-4 gap-y-1.5">
            {words.map((word, i) => (
              <li
                className="flex items-baseline gap-2 border-b border-border pb-1"
                data-recovery-kit-word={i + 1}
                key={`${i}-${word}`}
              >
                <span className="w-4 text-right font-mono text-xs text-muted-foreground tabular-nums">
                  {i + 1}
                </span>
                <span className="font-mono text-sm">{word}</span>
              </li>
            ))}
          </ol>
          <QrCode
            className="size-28 shrink-0 self-center rounded-md border border-border"
            label="Recovery phrase QR code"
            value={phrase}
          />
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Space</dt>
          <dd className="font-mono">{spaceId}</dd>
          <dt className="text-muted-foreground">Archive</dt>
          <dd className="font-mono">{file}</dd>
        </dl>

        <div className="grid gap-1 text-xs">
          <p className="text-muted-foreground">
            Restore offline, with no server:
          </p>
          <code className="block overflow-x-auto rounded-md bg-muted px-2 py-1.5 font-mono text-xs whitespace-nowrap">
            npx tsx e2ee-vault-cli.ts decrypt {file} --out ./recovered
            --phrase-file recovery-kit.txt
          </code>
        </div>

        <form
          className="grid gap-2 border-t border-border pt-3 print:hidden"
          onSubmit={(event) => {
            event.preventDefault();
            void verify();
          }}
        >
          <label className="text-xs font-medium" htmlFor="recovery-kit-check">
            Check what you wrote down
          </label>
          <div className="flex gap-2">
            <Input
              autoComplete="off"
              id="recovery-kit-check"
              onChange={(event) => {
                setDraft(event.target.value);
                setCheck(null);
              }}
              placeholder="Type the 12 words"
              spellCheck={false}
              value={draft}
            />
            <Button disabled={!draft.trim()} type="submit" variant="outline">
              Check
            </Button>
          </div>
          {check && (
            <p
              className={cn(
                'inline-flex items-center gap-1 text-xs',
                check === 'match'
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-destructive'
              )}
              data-recovery-kit-verified={check === 'match'}
            >
              {check === 'match' ? (
                <CheckIcon className="size-3" />
              ) : (
                <TriangleAlertIcon className="size-3" />
              )}
              {check === 'match'
                ? 'All 12 words match.'
                : 'These words do not match the kit.'}
            </p>
          )}
          <Button
            className="justify-self-start"
            onClick={() => window.print()}
            size="sm"
            type="button"
            variant="ghost"
          >
            <PrinterIcon data-icon="inline-start" />
            Print kit
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
