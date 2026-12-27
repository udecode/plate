import { ArrowRightIcon, ArrowUpRightIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Comparison, PeerResults } from '@/components/bench/comparison';
import { ReportPage, reportMetadata } from '@/components/bench/report';
import { getBenchmark } from '@/lib/bench/loader';
import { cn } from '@/lib/utils';

type Props = { params: Promise<{ editor: string }> };

export function generateStaticParams() {
  return getBenchmark().peers.map(({ id }) => ({ editor: id }));
}

async function getPeer({ params }: Props) {
  const { editor } = await params;
  return getBenchmark().peers.find((peer) => peer.id === editor) ?? notFound();
}

export async function generateMetadata(props: Props) {
  const peer = await getPeer(props);
  return reportMetadata(
    'compare',
    `Plate vs ${peer.name}`,
    peer.tradeoff,
    peer.id
  );
}

const MIGRATION_GUIDE_HREF = {
  blocknote: '/docs/migrate/blocknote',
  lexical: '/docs/migrate/lexical',
  prosemirror: '/docs/migrate/prosemirror',
  quill: '/docs/migrate/quill',
  slate: '/docs/migrate/slate',
  tiptap: '/docs/migrate/tiptap',
} as const;

function PeerSwitcher({ current }: { current: string }) {
  return (
    <nav
      aria-labelledby="peer-switcher"
      className="flex flex-wrap items-center gap-2 text-sm"
    >
      <span className="text-muted-foreground max-sm:w-full" id="peer-switcher">
        Plate vs
      </span>
      {getBenchmark().peers.map(({ id, name }) => (
        <Link
          key={id}
          aria-current={id === current ? 'page' : undefined}
          className={cn(
            'extend-touch-target inline-flex items-center rounded-md px-2.5 py-1.5 font-medium transition-colors max-sm:min-h-10',
            id === current
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground hover:bg-surface hover:text-foreground'
          )}
          href={`/compare/${id}`}
        >
          {name}
        </Link>
      ))}
    </nav>
  );
}

export default async function EditorPage(props: Props) {
  const peer = await getPeer(props);
  const migrateHref =
    peer.id in MIGRATION_GUIDE_HREF
      ? MIGRATION_GUIDE_HREF[peer.id as keyof typeof MIGRATION_GUIDE_HREF]
      : '/docs/migrate';
  const hasGuide = peer.id in MIGRATION_GUIDE_HREF;
  return (
    <ReportPage
      backLabel="All comparisons"
      section="compare"
      title={`Plate vs ${peer.name}`}
      description={peer.tradeoff}
      secondaryAction={
        <Link href={migrateHref}>
          {hasGuide ? `Migrate from ${peer.name}` : 'Migration guides'}
        </Link>
      }
    >
      <PeerSwitcher current={peer.id} />
      <Comparison peers={[peer]} />
      <div className="grid gap-7 sm:grid-cols-2 sm:gap-10">
        <section>
          <h2 className="text-xl font-semibold tracking-tight">
            Where {peer.name} fits
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-pretty text-muted-foreground">
            {peer.strength}
          </p>
          <a
            className="extend-touch-target mt-3 inline-flex items-center gap-1 text-sm font-medium underline underline-offset-4"
            href={peer.source}
            rel="noreferrer"
            target="_blank"
          >
            {peer.name} documentation
            <ArrowUpRightIcon
              aria-hidden
              className="size-3.5 text-muted-foreground"
            />
          </a>
        </section>
        <section>
          <h2 className="text-xl font-semibold tracking-tight">
            Migrating to Plate
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-pretty text-muted-foreground">
            {peer.migration}
          </p>
          <Link
            className="extend-touch-target mt-3 inline-flex items-center gap-1 text-sm font-medium underline underline-offset-4"
            href={migrateHref}
          >
            {hasGuide
              ? `${peer.name} migration guide`
              : 'Editor migration guides'}
            <ArrowRightIcon
              aria-hidden
              className="size-3.5 text-muted-foreground"
            />
          </Link>
        </section>
      </div>
      <PeerResults peer={peer} />
    </ReportPage>
  );
}
