import type { Metadata } from 'next';

import {
  type DocPageProps,
  generateDocMetadata,
  generateDocStaticParams,
  renderDocPage,
} from '@/app/(app)/docs/[[...slug]]/doc-page';

export function generateStaticParams() {
  return generateDocStaticParams('en');
}

export function generateMetadata(props: DocPageProps): Promise<Metadata> {
  return generateDocMetadata(props, 'en');
}

export default async function DocPage(props: DocPageProps) {
  return await renderDocPage(props, 'en');
}
