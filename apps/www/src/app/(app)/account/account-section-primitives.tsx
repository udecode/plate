'use client';

import { CheckIcon, CopyIcon, Trash2Icon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';

export function CopyableEmail({
  className,
  copiedLabel,
  copyLabel,
  email,
  label,
  slot,
}: {
  copiedLabel: string;
  copyLabel: string;
  email: string;
  className?: string;
  label?: string;
  slot?: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground',
        className
      )}
      data-slot={slot}
    >
      {label && <span>{label}</span>}
      <span className="inline-flex items-center gap-1">
        <span className="font-mono select-all">{email}</span>
        <Button
          aria-label={isCopied ? copiedLabel : copyLabel}
          className="extend-touch-target size-6 px-0 text-muted-foreground hover:text-foreground pointer-coarse:after:-inset-2.5"
          onClick={() => copyToClipboard(email)}
          size="xs"
          title={isCopied ? copiedLabel : copyLabel}
          type="button"
          variant="ghost"
        >
          {isCopied ? (
            <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <CopyIcon className="size-3.5" />
          )}
        </Button>
      </span>
    </div>
  );
}

export function AccountSectionHeader({
  action,
  heading,
  lead,
  stackActionOnMobile = false,
}: {
  action?: React.ReactNode;
  heading: string;
  lead: React.ReactNode;
  stackActionOnMobile?: boolean;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5">
      <h2
        className={cn(
          'text-base font-semibold tracking-tight text-balance max-sm:self-center',
          stackActionOnMobile && 'max-sm:col-span-2'
        )}
      >
        {heading}
      </h2>
      {action && (
        <div
          className={cn(
            stackActionOnMobile
              ? 'max-sm:col-span-2 max-sm:row-start-3 max-sm:mt-2.5 sm:col-start-2 sm:row-span-2 sm:row-start-1'
              : 'col-start-2 row-start-1 sm:row-span-2'
          )}
        >
          {action}
        </div>
      )}
      <p className="text-sm text-pretty text-muted-foreground max-sm:col-span-2 max-sm:mt-1 sm:col-start-1">
        {lead}
      </p>
    </div>
  );
}

export function StatusDot({
  active,
  label,
}: {
  active: boolean;
  label: string;
}) {
  return (
    <span
      className={cn(
        'flex items-center gap-2',
        !active && 'text-muted-foreground'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-2 shrink-0 rounded-full',
          active ? 'bg-emerald-500' : 'bg-muted-foreground/40'
        )}
      />
      {label}
    </span>
  );
}

export function InlineRevokeConfirm({
  armed,
  cancelLabel,
  confirmLabel,
  disabled,
  onArm,
  onCancel,
  onConfirm,
  revokeLabel,
}: {
  armed: boolean;
  cancelLabel: string;
  confirmLabel: string;
  disabled: boolean;
  onArm: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  revokeLabel: string;
}) {
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  const revokeRef = React.useRef<HTMLButtonElement>(null);
  const returnFocusRef = React.useRef(false);

  React.useEffect(() => {
    if (armed) {
      cancelRef.current?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      revokeRef.current?.focus();
    }
  }, [armed]);

  const handleCancel = () => {
    returnFocusRef.current = true;
    onCancel();
  };

  return (
    <div
      className={cn(
        'ml-auto flex shrink-0 items-center gap-1 sm:justify-end',
        armed && 'max-sm:order-last max-sm:w-full max-sm:py-1'
      )}
    >
      {armed ? (
        <>
          <Button
            className="grow max-sm:h-11 sm:grow-0 pointer-coarse:h-11"
            disabled={disabled}
            onClick={onConfirm}
            onKeyDown={(event) => {
              if (event.key === 'Escape') handleCancel();
            }}
            size="sm"
            type="button"
            variant="destructive"
          >
            {confirmLabel}
          </Button>
          <Button
            ref={cancelRef}
            className="grow max-sm:h-11 sm:grow-0 pointer-coarse:h-11"
            onClick={handleCancel}
            onKeyDown={(event) => {
              if (event.key === 'Escape') handleCancel();
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {cancelLabel}
          </Button>
        </>
      ) : (
        <Button
          ref={revokeRef}
          className="extend-touch-target text-muted-foreground hover:text-destructive"
          disabled={disabled}
          onClick={onArm}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Trash2Icon />
          {revokeLabel}
        </Button>
      )}
    </div>
  );
}

export function Tile({
  children,
  hint,
  label,
}: {
  children: React.ReactNode;
  label: string;
  hint?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-card px-5 py-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-base font-semibold tabular-nums">{children}</div>
      {hint}
    </div>
  );
}
