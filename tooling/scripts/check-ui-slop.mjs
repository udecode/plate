import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  BORDER_FIX_HINT,
  EDITOR_MOTION_CLASS_RULES,
  EDITOR_MOTION_CODE_RULES,
  EDITOR_MOTION_CSS_RULES,
  extractClassLiterals,
  findCurvedSingleSideBorderInClasses,
} from './check-ui-slop-classes.mjs';
import {
  EDITOR_CONTENT_WHITESPACE_FIX_HINT,
  EDITOR_STATIC_WHITESPACE_FIX_HINT,
  extractBalancedProp,
  findJsxOpeningTags,
  findPlateAiIconBackgroundWrappers,
  getDirectPlateStaticTagNames,
  hasDisableDefaultStylesEnabled,
  lineNumberAt,
  splitVariant,
  stripJsCommentsPreserveLines,
  tagHasPreservedWhitespace,
} from './check-ui-slop-jsx.mjs';
import { findVoidChildrenInFlexGapContainers } from './check-ui-slop-void-flex.mjs';
import { MATERIALIZED_PRIVATE_APP_RE } from './private-files.mjs';

export { findCurvedSingleSideBorderInClasses };

const SCAN_ROOTS = [
  'apps/www/src',
  'apps/browser-harness/src',
  'private-apps/space/src',
  'private-apps/space/apps/web/src',
  'private-apps/paper/src',
  'private-apps/agent/src',
];

const SKIP_DIRS = new Set([
  '__registry__',
  '.next',
  'dist',
  'generated',
  'node_modules',
]);

// Upstream shadcn style sheets synced verbatim by sync-shadcn.
const SKIP_STYLE_SHEET_RE =
  /^apps\/www\/src\/registry\/styles\/style-[^/]+\.css$/;

const SOURCE_EXT_RE = /\.(?:[cm]?tsx?|css)$/;
const TEST_FILE_RE = /\.(?:spec|test)\.[cm]?tsx?$/;

const BANNED_ICON_SPECIFIER_RE =
  /^(?:Sparkles?(?:Icon)?|Wand(?:2|Sparkles)?(?:Icon)?)$/;

const BANNED_ICON_STRING_RE =
  /['"`](?:Sparkles?(?:Icon)?|Sparkles01Icon|IconSparkles|Wand(?:2|Sparkles)?(?:Icon)?|MagicWand(?:01)?Icon|IconWand|RiSparkling[A-Za-z0-9]*|RiMagic[A-Za-z0-9]*)['"`]/g;

const BANNED_JSX_TAG_RE =
  /<(Sparkles?(?:Icon)?|Wand(?:2|Sparkles)?(?:Icon)?)(?=[\s/>])/g;

const IMPORT_BLOCK_RE =
  /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"`]([^'"`]+)['"`]/g;

const ICON_FIX_HINT =
  "Use <PlateAiIcon /> from '@/registry/components/editor/plate-ai-icon' instead of generic sparkle/wand icon slop.";

const LEADING_SEPARATOR_TRUNCATE_FIX_HINT =
  'Gate leading-separator `truncate` text with a container query (e.g. `@[5.5rem]/reason:block` inside a `@container/reason block min-w-0 flex-1` wrapper), make it `shrink-0` with a readable `max-w-*`, or place it on its own row so tight widths never render an orphan `·…` stub.';

const PASSIVE_NATIVE_BLOCK_FILES = new Set([
  'apps/www/src/registry/components/editor/basic-marks.tsx',
  'apps/www/src/registry/components/editor/block-list.tsx',
  'apps/www/src/registry/components/editor/blockquote.tsx',
  'apps/www/src/registry/components/editor/heading.tsx',
  'apps/www/src/registry/components/editor/paragraph.tsx',
]);

const PASSIVE_BLOCK_HOOK_RE =
  /\b(?:useSelected|useElementSelected|useEditorFocused|useEditorReadOnly|useEditorSelector|useState|useEffect|useLayoutEffect|useContext)\s*\(/g;

const PASSIVE_BLOCK_HOOK_FIX_HINT =
  'Idle passive block/mark templates must stay zero-hook so EditableBlockFlow keeps them in native DOM; move selection, hover, or readOnly chrome into a single active/hovered overlay or CSS selector.';

const EDITOR_REGISTRY_FILE_RE = /(?:^|\/)src\/registry\/components\/editor\//u;

const CONTAINER_DISPLAY_RE =
  /(?:^|[\s'"`])@(?:\[[^\]]+\]|3xs|2xs|xs|sm|md|lg|xl|2xl)(?:\/[A-Za-z0-9_-]+)?:(?:block|inline|inline-block|flex|inline-flex)(?=[\s'"`]|$)/;
const LEADING_SEPARATOR_TEXT_RE = /^\s*(?:·|•|—)\s+\S/;

const MICROCOPY_SLOP_RULES = [
  {
    fix: 'Name the exact action and target (e.g. "Delete 3 documents?" or "Discard changes?") instead of a generic confirmation question.',
    label: 'generic confirmation question',
    re: /\b(?:are\s+you\s+absolutely\s+sure\??|are\s+you\s+sure\s+you\s+want\s+to)\b/giu,
  },
  {
    fix: 'State the concrete consequence once directly (e.g. "Permanently deletes ... without undo") instead of boilerplate undo filler.',
    label: 'boilerplate undo filler',
    re: /\b(?:this\s+action\s+cannot\s+be\s+undone|you\s+cannot\s+undo\s+this\s+action)\b/giu,
  },
  {
    fix: 'Name the link or button action directly instead of "Click here to".',
    label: '"click here to" filler',
    re: /\bclick\s+here\s+to\b/giu,
  },
];

export function checkSourceContent(relativePath, content, filePath) {
  const findings = [];
  const seenLines = new Set();

  for (const m of content.matchAll(IMPORT_BLOCK_RE)) {
    const namesBlock = m[1] ?? '';
    const specifiers = namesBlock
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const spec of specifiers) {
      const clean = spec.replace(/^type\s+/, '');
      const imported = clean.split(/\s+as\s+/)[0]?.trim() ?? '';
      if (BANNED_ICON_SPECIFIER_RE.test(imported)) {
        const line = lineNumberAt(content, m.index ?? 0);
        const key = `icon:${line}:${imported}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          findings.push(
            `${relativePath}:${line}: banned AI icon import "${imported}". ${ICON_FIX_HINT}`
          );
        }
      }
    }
  }

  for (const m of content.matchAll(BANNED_JSX_TAG_RE)) {
    const tag = m[1] ?? '';
    const line = lineNumberAt(content, m.index ?? 0);
    const key = `jsx:${line}:${tag}`;
    if (!seenLines.has(key)) {
      seenLines.add(key);
      findings.push(
        `${relativePath}:${line}: banned AI icon JSX "<${tag}>". ${ICON_FIX_HINT}`
      );
    }
  }

  for (const m of content.matchAll(BANNED_ICON_STRING_RE)) {
    const token = m[0] ?? '';
    const line = lineNumberAt(content, m.index ?? 0);
    const key = `str:${line}:${token}`;
    if (!seenLines.has(key)) {
      seenLines.add(key);
      findings.push(
        `${relativePath}:${line}: banned AI icon string ${token}. ${ICON_FIX_HINT}`
      );
    }
  }

  if (!SKIP_STYLE_SHEET_RE.test(relativePath)) {
    const isEditorRegistry = EDITOR_REGISTRY_FILE_RE.test(relativePath);
    for (const { index, value } of extractClassLiterals(content)) {
      const issue = findCurvedSingleSideBorderInClasses(value);
      if (issue) {
        const line = lineNumberAt(content, index);
        const key = `border:${line}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          findings.push(
            `${relativePath}:${line}: ${issue}. ${BORDER_FIX_HINT}`
          );
        }
      }
      if (isEditorRegistry) {
        for (const token of value.trim().split(/\s+/)) {
          if (!token) continue;
          const { base } = splitVariant(token);
          const rule = EDITOR_MOTION_CLASS_RULES.find((r) => r.base === base);
          if (!rule) continue;
          const line = lineNumberAt(content, index);
          const key = `motion-class:${line}:${rule.base}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: editor registry component uses \`${token}\`. ${rule.fix}`
            );
          }
        }
      }
    }
    if (isEditorRegistry) {
      const stripped = stripJsCommentsPreserveLines(content);
      for (const rule of EDITOR_MOTION_CSS_RULES) {
        for (const m of stripped.matchAll(rule.re)) {
          const line = lineNumberAt(content, m.index ?? 0);
          const key = `motion-css:${line}:${rule.label}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: editor registry component uses \`${rule.label}\`. ${rule.fix}`
            );
          }
        }
      }
    }
  }

  if (relativePath.endsWith('.tsx') || relativePath.endsWith('.jsx')) {
    const code = stripJsCommentsPreserveLines(content);
    for (const tagName of ['span', 'div', 'p']) {
      for (const { index, tag } of findJsxOpeningTags(content, tagName)) {
        if (tag.endsWith('/>')) continue;
        const classNameProp = extractBalancedProp(tag, 'className');
        if (!classNameProp || !/\btruncate\b/.test(classNameProp)) continue;
        if (
          /\bshrink-0\b/.test(classNameProp) ||
          CONTAINER_DISPLAY_RE.test(classNameProp)
        ) {
          continue;
        }
        const afterTag = code.slice(
          index + tag.length,
          index + tag.length + 120
        );
        if (LEADING_SEPARATOR_TEXT_RE.test(afterTag)) {
          const line = lineNumberAt(content, index);
          const key = `sep-truncate:${line}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: \`truncate\` element starts with an inline separator without \`shrink-0\` or a container-query visibility floor. ${LEADING_SEPARATOR_TRUNCATE_FIX_HINT}`
            );
          }
        }
      }
    }

    for (const tagName of ['PlateView', 'EditorContent']) {
      for (const { index, tag } of findJsxOpeningTags(content, tagName)) {
        if (
          hasDisableDefaultStylesEnabled(tag) &&
          !tagHasPreservedWhitespace(content, tag, filePath)
        ) {
          const line = lineNumberAt(content, index);
          const key = `editor-ws:${line}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: <${tagName} disableDefaultStyles> omits preserved whitespace (trailing spaces collapse at EOL). ${EDITOR_CONTENT_WHITESPACE_FIX_HINT}`
            );
          }
        }
      }
    }

    for (const staticTag of getDirectPlateStaticTagNames(content)) {
      for (const { index, tag } of findJsxOpeningTags(content, staticTag)) {
        if (!tagHasPreservedWhitespace(content, tag, filePath)) {
          const line = lineNumberAt(content, index);
          const key = `static-ws:${line}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: direct <${staticTag}> from 'platejs/static' omits preserved whitespace (spaces and line breaks collapse). ${EDITOR_STATIC_WHITESPACE_FIX_HINT}`
            );
          }
        }
      }
    }
    for (const finding of findVoidChildrenInFlexGapContainers(
      relativePath,
      content
    )) {
      findings.push(finding);
    }

    for (const finding of findPlateAiIconBackgroundWrappers(
      relativePath,
      content
    )) {
      findings.push(finding);
    }

    if (PASSIVE_NATIVE_BLOCK_FILES.has(relativePath)) {
      for (const m of code.matchAll(PASSIVE_BLOCK_HOOK_RE)) {
        const line = lineNumberAt(content, m.index ?? 0);
        const hookName = m[0].replace(/\s*\($/, '');
        const key = `passive-hook:${line}:${hookName}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          findings.push(
            `${relativePath}:${line}: passive native block component calls \`${hookName}()\`, which ejects idle blocks from native block flow. ${PASSIVE_BLOCK_HOOK_FIX_HINT}`
          );
        }
      }
    }

    for (const rule of MICROCOPY_SLOP_RULES) {
      for (const m of code.matchAll(rule.re)) {
        const line = lineNumberAt(content, m.index ?? 0);
        const key = `microcopy:${line}:${rule.label}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          const snippet = m[0].replace(/\s+/g, ' ').trim();
          findings.push(
            `${relativePath}:${line}: UI microcopy uses ${rule.label} "${snippet}". ${rule.fix}`
          );
        }
      }
    }

    if (EDITOR_REGISTRY_FILE_RE.test(relativePath)) {
      for (const rule of EDITOR_MOTION_CODE_RULES) {
        for (const m of code.matchAll(rule.re)) {
          const line = lineNumberAt(content, m.index ?? 0);
          const key = `motion-code:${line}:${rule.label}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: editor registry component uses \`${rule.label}\`. ${rule.fix}`
            );
          }
        }
      }
    }
  }

  return findings;
}

function listFiles(dir, repoRoot) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(repoRoot, full).split(path.sep).join('/');
    if (MATERIALIZED_PRIVATE_APP_RE.test(rel)) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...listFiles(full, repoRoot));
    } else if (
      SOURCE_EXT_RE.test(entry.name) &&
      !TEST_FILE_RE.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

export function runCheck(repoRoot, explicitFiles = []) {
  const files =
    explicitFiles.length > 0
      ? explicitFiles.map((f) => path.resolve(repoRoot, f))
      : SCAN_ROOTS.flatMap((root) =>
          listFiles(path.join(repoRoot, root), repoRoot)
        );

  const findings = [];
  for (const filePath of files) {
    if (!existsSync(filePath)) continue;
    const rel = path.relative(repoRoot, filePath);
    const content = readFileSync(filePath, 'utf-8');
    findings.push(...checkSourceContent(rel, content, filePath));
  }
  return { checkedCount: files.length, findings };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const repoRoot = process.cwd();
  const explicitFiles = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const { checkedCount, findings } = runCheck(repoRoot, explicitFiles);
  if (findings.length > 0) {
    console.error(
      `UI slop check failed (${findings.length} finding${findings.length === 1 ? '' : 's'} across ${checkedCount} files):\n${findings.join('\n')}`
    );
    process.exitCode = 1;
  } else {
    console.info(`UI slop check passed (${checkedCount} files).`);
  }
}
