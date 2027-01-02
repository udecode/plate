#!/usr/bin/env node

import { appendFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  appendPackageChangelogLink,
  compareVersionsDesc,
  extractReleaseChanges,
  getFullChangelog,
  getGlobalReleaseVersion,
  getPackageChangelogUrls,
  getWorkspacePackages,
  parsePublishedPackages,
  readOptionalFile,
  repoRoot,
} from './release-notes-changelog.mjs';
import {
  packageHeadingPattern,
  validateAiReleaseNotes,
  validateAiReleaseNotesFiles,
} from './release-notes-validate.mjs';

export { getWorkspacePackages, validateAiReleaseNotes };

const packageNameFromHeadingPattern = /^## `([^`]+)`/;
const markdownHeadingBoundaryPattern = /\n##\s+/;

async function setOutput(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;

  await appendFile(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function generateRawReleaseNotes({
  fullChangelog,
  publishedPackages,
  workspacePackages,
}) {
  const lines = [];
  const packages = publishedPackages
    .filter(
      (publishedPackage) =>
        typeof publishedPackage?.name === 'string' &&
        typeof publishedPackage?.version === 'string'
    )
    .sort(
      (a, b) =>
        compareVersionsDesc(a.version, b.version) ||
        a.name.localeCompare(b.name)
    );

  for (const publishedPackage of packages) {
    const workspacePackage = workspacePackages.get(publishedPackage.name);
    const changelog = workspacePackage
      ? await readOptionalFile(
          path.join(workspacePackage.directory, 'CHANGELOG.md')
        )
      : null;
    const releaseChanges = changelog
      ? extractReleaseChanges(changelog, publishedPackage.version)
      : null;

    lines.push(`## \`${publishedPackage.name}\``);
    lines.push('');

    if (releaseChanges) {
      lines.push(releaseChanges.body);
    } else {
      lines.push(
        `Published \`${publishedPackage.name}@${publishedPackage.version}\`.`
      );
    }

    lines.push('');
  }

  if (fullChangelog) {
    lines.push(
      `Full changelog: [\`${fullChangelog.label}\`](${fullChangelog.url})`
    );
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

function addPackageChangelogLinks(
  content,
  {
    commitRef = 'main',
    publishedPackages,
    repoRootDirectory,
    workspacePackages,
  }
) {
  const changelogUrls = getPackageChangelogUrls({
    commitRef,
    publishedPackages,
    repoRootDirectory,
    workspacePackages,
  });
  let output = '';
  let cursor = 0;

  for (const match of content.matchAll(packageHeadingPattern)) {
    const headingStart = match.index;

    if (headingStart < cursor) continue;

    const heading = match[0];
    const packageName = packageNameFromHeadingPattern.exec(heading)?.[1];
    const bodyStart = headingStart + heading.length;
    const nextHeadingMatch = markdownHeadingBoundaryPattern.exec(
      content.slice(bodyStart)
    );
    const sectionEnd =
      nextHeadingMatch?.index === undefined
        ? content.length
        : bodyStart + nextHeadingMatch.index;
    const changelogUrl = packageName ? changelogUrls.get(packageName) : null;
    let sectionBody = content.slice(bodyStart, sectionEnd);

    output += content.slice(cursor, bodyStart);

    if (changelogUrl) {
      sectionBody = appendPackageChangelogLink(sectionBody, changelogUrl);
    }

    output += sectionBody;
    cursor = sectionEnd;
  }

  output += content.slice(cursor);

  return output.endsWith('\n') ? output : `${output}\n`;
}

async function main(args) {
  if (args[0] === 'validate') {
    const [, rawPath, finalPath] = args;

    if (!rawPath || !finalPath) {
      throw new Error('Usage: release-notes.mjs validate <raw> <final>');
    }

    const result = await validateAiReleaseNotesFiles(rawPath, finalPath);

    if (!result.valid) {
      for (const error of result.errors) {
        console.warn(`::warning::${error}`);
      }

      await rm(finalPath, { force: true });
      return;
    }

    console.log('AI release notes passed validation.');
    return;
  }

  if (args[0] === 'add-package-changelogs') {
    const [, releaseNotesPath] = args;

    if (!releaseNotesPath) {
      throw new Error(
        'Usage: release-notes.mjs add-package-changelogs <release-notes>'
      );
    }

    const publishedPackages = parsePublishedPackages(
      process.env.PUBLISHED_PACKAGES ??
        process.env.PUBLISHED_PACKAGES_JSON ??
        ''
    );
    const workspacePackages = await getWorkspacePackages();
    const content = await readFile(releaseNotesPath, 'utf-8');
    const updatedContent = addPackageChangelogLinks(content, {
      commitRef: process.env.GITHUB_SHA || 'main',
      publishedPackages,
      workspacePackages,
    });

    await writeFile(releaseNotesPath, updatedContent);

    console.log(`Added package changelog links to ${releaseNotesPath}.`);
    return;
  }

  const publishedPackages = parsePublishedPackages(
    process.env.PUBLISHED_PACKAGES ?? process.env.PUBLISHED_PACKAGES_JSON ?? ''
  );
  const version = getGlobalReleaseVersion(publishedPackages);

  if (!version) {
    throw new Error('No published package version found.');
  }

  const workspacePackages = await getWorkspacePackages();
  const fullChangelog = await getFullChangelog({
    publishedPackages,
    version,
  });
  const rawBody = await generateRawReleaseNotes({
    fullChangelog,
    publishedPackages,
    workspacePackages,
  });
  // GitHub Releases enforces a 125,000-character body limit; truncate safely on a
  // line boundary with links to each package CHANGELOG when a major release exceeds it.
  const maxBodyChars = 118_000;
  let body = rawBody;
  if (body.length > maxBodyChars) {
    const urls = getPackageChangelogUrls(publishedPackages, workspacePackages, {
      commitRef: process.env.GITHUB_SHA || `v${version}`,
    });
    const footer = [
      '',
      '---',
      '',
      'Release notes truncated to fit GitHub Release body limits. See full package changelogs:',
      ...urls.map(({ name, url }) => `- [\`${name}\` CHANGELOG](${url})`),
      '',
    ].join('\n');
    const cut = body.lastIndexOf('\n', maxBodyChars - footer.length);
    body = `${body.slice(0, cut > 0 ? cut : maxBodyChars - footer.length)}${footer}`;
  }
  const rawFile = path.join(repoRoot, `.release-notes-raw-${version}.md`);

  await writeFile(rawFile, body);
  await setOutput('version', version);
  await setOutput('raw_changelog_path', rawFile);

  console.log(`Wrote raw release notes to ${rawFile}`);
}

function isMainModule() {
  const entrypoint = process.argv[1];

  return (
    !!entrypoint && path.resolve(entrypoint) === fileURLToPath(import.meta.url)
  );
}

if (isMainModule()) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error?.message ?? error);
    process.exit(1);
  }
}
