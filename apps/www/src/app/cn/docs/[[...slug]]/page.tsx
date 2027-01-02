import type { Metadata } from 'next';

import {
  type DocPageProps,
  generateDocMetadata,
  renderDocPage,
} from '@/app/(app)/docs/[[...slug]]/doc-page';

export function generateStaticParams() {
  return [{ slug: [] }];
}

export function generateMetadata(props: DocPageProps): Promise<Metadata> {
  return generateDocMetadata(props, 'cn');
}

export default async function CNDocPage(props: DocPageProps) {
  return await renderDocPage(props, 'cn');
}
