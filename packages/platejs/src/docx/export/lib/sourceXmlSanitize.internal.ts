import {
  decodeXml,
  encodeXml,
  readRelationships,
} from '../../internal/packageParts';
import {
  isWordElement,
  parseXmlTree,
  RELATIONSHIPS_NAMESPACE,
  serializeXmlTree,
  WORD_MAIN_NAMESPACE,
  wordAttr,
  wordChild,
  wordElements,
  xmlAppendChild,
  xmlAttr,
  xmlChildElements,
  xmlCloneElement,
  xmlCreateElement,
  xmlGetAttribute,
  xmlInsertBefore,
  xmlRemoveNode,
  type XmlElement,
  type XmlNode,
} from '../../internal/xmlTree';
import { relTypeLocal, unionRootNamespaces } from './opcRelationships.internal';

const TITLE_PG_FOLLOWING = new Set([
  'bidi',
  'docGrid',
  'printerSettings',
  'rtlGutter',
  'textDirection',
]);
const EVEN_ODD_ANCHORS = new Set(['compat', 'decimalSymbol', 'listSeparator']);

export const isHiddenWordProperty = (local: string) =>
  local === 'vanish' || local === 'webHidden';

const stripHiddenStyleProps = (el: XmlElement): boolean => {
  let stripped = false;

  for (let i = el.children.length - 1; i >= 0; i -= 1) {
    const child = el.children[i];

    if (typeof child === 'string' || !('local' in child)) continue;
    if (isHiddenWordProperty(child.local) && isWordElement(child)) {
      el.children.splice(i, 1);
      stripped = true;
    } else if (stripHiddenStyleProps(child)) {
      stripped = true;
    }
  }

  return stripped;
};

type XmlMergeRule = Readonly<{
  attr: string;
  caseInsensitive?: boolean;
  insertBeforeLocal?: string;
  local: string;
}>;

const mergeXmlPartEntries = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array,
  rules: readonly XmlMergeRule[],
  preMutate?: (root: XmlElement) => boolean
): Uint8Array | null => {
  const sourceDoc = parseXmlTree(decodeXml(sourceBytes));
  const generatedDoc = parseXmlTree(decodeXml(generatedBytes));
  const normalize = (value: string, ci?: boolean) =>
    ci ? value.toLowerCase() : value;

  const existingByRule = rules.map((rule) => {
    const seen = new Set<string>();

    for (const child of xmlChildElements(sourceDoc.root)) {
      if (!isWordElement(child, rule.local)) continue;
      const key = wordAttr(child, rule.attr);

      if (key) seen.add(normalize(key, rule.caseInsensitive));
    }

    return seen;
  });

  let changed = preMutate ? preMutate(sourceDoc.root) : false;
  let appended = false;

  rules.forEach((rule, index) => {
    const seen = existingByRule[index];
    const anchor = rule.insertBeforeLocal
      ? (xmlChildElements(sourceDoc.root).find((child) =>
          isWordElement(child, rule.insertBeforeLocal as string)
        ) ?? null)
      : null;

    for (const child of xmlChildElements(generatedDoc.root)) {
      if (!isWordElement(child, rule.local)) continue;
      const rawKey = wordAttr(child, rule.attr);

      if (!rawKey) continue;
      const key = normalize(rawKey, rule.caseInsensitive);

      if (seen.has(key)) continue;
      seen.add(key);
      xmlInsertBefore(sourceDoc.root, xmlCloneElement(child), anchor);
      appended = true;
      changed = true;
    }
  });

  if (appended && !unionRootNamespaces(sourceDoc.root, generatedDoc.root)) {
    return null;
  }

  return changed ? encodeXml(serializeXmlTree(sourceDoc, true)) : sourceBytes;
};

export const mergeStylesXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array,
  stripHidden: boolean
): Uint8Array | null =>
  mergeXmlPartEntries(
    sourceBytes,
    generatedBytes,
    [{ attr: 'styleId', local: 'style' }],
    stripHidden ? stripHiddenStyleProps : undefined
  );

export const mergeNumberingXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array
): Uint8Array | null =>
  mergeXmlPartEntries(sourceBytes, generatedBytes, [
    { attr: 'abstractNumId', insertBeforeLocal: 'num', local: 'abstractNum' },
    { attr: 'numId', local: 'num' },
  ]);

export const mergeFontTableXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array
): Uint8Array | null =>
  mergeXmlPartEntries(sourceBytes, generatedBytes, [
    { attr: 'name', caseInsensitive: true, local: 'font' },
  ]);

export const attachSectPrToElements = (
  elements: XmlElement[],
  sectPr: XmlElement
): void => {
  const last = elements.at(-1);

  if (last && isWordElement(last, 'p')) {
    let pPr = wordChild(last, 'pPr');

    if (!pPr) {
      pPr = xmlCreateElement('w:pPr', WORD_MAIN_NAMESPACE);
      xmlInsertBefore(last, pPr, last.children[0] ?? null);
    }
    const existingSectPr = wordChild(pPr, 'sectPr');

    if (existingSectPr) xmlRemoveNode(existingSectPr);
    xmlAppendChild(pPr, xmlCloneElement(sectPr));

    return;
  }
  elements.push(
    xmlCreateElement(
      'w:p',
      WORD_MAIN_NAMESPACE,
      [],
      [
        xmlCreateElement(
          'w:pPr',
          WORD_MAIN_NAMESPACE,
          [],
          [xmlCloneElement(sectPr)]
        ),
      ]
    )
  );
};

const replaceOrInsertSectionChild = (
  sectPr: XmlElement,
  generatedSectPr: XmlElement,
  local: string,
  fallbackBefore: () => XmlNode | null
): void => {
  const generated = wordChild(generatedSectPr, local);

  if (!generated) return;
  const existing = wordChild(sectPr, local);
  const clone = xmlCloneElement(generated);

  if (existing) {
    xmlInsertBefore(sectPr, clone, existing);
    xmlRemoveNode(existing);
  } else {
    xmlInsertBefore(sectPr, clone, fallbackBefore());
  }
};

export const patchSectionLayoutOverrides = (
  sectPr: XmlElement,
  generatedSectPr: XmlElement,
  overrides: Readonly<{ margins: boolean; pageSizeOrOrientation: boolean }>
): void => {
  if (overrides.pageSizeOrOrientation) {
    replaceOrInsertSectionChild(
      sectPr,
      generatedSectPr,
      'pgSz',
      () => wordChild(sectPr, 'pgMar') ?? null
    );
  }
  if (overrides.margins) {
    replaceOrInsertSectionChild(sectPr, generatedSectPr, 'pgMar', () => {
      const pgSz = wordChild(sectPr, 'pgSz');

      return pgSz
        ? (sectPr.children[sectPr.children.indexOf(pgSz) + 1] ?? null)
        : null;
    });
  }
};

export const sourceHasEvenAndOddHeaders = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceMainPart: string,
  fallbackPart?: string
): boolean => {
  const settingsRel = readRelationships(sourceEntries, sourceMainPart).find(
    (rel) => !rel.external && relTypeLocal(rel.type) === 'settings'
  );
  const settingsPart = settingsRel?.targetPart ?? fallbackPart;
  const settingsBytes = settingsPart
    ? sourceEntries.get(settingsPart)
    : undefined;

  return Boolean(
    settingsBytes &&
    wordElements(parseXmlTree(decodeXml(settingsBytes)), 'evenAndOddHeaders')
      .length > 0
  );
};

export const copyTitlePageFlag = (
  sourceSection: XmlElement,
  generatedSection: XmlElement
): void => {
  const sourceFlag = xmlChildElements(sourceSection).find(
    (el) => el.local === 'titlePg'
  );

  if (
    !sourceFlag ||
    xmlChildElements(generatedSection).some((el) => el.local === 'titlePg')
  ) {
    return;
  }
  const following =
    xmlChildElements(generatedSection).find((el) =>
      TITLE_PG_FOLLOWING.has(el.local)
    ) ?? null;

  xmlInsertBefore(generatedSection, xmlCloneElement(sourceFlag), following);
};

export const copyEvenOddFlag = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceMainPart: string,
  generatedEntries: ReadonlyMap<string, Uint8Array>,
  replacements: Map<string, Uint8Array>
): boolean => {
  if (
    !sourceHasEvenAndOddHeaders(
      sourceEntries,
      sourceMainPart,
      'word/settings.xml'
    )
  ) {
    return false;
  }
  const generated = generatedEntries.get('word/settings.xml');

  if (!generated) return false;
  const generatedDocument = parseXmlTree(decodeXml(generated));

  if (wordElements(generatedDocument, 'evenAndOddHeaders').length > 0) {
    return true;
  }
  const anchor =
    xmlChildElements(generatedDocument.root).find((el) =>
      EVEN_ODD_ANCHORS.has(el.local)
    ) ?? null;

  xmlInsertBefore(
    generatedDocument.root,
    xmlCreateElement('w:evenAndOddHeaders', WORD_MAIN_NAMESPACE),
    anchor
  );
  replacements.set(
    'word/settings.xml',
    encodeXml(serializeXmlTree(generatedDocument))
  );

  return true;
};

export const applyGeneratedFooterToSection = (
  section: XmlElement,
  footerRelId: string,
  evenAndOdd: boolean
): readonly string[] => {
  const isFooterRef = (el: XmlElement) => isWordElement(el, 'footerReference');
  const typeOf = (el: XmlElement) => wordAttr(el, 'type') ?? 'default';
  const displacedRelIds: string[] = [];

  for (const existing of xmlChildElements(section).filter(isFooterRef)) {
    if (typeOf(existing) === 'default') {
      const displacedId =
        xmlGetAttribute(existing, 'id', RELATIONSHIPS_NAMESPACE) ??
        xmlGetAttribute(existing, 'id');

      if (displacedId) displacedRelIds.push(displacedId);
      xmlRemoveNode(existing);
    }
  }
  const slots = new Set(
    xmlChildElements(section).filter(isFooterRef).map(typeOf)
  );
  const titlePage = xmlChildElements(section).some((el) =>
    isWordElement(el, 'titlePg')
  );
  const neededTypes = [
    'default',
    ...(titlePage && !slots.has('first') ? ['first'] : []),
    ...(evenAndOdd && !slots.has('even') ? ['even'] : []),
  ];

  for (const type of neededTypes.reverse()) {
    xmlInsertBefore(
      section,
      xmlCreateElement('w:footerReference', WORD_MAIN_NAMESPACE, [
        xmlAttr('w:type', type, WORD_MAIN_NAMESPACE),
        xmlAttr('r:id', footerRelId, RELATIONSHIPS_NAMESPACE),
      ]),
      section.children[0] ?? null
    );
  }

  return displacedRelIds;
};
