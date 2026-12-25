const ICON_LIBRARY_PACKAGES: Record<string, string> = {
  hugeicons: '@hugeicons/core-free-icons',
  lucide: 'lucide-react',
  phosphor: '@phosphor-icons/react',
  remixicon: '@remixicon/react',
  tabler: '@tabler/icons-react',
};

const ICON_PLACEHOLDER_IMPORT_REGEX =
  /import\s*\{\s*IconPlaceholder\s*\}\s*from\s*['"]@\/components\/icon-placeholder['"];?\n?/;
const ICON_LIBRARY_ATTR_REGEX =
  /[ \t]*(?:lucide|tabler|hugeicons|phosphor|remixicon)="[^"]*"/g;

/**
 * Quote- and brace-aware scanner for `<IconPlaceholder ... />` tags so arrow
 * functions inside JSX props (e.g. `onClick={() => ...}`) never truncate the tag.
 */
function replaceIconPlaceholderTags(
  content: string,
  replacer: (fullMatch: string, attrsBlock: string, closing: string) => string
): string {
  const marker = '<IconPlaceholder';
  let result = '';
  let cursor = 0;

  while (cursor < content.length) {
    const start = content.indexOf(marker, cursor);
    if (start === -1) {
      result += content.slice(cursor);
      break;
    }

    const afterName = content[start + marker.length];
    if (afterName && /[A-Za-z0-9_$]/.test(afterName)) {
      result += content.slice(cursor, start + marker.length);
      cursor = start + marker.length;
      continue;
    }

    result += content.slice(cursor, start);

    let i = start + marker.length;
    let braceDepth = 0;
    let inQuote: string | null = null;
    let tagEnd = -1;
    let closing = '/>';

    while (i < content.length) {
      const ch = content[i];

      if (inQuote) {
        if (ch === '\\' && i + 1 < content.length) {
          i += 2;
          continue;
        }
        if (ch === inQuote) {
          inQuote = null;
        }
        i += 1;
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        inQuote = ch;
        i += 1;
        continue;
      }

      if (ch === '{') {
        braceDepth += 1;
        i += 1;
        continue;
      }

      if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        i += 1;
        continue;
      }

      if (braceDepth === 0) {
        if (ch === '/' && content[i + 1] === '>') {
          tagEnd = i + 2;
          closing = '/>';
          break;
        }
        if (ch === '>') {
          tagEnd = i + 1;
          closing = '>';
          break;
        }
      }

      i += 1;
    }

    if (tagEnd === -1) {
      throw new Error(
        `Unterminated <IconPlaceholder> JSX tag near offset ${start}.`
      );
    }

    const fullMatch = content.slice(start, tagEnd);
    const attrsBlock = content.slice(
      start + marker.length,
      tagEnd - closing.length
    );
    result += replacer(fullMatch, attrsBlock, closing);
    cursor = tagEnd;
  }

  return result;
}

export function transformIcons(content: string, iconLibrary: string): string {
  if (!content.includes('IconPlaceholder')) {
    return content;
  }

  const pkg = ICON_LIBRARY_PACKAGES[iconLibrary];
  if (!pkg) {
    throw new Error(
      `Unsupported iconLibrary "${iconLibrary}" for IconPlaceholder transform. Supported: ${Object.keys(ICON_LIBRARY_PACKAGES).join(', ')}.`
    );
  }

  const iconNames = new Set<string>();
  const attrPattern = new RegExp(`\\b${iconLibrary}="([^"]+)"`);
  let out = replaceIconPlaceholderTags(
    content,
    (fullMatch, attrsBlock, closing) => {
      const match = attrPattern.exec(attrsBlock);
      if (!match?.[1]) {
        throw new Error(
          `IconPlaceholder element is missing "${iconLibrary}" attribute: ${fullMatch}`
        );
      }
      iconNames.add(match[1]);
      const rest = attrsBlock.replace(ICON_LIBRARY_ATTR_REGEX, '');
      const normalizedRest = rest.trim() === '' ? ' ' : rest;

      if (iconLibrary === 'hugeicons') {
        const hasStrokeWidth = /\bstrokeWidth=/.test(rest);
        const strokeProp = hasStrokeWidth ? '' : ' strokeWidth={2}';
        return `<HugeiconsIcon icon={${match[1]}}${strokeProp}${normalizedRest}${closing}`;
      }

      return `<${match[1]}${normalizedRest}${closing}`;
    }
  );

  if (ICON_PLACEHOLDER_IMPORT_REGEX.test(out)) {
    const sortedIcons = [...iconNames].sort().join(', ');
    let replacement = '';
    if (sortedIcons.length > 0) {
      replacement =
        iconLibrary === 'hugeicons'
          ? `import { HugeiconsIcon } from '@hugeicons/react';\nimport { ${sortedIcons} } from '${pkg}';\n`
          : `import { ${sortedIcons} } from '${pkg}';\n`;
    }
    out = out.replace(ICON_PLACEHOLDER_IMPORT_REGEX, replacement);
  }

  if (out.includes('IconPlaceholder')) {
    throw new Error(
      `Unresolved IconPlaceholder remained after transforming for iconLibrary "${iconLibrary}".`
    );
  }

  return out;
}
