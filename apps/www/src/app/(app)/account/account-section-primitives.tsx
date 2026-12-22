'use client';

import { Trash2Icon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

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
        'ml-auto flex shrink-0 items-center gap-1 sm:w-50 sm:justify-end',
        armed && 'max-sm:order-last max-sm:w-full max-sm:py-1'
      )}
    >
      {armed ? (
        <>
          <Button
            className="grow sm:grow-0"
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
            className="grow sm:grow-0"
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
          className="text-muted-foreground hover:text-destructive"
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
