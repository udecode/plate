import { extractMarkdownLinksAndHeadings } from './link-extract';
import type {
  RepoLinkIssue,
  RepoLinkValidationResult,
  ValidateRepoLinksInput,
} from './types';

function normalizePosixPath(pathStr: string): string | null {
  if (pathStr.includes('\0') || pathStr.includes('\\')) return null;
  const parts = pathStr.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function safeDecodeUriSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Deterministic offline validator for relative links, image assets, `#anchor` heading slugs,
 * unsafe schemes, `.mdx` extension leaks, and `../` repo-root traversal.
 */
export function validateRepoLinks(
  input: ValidateRepoLinksInput
): RepoLinkValidationResult {
  const { content, dialect, filePath, forbidExtensionLinks, repoFiles } = input;
  const normalizedSelf = normalizePosixPath(filePath);
  const currentDir =
    normalizedSelf && normalizedSelf.includes('/')
      ? normalizedSelf.slice(0, normalizedSelf.lastIndexOf('/'))
      : '';

  const extracted = extractMarkdownLinksAndHeadings(content, {
    dialect,
    filePath,
  });

  const normalizedRepo = new Map<string, string>();
  for (const [k, v] of Object.entries(repoFiles)) {
    const nk = normalizePosixPath(k);
    if (nk !== null) normalizedRepo.set(nk, v);
  }
  if (normalizedSelf !== null) {
    normalizedRepo.set(normalizedSelf, content);
  }

  const headingsCache = new Map<string, Set<string>>();
  const getHeadingSlugs = (targetPath: string): Set<string> => {
    const cached = headingsCache.get(targetPath);
    if (cached) return cached;
    const targetContent = normalizedRepo.get(targetPath);
    if (targetContent === undefined) return new Set();
    const res = extractMarkdownLinksAndHeadings(targetContent, {
      filePath: targetPath,
    });
    const set = new Set(res.headings.map((h) => h.slug));
    headingsCache.set(targetPath, set);
    return set;
  };

  const issues: RepoLinkIssue[] = [];
  let checkedLinks = 0;

  for (const link of extracted.links) {
    const dest = link.destination.trim();
    if (!dest) continue;

    if (/^(?:https?|mailto|tel):/i.test(dest)) continue;
    checkedLinks += 1;

    if (/^(?:javascript|data|vbscript|file):/i.test(dest)) {
      issues.push({
        code: 'unsafe-scheme',
        destination: dest,
        line: link.line,
        message: `Unsafe link scheme in "${dest}"`,
      });
      continue;
    }

    const decoded = safeDecodeUriSegment(dest);
    if (
      decoded.includes('\0') ||
      decoded.includes('\\') ||
      (/(?:^|\/)\.\.(?:\/|$)/.test(decoded) &&
        normalizePosixPath(
          dest.startsWith('/')
            ? decoded.slice(1).split(/[?#]/)[0]
            : `${currentDir ? `${currentDir}/` : ''}${decoded.split(/[?#]/)[0]}`
        ) === null)
    ) {
      issues.push({
        code: 'path-traversal',
        destination: dest,
        line: link.line,
        message: `Link "${dest}" escapes repository root`,
      });
      continue;
    }

    const hashIdx = dest.indexOf('#');
    const pathAndQuery = hashIdx === -1 ? dest : dest.slice(0, hashIdx);
    const rawAnchor = hashIdx === -1 ? null : dest.slice(hashIdx + 1);
    const anchor =
      rawAnchor !== null ? safeDecodeUriSegment(rawAnchor).toLowerCase() : null;
    const rawPathPart = pathAndQuery.split('?')[0];
    const pathPart = safeDecodeUriSegment(rawPathPart);

    if (!pathPart) {
      if (anchor !== null && normalizedSelf !== null) {
        const slugs = getHeadingSlugs(normalizedSelf);
        if (!slugs.has(anchor)) {
          issues.push({
            code: 'broken-anchor',
            destination: dest,
            line: link.line,
            message: `Heading anchor "#${anchor}" not found in ${filePath}`,
          });
        }
      }
      continue;
    }

    const joined = pathPart.startsWith('/')
      ? pathPart.slice(1)
      : currentDir
        ? `${currentDir}/${pathPart}`
        : pathPart;
    const resolved = normalizePosixPath(joined);
    if (resolved === null) {
      issues.push({
        code: 'path-traversal',
        destination: dest,
        line: link.line,
        message: `Link "${dest}" escapes repository root`,
      });
      continue;
    }

    if (
      forbidExtensionLinks &&
      (resolved.endsWith('.mdx') || resolved.endsWith('.md'))
    ) {
      issues.push({
        code: 'extension-leak',
        destination: dest,
        line: link.line,
        message: `Clean-URL docs link "${dest}" leaks raw file extension`,
      });
    }

    const candidates = [
      resolved,
      `${resolved}.mdx`,
      `${resolved}.md`,
      `${resolved}/index.mdx`,
      `${resolved}/index.md`,
    ];
    const matchedPath = candidates.find((c) => normalizedRepo.has(c));
    if (!matchedPath) {
      issues.push({
        code: 'broken-file',
        destination: dest,
        line: link.line,
        message: `Target file "${resolved}" not found in repository`,
      });
      continue;
    }

    if (
      anchor !== null &&
      (matchedPath.endsWith('.md') || matchedPath.endsWith('.mdx'))
    ) {
      const slugs = getHeadingSlugs(matchedPath);
      if (!slugs.has(anchor)) {
        issues.push({
          code: 'broken-anchor',
          destination: dest,
          line: link.line,
          message: `Heading anchor "#${anchor}" not found in ${matchedPath}`,
        });
      }
    }
  }

  return {
    checkedLinks,
    issues,
    ok: issues.length === 0,
  };
}
