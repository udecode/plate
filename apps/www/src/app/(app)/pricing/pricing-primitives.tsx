import { LabelPill } from '@/components/label-pill';

export const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

export function SectionHeader({
  eyebrow,
  id,
  label,
  subtitle,
  title,
}: {
  eyebrow: string;
  id: string;
  label: 'Business' | 'Pro';
  subtitle: string;
  title: string;
}) {
  return (
    <div className="max-w-3xl">
      <p className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
        <LabelPill label={label} />
        {eyebrow}
      </p>
      <h2
        className="mt-2 text-2xl font-semibold tracking-tight text-balance"
        id={id}
      >
        {title}
      </h2>
      <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
        {subtitle}
      </p>
    </div>
  );
}
