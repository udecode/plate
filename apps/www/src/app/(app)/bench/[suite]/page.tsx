import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Downloads } from '@/components/bench/benchmarks';
import { Matrix } from '@/components/bench/matrix';
import { ReportPage, reportMetadata } from '@/components/bench/report';
import { getBenchmark } from '@/lib/bench/loader';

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
      backLabel="All benchmarks"
      currentSuiteId={suite.id}
      section="bench"
      title={`${suite.label} benchmarks`}
      description={suite.description}
      secondaryAction={<Link href="/pricing">Pricing</Link>}
    >
      <Matrix
        suites={[suite]}
        surfaces={surfaces}
        versions={provenance.versions}
      />
      <Downloads suite={suite} />
    </ReportPage>
  );
}
