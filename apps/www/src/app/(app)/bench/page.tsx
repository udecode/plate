import { PeerWins } from '@/components/bench/benchmarks';
import { Charts } from '@/components/bench/charts';
import { AllResults } from '@/components/bench/matrix';
import { Overview } from '@/components/bench/overview';
import { ReportPage, reportMetadata } from '@/components/bench/report';
import { getBenchmark } from '@/lib/bench/loader';
import {
  benchTakeaway,
  provenanceStamp,
  TIME_ANCHOR,
} from '@/lib/bench/results';

const title = 'Editor benchmarks';
const description =
  'Compare paint time and memory use across rich-text editors, plus Plate bundle sizes.';

export const metadata = reportMetadata('bench', title, description);

export default function BenchPage() {
  const report = getBenchmark();
  const { downloads, provenance, suites, surfaces } = report;
  const data = { suites, surfaces, versions: provenance.versions };
  const stamp = provenanceStamp(report).text;
  const takeaway = benchTakeaway(report);
  return (
    <ReportPage
      section="bench"
      title={title}
      description={takeaway}
      note={TIME_ANCHOR}
    >
      <Overview downloads={downloads} suites={suites} surfaces={surfaces} />
      <Charts {...data} stamp={stamp} />
      <AllResults {...data} />
      <PeerWins />
    </ReportPage>
  );
}
