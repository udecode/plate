const PLATE_PREFIX = '@plate/';
const SHADCN_PREFIX = '@shadcn/';

export type RegistryPayloadFile = {
  content?: string;
  path: string;
  type: string;
  [key: string]: unknown;
};

export type RegistryPayload = {
  dependencies?: string[];
  files?: RegistryPayloadFile[];
  items?: RegistryPayload[];
  name?: string;
  registryDependencies?: string[];
  [key: string]: unknown;
};

function mapRegistryDependencies(
  payload: RegistryPayload,
  mapDependency: (dependency: string) => string
): RegistryPayload {
  return {
    ...payload,
    items: payload.items?.map((item) =>
      mapRegistryDependencies(item, mapDependency)
    ),
    registryDependencies: payload.registryDependencies?.map(mapDependency),
  };
}

export function normalizeRegistryPayload(
  payload: RegistryPayload,
  sourceBaseUrl: string
): RegistryPayload {
  const sourcePrefix = `${sourceBaseUrl.replace(/\/+$/, '')}/`;

  return mapRegistryDependencies(payload, (dependency) => {
    if (!dependency.startsWith(sourcePrefix) || !dependency.endsWith('.json')) {
      return dependency;
    }

    const name = dependency.slice(sourcePrefix.length, -'.json'.length);

    return name && !name.includes('/') ? `${PLATE_PREFIX}${name}` : dependency;
  });
}

export function serializeRegistryPayload(
  payload: RegistryPayload,
  targetBaseUrl: string,
  options?: { platejsTag?: string }
): RegistryPayload {
  const target = targetBaseUrl.replace(/\/+$/, '');
  const platejsDep = options?.platejsTag
    ? `platejs@${options.platejsTag}`
    : null;

  const mapPayload = (item: RegistryPayload): RegistryPayload => {
    const nextDependencies =
      platejsDep && item.dependencies
        ? item.dependencies.map((dep) => (dep === 'platejs' ? platejsDep : dep))
        : item.dependencies;

    return {
      ...item,
      ...(nextDependencies !== undefined
        ? { dependencies: nextDependencies }
        : {}),
      items: item.items?.map(mapPayload),
      registryDependencies: item.registryDependencies?.map((dependency) => {
        if (dependency.startsWith(PLATE_PREFIX)) {
          return `${target}/${dependency.slice(PLATE_PREFIX.length)}.json`;
        }
        if (dependency.startsWith(SHADCN_PREFIX)) {
          return dependency.slice(SHADCN_PREFIX.length);
        }

        return dependency;
      }),
    };
  };

  return mapPayload(payload);
}

function withoutFileContent(item: RegistryPayload): RegistryPayload {
  return {
    ...item,
    files: item.files?.map((file) => {
      const { content: _content, ...metadata } = file;

      return metadata;
    }),
  };
}

export function mergeRegistryOverlay(
  canonical: RegistryPayload,
  overlay: RegistryPayload,
  fileName: string
): RegistryPayload {
  if (fileName !== 'registry.json') return overlay;

  const overlayItems = new Map(
    overlay.items?.map((item) => [item.name, withoutFileContent(item)])
  );

  return {
    ...canonical,
    items: canonical.items?.map((item) => overlayItems.get(item.name) ?? item),
  };
}
