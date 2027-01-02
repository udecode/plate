import { cn } from '@/lib/utils';

function getLabelPillTone(label: string) {
  switch (label) {
    case 'Business': {
      return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300';
    }
    case 'Pro': {
      return 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950 dark:text-indigo-300';
    }
    default: {
      return 'border-border bg-background text-muted-foreground';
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
