import type { V53SymbolRenameRule } from './v53-to-v54-ax-w11-renames';

/** Paths that left `platejs/labs` during the v54 beta, and where they are now. */
export const V54_BETA_MODULE_MAP: Readonly<Record<string, string>> = {
  'platejs/labs/board': 'platejs/board',
  'platejs/labs/board/react': 'platejs/board/react',
  'platejs/labs/compiler': '@platejs/cli/compiler',
  'platejs/labs/ink': 'platejs/ink',
  'platejs/labs/ink/react': 'platejs/ink/react',
};

/** What a whole-module use of an old path, such as `export *`, no longer gets. */
export const V54_BETA_EXPORT_NOTES: Readonly<Record<string, string>> = {
  'platejs/labs/board/react':
    'The BoardPicture types are on platejs/board/export now.',
  'platejs/labs/ink':
    'inkPassages is on platejs/ink/ai now, and renderInkDocumentSvg and renderInkPassageSvg are on platejs/ink/export. The stroke text and timeline exports were removed.',
  'platejs/labs/ink/react':
    'inkImages is on platejs/ink/ai now. The stroke text and anchored mark exports were removed.',
};

const onPaths = <T>(
  paths: readonly string[],
  names: readonly string[],
  value: (name: string) => T
): Record<string, T> =>
  Object.fromEntries(
    paths.flatMap((path) =>
      names.map((name) => [`${path}#${name}`, value(name)])
    )
  );

const INK = ['platejs/ink', 'platejs/ink/react'];
const INK_ENTRY = ['platejs/ink'];
const INK_REACT_ENTRY = ['platejs/ink/react'];

const movedTo =
  (targetModule: string, isTypeOnly = false) =>
  (targetName: string): V53SymbolRenameRule => ({
    ...(isTypeOnly && { isTypeOnly }),
    targetModule,
    targetName,
  });

const inkPluginFrom = (path: string): V53SymbolRenameRule => ({
  diagnostic: {
    code: 'v54-ink-plugins',
    hint: 'Add InkAIPlugin from "platejs/ink/ai" when agents use the ink tools, and InkExportPlugin from "platejs/ink/export" when HTML or DOCX exports include ink.',
    kind: 'warning',
    message:
      'InkPlugin no longer brings the agent tools for ink or ink in exports.',
  },
  targetModule: V54_BETA_MODULE_MAP[path],
  targetName: 'InkPlugin',
});

/** Exports of those paths that are on another path now, or have another name. */
export const V54_BETA_SYMBOL_RENAMES: Readonly<
  Record<string, V53SymbolRenameRule>
> = {
  ...onPaths(
    ['platejs/board', 'platejs/board/react'],
    ['BoardExportPlugin'],
    movedTo('platejs/board/export')
  ),
  ...onPaths(
    ['platejs/board', 'platejs/board/react'],
    ['BoardPicture', 'BoardPictureOptions', 'BoardPictureWarning'],
    movedTo('platejs/board/export', true)
  ),
  ...onPaths(
    INK,
    ['InkAIPlugin', 'inkImages', 'inkPassages'],
    movedTo('platejs/ink/ai')
  ),
  ...onPaths(INK, ['InkImagesOptions'], movedTo('platejs/ink/ai', true)),
  ...onPaths(
    INK,
    ['InkExportPlugin', 'renderInkDocumentSvg', 'renderInkPassageSvg'],
    movedTo('platejs/ink/export')
  ),
  'platejs/ink#inkDocumentSvg': movedTo('platejs/ink/export')(
    'renderInkDocumentSvg'
  ),
  'platejs/ink#inkOverlayStaticHtml': movedTo('platejs/ink/export')(
    'overlayInkOnStaticHtml'
  ),
  'platejs/ink#inkRenderPassageSvg': movedTo('platejs/ink/export')(
    'renderInkPassageSvg'
  ),
  'platejs/ink/react#InkPassageImages': movedTo(
    'platejs/ink',
    true
  )('InkPassageSvg'),
  'platejs/labs/ink#InkPlugin': inkPluginFrom('platejs/labs/ink'),
  'platejs/labs/ink/react#InkPlugin': inkPluginFrom('platejs/labs/ink/react'),
};

const removed = (instead: string) => (name: string) =>
  `"${name}" was removed in v54; ${instead}`;

const strokeText = removed(
  'ink no longer plays back the handwriting behind typed text. Use inkReplayMarks from platejs/ink/react to replay marks, or keep your own copy of the playback code.'
);
const timeline = removed(
  'bring your own clock. useTimeline and useTimelineFrame from platejs/react take any object that fits TimelineLike.'
);
const anchoredMark = removed(
  'the code that places ink on words is a copied file now. Run `npx shadcn@latest add @plate/ink-anchored-mark`.'
);

/** Exports of those paths that v54 does not have, and what to do instead. */
export const V54_BETA_REMOVED_EXPORTS: Readonly<Record<string, string>> = {
  ...onPaths(
    INK_ENTRY,
    [
      'InkPlaybackStroke',
      'InkStrokePlaybackPayload',
      'InkStrokeTextBinding',
      'InkStrokeTextBindingInput',
      'InkStrokeTextMode',
      'encodeInkStrokePayload',
      'inkBindStrokeText',
      'inkSetStrokeTextMode',
      'inkStrokeText',
      'inkStrokeTexts',
      'inkUnbindStrokeText',
    ],
    strokeText
  ),
  ...onPaths(
    INK_REACT_ENTRY,
    [
      'InkStrokeBlobStore',
      'InkStrokePlaybackOptions',
      'InkStrokeTextPaintContext',
      'InkStrokeTextPainter',
      'InkStrokeTimeline',
      'InkStrokeTimelineSnapshot',
      'InkStrokeTipAnchor',
      'inkRegisterStrokePayload',
      'inkResolveStrokeTipAnchor',
      'inkSetStrokeBlobStore',
      'inkSetStrokePlaybackTime',
      'inkSetStrokePlaybackTimeline',
      'inkStoreStrokePayload',
    ],
    strokeText
  ),
  ...onPaths(
    INK_ENTRY,
    [
      'BindTimelineRecordTrackOptions',
      'BoundTimelineRecordValue',
      'CreateTimelineOptions',
      'DEFAULT_TIMELINE_FPS',
      'DefineTimelineKeyframeRecordSetOptions',
      'Timeline',
      'TimelineClockDriver',
      'TimelineEasing',
      'TimelineKeyframe',
      'TimelineKeyframeRecordSetHandle',
      'TimelineKeyframeRecordSpec',
      'TimelineReadable',
      'TimelineSnapshot',
      'TimelineStoredEasing',
      'TimelineTrackSpec',
      'assertFiniteNumber',
      'assertNonNegativeFinite',
      'assertPositiveFinite',
      'bindTimelineRecordTrack',
      'createTimeline',
      'defineTimelineKeyframeRecordSet',
      'evaluateEasing',
      'evaluateSortedKeyframes',
      'frameToTimeMs',
      'isValidStoredEasing',
      'normalizeKeyframes',
      'timeMsToFrame',
      'validateEasing',
    ],
    timeline
  ),
  ...onPaths(
    INK_REACT_ENTRY,
    [
      'InkAnchorLayout',
      'InkAnchorMeasureOptions',
      'InkAnchorTarget',
      'InkAnchoredMarkInput',
      'InkAnchoredSample',
      'inkAddAnchoredMark',
      'inkMeasureAnchor',
    ],
    anchoredMark
  ),
  ...onPaths(
    INK_ENTRY,
    ['BaseInkApi', 'BaseInkCommands'],
    removed('import the ink functions that you use from platejs/ink.')
  ),
  ...onPaths(
    INK_ENTRY,
    ['InkCopyPlace', 'inkPlace'],
    removed(
      'inkLiveMarks from platejs/ink gives the marks whose blocks still have the words or media under them.'
    )
  ),
  'platejs/ink#InkElement': removed(
    'use ElementNode from platejs and check that its type is "ink".'
  )('InkElement'),
  'platejs/ink#inkDocumentPassagesExport': removed(
    'use renderInkDocumentPngs or renderInkDocumentSvg from platejs/ink/export.'
  )('inkDocumentPassagesExport'),
  'platejs/ink#inkDuplicateBlocks': removed(
    'use inkDuplicateMarks from platejs/ink to copy marks.'
  )('inkDuplicateBlocks'),
  'platejs/ink/react#InkHoverCard': removed(
    'render your own card from inkMark and inkCopy from platejs/ink.'
  )('InkHoverCard'),
};
