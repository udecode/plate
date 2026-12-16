import {
  BlockPreviewPage,
  generateBlockPreviewMetadata,
  generateBlockPreviewStaticParams,
} from '@/lib/block-preview-page';

export {
  generateBlockPreviewMetadata as generateMetadata,
  generateBlockPreviewStaticParams as generateStaticParams,
};

export default function StandaloneBlockPreviewPage(props: {
  params: Promise<{ name: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <BlockPreviewPage {...props} showConversionBar />;
}
