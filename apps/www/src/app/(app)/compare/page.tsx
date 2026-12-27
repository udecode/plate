import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';

import { Comparison } from '@/components/bench/comparison';
import { ReportPage, reportMetadata } from '@/components/bench/report';
import { getBenchmark } from '@/lib/bench/loader';

const title = 'Compare rich-text editors';
const description =
  'See how each editor stores content, renders its interface and handles collaboration. Open a comparison for migration notes, plus paired benchmarks where available.';

export const metadata = reportMetadata('compare', title, description);

export default function ComparePage() {
  const { peers } = getBenchmark();
  return (
    <ReportPage
      section="compare"
      title={title}
      heading={
        <>
          Compare <span className="whitespace-nowrap">rich-text</span> editors
        </>
      }
      description={description}
      secondaryAction={<Link href="/bench">View benchmarks</Link>}
    >
      <Comparison peers={peers} />
      <section>
        <h2 className="text-xl font-semibold tracking-tight">
          When to choose another editor
        </h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-pretty text-muted-foreground">
          Plate bundles review tools, offline storage and multi-document search.
          Its rendering engine is younger than ProseMirror or Lexical. Try your
          target keyboards, mobile browsers and clipboard sources before
          switching.
        </p>
        <ul className="mt-4 divide-y overflow-hidden rounded-xl border">
          {peers.map((peer) => (
            <li key={peer.id}>
              <Link
                className="grid gap-1 px-5 py-4 text-sm transition-colors outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:grid-cols-[1fr_1.2fr_1.3fr_1.3fr] md:gap-6"
                href={`/compare/${peer.id}`}
              >
                <span className="font-medium">Plate vs {peer.name}</span>
                <span className="flex items-center justify-between gap-6 text-pretty text-muted-foreground md:col-span-3">
                  {peer.strength}
                  <ArrowRightIcon aria-hidden className="size-4 shrink-0" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </ReportPage>
  );
}
