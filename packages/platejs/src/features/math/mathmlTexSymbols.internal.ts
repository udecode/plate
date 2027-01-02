// Derived from KaTeX 0.16.22. See THIRD_PARTY_NOTICES.md.
/**
 * An element as KaTeX writes it: its tag, then each attribute as `name="value"`
 * in name order, joined by spaces, such as `mo stretchy="false"`. A chain joins
 * nested elements with `>`, outermost first. Values listed per column, such as
 * `columnalign`, are cut to their shortest repeating unit.
 */
type MathmlSignature = string;

/** TeX that KaTeX reads, such as `\sum` or `(`. Never holds `@`. */
export type MathmlTexName = string;

/**
 * The name an entry writes. When other names write the same MathML but KaTeX
 * draws them differently, such as `\mathcal` and `\mathscr`, it lists the
 * name the table picks first and then those other names.
 */
export type MathmlTexPick =
  | MathmlTexName
  | readonly [pick: MathmlTexName, ...others: MathmlTexName[]];

type MathmlTexByText = Readonly<
  Record<MathmlSignature, Readonly<Record<string, MathmlTexPick>>>
>;

export type MathmlTexBySignature = Readonly<
  Record<MathmlSignature, MathmlTexPick>
>;

/** Entries for math mode, and for text mode inside `\text`. */
type MathmlTexModes<T> = { readonly math: T; readonly text: T };

export type MathmlTexEnvironment = {
  /** `columns` for a column spec such as `{cc}`, `pairs` for a column-pair count. */
  readonly argument: '' | 'columns' | 'pairs';
  /** The chain from a content `mtd` down to the cell's content. */
  readonly cell: MathmlSignature;
  /** The fence text after the table, empty when none. */
  readonly close: string;
  /** Whether KaTeX renders it only in display mode. */
  readonly display: boolean;
  /** Signatures of the empty cells KaTeX writes before and after each row's content. */
  readonly glue: readonly [
    before: readonly MathmlSignature[],
    after: readonly MathmlSignature[],
  ];
  /**
   * Whether KaTeX starts each even column's content with an empty group, as
   * `align` does, which TeX for that column leaves out.
   */
  readonly leads: boolean;
  /** The fence text before the table, empty when none. */
  readonly open: string;
  /** Environments that write the same MathML but that KaTeX draws differently. */
  readonly others: readonly MathmlTexName[];
  /** The chain from the outermost element down to the `mtable`. */
  readonly table: MathmlSignature;
};

export const withoutPrototype = <T extends object>(entries: T): T =>
  Object.assign(Object.create(null) as object, entries);

export function once<T>(build: () => T) {
  let value: T | undefined;
  return () => (value ??= build());
}

// Each entry starts with its glyph, or a longer key before a colon.
// Bare glyphs print themselves. @ separates alternative command names.
function tokens(raw: string, fallback?: string[]) {
  const result: Record<string, MathmlTexPick> = Object.create(null);
  for (const entry of raw.split(' ')) {
    const colon = entry.indexOf(':', 1);
    const key = colon === -1 ? entry[0] : entry.slice(0, colon);
    const names = entry.slice(colon === -1 ? 1 : colon + 1);
    fallback?.push(key);
    const [first, ...others] = names
      .split('@')
      .map((name) =>
        name.startsWith('/')
          ? name.slice(1)
          : `\\${name === 'space-char' ? ' ' : name}`
      );
    result[key] = !names ? key : others.length ? [first, ...others] : first;
  }
  return result;
}

const buildTables = () => {
  const symbols: Record<string, string[]> = Object.create(null);
  const math: Record<string, Record<string, MathmlTexPick>> = Object.create(
    null
  );
  const add = (signature: string, fallback: string, exact = '') => {
    const values = fallback
      ? tokens(fallback, (symbols[signature] = []))
      : withoutPrototype({});
    math[signature] = exact ? Object.assign(values, tokens(exact)) : values;
  };
  add(
    'mi',
    'αalpha βbeta γgamma δdelta ϵepsilon ζzeta ηeta θtheta ιiota κkappa λlambda μmu νnu ξxi οomicron πpi ρrho σsigma τtau υupsilon ϕphi χchi ψpsi ωomega εvarepsilon ϑvartheta ϖvarpi ϱvarrho ςvarsigma φvarphi A B C D E F G H I J K L M N O P Q R S T U V W X Y Z a b c d e f g h i j k l m n o p q r s t u v w x y z',
    'ΓvarGamma ΔvarDelta ΘvarTheta ΛvarLambda ΞvarXi ΠvarPi ΣvarSigma ΥvarUpsilon ΦvarPhi ΨvarPsi ΩvarOmega'
  );
  add('mi mathvariant="double-struck"', '', 'Ccnums NN RR ZZ kBbbk');
  add(
    'mi mathvariant="normal"',
    '## && ℵaleph ∀forall ℏhbar@hslash ∃exists ∇nabla ♭flat ℓell ♮natural ♣clubsuit ℘wp ♯sharp ♢diamondsuit ℜRe ♡heartsuit ℑIm ♠spadesuit §S ¶P †dag ‡ddag ▽triangledown ◊lozenge ⓈcircledS ®circledR@textregistered ∡measuredangle ∄nexists ℧mho ℲFinv ⅁Game ‵backprime ▲blacktriangle ▼blacktriangledown ■blacksquare ⧫blacklozenge ★bigstar ∢sphericalangle ∁complement ðeth ╱diagup ╲diagdown □square ¥yen ✓checkmark ℶbeth ℸdaleth ℷgimel ϝdigamma ϰvarkappa ‘lq $$ %% __ ∠angle ∞infty △triangle ΓGamma ΔDelta ΘTheta ΛLambda ΞXi ΠPi ΣSigma ΥUpsilon ΦPhi ΨPsi ΩOmega ¬neg ⊤top ⊥bot ∅emptyset@varnothing √surd ∂partial \\backslash ∣/| ∥Vert ⋮varvdots °degree £mathsterling ✠maltese',
    'AAlpha BBeta EEpsilon HEta IIota KKappa MMu NNu OOmicron PRho TTau XChi ZZeta ©textcopyright ıimath ȷjmath ̸not'
  );
  add('mn', '', '0 1 2 3 4 5 6 7 8 9');
  add(
    'mo',
    '≡equiv ≺prec ≻succ ∼sim@thicksim ⊥perp ⪯preceq ⪰succeq ≃simeq ∣mid@shortmid ≪ll ≫gg ≍asymp ∥parallel@shortparallel ⋈bowtie ⌣smile@smallsmile ⊑sqsubseteq ⊒sqsupseteq ≐doteq ⌢frown@smallfrown ∋ni ∝propto@varpropto ⊢vdash ⊣dashv ∓mp ⊖ominus ⊎uplus ⊓sqcap ∗/* ⊔sqcup ◯bigcirc ∙bullet ‡ddagger ≀wr ⨿amalg &And ⟵longleftarrow ⇐Leftarrow ⟸Longleftarrow ⟶longrightarrow ⇒Rightarrow ⟹Longrightarrow ↔leftrightarrow ⟷longleftrightarrow ⇔Leftrightarrow ⟺Longleftrightarrow ↦mapsto ⟼longmapsto ↗nearrow ↩hookleftarrow ↪hookrightarrow ↘searrow ↼leftharpoonup ⇀rightharpoonup ↙swarrow ↽leftharpoondown ⇁rightharpoondown ↖nwarrow ⇌rightleftharpoons ≮nless ⪇lneq ≨lneqq@lvertneqq ⋦lnsim ⪉lnapprox ⊀nprec ⋠npreceq ⋨precnsim ⪹precnapprox ≁nsim ∤nmid@nshortmid ⊬nvdash ⊭nvDash ⋪ntriangleleft ⋬ntrianglelefteq ⊊subsetneq@varsubsetneq ⫋subsetneqq@varsubsetneqq ≯ngtr ⪈gneq ≩gneqq@gvertneqq ⋧gnsim ⪊gnapprox ⊁nsucc ⋡nsucceq ⋩succnsim ⪺succnapprox ≆ncong ∦nparallel@nshortparallel ⊯nVDash ⋫ntriangleright ⋭ntrianglerighteq ⊋supsetneq@varsupsetneq ⫌supsetneqq@varsupsetneqq ⊮nVdash ⪵precneqq ⪶succneqq ⊴unlhd ⊵unrhd ↚nleftarrow ↛nrightarrow ⇍nLeftarrow ⇏nRightarrow ↮nleftrightarrow ⇎nLeftrightarrow △vartriangle@bigtriangleup ≦leqq ⩽leqslant ⪕eqslantless ≲lesssim ⪅lessapprox ≊approxeq ⋖lessdot ⋘lll ≶lessgtr ⋚lesseqgtr ⪋lesseqqgtr ≑Doteq ≓risingdotseq ≒fallingdotseq ∽backsim ⋍backsimeq ⫅subseteqq ⋐Subset ⊏sqsubset ≼preccurlyeq ⋞curlyeqprec ≾precsim ⪷precapprox ⊲vartriangleleft ⊨vDash@models ⊪Vvdash ≏bumpeq ≎Bumpeq ≧geqq ⩾geqslant ⪖eqslantgtr ≳gtrsim ⪆gtrapprox ⋗gtrdot ⋙ggg ≷gtrless ⋛gtreqless ⪌gtreqqless ≖eqcirc ≗circeq ≜triangleq ≈approx@thickapprox ⫆supseteqq ⋑Supset ⊐sqsupset ≽succcurlyeq ⋟curlyeqsucc ≿succsim ⪸succapprox ⊳vartriangleright ⊩Vdash ≬between ⋔pitchfork ◀blacktriangleleft ∴therefore ∍backepsilon ▶blacktriangleright ∵because ≂eqsim ∔dotplus ∖setminus@smallsetminus ⋒Cap ⋓Cup ⩞doublebarwedge ⊟boxminus ⊞boxplus ⋇divideontimes ⋉ltimes ⋊rtimes ⋋leftthreetimes ⋌rightthreetimes ⋏curlywedge ⋎curlyvee ⊝circleddash ⊛circledast ⋅cdot@centerdot ⊺intercal ⊠boxtimes ⇢dashrightarrow ⇠dashleftarrow ⇇leftleftarrows ⇆leftrightarrows ⇚Lleftarrow ↞twoheadleftarrow ↢leftarrowtail ↫looparrowleft ⇋leftrightharpoons ↶curvearrowleft ↺circlearrowleft ↰Lsh ⇈upuparrows ↿upharpoonleft ⇃downharpoonleft ⊶origof ⊷imageof ⊸multimap ↭leftrightsquigarrow ⇉rightrightarrows ⇄rightleftarrows ↠twoheadrightarrow ↣rightarrowtail ↬looparrowright ↷curvearrowright ↻circlearrowright ↱Rsh ⇊downdownarrows ↾upharpoonright ⇂downharpoonright ⇝rightsquigarrow ⇛Rrightarrow + −/- ∘circ ÷div ±pm ×times ∩cap ∪cup ∧wedge ∨vee = : ≅cong ≥geq ←leftarrow > ∈in ⊂subset ⊃supset ⊆subseteq ⊇supseteq ⊈nsubseteq@nsubseteqq ⊉nsupseteq@nsupseteqq ≤leq < →rightarrow ≱ngeq@ngeqq@ngeqslant ≰nleq@nleqq@nleqslant ⊼barwedge ⊻veebar ⊙odot ⊕oplus ⊗otimes ⊘oslash ⊚circledcirc ⊡boxdot ▽bigtriangledown †dagger ⋄diamond ⋆star ◃triangleleft ▹triangleright ↑uparrow ⇑Uparrow ↓downarrow ⇓Downarrow ↕updownarrow ⇕Updownarrow ∐coprod ⋁bigvee ⋀bigwedge ⨄biguplus ⋂bigcap ⋃bigcup ∫int ∬iint ∭iiint ∏prod ∑sum ⨂bigotimes ⨁bigoplus ⨀bigodot ∮oint ∯oiint ∰oiiint ⨆bigsqcup …ldots ⋱ddots',
    '⋯cdots'
  );
  add('mo largeop="false"', '∫smallint');
  add(
    'mo lspace="0em" mathvariant="normal" rspace="0em"',
    '',
    '⟦llbracket ⟧rrbracket ⦃lBrace ⦄rBrace'
  );
  add('mo mathvariant="normal"', '′prime', '∉notin ∌notni ≠neq');
  add('mo separator="true"', '.ldotp ⋅cdotp , ;');
  add(
    'mo stretchy="false"',
    '⎱rmoustache ⎰lmoustache ⟯rgroup ⟮lgroup ⟨langle ∣lvert ∥lVert ? ! ⟩rangle {{ }} [ ] ( ) ⌊lfloor ⌋rfloor ⌈lceil ⌉rceil'
  );
  add('mtext', '', 'KaTeX:KaTeX LaTeX:LaTeX TeX:TeX ©copyright');
  const text = withoutPrototype({
    mo: tokens('…ldots'),
    mtext: tokens(
      "0 1 2 3 4 5 6 7 8 9 ! ## $textdollar %% && ( ) * + , - : ; < = > ? A B C D E F G H I J K KaTeX:KaTeX L LaTeX:LaTeX M N O P Q R S T TeX:TeX U V W X Y Z [ \\textbackslash ] ^textasciicircum __ a b c d e f g h i j k l m n o p q r s t u v w x y z {{ | }} ~textasciitilde £textsterling ¥yen §S ©copyright ®circledR@textregistered °textdegree ¶P ÆAE ØO ßss æae øo ıi ŒOE œoe ȷj –textendash —textemdash ‘textquoteleft ’/' “textquotedblleft ”textquotedblright †dag ‡ddag ∥textbardbl ⋮varvdots ✓checkmark ✠maltese"
    ),
  });
  const commonSpaces = {
    'mspace linebreak="newline"': withoutPrototype({ '': '\\\\' }),
    'mspace width="0.5em"': withoutPrototype({ '': '\\enspace' }),
    'mspace width="1em"': withoutPrototype({ '': '\\quad' }),
    'mspace width="2em"': withoutPrototype({ '': '\\qquad' }),
  };
  const spaces: MathmlTexModes<MathmlTexByText> = withoutPrototype({
    math: withoutPrototype({
      ...commonSpaces,
      mspace: withoutPrototype({ '': '\\allowbreak' }),
      mtext: tokens(
        '\u00A0space-char \u2005> \u2005\u200A:; \u2005\u2063:negthickspace \u2009, \u2009\u2063:! \u200Amkern1mu \u200A\u2063:mkern-1mu \u205F\u2063:negmedspace'
      ),
    }),
    text: withoutPrototype({
      ...commonSpaces,
      'mspace width="-0.277em"': withoutPrototype({ '': '\\negthickspace' }),
      mtext: tokens(
        '\u00A0space-char \u2005> \u2005\u200A:; \u2009, \u2009\u2063:! \u205F\u2063:negmedspace'
      ),
    }),
  });
  const accents: MathmlTexModes<MathmlTexByText> = withoutPrototype({
    math: withoutPrototype({
      'mover accent="true">mo': tokens(
        '^hat ~tilde ¨ddot@" ¸c ˆ^ ˇcheck@v ˉbar@= ˊacute@\' ˋgrave@` ˘breve@u ˙dot@. ˚mathring@r ˜~ ˝H ⃗vec ◯textcircled'
      ),
      'mover accent="true">mo stretchy="true"': tokens(
        '^widehat undefined:overlinesegment ~widetilde ˇwidecheck ‾overline ←overleftarrow →overrightarrow ↔overleftrightarrow ↼overleftharpoon ⇀overrightharpoon ⇒Overrightarrow ⏠overgroup'
      ),
      'mover>mo stretchy="true"': tokens('⏞overbrace'),
      'munder accentunder="true">mo stretchy="true"': tokens(
        'undefined:underlinesegment ~utilde ‾underline ←underleftarrow →underrightarrow ↔underleftrightarrow ⏡undergroup'
      ),
      'munder>mo stretchy="true"': tokens('⏟underbrace'),
    }),
    text: withoutPrototype({
      'mover accent="true">mo': tokens(
        '¨" ¸c ˆ^ ˇv ˉ= ˊ\' ˋ` ˘u ˙. ˚r ˜~ ˝H ◯textcircled'
      ),
      'munder accentunder="true">mo stretchy="true"': tokens(
        '‾underline@underbar'
      ),
    }),
  });
  const arrows: MathmlTexByText = withoutPrototype({
    'mo minsize="3.0em" stretchy="true"': tokens(
      '=xlongequal ←xleftarrow →xrightarrow ↔xleftrightarrow ↞xtwoheadleftarrow ↠xtwoheadrightarrow ↦xmapsto ↩xhookleftarrow ↪xhookrightarrow ↼xleftharpoonup ↽xleftharpoondown ⇀xrightharpoonup ⇁xrightharpoondown ⇄xtofrom@xrightleftarrows ⇋xleftrightharpoons@xleftequilibrium ⇌xrightleftharpoons@xrightequilibrium ⇐xLeftarrow ⇒xRightarrow ⇔xLeftrightarrow'
    ),
  });
  const delimiters = tokens(
    '( ) / < > [ \\backslash ] {{ | }} ↑uparrow ↓downarrow ↕updownarrow ⇑Uparrow ⇓Downarrow ⇕Updownarrow ∣lvert ∥lVert ⌈lceil ⌉rceil ⌊lfloor ⌋rfloor ⎰lmoustache ⎱rmoustache ⟨langle ⟩rangle ⟮lgroup ⟯rgroup'
  );
  const classes: MathmlTexBySignature = withoutPrototype({
    mo: '\\mathrel',
    'mo lspace="0.22em" rspace="0.22em"': '\\mathbin',
    'mo lspace="0em" rspace="0.17em"': '\\mathpunct',
    'mo lspace="0em" rspace="0em"': '\\mathopen',
  });
  const padding: MathmlTexBySignature = withoutPrototype({
    mpadded: '\\mathinner',
    'mpadded class="vcenter"': '\\vcenter',
    'mpadded depth="0px" height="0px"': '\\smash',
    'mpadded depth="0px" height="0px">mphantom': '\\hphantom',
    'mpadded lspace="-0.5width" width="0px"': '\\mathclap',
    'mpadded lspace="-0.5width" width="0px">mtext': '\\clap',
    'mpadded lspace="-1width" width="0px"': '\\mathllap',
    'mpadded lspace="-1width" width="0px">mtext': '\\llap',
    'mpadded width="0px"': '\\mathrlap',
    'mpadded width="0px">mphantom': '\\vphantom',
    'mpadded width="0px">mtext': '\\rlap',
    mphantom: '\\phantom',
  });
  const enclosures: MathmlTexBySignature = withoutPrototype({
    'menclose notation="actuarial">mstyle displaystyle="false" scriptlevel="0">mtext':
      '\\angl',
    'menclose notation="box">mstyle displaystyle="false" scriptlevel="0">mstyle displaystyle="false" scriptlevel="0">mstyle displaystyle="true" scriptlevel="0"':
      '\\boxed',
    'menclose notation="box">mstyle displaystyle="false" scriptlevel="0">mtext':
      '\\fbox',
    'menclose notation="downdiagonalstrike"': '\\bcancel',
    'menclose notation="horizontalstrike"': '\\sout',
    'menclose notation="phasorangle"': '\\phase',
    'menclose notation="updiagonalstrike downdiagonalstrike"': '\\xcancel',
    'menclose notation="updiagonalstrike"': '\\cancel',
  });
  const sizes: Record<string, string> = Object.create(null);
  for (const [index, name] of [
    'textstyle',
    'scriptstyle',
    'scriptscriptstyle',
    'displaystyle',
  ].entries()) {
    sizes[`mstyle displaystyle="${index === 3}" scriptlevel="${index % 3}"`] =
      `\\${name}`;
  }
  for (const pair of '0.5:tiny 0.6:sixptsize 0.7:scriptsize 0.8:footnotesize 0.9:small 1.2:large 1.44:Large 1.728:LARGE 1:normalsize 2.074:huge 2.488:Huge'.split(
    ' '
  )) {
    const [size, name] = pair.split(':');
    sizes[`mstyle mathsize="${size}em"`] = `\\${name}`;
  }
  const fonts: Record<string, MathmlTexPick> = withoutPrototype({
    mi: '\\mathord',
    mtext: '\\text',
    'mi mathvariant="bold"': ['\\mathbf', '\\boldsymbol', '\\bm'],
    'mi mathvariant="script"': ['\\mathcal', '\\mathscr'],
  });
  function variants(tag: string, values: string) {
    for (const pair of values.split(' ')) {
      const [variant, name] = pair.split(':');
      fonts[`${tag} mathvariant="${variant}"`] = `\\${name}`;
    }
  }
  const common =
    'double-struck:mathbb fraktur:mathfrak monospace:mathtt sans-serif:mathsf sans-serif-italic:mathsfit';
  variants('mi', `${common} bold-italic:boldsymbol normal:mathrm`);
  variants('mn', `${common} bold:mathbf italic:mathit script:mathcal`);
  variants(
    'mtext',
    'bold:textbf italic:textit monospace:texttt sans-serif:textsf'
  );
  const delimiterSizes: Record<string, MathmlTexPick> = withoutPrototype({
    'mo fence="true"': ['\\right', '\\left'],
    'mo fence="true" lspace="0.05em" rspace="0.05em"': '\\middle',
  });
  for (const [size, name] of Object.entries({
    1.2: 'big',
    1.8: 'Big',
    2.4: 'bigg',
    3: 'Bigg',
  })) {
    const attrs = `maxsize="${size}em" minsize="${size}em" stretchy="true"`;
    delimiterSizes[`mo fence="false" ${attrs}`] = `\\${name}`;
    delimiterSizes[`mo fence="true" ${attrs}`] = `\\${name}l`;
  }
  const operators: Record<string, boolean> = Object.create(null);
  const operatorNames: Record<string, string> = Object.create(null);
  const register = (names: string, display: boolean, signature?: string) => {
    for (const label of names.split(' ')) {
      const name = label.replace('\u2009', '');
      const tex = `\\${name}`;
      operators[tex] = display;
      if (signature) {
        operatorNames[name] = tex;
        math[signature][label] = tex;
      }
    }
  };
  register(
    'arccos arcctg arcsin arctan arctg arg ch cos cosec cosh cot cotg coth csc ctg cth deg dim exp hom ker lg ln log sec sh sin sinh tan tanh tg th',
    false,
    'mi'
  );
  register('Pr det gcd inf lim max min sup', true, 'mi');
  register(
    'arg\u2009max arg\u2009min inj\u2009lim lim\u2009inf lim\u2009sup proj\u2009lim',
    true,
    'mi mathvariant="normal"'
  );
  register(
    'bigcap bigcup bigodot bigoplus bigotimes bigsqcup biguplus bigvee bigwedge coprod prod smallint sum',
    true
  );
  register('iiint iint int oiiint oiint oint', false);
  return {
    operatorNames,
    math,
    text,
    symbols,
    spaces,
    accents,
    arrows,
    delimiters,
    classes,
    padding,
    enclosures,
    sizes,
    fonts,
    delimiterSizes,
    operators,
  };
};
export const tables =
  /*#__PURE__*/
  once(buildTables);
export const MATHML_TEX_ASCII_ITSELF =
  '!"()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]`abcdefghijklmnopqrstuvwxyz|';
export const MATHML_TEX_ARROW_LABEL_SIGNATURE =
  'mpadded lspace="0.3em" width="+0.6em"';
export const MATHML_TEX_STYLE_EM_SCALES: Readonly<Record<string, number>> =
  withoutPrototype({
    '\\displaystyle': 1,
    '\\scriptscriptstyle': 2,
    '\\scriptstyle': 1.42857143,
    '\\textstyle': 1,
  });

export const environments =
  /*#__PURE__*/
  once(() => {
    const result: Record<string, MathmlTexEnvironment> = Object.create(null);
    const glue = 'mtd class="mtr-glue"';
    const add = (
      name: string,
      table: string,
      cell: string,
      open = '',
      close = '',
      argument: MathmlTexEnvironment['argument'] = '',
      display = false,
      leads = false,
      numbered = false
    ) => {
      result[name] = withoutPrototype({
        argument,
        cell,
        close,
        display,
        glue: numbered ? [[glue], [glue, 'mtd class="mml-eqn-num"']] : [[], []],
        leads,
        open,
        others: [],
        table,
      });
    };
    const matrix =
      'mtable columnalign="center" columnspacing="1em" rowspacing="0.16em"';
    const inlineCell = 'mtd>mstyle displaystyle="false" scriptlevel="0"';
    add('Bmatrix', matrix, inlineCell, '{', '}');
    const diagram =
      'mtable columnalign="center" columnspacing="0.5em" rowspacing="0.25em"';
    const displayCell = 'mtd>mstyle displaystyle="true" scriptlevel="0"';
    add('CD', diagram, displayCell, '', '', '', true);
    add('Vmatrix', matrix, inlineCell, '∥', '∥');
    const aligned =
      'mtable columnalign="right left" columnspacing="0em 1em" rowspacing="0.25em"';
    add('align', aligned, displayCell, '', '', '', true, true, true);
    add('align*', aligned, displayCell, '', '', '', true, true);
    const pairs =
      'mtable columnalign="right left" columnspacing="0em" rowspacing="0.25em"';
    add('alignat', pairs, displayCell, '', '', 'pairs', true, true, true);
    add('alignat*', pairs, displayCell, '', '', 'pairs', true, true);
    add('aligned', aligned, displayCell, '', '', '', false, true);
    add('alignedat', pairs, displayCell, '', '', 'pairs', false, true);
    add('array', matrix, inlineCell, '', '', 'columns');
    add('bmatrix', matrix, inlineCell, '[', ']');
    const cases =
      'mtable columnalign="left" columnspacing="1em" rowspacing="0.36em"';
    add('cases', cases, inlineCell, '{');
    add('darray', matrix, displayCell, '', '', 'columns');
    add('dcases', cases, displayCell, '{');
    add('drcases', cases, displayCell, '', '}');
    const equation = 'mtable columnspacing="1em" rowspacing="0.16em"';
    add('equation', equation, displayCell, '', '', '', true, false, true);
    add('equation*', equation, displayCell, '', '', '', true);
    const gather =
      'mtable columnalign="center" columnspacing="0em" rowspacing="0.25em"';
    add('gather', gather, displayCell, '', '', '', true, false, true);
    add('gather*', gather, displayCell, '', '', '', true);
    add('gathered', gather, displayCell);
    add('matrix', matrix, inlineCell);
    add('pmatrix', matrix, inlineCell, '(', ')');
    add('rcases', cases, inlineCell, '', '}');
    const smallMatrix =
      'mstyle scriptlevel="1">mtable columnspacing="0.2778em" rowspacing="0.1em"';
    const smallCell = 'mtd>mstyle displaystyle="false" scriptlevel="1"';
    add('smallmatrix', smallMatrix, smallCell);
    add('split', pairs, displayCell, '', '', '', true, true);
    const subarray =
      'mstyle scriptlevel="1">mtable columnalign="center" columnspacing="1em" rowspacing="0.1em"';
    add('subarray', subarray, smallCell, '', '', 'columns');
    add('vmatrix', matrix, inlineCell, '∣', '∣');
    return result;
  });
