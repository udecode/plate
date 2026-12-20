import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const config = JSON.parse(
  readFileSync(join(root, '.agents/pstack.json'), 'utf8')
);
const settings = JSON.parse(
  readFileSync(join(root, '.claude/settings.json'), 'utf8')
);
const workflowDocPath =
  /^(\.agents\/rules\/|\.agents\/playbooks\/|docs\/development\/agent-skills\.md$)/;
const markdownPath = /\.(md|mdc)$/;
const pstackScriptPath = /^\.agents\/pstack\/.+\.mjs$/;
const workflowGuidePath =
  /^docs\/(editor-behavior|research|slate-v2|slate-v2-draft)\/.+\.md$/;
const workflowGuideLink = /\]\(([^)]*agent-skills\.md)\)/g;
const fenceOpen = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const fenceClose = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const proseOf = (text) => {
  const prose = [];
  let fence;
  for (const line of text.split('\n')) {
    if (fence) {
      const close = line.match(fenceClose)?.[1];
      if (close?.[0] === fence[0] && close.length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    const [, open, info] = line.match(fenceOpen) ?? [];
    if (open && !(open[0] === '`' && info.includes('`'))) {
      fence = open;
      continue;
    }
    prose.push(line);
  }
  return prose.join('\n');
};

assert.equal(
  existsSync(join(root, '.agents/skills')),
  false,
  'Internal repo skills must not be published under .agents/skills'
);
assert.equal(
  existsSync(join(root, '.claude/skills')),
  false,
  'Internal repo skill links must not be published under .claude/skills'
);
assert.equal(
  existsSync(join(root, 'skills-lock.json')),
  false,
  'Internal skills-lock.json must not remain on main'
);
assert.equal(
  existsSync(join(root, '.agents/AGENTS.md')),
  false,
  'Retired instruction source remains'
);
assert.equal(
  readFileSync(join(root, 'CLAUDE.md'), 'utf8').trim(),
  '@AGENTS.md'
);

assert.equal(settings.enabledPlugins['pstack@pstack-claude'], true);
assert.equal(
  settings.extraKnownMarketplaces['pstack-claude'].source.ref,
  config.tag,
  'Plugin pin differs from project config'
);
assert.equal(config.delivery, 'pr');
assert.equal(config.branch, 'main');

const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard'],
  { cwd: root, encoding: 'utf8' }
)
  .trim()
  .split('\n');
const localDocs = files.filter(
  (path) =>
    existsSync(join(root, path)) &&
    workflowDocPath.test(path) &&
    markdownPath.test(path)
);
for (const path of localDocs) {
  const text = readFileSync(join(root, path), 'utf8');
  assert.doesNotMatch(
    text,
    /\b(?:plitejs|definePlugin|toReactPlugin)\b|apps\/plite\/|\.tmp\/slate-v2|registry\/bases\//,
    `Unsupported source-only method: ${path}`
  );
  const linkBase = path.replace(
    /^\.agents\/rules\/([^/]+)\.mdc$/,
    '.agents/rules/$1/SKILL.md'
  );
  for (const match of proseOf(text).matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1].split('#')[0];
    if (
      !target ||
      /^(?:https?:|mailto:|#)/.test(target) ||
      target.includes('<')
    )
      continue;
    const resolved = resolve(root, dirname(linkBase), target);
    const ruleSource = resolved.replace(
      /\/\.agents\/rules\/([^/]+)\/SKILL\.md$/,
      '/.agents/rules/$1.mdc'
    );
    assert.ok(
      existsSync(resolved) || existsSync(ruleSource),
      `Dead workflow link: ${path} -> ${target}`
    );
  }
}
for (const path of files.filter(
  (path) => existsSync(join(root, path)) && workflowGuidePath.test(path)
)) {
  for (const match of readFileSync(join(root, path), 'utf8').matchAll(
    workflowGuideLink
  )) {
    assert.ok(
      existsSync(resolve(root, dirname(path), match[1])),
      `Dead workflow guide link: ${path} -> ${match[1]}`
    );
  }
}
for (const path of files.filter(
  (path) => existsSync(join(root, path)) && pstackScriptPath.test(path)
)) {
  execFileSync(process.execPath, ['--check', join(root, path)], {
    stdio: 'pipe',
  });
}
console.info(
  'Workflow exact: internal skills removed; links, pin and helper syntax pass.'
);
