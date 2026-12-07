import { cn } from '@/lib/utils';

function getLabelPillTone(label: string) {
  switch (label) {
    case 'Business': {
      return 'border-amber-500/30 bg-amber-500/8 text-amber-800 dark:border-amber-400/25 dark:text-amber-300';
    }
    case 'Pro': {
      return 'border-indigo-500/25 bg-indigo-500/8 text-indigo-700 dark:border-indigo-400/25 dark:text-indigo-300';
    }
    default: {
      return 'border-border bg-muted/60 text-muted-foreground';
    }
  }
}

export function LabelPill({
  className,
  label,
}: {
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-4 shrink-0 items-center rounded-sm border px-1 font-mono text-[10px] leading-none font-medium tracking-tight',
        getLabelPillTone(label),
        className
      )}
      data-slot="label-pill"
    >
      {label}
    </span>
  );
}
