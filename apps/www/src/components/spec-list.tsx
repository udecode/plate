import { Check } from 'lucide-react';

import { getSpecEvidenceDomain } from '@/lib/docs-reference';
import { cn } from '@/lib/utils';

export function SpecList({
  className,
  spec,
  title,
}: {
  className?: string;
  spec: string;
  title?: string;
}) {
  const domain = getSpecEvidenceDomain(spec);

  if (!domain || domain.groups.length === 0) return null;

  return (
    <section
      className={cn(
        'my-6 rounded-lg border bg-card/50 p-4 text-card-foreground',
        className
      )}
      data-slot="spec-list"
      data-spec={spec}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <span className="text-sm font-medium">
          {title ?? 'Verified behavior'}
        </span>
        <span className="font-mono text-xs text-muted-foreground">
          {domain.count} tested rule{domain.count === 1 ? '' : 's'}
        </span>
      </div>
      <div className="space-y-4">
        {domain.groups.map((group) => (
          <div key={group.title} className="space-y-1.5">
            {domain.groups.length > 1 && (
              <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {group.title}
              </h4>
            )}
            <ul className="space-y-1.5">
              {group.items.map((item) => (
                <li
                  key={`${group.title}:${item.id}:${item.text}`}
                  className="flex items-start gap-2 text-sm leading-snug"
                >
                  <Check
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                  />
                  <span className="flex-1 text-foreground/90">{item.text}</span>
                  <code className="hidden shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
                    {item.id}
                  </code>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
