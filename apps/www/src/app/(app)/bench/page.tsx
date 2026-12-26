import Link from 'next/link';

import { PeerWins, Summary } from '@/components/bench/benchmarks';
import { Charts } from '@/components/bench/charts';
import { AllResults } from '@/components/bench/matrix';
import { ReportPage, reportMetadata } from '@/components/bench/report';
import { getBenchmark } from '@/lib/bench/loader';

const title = 'Editor benchmarks';
const description =
  'Compare latency and memory use when opening, typing and editing tables.';

export const metadata = reportMetadata('bench', title, description);

export default function BenchPage() {
  const { suites, surfaces, provenance } = getBenchmark();
  const data = { suites, surfaces, versions: provenance.versions };
  return (
    <ReportPage
      section="bench"
      title={title}
      description={description}
      secondaryAction={<Link href="/compare">Compare editors</Link>}
    >
      <Summary />
      <Charts {...data} />
      <AllResults {...data} />
      <PeerWins />
    </ReportPage>
  );
}
