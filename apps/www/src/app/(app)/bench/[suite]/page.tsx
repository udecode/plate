import { notFound } from 'next/navigation';

import { Downloads } from '@/components/bench/benchmarks';
import { Matrix } from '@/components/bench/matrix';
import { ReportPage, reportMetadata } from '@/components/bench/report';
import { getBenchmark } from '@/lib/bench/loader';
import { recordedMetrics } from '@/lib/bench/results';

type Props = { params: Promise<{ suite: string }> };

export function generateStaticParams() {
  return getBenchmark().suites.map(({ id }) => ({ suite: id }));
}

async function getSuite({ params }: Props) {
  const { suite } = await params;
  return getBenchmark().suites.find((row) => row.id === suite) ?? notFound();
}

export async function generateMetadata(props: Props) {
  const suite = await getSuite(props);
  return reportMetadata(
    'bench',
    `${suite.label} benchmarks`,
    suite.description,
    suite.id
  );
}

export default async function SuitePage(props: Props) {
  const suite = await getSuite(props);
  const { surfaces, provenance } = getBenchmark();
  return (
    <ReportPage
      section="bench"
      title={`${suite.label} benchmarks`}
      description={suite.description}
    >
      <Matrix
        suites={[suite]}
        surfaces={surfaces}
        versions={provenance.versions}
      />
      <dl className="grid gap-5 text-sm sm:grid-cols-3">
        {recordedMetrics(suite.lanes).map((metric) => (
          <div key={metric.id}>
            <dt className="font-medium">{metric.label}</dt>
            <dd className="mt-1 text-pretty text-muted-foreground">
              {metric.description}
            </dd>
          </div>
        ))}
      </dl>
      <Downloads suite={suite} />
    </ReportPage>
  );
}
