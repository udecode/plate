import { wordAttr, type XmlElement } from '../../internal/xmlTree';

/** Adobe Symbol font encoding (low byte 0x20..0xFE) mapped to Unicode. */
const SYMBOL_FONT_GLYPHS: Readonly<Record<number, string>> = {
  0x22: '\u2200',
  0x24: '\u2203',
  0x27: '\u220B',
  0x2a: '\u2217',
  0x2d: '\u2212',
  0x40: '\u2245',
  0x41: '\u0391',
  0x42: '\u0392',
  0x43: '\u03A7',
  0x44: '\u0394',
  0x45: '\u0395',
  0x46: '\u03A6',
  0x47: '\u0393',
  0x48: '\u0397',
  0x49: '\u0399',
  0x4a: '\u03D1',
  0x4b: '\u039A',
  0x4c: '\u039B',
  0x4d: '\u039C',
  0x4e: '\u039D',
  0x4f: '\u039F',
  0x50: '\u03A0',
  0x51: '\u0398',
  0x52: '\u03A1',
  0x53: '\u03A3',
  0x54: '\u03A4',
  0x55: '\u03A5',
  0x56: '\u03C2',
  0x57: '\u03A9',
  0x58: '\u039E',
  0x59: '\u03A8',
  0x5a: '\u0396',
  0x5c: '\u2234',
  0x5e: '\u22A5',
  0x60: '\uF8E5',
  0x61: '\u03B1',
  0x62: '\u03B2',
  0x63: '\u03C7',
  0x64: '\u03B4',
  0x65: '\u03B5',
  0x66: '\u03C6',
  0x67: '\u03B3',
  0x68: '\u03B7',
  0x69: '\u03B9',
  0x6a: '\u03D5',
  0x6b: '\u03BA',
  0x6c: '\u03BB',
  0x6d: '\u03BC',
  0x6e: '\u03BD',
  0x6f: '\u03BF',
  0x70: '\u03C0',
  0x71: '\u03B8',
  0x72: '\u03C1',
  0x73: '\u03C3',
  0x74: '\u03C4',
  0x75: '\u03C5',
  0x76: '\u03D6',
  0x77: '\u03C9',
  0x78: '\u03BE',
  0x79: '\u03C8',
  0x7a: '\u03B6',
  0x7e: '\u223C',
  0xa0: '\u20AC',
  0xa1: '\u03D2',
  0xa2: '\u2032',
  0xa3: '\u2264',
  0xa4: '\u2044',
  0xa5: '\u221E',
  0xa6: '\u0192',
  0xa7: '\u2663',
  0xa8: '\u2666',
  0xa9: '\u2665',
  0xaa: '\u2660',
  0xab: '\u2194',
  0xac: '\u2190',
  0xad: '\u2191',
  0xae: '\u2192',
  0xaf: '\u2193',
  0xb0: '\u00B0',
  0xb1: '\u00B1',
  0xb2: '\u2033',
  0xb3: '\u2265',
  0xb4: '\u00D7',
  0xb5: '\u221D',
  0xb6: '\u2202',
  0xb7: '\u2022',
  0xb8: '\u00F7',
  0xb9: '\u2260',
  0xba: '\u2261',
  0xbb: '\u2248',
  0xbc: '\u2026',
  0xc0: '\u2135',
  0xc1: '\u2111',
  0xc2: '\u211C',
  0xc3: '\u2118',
  0xc4: '\u2297',
  0xc5: '\u2295',
  0xc6: '\u2205',
  0xc7: '\u2229',
  0xc8: '\u222A',
  0xc9: '\u2283',
  0xca: '\u2287',
  0xcb: '\u2284',
  0xcc: '\u2282',
  0xcd: '\u2286',
  0xce: '\u2208',
  0xcf: '\u2209',
  0xd0: '\u2220',
  0xd1: '\u2207',
  0xd2: '\u00AE',
  0xd3: '\u00A9',
  0xd4: '\u2122',
  0xd5: '\u220F',
  0xd6: '\u221A',
  0xd7: '\u22C5',
  0xd8: '\u00AC',
  0xd9: '\u2227',
  0xda: '\u2228',
  0xdb: '\u21D4',
  0xdc: '\u21D0',
  0xdd: '\u21D1',
  0xde: '\u21D2',
  0xdf: '\u21D3',
  0xe0: '\u25CA',
  0xe1: '\u2329',
  0xe5: '\u2211',
  0xf0: '\uF8FF',
  0xf1: '\u232A',
  0xf2: '\u222B',
};

export const decodeSymbolElement = (sym: XmlElement): string => {
  const charHex = wordAttr(sym, 'char');
  const font = wordAttr(sym, 'font')?.trim().toLowerCase();

  if (!charHex) return '';
  const code = Number.parseInt(charHex, 16);

  if (!Number.isFinite(code) || code <= 0 || code > 0x10_ff_ff) return '';

  if (font === 'symbol') {
    const lowByte = code >= 0xf0_00 && code <= 0xf0_ff ? code - 0xf0_00 : code;

    if (lowByte in SYMBOL_FONT_GLYPHS) {
      return SYMBOL_FONT_GLYPHS[lowByte];
    }
    if (lowByte >= 0x20 && lowByte <= 0x7e) {
      return String.fromCodePoint(lowByte);
    }

    return '';
  }

  // Non-symbol fonts cannot render Word's F000..FFFF private-use symbol range.
  if (code >= 0xe0_00 && code <= 0xff_ff) return '';

  return String.fromCodePoint(code);
};
