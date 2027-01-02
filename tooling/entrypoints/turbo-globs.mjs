const sourceOwnerGlobs = (definition, entrypointName, prefix = 'src') => {
  const entrypoint = definition.entrypoints[entrypointName];
  const globs = [];

  if (entrypoint.sourceKind === 'root') {
    globs.push(`${prefix}/**`);
  } else if (entrypoint.sourceKind === 'directory') {
    globs.push(`${prefix}/${entrypoint.source}/**`);
  } else {
    globs.push(`${prefix}/${entrypoint.source}.*`);
  }

  for (const [source, owner] of Object.entries(definition.sourceOwners ?? {})) {
    if (owner === entrypointName) {
      globs.push(`${prefix}/${source}.*`);
    } else if (
      entrypoint.sourceKind === 'root' ||
      source.startsWith(`${entrypoint.source}/`)
    ) {
      globs.push(`!${prefix}/${source}.*`);
    }
  }

  for (const [otherName, other] of Object.entries(definition.entrypoints)) {
    if (otherName === entrypointName || other.sourceKind === 'root') continue;

    const isNested =
      entrypoint.sourceKind === 'root' ||
      (entrypoint.sourceKind === 'directory' &&
        other.source.startsWith(`${entrypoint.source}/`));

    if (!isNested) continue;

    globs.push(
      other.sourceKind === 'directory'
        ? `!${prefix}/${other.source}/**`
        : `!${prefix}/${other.source}.*`
    );
  }

  return globs;
};

const externalTestGlobs = (source) => [
  `test/${source}/**`,
  `test/${source}.*`,
  `test/${source}-*`,
];

const externalTestOwnerGlobs = (definition, entrypointName) => {
  const entrypoint = definition.entrypoints[entrypointName];
  const ownsUnmatchedTests =
    entrypointName === 'root' || entrypoint.sourceKind === 'root';
  const globs = ownsUnmatchedTests
    ? ['test/**']
    : externalTestGlobs(entrypoint.source);

  for (const [otherName, other] of Object.entries(definition.entrypoints)) {
    if (otherName === entrypointName || other.sourceKind === 'root') continue;

    const winsLongestPrefix =
      ownsUnmatchedTests ||
      (other.source.length > entrypoint.source.length &&
        other.source.startsWith(entrypoint.source));

    if (!winsLongestPrefix) continue;

    globs.push(...externalTestGlobs(other.source).map((glob) => `!${glob}`));
  }

  return globs;
};

const partitionOwnerGlobs = (definition, partitionName, ownerGlob, prefix) => {
  const globs = definition.taskPartitions[partitionName].flatMap(
    (entrypointName) => ownerGlob(definition, entrypointName, prefix)
  );
  const ownedGlobs = new Set(globs.filter((glob) => !glob.startsWith('!')));

  return [
    ...new Set(
      globs.filter(
        (glob) => !glob.startsWith('!') || !ownedGlobs.has(glob.slice(1))
      )
    ),
  ];
};

export const partitionSourceOwnerGlobs = (
  definition,
  partitionName,
  prefix = 'src'
) => partitionOwnerGlobs(definition, partitionName, sourceOwnerGlobs, prefix);

export const partitionExternalTestOwnerGlobs = (definition, partitionName) =>
  partitionOwnerGlobs(definition, partitionName, externalTestOwnerGlobs);
