import { encodeXml } from '../../internal/packageParts';
import {
  el,
  xmlDocument,
  type XmlChild,
  type XmlRaw,
} from '../../internal/xmlWriter';
import {
  NS,
  type FontEntry,
  type RelationshipEntry,
} from './ooxmlPageContext.internal';

const BUILTIN_FONTS: ReadonlyArray<
  readonly [name: string, panose: string, charset: string, family: string]
> = [
  ['Arial', '020B0604020202020204', '00', 'auto'],
  ['Calibri', '020F0502020204030204', '00', 'swiss'],
  ['Calibri Light', '020F0302020204030204', '00', 'swiss'],
  ['Courier New', '02070309020205020404', '00', 'auto'],
  ['Symbol', '05050102010706020507', '02', 'decorative'],
  ['Times New Roman', '02020603050405020304', '00', 'roman'],
];

const GENERIC_FONT_MAP: Readonly<
  Record<string, readonly [alt: string, family: string, pitch: string]>
> = {
  monospace: ['Courier New', 'modern', 'fixed'],
  'sans-serif': ['Arial', 'swiss', 'variable'],
  serif: ['Times New Roman', 'roman', 'variable'],
};

export const buildFontTableXml = (
  customFonts: readonly FontEntry[]
): string => {
  const seen = new Set(BUILTIN_FONTS.map(([name]) => name));
  const builtin = BUILTIN_FONTS.map(([name, panose, charset, family]) =>
    el('w:font', { 'w:name': name }, [
      el('w:panose1', { 'w:val': panose }),
      el('w:charset', { 'w:val': charset }),
      el('w:family', { 'w:val': family }),
      el('w:pitch', { 'w:val': 'variable' }),
    ])
  );
  const extra: XmlRaw[] = [];

  for (const { fontName, genericFontName } of customFonts) {
    if (seen.has(fontName)) continue;
    seen.add(fontName);
    const meta = Object.hasOwn(GENERIC_FONT_MAP, genericFontName)
      ? GENERIC_FONT_MAP[genericFontName]
      : undefined;
    const children: XmlChild[] = meta
      ? [
          el('w:altName', { 'w:val': meta[0] }),
          el('w:family', { 'w:val': meta[1] }),
          el('w:pitch', { 'w:val': meta[2] }),
        ]
      : [];

    extra.push(el('w:font', { 'w:name': fontName }, children));
  }

  return xmlDocument(
    el('w:fonts', { 'xmlns:r': NS.r, 'xmlns:w': NS.w }, [...builtin, ...extra])
  );
};

const THEME_SRGB_COLORS: ReadonlyArray<readonly [tag: string, hex: string]> = [
  ['a:dk2', '44546A'],
  ['a:lt2', 'E7E6E6'],
  ['a:accent1', '4472C4'],
  ['a:accent2', 'ED7D31'],
  ['a:accent3', 'A5A5A5'],
  ['a:accent4', 'FFC000'],
  ['a:accent5', '5B9BD5'],
  ['a:accent6', '70AD47'],
  ['a:hlink', '0563C1'],
  ['a:folHlink', '954F72'],
];

const phSolidFill = () =>
  el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]);

const themeFontSet = (tag: string, font: string) =>
  el(tag, undefined, [
    el('a:latin', { typeface: font }),
    el('a:ea', { typeface: font }),
    el('a:cs', { typeface: '' }),
  ]);

export const buildThemeXml = (font: string): string =>
  xmlDocument(
    el('a:theme', { name: 'Office Theme', 'xmlns:a': NS.a }, [
      el('a:themeElements', undefined, [
        el('a:clrScheme', { name: 'Office' }, [
          el('a:dk1', undefined, [
            el('a:sysClr', { lastClr: '000000', val: 'windowText' }),
          ]),
          el('a:lt1', undefined, [
            el('a:sysClr', { lastClr: 'FFFFFF', val: 'window' }),
          ]),
          ...THEME_SRGB_COLORS.map(([tag, val]) =>
            el(tag, undefined, [el('a:srgbClr', { val })])
          ),
        ]),
        el('a:fontScheme', { name: 'Office' }, [
          themeFontSet('a:majorFont', font),
          themeFontSet('a:minorFont', font),
        ]),
        el('a:fmtScheme', { name: 'Office' }, [
          el('a:fillStyleLst', undefined, [
            phSolidFill(),
            phSolidFill(),
            phSolidFill(),
          ]),
          el(
            'a:lnStyleLst',
            undefined,
            ['6350', '12700', '19050'].map((w) =>
              el('a:ln', { algn: 'ctr', cap: 'flat', cmpd: 'sng', w }, [
                phSolidFill(),
              ])
            )
          ),
          el('a:effectStyleLst', undefined, [
            el('a:effectStyle', undefined, [el('a:effectLst')]),
            el('a:effectStyle', undefined, [el('a:effectLst')]),
            el('a:effectStyle', undefined, [el('a:effectLst')]),
          ]),
          el('a:bgFillStyleLst', undefined, [
            phSolidFill(),
            phSolidFill(),
            phSolidFill(),
          ]),
        ]),
      ]),
    ])
  );

export const buildSettingsXml = (evenAndOddHeaders = false): string =>
  xmlDocument(
    el(
      'w:settings',
      {
        'xmlns:o': NS.o,
        'xmlns:r': NS.r,
        'xmlns:sl': NS.sl,
        'xmlns:v': NS.v,
        'xmlns:w': NS.w,
        'xmlns:w10': NS.w10,
      },
      [
        el('w:zoom', { 'w:percent': '100' }),
        evenAndOddHeaders ? el('w:evenAndOddHeaders') : null,
        el('w:defaultTabStop', { 'w:val': '720' }),
        el('w:compat', undefined, [
          el('w:doNotExpandShiftReturn'),
          el('w:compatSetting', {
            'w:name': 'compatibilityMode',
            'w:uri': 'http://schemas.microsoft.com/office/word',
            'w:val': '15',
          }),
        ]),
        el('w:decimalSymbol', { 'w:val': '.' }),
        el('w:listSeparator', { 'w:val': ',' }),
      ]
    )
  );

export const buildWebSettingsXml = (): string =>
  xmlDocument(el('w:webSettings', { 'xmlns:r': NS.r, 'xmlns:w': NS.w }));

export const buildCoreXml = (title: string, now: Date): string => {
  const iso = now.toISOString();

  return xmlDocument(
    el(
      'cp:coreProperties',
      {
        'xmlns:cp': NS.coreProperties,
        'xmlns:dc': NS.dc,
        'xmlns:dcmitype': NS.dcmitype,
        'xmlns:dcterms': NS.dcterms,
        'xmlns:xsi': NS.xsi,
      },
      [
        el('dc:title', undefined, title),
        el('dc:subject', undefined, ''),
        el('dc:creator', undefined, ''),
        el('cp:keywords', undefined, ''),
        el('dc:description', undefined, ''),
        el('cp:lastModifiedBy', undefined, ''),
        el('cp:revision', undefined, '1'),
        el('dcterms:created', { 'xsi:type': 'dcterms:W3CDTF' }, iso),
        el('dcterms:modified', { 'xsi:type': 'dcterms:W3CDTF' }, iso),
      ]
    )
  );
};

export const buildRelationshipsXml = (
  rels: readonly RelationshipEntry[]
): string =>
  xmlDocument(
    el(
      'Relationships',
      { xmlns: NS.relationship },
      rels.map((rel) =>
        el('Relationship', {
          Id: rel.id,
          Target: rel.target,
          ...(rel.targetMode ? { TargetMode: rel.targetMode } : {}),
          Type: rel.type,
        })
      )
    )
  );

export const buildFooterPageNumberXml = (): string =>
  xmlDocument(
    el(
      'w:ftr',
      {
        'xmlns:o': NS.o,
        'xmlns:r': NS.r,
        'xmlns:v': NS.v,
        'xmlns:ve': NS.ve,
        'xmlns:w': NS.w,
        'xmlns:w10': NS.w10,
        'xmlns:wp': NS.wp,
      },
      [
        el('w:p', undefined, [
          el('w:fldSimple', { 'w:instr': 'PAGE' }, [el('w:r')]),
        ]),
      ]
    )
  );

export const xmlTextEncoder = { encode: encodeXml } as const;
