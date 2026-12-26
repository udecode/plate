// KaTeX's lexer: `\verb*` takes any delimiter, `\verb` any but a letter or `*`.
const TEX_TOKEN =
  /\\verb\*([^])(.*?)\1|\\verb([^*a-zA-Z])(.*?)\3|\\[A-Za-z]+|\\.|[{}|$]/g;
const TEXT_MODE_COMMAND =
  /^\\(?:text(?:bf|it|md|normal|rm|sf|tt|up)?|emph|hbox)$/;
// Commands whose braced arguments KaTeX reads in the surrounding math mode.
const MATH_MODE_COMMAND =
  /^\\(?:[cdt]?frac|[dt]?binom|sqrt|(?:over|under)(?:line|brace|set)|wide(?:hat|tilde)|hat|tilde|bar|vec|dot|ddot|stackrel|boxed|math(?:bb|bf|cal|frak|it|rm|sf|tt)|boldsymbol|operatorname|textcolor)$/;
const VERB_DELIMITERS = ['!', '+', '=', ':', ';', '/', '@', '#'];

type TexMode = 'math' | 'nested-math' | 'text' | 'unknown';

const groupMode = (
  mode: TexMode,
  owner: string | undefined,
  carried: boolean
): TexMode => {
  if (owner === undefined) return mode === 'nested-math' ? 'math' : mode;
  if (mode === 'unknown') return 'unknown';
  if (TEXT_MODE_COMMAND.test(owner)) return carried ? 'unknown' : 'text';

  return MATH_MODE_COMMAND.test(owner) && mode !== 'text' ? 'math' : 'unknown';
};

// `\vert` and `\Vert` are the symbols `|` and `\|` draw in math mode, and
// `\textbar` the one `|` draws in text mode, where `{}` keeps the space after
// it. Text mode has no `\|`. A `|` makes the math unwritable where the writer
// cannot tell how KaTeX reads it, as in an argument of a command missing from
// the lists above, or where it has no escape, as in `\verb` text.
// `\verb|...|` only needs another delimiter.
export const escapeTexPipes = (value: string): string | null => {
  const groups: Array<{ mode: TexMode; owner?: string }> = [];
  let previous = { end: 0, token: '' };
  let closedOwner: string | undefined;
  let writable = true;
  const escaped = value.replace(
    TEX_TOKEN,
    (
      token: string,
      starredDelimiter: string | undefined,
      starredBody: string | undefined,
      verbDelimiter: string | undefined,
      verbBody: string | undefined,
      offset: number
    ) => {
      const delimiter = starredDelimiter ?? verbDelimiter;
      const body = starredBody ?? verbBody ?? '';
      const mode = groups.at(-1)?.mode ?? 'math';
      const gap = value.slice(previous.end, offset);
      const before = previous.token;

      previous = { end: offset + token.length, token };
      if (
        token === '\\verb' ||
        (TEXT_MODE_COMMAND.test(token) &&
          !/^\s*\{/.test(value.slice(offset + token.length)))
      ) {
        writable = false;
      }
      if (token === '{') {
        // An unbraced argument can sit between a command and its braced one,
        // as in `\frac a{b}` or `\sqrt[3]{x}`, and a sub- or superscript group
        // is no command's argument.
        const script = /[_^]\s*$/.test(gap);
        const carried = !script && before === '}' && !gap.trim();
        const owner = script
          ? undefined
          : /^\\[A-Za-z]+$/.test(before)
            ? before
            : carried
              ? closedOwner
              : undefined;

        groups.push({ mode: groupMode(mode, owner, carried), owner });

        return token;
      }
      if (token === '}') {
        closedOwner = groups.pop()?.owner;

        return token;
      }
      if (token === '$' || token === '\\(' || token === '\\)') {
        if (mode === 'nested-math') groups.pop();
        else if (mode === 'text') groups.push({ mode: 'nested-math' });

        return token;
      }
      if (token === '|' || token === '\\|') {
        // `\char` reads the character after a backtick as its code, which a
        // rewrite would change.
        const operand = value[offset - 1] === '`';

        if (!operand && (mode === 'math' || mode === 'nested-math')) {
          return token === '|' ? '\\vert ' : '\\Vert ';
        }
        if (!operand && mode === 'text' && token === '|') return '\\textbar{}';
        writable = false;

        return token;
      }
      if (delimiter === undefined) return token;
      if (body.includes('|')) writable = false;
      if (delimiter !== '|') return token;

      const free = VERB_DELIMITERS.find((char) => !body.includes(char));

      if (!free) {
        writable = false;

        return token;
      }

      return `${token.slice(0, token.indexOf('|'))}${free}${body}${free}`;
    }
  );

  return writable ? escaped : null;
};
