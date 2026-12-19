import type { DocumentMigrationTarget } from './document-migrations';
import { getMigrationBinding } from './documentMigrationTarget.internal';
import type { V53ElementOwner } from './v53-manifest.internal';

type V53OwnerWithoutPlugin =
  | 'aiChat'
  | 'codeLine'
  | 'excalidraw'
  | 'tag'
  | 'toggle';

const V53_OWNER_FAMILIES: {
  readonly [TOwner in V53ElementOwner]: TOwner extends V53OwnerWithoutPlugin
    ? null
    : TOwner;
} = {
  aiChat: null,
  audio: 'audio',
  blockquote: 'blockquote',
  callout: 'callout',
  codeBlock: 'codeBlock',
  codeLine: null,
  column: 'column',
  columnGroup: 'columnGroup',
  date: 'date',
  equation: 'equation',
  excalidraw: null,
  file: 'file',
  footnote: 'footnote',
  footnoteDefinition: 'footnoteDefinition',
  heading: 'heading',
  horizontalRule: 'horizontalRule',
  image: 'image',
  inlineEquation: 'inlineEquation',
  link: 'link',
  mediaEmbed: 'mediaEmbed',
  mention: 'mention',
  paragraph: 'paragraph',
  table: 'table',
  tableCell: 'tableCell',
  tableRow: 'tableRow',
  tag: null,
  toc: 'toc',
  toggle: null,
  video: 'video',
};

const MEDIA_OWNERS = [
  'audio',
  'file',
  'image',
  'mediaEmbed',
  'video',
] as const satisfies readonly V53ElementOwner[];

export const resolveV54BuiltIns = (target: DocumentMigrationTarget) => {
  const typeOf = (family: string) =>
    getMigrationBinding(target, family)?.elementType ?? undefined;
  const propertyIdsOf = (family: string) =>
    new Set(getMigrationBinding(target, family)?.propertyIds);
  const elementType = (owner: V53ElementOwner) => {
    const family = V53_OWNER_FAMILIES[owner];

    return family ? typeOf(family) : undefined;
  };
  const elementTypes = (owners: readonly V53ElementOwner[]) =>
    new Set(
      owners
        .map(elementType)
        .filter((type): type is string => type !== undefined)
    );

  return {
    board: {
      arrow: typeOf('boardArrow'),
      board: typeOf('board'),
      frame: typeOf('boardFrame'),
      geo: typeOf('boardGeo'),
      image: typeOf('boardImage'),
      stroke: typeOf('boardStroke'),
      text: typeOf('boardText'),
    },
    declared: {
      indent: propertyIdsOf('indent'),
      lineHeight: propertyIdsOf('lineHeight'),
      list: propertyIdsOf('list'),
      textAlign: propertyIdsOf('textAlign'),
    },
    detailsSummaryType: typeOf('detailsSummary'),
    detailsType: typeOf('details'),
    elementType,
    equationTypes: elementTypes(['equation', 'inlineEquation']),
    mediaTypes: elementTypes(MEDIA_OWNERS),
    scriptKey: getMigrationBinding(target, 'script')?.propertyKey ?? undefined,
  };
};
