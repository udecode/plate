export type BlockPreviewHeightTier = 'compact' | 'default' | 'tall';

export const BLOCK_FRAME_HEIGHT_PX: Readonly<
  Record<BlockPreviewHeightTier, Readonly<{ desktop: number; mobile: number }>>
> = {
  compact: { desktop: 560, mobile: 460 },
  default: { desktop: 760, mobile: 560 },
  tall: { desktop: 880, mobile: 700 },
};

export const BLOCK_FRAME_HEIGHT_CLASSES: Readonly<
  Record<BlockPreviewHeightTier, string>
> = {
  compact: 'h-[460px] md:h-[560px]',
  default: 'h-[560px] md:h-[760px]',
  tall: 'h-[700px] md:h-[880px]',
};

export const COMPACT_IFRAME_HEIGHT_MAX_PX = 580;
export const TALL_IFRAME_HEIGHT_MIN_PX = 800;

export function tierForIframeHeight(
  iframeHeight?: number
): BlockPreviewHeightTier {
  if (typeof iframeHeight !== 'number' || !Number.isFinite(iframeHeight)) {
    return 'default';
  }
  if (iframeHeight <= COMPACT_IFRAME_HEIGHT_MAX_PX) return 'compact';
  if (iframeHeight >= TALL_IFRAME_HEIGHT_MIN_PX) return 'tall';

  return 'default';
}

export function resolveBlockPreviewHeightTier(
  previewHeight?: BlockPreviewHeightTier,
  iframeHeight?: number
): BlockPreviewHeightTier {
  return previewHeight ?? tierForIframeHeight(iframeHeight);
}
