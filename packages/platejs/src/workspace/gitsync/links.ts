import { extractMarkdownLinksAndHeadings } from './link-extract';
import { decodePercent } from './markdown';
import type {
  RepoLinkIssue,
  RepoLinkValidationResult,
  ValidateRepoLinksInput,
} from './types';

/** Resolves `.` and `..` from the root of the repository. Returns null for a path that leaves it. */
function resolvePath(path: string): string | null {
  if (/[\0\\]/.test(path)) return null;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..' && parts.length === 0) return null;
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/**
 * Deterministic offline validator for relative links, image assets, `#anchor` heading slugs,
 * unsafe schemes, `.mdx` extension leaks, and `../` repo-root traversal.
 */
export function validateRepoLinks({
  content,
  dialect,
  filePath,
  forbidExtensionLinks,
  repoFiles,
}: ValidateRepoLinksInput): RepoLinkValidationResult {
  const self = resolvePath(filePath);
  const folder = self?.replace(/[^/]*$/, '') ?? '';
  const files = new Map(
    Object.entries({ ...repoFiles, [filePath]: content }).flatMap(
      ([path, text]) => {
        const resolved = resolvePath(path);
        return resolved === null ? [] : [[resolved, text] as const];
      }
    )
  );
  const slugsByPath = new Map<string, ReadonlySet<string>>();
  const findSlugs = (path: string): ReadonlySet<string> => {
    const known = slugsByPath.get(path);
    if (known) return known;
    const text = files.get(path) ?? '';
    const { headings } = extractMarkdownLinksAndHeadings(text, {
      filePath: path,
    });
    const slugs = new Set(headings.map(({ slug }) => slug));
    slugsByPath.set(path, slugs);
    return slugs;
  };

  const issues: RepoLinkIssue[] = [];
  let checkedLinks = 0;
  const { links } = extractMarkdownLinksAndHeadings(content, {
    dialect,
    filePath,
  });
  for (const { destination, line } of links) {
    if (/^(?:https?|mailto|tel):/i.test(destination)) continue;
    checkedLinks += 1;
    const report = (code: RepoLinkIssue['code'], message: string) =>
      issues.push({ code, destination, line, message });
    if (/^(?:javascript|data|vbscript|file):/i.test(destination)) {
      report('unsafe-scheme', `Unsafe link scheme in "${destination}"`);
      continue;
    }

    const [beforeHash] = destination.split('#');
    const decoded = decodePercent(destination);
    const path = decodePercent(beforeHash.split('?')[0]);
    // An encoded `#` or `?` can hide where the path ends, so both readings have to stay in the repository.
    const [resolved, other] = [path, decoded.split(/[?#]/)[0]].map((target) =>
      resolvePath(target.startsWith('/') ? target : folder + target)
    );
    if (resolved === null || other === null || /[\0\\]/.test(decoded)) {
      const message = `Link "${destination}" escapes repository root`;
      report('path-traversal', message);
      continue;
    }

    const hasAnchor = beforeHash.length < destination.length;
    const anchor = decodePercent(
      destination.slice(beforeHash.length + 1)
    ).toLowerCase();
    if (!path) {
      if (hasAnchor && self !== null && !findSlugs(self).has(anchor)) {
        const message = `Heading anchor "#${anchor}" not found in ${filePath}`;
        report('broken-anchor', message);
      }
      continue;
    }
    if (forbidExtensionLinks && /\.mdx?$/.test(resolved)) {
      const message = `Clean-URL docs link "${destination}" leaks raw file extension`;
      report('extension-leak', message);
    }
    const file = ['', '.mdx', '.md', '/index.mdx', '/index.md']
      .map((ending) => resolved + ending)
      .find((candidate) => files.has(candidate));
    if (!file) {
      const message = `Target file "${resolved}" not found in repository`;
      report('broken-file', message);
    } else if (
      hasAnchor &&
      /\.mdx?$/.test(file) &&
      !findSlugs(file).has(anchor)
    ) {
      const message = `Heading anchor "#${anchor}" not found in ${file}`;
      report('broken-anchor', message);
    }
  }
  return { checkedLinks, issues, ok: issues.length === 0 };
}
