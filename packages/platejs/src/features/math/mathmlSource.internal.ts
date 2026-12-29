import { decodeHtmlEntities } from '../../core/render-values';
import { readHtmlTree } from '../../html/engine/node';
import type { MathmlElementLike } from './mathmlTokens.internal';

/** The names that MathML gives to characters. A browser knows them, this file has no other source. */
const CHARACTERS =
  'Alpha=\u0391 ApplyFunction=\u2061 Beta=\u0392 Chi=\u03A7 Delta=\u0394 Epsilon=\u0395 Eta=\u0397 Gamma=\u0393 Im=\u2111 InvisibleComma=\u2063 InvisibleTimes=\u2062 Iota=\u0399 Kappa=\u039A Lambda=\u039B MediumSpace=\u205F Mu=\u039C NegativeMediumSpace=\u200B NegativeThickSpace=\u200B NegativeThinSpace=\u200B NegativeVeryThinSpace=\u200B NoBreak=\u2060 Nu=\u039D Omega=\u03A9 Omicron=\u039F Phi=\u03A6 Pi=\u03A0 Prime=\u2033 Psi=\u03A8 Re=\u211C Rho=\u03A1 Sigma=\u03A3 Tau=\u03A4 Theta=\u0398 ThickSpace=\u205F\u200A ThinSpace=\u2009 Upsilon=\u03A5 VeryThinSpace=\u200A Xi=\u039E Zeta=\u0396 af=\u2061 aleph=\u2135 alpha=\u03B1 amp=& and=\u2227 ang=\u2220 apos=\' approx=\u2248 asymp=\u2248 beta=\u03B2 bull=\u2022 cap=\u2229 chi=\u03C7 cong=\u2245 copy=\u00A9 cup=\u222A dagger=\u2020 darr=\u2193 deg=\u00B0 delta=\u03B4 divide=\u00F7 empty=\u2205 emsp=\u2003 ensp=\u2002 epsilon=\u03B5 equiv=\u2261 eta=\u03B7 exist=\u2203 forall=\u2200 gamma=\u03B3 ge=\u2265 gt=> hArr=\u21D4 harr=\u2194 hellip=\u2026 ic=\u2063 infin=\u221E int=\u222B iota=\u03B9 isin=\u2208 it=\u2062 kappa=\u03BA lArr=\u21D0 lambda=\u03BB larr=\u2190 ldquo=\u201C le=\u2264 lrm=\u200E lsquo=\u2018 lt=< mdash=\u2014 middot=\u00B7 minus=\u2212 mu=\u03BC nabla=\u2207 nbsp=\u00A0 ndash=\u2013 ne=\u2260 not=\u00AC notin=\u2209 nu=\u03BD omega=\u03C9 omicron=\u03BF oplus=\u2295 or=\u2228 otimes=\u2297 part=\u2202 perp=\u22A5 phi=\u03C6 pi=\u03C0 plusmn=\u00B1 prime=\u2032 prod=\u220F prop=\u221D psi=\u03C8 quot=" rArr=\u21D2 radic=\u221A rarr=\u2192 rdquo=\u201D reg=\u00AE rho=\u03C1 rlm=\u200F rsquo=\u2019 sdot=\u22C5 shy=\u00AD sigma=\u03C3 sim=\u223C sub=\u2282 sube=\u2286 sum=\u2211 sup=\u2283 supe=\u2287 tau=\u03C4 theta=\u03B8 thinsp=\u2009 times=\u00D7 trade=\u2122 uarr=\u2191 upsilon=\u03C5 xi=\u03BE zeta=\u03B6 zwj=\u200D zwnj=\u200C';
const readNames = (): ReadonlyMap<string, string> =>
  new Map(
    CHARACTERS.split(' ').map((entry): [string, string] => {
      const at = entry.indexOf('=');
      return [entry.slice(0, at), entry.slice(at + 1)];
    })
  );

/** Finds the first formula in MathML or HTML, without a DOM. */
export const readMathml = (source: string): MathmlElementLike | null => {
  const names = readNames();
  const decode = (text: string) =>
    text.replace(
      /&(?:#\w+|[A-Za-z]\w*);/g,
      (reference) =>
        names.get(reference.slice(1, -1)) ?? decodeHtmlEntities(reference)
    );
  return readHtmlTree(source, {
    decode,
    maxDepth: Number.POSITIVE_INFINITY,
    readsMathml: true,
  }).querySelector('math');
};
