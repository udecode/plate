'use client';

export default function SpaceIframeDemo() {
  return (
    <iframe
      className="h-[800px] w-full rounded-lg border"
      referrerPolicy="strict-origin-when-cross-origin"
      // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] The fixed cross-origin app needs scripts and its own origin for storage; the remaining sandbox capabilities stay explicit.
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
      title="Plate Space"
      src="https://space.platejs.org/templates/product-spec?embed=1"
    />
  );
}
