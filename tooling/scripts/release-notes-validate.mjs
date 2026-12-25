import { readFile } from 'node:fs/promises';

import { escapeRegExp } from './release-notes-changelog.mjs';

export const packageHeadingPattern = /^## `[^`]+`[^\S\r\n]*$/gm;
const changeHeadingPattern = /^###\s+(Major|Minor|Patch) Changes[^\S\r\n]*$/gm;
const changelogLinkPattern =
  /For detailed changes, see \[`CHANGELOG`\]\([^)]+\)/g;
const fullChangelogLinkPattern = /Full changelog: \[`[^`]+`\]\([^)]+\)/g;
const pullRequestLinkPattern = /\[#\d+\]\(https:\/\/github\.com\/[^)]+\)/g;
const commitLinkPattern =
  /\[`[0-9a-f]{7,40}`\]\(https:\/\/github\.com\/udecode\/plate\/commit\/[0-9a-f]{7,40}\)/g;
const bulletEntryPattern = /^-\s+/gm;
const migrationPattern = /\bMigration\b/g;
const contributorPattern =
  /by \[@([A-Za-z0-9-]+)\]\(https:\/\/github\.com\/[^)]+\)/g;

function matchAll(content, pattern) {
  return [...content.matchAll(pattern)].map((match) => match[0]);
}

function countMatches(content, pattern) {
  return matchAll(content, pattern).length;
}

function sameList(left, right) {
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  );
}

function extractContributorHandles(content) {
  return [
    ...new Set(
      Array.from(content.matchAll(contributorPattern), (match) => match[1])
    ),
  ];
}

function hasContributorHandle(content, handle) {
  const escapedHandle = escapeRegExp(handle);

  return new RegExp(
    `(?:^|[^A-Za-z0-9_/-])@${escapedHandle}\\b|github\\.com/${escapedHandle}\\b`,
    'm'
  ).test(content);
}

export function validateAiReleaseNotes(raw, final) {
  const errors = [];
  const rawPackageHeadings = matchAll(raw, packageHeadingPattern);
  const finalPackageHeadings = matchAll(final, packageHeadingPattern);
  const rawChangeHeadings = matchAll(raw, changeHeadingPattern);
  const finalChangeHeadings = matchAll(final, changeHeadingPattern);
  const rawChangelogLinks = matchAll(raw, changelogLinkPattern);
  const finalChangelogLinks = matchAll(final, changelogLinkPattern);
  const rawFullChangelogLinks = matchAll(raw, fullChangelogLinkPattern);
  const finalFullChangelogLinks = matchAll(final, fullChangelogLinkPattern);
  const rawPullRequestLinks = matchAll(raw, pullRequestLinkPattern);
  const finalPullRequestLinks = matchAll(final, pullRequestLinkPattern);
  const rawCommitLinks = matchAll(raw, commitLinkPattern);
  const finalCommitLinks = matchAll(final, commitLinkPattern);
  const missingContributors = extractContributorHandles(raw).filter(
    (handle) => !hasContributorHandle(final, handle)
  );

  if (final.trim().length === 0) {
    errors.push('AI output is empty.');
  }

  if (!sameList(rawPackageHeadings, finalPackageHeadings)) {
    errors.push('AI output changed package headings.');
  }

  if (!sameList(rawChangeHeadings, finalChangeHeadings)) {
    errors.push('AI output changed change-type headings.');
  }

  if (!sameList(rawChangelogLinks, finalChangelogLinks)) {
    errors.push('AI output changed package changelog links.');
  }

  if (!sameList(rawFullChangelogLinks, finalFullChangelogLinks)) {
    errors.push('AI output changed full changelog links.');
  }

  if (!sameList(rawPullRequestLinks, finalPullRequestLinks)) {
    errors.push('AI output changed PR links.');
  }

  if (!sameList(rawCommitLinks, finalCommitLinks)) {
    errors.push('AI output changed commit links.');
  }

  if (
    countMatches(final, bulletEntryPattern) !==
    countMatches(raw, bulletEntryPattern)
  ) {
    errors.push('AI output changed release entry count.');
  }

  if (
    countMatches(final, migrationPattern) < countMatches(raw, migrationPattern)
  ) {
    errors.push('AI output dropped migration notes.');
  }

  if (missingContributors.length > 0) {
    errors.push('AI output dropped contributors.');
  }

  return {
    errors,
    valid: errors.length === 0,
  };
}

export async function validateAiReleaseNotesFiles(rawPath, finalPath) {
  const [raw, final] = await Promise.all([
    readFile(rawPath, 'utf-8'),
    readFile(finalPath, 'utf-8'),
  ]);

  return validateAiReleaseNotes(raw, final);
}
