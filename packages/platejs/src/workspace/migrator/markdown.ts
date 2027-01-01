import { decodeHtmlXmlEntities } from './markup';
import { reportThreat, stripControlChars } from './policy';
import type { MigrationLog } from './types';

/** Names that only a machine in the same network knows. */
const LOCAL_NAME =
  /^(?:localhost|instance-data)$|\.(?:localhost|local|internal)$/;
/** Loopback, link-local, unique local, and IPv4 inside of IPv6. */
const LOCAL_IPV6 = /^(?:::1?$|fe[89ab]|f[cd]|::ffff:)/;

function isPrivateIpv4([a, b, c, d]: readonly number[]): boolean {
  return (
    Math.max(a, b, c, d) > 255 ||
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}
/** Whether a host is empty, private, or an address in a form that hides which one it is. */
export function isPrivateOrBlockedHostLiteral(host: string): boolean {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/^\[(.*)\]$/, '$1');
  if (!name || LOCAL_NAME.test(name)) return true;
  if (name.includes(':')) return LOCAL_IPV6.test(name);
  if (/^(?:0x[\da-f]+|\d+)$/.test(name)) return true;
  const isIpv4 = /^\d+(?:\.\d+){3}$/.test(name);
  return isIpv4 && isPrivateIpv4(name.split('.').map(Number));
}

/** Whether a link may stay, and its text without hidden characters. */
export type UrlSafetyCheck = Readonly<{
  kind: 'allowed' | 'blocked-scheme' | 'blocked-ssrf' | 'relative';
  normalized: string;
}>;

/** Decides whether a link may stay. Only web and mail links with a public host do, and links without a scheme. */
export function classifyUrlSafety(rawUrl: string): UrlSafetyCheck {
  const normalized = stripControlChars(decodeHtmlXmlEntities(rawUrl))
    .replaceAll(' ', '')
    .trim();
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(normalized)?.[0].toLowerCase();
  if (normalized.startsWith('//')) {
    return { kind: 'blocked-scheme', normalized };
  }
  if (!scheme) return { kind: 'relative', normalized };
  if (scheme === 'mailto:') return { kind: 'allowed', normalized };
  if (!/^https?:$/.test(scheme) || !URL.canParse(normalized)) {
    return { kind: 'blocked-scheme', normalized };
  }
  const { hostname, password, username } = new URL(normalized);
  const isPrivate =
    username || password || isPrivateOrBlockedHostLiteral(hostname);
  return { kind: isPrivate ? 'blocked-ssrf' : 'allowed', normalized };
}

/** An escape, a code span, or backticks without an end. Only the second has group 2. */
const CODE_SPAN = /\\[^]|(`+)(?!`)(?:([^]*?[^`])\1(?!`))?/g;

/** Changes the text of a Markdown file, but not its code. */
export function mapMarkdownProseOnly(
  markdown: string,
  transformProse: (prose: string) => string
): string {
  let fence = '';
  // A code span can start on one line and end on a later one. Behind such a start, backticks prove nothing until the
  // paragraph ends, so all of it counts as text.
  let isLoose = false;
  const lines = markdown.split('\n').map((line) => {
    const [, marker = '', rest = ''] =
      /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      if (marker.startsWith(fence) && !rest.trim()) fence = '';
      return line;
    }
    if (marker && !(marker.startsWith('`') && rest.includes('`'))) {
      fence = marker;
      isLoose = false;
      return line;
    }
    if (!line.trim()) isLoose = false;
    const wasLoose = isLoose;
    let [out, at] = ['', 0];
    for (const { 0: found, 1: ticks, 2: code, index } of line.matchAll(
      CODE_SPAN
    )) {
      if (ticks && code === undefined) isLoose = true;
      if (code === undefined || wasLoose) continue;
      out += transformProse(line.slice(at, index)) + found;
      at = index + found.length;
    }
    return out + transformProse(line.slice(at));
  });
  return lines.join('\n');
}

export const escapeMarkdownTextFromHtml = (text: string): string =>
  text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** HTML that runs or loads something, and any tag with an event handler. */
const ACTIVE_HTML = [
  /<(script|iframe|object|embed|svg|math|style)\b[^>]*>[^]*?<\/\1\s*>/gi,
  /<(?:script|iframe|object|embed|svg|math|style|meta)\b[^>]*>/gi,
  /<[a-z][^>]*\bon[a-z]+\s*=[^>]*>/gi,
];
const AUTOLINK = /<([a-z][a-z\d+.-]*:[^>\s]+)>/gi;
/** A link with its title. The label is missing when it has brackets of its own. */
const INLINE_LINK =
  /(?:(!?)\[([^\]]*))?\]\(\s*(<[^>]+>|[^)\s]+)(?:\s[^)]*)?\)/g;
const LINK_DEFINITION = /^([ \t]{0,3}\[[^\]]+\]:[ \t]*)(<[^>]+>|\S+)/gm;
/** A link target without its angle brackets. */
export const unwrapTarget = (target: string): string =>
  target.replace(/^<(.*)>$/, '$1');

/** Takes scripts and unsafe links out of a note, and collects the images that are on other servers. */
export function sanitizeMarkdownXssAndLinks(
  markdown: string,
  sourcePath: string,
  log: MigrationLog,
  externalUrls: Set<string>
): string {
  const counts = { ssrf: 0, xss: 0 };
  const drop = () => {
    counts.xss += 1;
    return '';
  };
  const refuse = (url: string): 'ssrf' | 'xss' | null => {
    const { kind } = classifyUrlSafety(url);
    if (kind === 'allowed' || kind === 'relative') return null;
    const threat = kind === 'blocked-ssrf' ? 'ssrf' : 'xss';
    counts[threat] += 1;
    return threat;
  };
  const cleaned = mapMarkdownProseOnly(markdown, (prose) => {
    const withoutHtml = ACTIVE_HTML.reduce(
      (text, pattern) => text.replaceAll(pattern, drop),
      prose
    );
    return withoutHtml
      .replaceAll(AUTOLINK, (all, url: string) => (refuse(url) ? '' : all))
      .replaceAll(
        INLINE_LINK,
        (all, bang: string, label: string | undefined, target: string) => {
          const url = unwrapTarget(target);
          if (refuse(url)) return bang ? '' : (label ?? ']');
          const { kind, normalized } = classifyUrlSafety(url);
          if (bang && kind === 'allowed' && /^https?:/i.test(normalized)) {
            externalUrls.add(normalized);
          }
          return all;
        }
      )
      .replaceAll(LINK_DEFINITION, (all, prefix: string, target: string) => {
        const threat = refuse(unwrapTarget(target));
        if (!threat) return all;
        return `${prefix}#blocked-${threat === 'xss' ? 'unsafe' : 'ssrf'}-url`;
      });
  });
  reportThreat(
    log,
    {
      action: 'stripped',
      category: 'xss',
      code: 'migration-xss-stripped',
      count: counts.xss,
      sourcePath,
    },
    `Stripped ${counts.xss} active script, event handler, or disallowed URL scheme payload(s).`
  );
  reportThreat(
    log,
    {
      action: 'stripped',
      category: 'ssrf',
      code: 'migration-ssrf-url-blocked',
      count: counts.ssrf,
      sourcePath,
    },
    `Blocked ${counts.ssrf} private, loopback, or metadata remote URL(s).`
  );
  return cleaned;
}
