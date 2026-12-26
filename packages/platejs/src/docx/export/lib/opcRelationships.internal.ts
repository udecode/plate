import type { DocxDiagnostic } from '../../internal/types';
import {
  RELATIONSHIPS_NAMESPACE,
  XMLNS_NAMESPACE,
  xmlAppendChild,
  xmlAttr,
  xmlCreateElement,
  xmlElements,
  xmlGetAttribute,
  xmlSetAttribute,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';

export const PACKAGE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/package/2006/relationships';
export const HYPERLINK_RELATIONSHIP = `${RELATIONSHIPS_NAMESPACE}/hyperlink`;
export const CUSTOM_PROPERTIES_RELATIONSHIP = `${RELATIONSHIPS_NAMESPACE}/custom-properties`;

export const relTypeLocal = (type: string): string => {
  const slash = type.lastIndexOf('/');

  return slash !== -1
    ? type.slice(slash + 1).toLowerCase()
    : type.toLowerCase();
};

export const activePart = (part: string): boolean =>
  /(?:^|\/)(?:_xmlsignatures|activex|controls|embeddings)(?:\/|$)/i.test(
    part
  ) || /(?:vbaproject|oleobject|macros?)(?:\.|\/|$)/i.test(part);

export const activeClaim = (value: string): boolean =>
  /(?:digital-signature|vbaproject|macroenabled|activex|oleobject|\/control(?:s|\/|$))/i.test(
    value
  );

type OmissionReason = Extract<
  DocxDiagnostic,
  { code: 'source-part-omitted' }
>['reason'];

const omissionDiagnostic = (
  part: string,
  reason: OmissionReason
): DocxDiagnostic => ({
  code: 'source-part-omitted',
  message: `Source part ${part} was omitted because ${
    {
      'active-content': 'it contains or reaches active content',
      conflict: 'the generated package owns the same part',
      'external-relationship': 'it reaches an external relationship',
      invalidated: 'export regenerated the document without it',
      'multiple-sections':
        'header and footer ownership is ambiguous across multiple sections',
      unreachable: 'it is not reachable from a preserved relationship',
    }[reason]
  }.`,
  part,
  reason,
  severity: 'warning',
});

export const sourceUnavailableOverlayDiagnostic = (): DocxDiagnostic => ({
  code: 'source-unavailable',
  message:
    'The retained DOCX source could not be safely overlaid; the document was generated from editor content.',
  reason: 'invalid',
  severity: 'warning',
});

export const createOmissionDiagnoser = (): Readonly<{
  diagnose: (part: string, reason: OmissionReason) => void;
  diagnostics: DocxDiagnostic[];
}> => {
  const diagnostics: DocxDiagnostic[] = [];
  const diagnosed = new Set<string>();

  return {
    diagnose: (part, reason) => {
      const key = `${reason}:${part}`;

      if (diagnosed.has(key)) return;
      diagnosed.add(key);
      diagnostics.push(omissionDiagnostic(part, reason));
    },
    diagnostics,
  };
};

export const collectUsedRelationshipIds = (
  document: XmlDocument
): Set<string> =>
  new Set(
    xmlElements(document)
      .filter((element) => element.local === 'Relationship')
      .map((element) => xmlGetAttribute(element, 'Id'))
      .filter((id): id is string => Boolean(id))
  );

export const nextRelationshipId = (
  usedIds: Set<string>,
  prefix = 'rIdSource'
): string => {
  let index = 1;

  while (usedIds.has(`${prefix}${index}`)) index += 1;
  const id = `${prefix}${index}`;

  usedIds.add(id);

  return id;
};

export const nextDocumentRelationshipId = (
  document: XmlDocument,
  prefix = 'rIdSource'
): string => nextRelationshipId(collectUsedRelationshipIds(document), prefix);

export const relativeTargetFrom = (
  fromPart: string,
  targetPart: string
): string => {
  const fromDir = fromPart.includes('/')
    ? fromPart.slice(0, fromPart.lastIndexOf('/')).split('/')
    : [];
  const toParts = targetPart.split('/');
  let shared = 0;

  while (
    shared < fromDir.length &&
    shared < toParts.length - 1 &&
    fromDir[shared] === toParts[shared]
  ) {
    shared += 1;
  }
  const ups = new Array<string>(fromDir.length - shared).fill('..');

  return [...ups, ...toParts.slice(shared)].join('/');
};

export const appendRelationshipElement = (
  root: XmlElement,
  rel: Readonly<{
    id: string;
    target: string;
    targetMode?: 'External' | 'Internal';
    type: string;
  }>
): void => {
  const attrs = [
    xmlAttr('Id', rel.id),
    xmlAttr('Type', rel.type),
    xmlAttr('Target', rel.target),
    ...(rel.targetMode ? [xmlAttr('TargetMode', rel.targetMode)] : []),
  ];

  xmlAppendChild(
    root,
    xmlCreateElement(
      'Relationship',
      root.uri || PACKAGE_RELATIONSHIPS_NAMESPACE,
      attrs
    )
  );
};

export const unionRootNamespaces = (
  sourceRoot: XmlElement,
  generatedRoot: XmlElement
): boolean => {
  const sourceXmlns = new Map<string, string>();

  for (const attr of sourceRoot.attributes) {
    if (attr.uri === XMLNS_NAMESPACE) {
      sourceXmlns.set(attr.name, attr.value);
    }
  }
  for (const attr of generatedRoot.attributes) {
    if (attr.uri !== XMLNS_NAMESPACE) continue;
    const existing = sourceXmlns.get(attr.name);

    if (existing !== undefined) {
      if (existing !== attr.value) return false;
      continue;
    }
    xmlSetAttribute(sourceRoot, { ...attr });
    sourceXmlns.set(attr.name, attr.value);
  }

  return true;
};
