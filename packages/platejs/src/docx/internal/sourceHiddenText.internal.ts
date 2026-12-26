import type { BoundedDocxPackage } from './docxPackage';
import { decodeXml, readRelationships } from './packageParts';
import {
  isToggleDisabled,
  isWordElement,
  parseXmlTree,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  type XmlElement,
} from './xmlTree';

const isToggleEnabled = (value: string | undefined): boolean =>
  !isToggleDisabled(value);

export type DocxHiddenFlags = Readonly<{
  vanish: boolean;
  webHidden: boolean;
}>;

type PartialHiddenFlags = Readonly<{
  vanish?: boolean;
  webHidden?: boolean;
}>;

const rPrHiddenFlags = (rPr: XmlElement | undefined): PartialHiddenFlags => {
  if (!rPr) return {};
  const vanishEl = wordChild(rPr, 'vanish');
  const webHiddenEl = wordChild(rPr, 'webHidden');

  return {
    ...(vanishEl !== undefined
      ? { vanish: isToggleEnabled(wordAttr(vanishEl, 'val')) }
      : {}),
    ...(webHiddenEl !== undefined
      ? { webHidden: isToggleEnabled(wordAttr(webHiddenEl, 'val')) }
      : {}),
  };
};

const mergeHiddenFlags = (
  base: DocxHiddenFlags,
  override: PartialHiddenFlags
): DocxHiddenFlags => ({
  vanish: override.vanish ?? base.vanish,
  webHidden: override.webHidden ?? base.webHidden,
});

export type DocxHiddenStyleInfo = Readonly<{
  charOverridesById: ReadonlyMap<string, PartialHiddenFlags>;
  defaultCharacterOverrides: PartialHiddenFlags;
  defaultParagraphHidden: DocxHiddenFlags;
  docDefaultHidden: DocxHiddenFlags;
  styleHiddenById: ReadonlyMap<string, DocxHiddenFlags>;
}>;

const EMPTY_PARTIAL_HIDDEN_FLAGS: PartialHiddenFlags = Object.freeze({});

const NO_HIDDEN_FLAGS: DocxHiddenFlags = Object.freeze({
  vanish: false,
  webHidden: false,
});

const STYLES_REL_SUFFIX = '/styles';

/** Resolve `docDefaults`, default paragraph/character styles, and `styles.xml` `basedOn` chains independently for `w:vanish` and `w:webHidden`. */
export const collectHiddenStyleInfo = (
  pkg: BoundedDocxPackage
): DocxHiddenStyleInfo => {
  let stylesPart: string | undefined;

  try {
    for (const rel of readRelationships(pkg.entries, pkg.mainDocumentPart)) {
      if (
        !rel.external &&
        rel.targetPart &&
        rel.type.toLowerCase().endsWith(STYLES_REL_SUFFIX)
      ) {
        stylesPart = rel.targetPart;
        break;
      }
    }
  } catch {
    // Ignore malformed rels.
  }

  const stylesBytes =
    (stylesPart ? pkg.entries.get(stylesPart) : undefined) ??
    pkg.entries.get('word/styles.xml');

  if (!stylesBytes) {
    return {
      charOverridesById: new Map(),
      defaultCharacterOverrides: EMPTY_PARTIAL_HIDDEN_FLAGS,
      defaultParagraphHidden: NO_HIDDEN_FLAGS,
      docDefaultHidden: NO_HIDDEN_FLAGS,
      styleHiddenById: new Map(),
    };
  }

  let doc: ReturnType<typeof parseXmlTree>;

  try {
    doc = parseXmlTree(decodeXml(stylesBytes));
  } catch {
    return {
      charOverridesById: new Map(),
      defaultCharacterOverrides: EMPTY_PARTIAL_HIDDEN_FLAGS,
      defaultParagraphHidden: NO_HIDDEN_FLAGS,
      docDefaultHidden: NO_HIDDEN_FLAGS,
      styleHiddenById: new Map(),
    };
  }

  const docDefaults = wordChild(doc.root, 'docDefaults');
  const rPrDefault = wordChild(docDefaults, 'rPrDefault');
  const docDefaultHidden = mergeHiddenFlags(
    NO_HIDDEN_FLAGS,
    rPrHiddenFlags(wordChild(rPrDefault, 'rPr'))
  );

  const styleById = new Map<
    string,
    Readonly<{ basedOn?: string; ownFlags: PartialHiddenFlags }>
  >();
  let defaultParagraphStyleId: string | undefined;
  let defaultCharacterStyleId: string | undefined;

  for (const child of xmlChildElements(doc.root)) {
    if (!isWordElement(child, 'style')) continue;
    const id = wordAttr(child, 'styleId');

    if (!id) continue;
    const basedOn = wordAttr(wordChild(child, 'basedOn'), 'val');
    const ownFlags = rPrHiddenFlags(wordChild(child, 'rPr'));

    styleById.set(id, { basedOn, ownFlags });

    const defaultAttr = wordAttr(child, 'default');
    const isDefault = defaultAttr !== undefined && isToggleEnabled(defaultAttr);

    if (isDefault) {
      const styleType = wordAttr(child, 'type')?.toLowerCase();

      if (styleType === 'paragraph' && !defaultParagraphStyleId) {
        defaultParagraphStyleId = id;
      } else if (styleType === 'character' && !defaultCharacterStyleId) {
        defaultCharacterStyleId = id;
      }
    }
  }

  const resolvedOverrides = new Map<string, PartialHiddenFlags>();
  const resolveStyleOverrides = (
    id: string,
    visiting: Set<string>
  ): PartialHiddenFlags => {
    const cached = resolvedOverrides.get(id);

    if (cached) return cached;
    if (visiting.has(id)) return EMPTY_PARTIAL_HIDDEN_FLAGS;
    visiting.add(id);

    const entry = styleById.get(id);
    const base = entry?.basedOn
      ? resolveStyleOverrides(entry.basedOn, visiting)
      : EMPTY_PARTIAL_HIDDEN_FLAGS;
    const merged: PartialHiddenFlags = entry
      ? {
          ...(entry.ownFlags.vanish !== undefined
            ? { vanish: entry.ownFlags.vanish }
            : base.vanish !== undefined
              ? { vanish: base.vanish }
              : {}),
          ...(entry.ownFlags.webHidden !== undefined
            ? { webHidden: entry.ownFlags.webHidden }
            : base.webHidden !== undefined
              ? { webHidden: base.webHidden }
              : {}),
        }
      : base;

    visiting.delete(id);
    resolvedOverrides.set(id, merged);

    return merged;
  };

  const resolved = new Map<string, DocxHiddenFlags>();

  for (const id of styleById.keys()) {
    const overrides = resolveStyleOverrides(id, new Set());

    resolved.set(id, mergeHiddenFlags(docDefaultHidden, overrides));
  }

  const defaultParagraphHidden = defaultParagraphStyleId
    ? (resolved.get(defaultParagraphStyleId) ?? docDefaultHidden)
    : docDefaultHidden;
  const defaultCharacterOverrides = defaultCharacterStyleId
    ? (resolvedOverrides.get(defaultCharacterStyleId) ??
      EMPTY_PARTIAL_HIDDEN_FLAGS)
    : EMPTY_PARTIAL_HIDDEN_FLAGS;

  return {
    charOverridesById: resolvedOverrides,
    defaultCharacterOverrides,
    defaultParagraphHidden,
    docDefaultHidden,
    styleHiddenById: resolved,
  };
};

/** Resolve effective `{ vanish, webHidden }` for a run given its enclosing paragraph style and run properties. */
export const resolveRunHiddenFlags = (
  paraStyleFlags: DocxHiddenFlags,
  rPr: XmlElement | undefined,
  hiddenStyles: DocxHiddenStyleInfo
): DocxHiddenFlags => {
  const rStyleId = wordAttr(wordChild(rPr, 'rStyle'), 'val');
  const charOverrides = rStyleId
    ? (hiddenStyles.charOverridesById.get(rStyleId) ??
      hiddenStyles.defaultCharacterOverrides)
    : hiddenStyles.defaultCharacterOverrides;
  const afterCharStyle = mergeHiddenFlags(paraStyleFlags, charOverrides);

  return mergeHiddenFlags(afterCharStyle, rPrHiddenFlags(rPr));
};

/** Return true if any run or element inside `root` uses direct or style-inherited `w:vanish`/`w:webHidden`. */
export const elementHasHiddenText = (
  root: XmlElement,
  hiddenStyles: DocxHiddenStyleInfo
): boolean => {
  const walk = (el: XmlElement, inheritedFlags: DocxHiddenFlags): boolean => {
    if (isWordElement(el, 'p')) {
      // ECMA-376 §17.3.1.29: w:pPr/w:rPr formats only the paragraph mark glyph, not runs.
      const pPr = wordChild(el, 'pPr');
      const pStyleId = wordAttr(wordChild(pPr, 'pStyle'), 'val');
      const paraFlags = pStyleId
        ? (hiddenStyles.styleHiddenById.get(pStyleId) ??
          hiddenStyles.defaultParagraphHidden)
        : hiddenStyles.defaultParagraphHidden;

      for (const child of xmlChildElements(el)) {
        if (walk(child, paraFlags)) return true;
      }

      return false;
    }

    if (isWordElement(el, 'r')) {
      const rPr = wordChild(el, 'rPr');
      const effective = resolveRunHiddenFlags(
        inheritedFlags,
        rPr,
        hiddenStyles
      );

      if (effective.vanish || effective.webHidden) {
        for (const desc of xmlElements(el)) {
          if (
            isWordElement(desc, 't') ||
            isWordElement(desc, 'delText') ||
            isWordElement(desc, 'tab') ||
            isWordElement(desc, 'br') ||
            isWordElement(desc, 'cr') ||
            isWordElement(desc, 'sym') ||
            isWordElement(desc, 'drawing') ||
            isWordElement(desc, 'pict')
          ) {
            return true;
          }
        }
      }

      // Still descend into children (e.g. drawing/pict text boxes with nested w:p).
      for (const child of xmlChildElements(el)) {
        if (child === rPr) continue;
        if (walk(child, inheritedFlags)) return true;
      }

      return false;
    }

    if (
      (isWordElement(el, 'vanish') || isWordElement(el, 'webHidden')) &&
      !isToggleDisabled(wordAttr(el, 'val'))
    ) {
      return true;
    }

    for (const child of xmlChildElements(el)) {
      if (walk(child, inheritedFlags)) return true;
    }

    return false;
  };

  return walk(root, hiddenStyles.defaultParagraphHidden);
};
