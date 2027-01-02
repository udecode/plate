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
        <ul className="mt-4 grid gap-px overflow-hidden rounded-xl border bg-border bg-clip-padding md:grid-cols-2">
          {peers.map((peer) => (
            <li key={peer.id} className="bg-background md:last:odd:col-span-2">
              <Link
                className="group block h-full px-5 py-3.5 text-sm transition-colors outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                href={`/compare/${peer.id}`}
              >
                <span className="flex items-center justify-between gap-4 font-medium">
                  {peer.name}
                  <ArrowRightIcon
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                  />
                </span>
                <span className="mt-0.5 block text-pretty text-muted-foreground">
                  {peer.strength}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </ReportPage>
  );
}
