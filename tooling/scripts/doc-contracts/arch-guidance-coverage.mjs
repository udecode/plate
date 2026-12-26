import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Headline v54 architectural guidance contracts shared across source
 * (`skills/plate/` + `content/docs/`) and packed release artifacts
 * (`dist/skills/plate/` + `dist/docs/`).
 */
export const ARCH_GUIDANCE_CONTRACTS = [
  {
    doc: {
      packed: 'plugin-components.md',
      source: 'content/docs/(guides)/plugin-components.mdx',
    },
    name: '3-tier nodeView and domSpec sync',
    skill: 'references/plugins.md',
    tokens: [
      { label: 'nodeView', pattern: /\bnodeView\b/u },
      { label: "hydrate 'viewport'", pattern: /['"`]viewport['"`]/u },
      { label: "hydrate 'interact'", pattern: /['"`]interact['"`]/u },
      { label: "hydrate 'eager'", pattern: /['"`]eager['"`]/u },
      { label: 'parkOffscreen', pattern: /\bparkOffscreen\b/u },
      { label: 'isDirty', pattern: /\bisDirty\b/u },
      { label: 'domSpec', pattern: /\bdomSpec\b/u },
      { label: 'renderStatic', pattern: /\brenderStatic\b/u },
    ],
  },
  {
    doc: {
      packed: 'editor.md',
      source: 'content/docs/(guides)/editor.mdx',
    },
    name: 'host selection and 4-axis scaling',
    skill: 'references/setup.md',
    tokens: [
      { label: 'mountEditor', pattern: /\bmountEditor\b/u },
      { label: 'PlateView', pattern: /\bPlateView\b/u },
      { label: 'EditorRoot', pattern: /\bEditorRoot\b/u },
      { label: '<Plate ', pattern: /<Plate\s+editor=/u },
      { label: 'hiddenBoundaries()', pattern: /\bhiddenBoundaries\(\)/u },
      { label: 'virtualized threshold', pattern: /\bthreshold:\s*500\b/u },
    ],
  },
  {
    doc: {
      packed: 'api/react-hooks.md',
      source: 'content/docs/api/react-hooks.mdx',
    },
    name: 'React subscription discipline',
    skill: 'references/plugins.md',
    tokens: [
      { label: 'useEditorSelector', pattern: /\buseEditorSelector\b/u },
      { label: 'dependsOn', pattern: /\bdependsOn\b/u },
      { label: 'useElementSelected', pattern: /\buseElementSelected\b/u },
      { label: 'useViewStore', pattern: /\buseViewStore\b/u },
      { label: 'usePluginStore', pattern: /\busePluginStore\b/u },
      { label: 'defineStateField', pattern: /\bdefineStateField\b/u },
    ],
  },
  {
    doc: {
      packed: 'plugin-methods.md',
      source: 'content/docs/(guides)/plugin-methods.mdx',
    },
    name: 'zero-bridge plugin authoring',
    skill: 'references/plugins.md',
    tokens: [
      { label: 'definePlugin', pattern: /\bdefinePlugin\b/u },
      { label: 'override(', pattern: /\boverride\(/u },
      { label: 'keymap(', pattern: /\bkeymap\(/u },
    ],
  },
  {
    doc: {
      packed: 'static.md',
      source: 'content/docs/(guides)/static.mdx',
    },
    name: 'React-free SSR and Edge codecs',
    skill: 'references/setup.md',
    tokens: [
      { label: 'serializeToHtml', pattern: /\bserializeToHtml\b/u },
      { label: 'platejs/html/server', pattern: /platejs\/html\/server/u },
      { label: 'platejs/markdown', pattern: /platejs\/markdown/u },
    ],
  },
  {
    doc: {
      packed: 'migrate.md',
      source: 'content/docs/migrate/index.mdx',
    },
    name: 'fail-closed migrations and external importers',
    skill: 'references/migrate.md',
    tokens: [
      { label: 'importTiptap', pattern: /\bimportTiptap\b/u },
      { label: 'migrateDocument', pattern: /\bmigrateDocument\b/u },
      { label: "unknown: 'reject'", pattern: /\bunknown:\s*['"]reject['"]/u },
    ],
  },
];

const DIST_DOC_REF_RE = /`dist\/docs\/([a-z0-9/_-]+\.md)`/giu;

function findMissingTokens(text, tokens) {
  return tokens
    .filter(({ pattern }) => !pattern.test(text))
    .map(({ label }) => label);
}

export function auditArchGuidanceSource(root) {
  const errors = [];

  for (const contract of ARCH_GUIDANCE_CONTRACTS) {
    const skillRel = `skills/plate/${contract.skill}`;
    const skillPath = join(root, skillRel);
    if (!existsSync(skillPath)) {
      errors.push(
        `${skillRel} is missing (required for ${contract.name} guidance)`
      );
    } else {
      const missing = findMissingTokens(
        readFileSync(skillPath, 'utf-8'),
        contract.tokens
      );
      if (missing.length > 0) {
        errors.push(
          `${skillRel} missing ${contract.name} token(s): ${missing.join(', ')}`
        );
      }
    }

    const docRel = contract.doc.source;
    const docPath = join(root, docRel);
    if (!existsSync(docPath)) {
      errors.push(
        `${docRel} is missing (required for ${contract.name} guidance)`
      );
    } else {
      const missing = findMissingTokens(
        readFileSync(docPath, 'utf-8'),
        contract.tokens
      );
      if (missing.length > 0) {
        errors.push(
          `${docRel} missing ${contract.name} token(s): ${missing.join(', ')}`
        );
      }
    }
  }

  return errors;
}

export function auditArchGuidancePacked({
  docs,
  filesByPath,
  packageJson,
  skillDir,
}) {
  if (packageJson?.name !== 'platejs') return [];

  const errors = [];
  const hasSkillEntry = filesByPath.has(`${skillDir}/SKILL.md`);
  if (!hasSkillEntry) return [];

  for (const contract of ARCH_GUIDANCE_CONTRACTS) {
    const skillPath = `${skillDir}/${contract.skill}`;
    const skillText = filesByPath.get(skillPath);
    if (skillText === undefined) {
      errors.push(
        `${skillPath} is missing from packed package (required for ${contract.name} guidance)`
      );
    } else {
      const missing = findMissingTokens(skillText, contract.tokens);
      if (missing.length > 0) {
        errors.push(
          `${skillPath} missing ${contract.name} token(s): ${missing.join(', ')}`
        );
      }
    }

    const docPath = `${docs}/${contract.doc.packed}`;
    const docText = filesByPath.get(docPath);
    if (docText === undefined) {
      errors.push(
        `${docPath} is missing from packed docs (required for ${contract.name} guidance)`
      );
    } else {
      const missing = findMissingTokens(docText, contract.tokens);
      if (missing.length > 0) {
        errors.push(
          `${docPath} missing ${contract.name} token(s): ${missing.join(', ')}`
        );
      }
    }
  }

  for (const [packedPath, source] of filesByPath) {
    if (
      packedPath !== `${skillDir}/SKILL.md` &&
      !(
        packedPath.startsWith(`${skillDir}/references/`) &&
        packedPath.endsWith('.md')
      )
    ) {
      continue;
    }

    for (const match of source.matchAll(DIST_DOC_REF_RE)) {
      const target = `${docs}/${match[1]}`;
      if (!filesByPath.has(target)) {
        errors.push(
          `${packedPath} links missing packed doc "dist/docs/${match[1]}"`
        );
      }
    }
  }

  return errors;
}
