import { notFound } from 'next/navigation';

import { EXAMPLE_NAMES_AND_PATHS, type ExampleId } from '../example-registry';
import { ExampleClient } from './client';

const exampleLabels = new Map<string, string>(
  EXAMPLE_NAMES_AND_PATHS.map(([name, slug]) => [slug, name])
);

export function generateStaticParams() {
  return EXAMPLE_NAMES_AND_PATHS.map(([, example]) => ({ example }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ example: string }>;
}) {
  const { example } = await params;

  return { title: `${exampleLabels.get(example) ?? example} - Plate Harness` };
}

export default async function ExamplePage({
  params,
}: {
  params: Promise<{ example: string }>;
}) {
  const { example } = await params;

  if (!exampleLabels.has(example)) {
    notFound();
  }

  return <ExampleClient exampleId={example as ExampleId} />;
}
