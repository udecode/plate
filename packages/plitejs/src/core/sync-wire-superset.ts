import type { SchemaTarget } from '../interfaces/schema';
import { canonicalJson } from './schema-compiler/canonical';
import { isWildcardSchemaRootName } from './schema-compiler/derived-queries';
import {
  isPlainRecord,
  isPreserveSyncWireContract,
  isStringArray,
  isValidTargetAst,
  validateSyncWireContractShape,
} from './sync-wire-contract-shape';
import type { SyncWireContract, WireContentProgram } from './sync-wire-schema';

export { isPreserveSyncWireContract, validateSyncWireContractShape };

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const canonicalEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalJson(left)) === JSON.stringify(canonicalJson(right));

const contentProgramMatchesOnClientTypes = (
  serverProgram: WireContentProgram | null,
  clientProgram: WireContentProgram | null,
  clientDeclared: ReadonlySet<string>
): boolean => {
  if (serverProgram === null || clientProgram === null) {
    return serverProgram === clientProgram;
  }
  if (
    serverProgram.allowsText !== clientProgram.allowsText ||
    serverProgram.allowsUnknownElements !==
      clientProgram.allowsUnknownElements ||
    serverProgram.min !== clientProgram.min ||
    serverProgram.max !== clientProgram.max ||
    !canonicalEqual(serverProgram.prefix ?? null, clientProgram.prefix ?? null)
  ) {
    return false;
  }
  if (!clientProgram.allowsUnknownElements) {
    if (
      !canonicalEqual(
        serverProgram.allowedElementTypes,
        clientProgram.allowedElementTypes
      )
    ) {
      return false;
    }
  } else {
    const serverOnClient = serverProgram.allowedElementTypes.filter((type) =>
      clientDeclared.has(type)
    );
    const clientOnClient = clientProgram.allowedElementTypes.filter((type) =>
      clientDeclared.has(type)
    );

    if (!canonicalEqual(serverOnClient, clientOnClient)) {
      return false;
    }
  }
  if (
    (serverProgram.remainder === undefined) !==
    (clientProgram.remainder === undefined)
  ) {
    return false;
  }
  if (serverProgram.remainder && clientProgram.remainder) {
    return contentProgramMatchesOnClientTypes(
      serverProgram.remainder,
      clientProgram.remainder,
      clientDeclared
    );
  }

  return true;
};

const wildcardRootsOverlap = (left: string, right: string): boolean => {
  if (left === right) return true;
  const leftWild = isWildcardSchemaRootName(left);
  const rightWild = isWildcardSchemaRootName(right);

  if (leftWild && rightWild) {
    const leftPrefix = left.slice(0, -1);
    const rightPrefix = right.slice(0, -1);

    return (
      leftPrefix.startsWith(rightPrefix) || rightPrefix.startsWith(leftPrefix)
    );
  }
  if (leftWild) {
    const prefix = left.slice(0, -1);

    return right.startsWith(prefix) && right.length > prefix.length;
  }
  if (rightWild) {
    const prefix = right.slice(0, -1);

    return left.startsWith(prefix) && left.length > prefix.length;
  }

  return false;
};

const isDescriptorSuperset = (
  serverDesc: unknown,
  clientDesc: unknown
): boolean => {
  if (canonicalEqual(serverDesc, clientDesc)) return true;
  if (!isPlainRecord(serverDesc) || !isPlainRecord(clientDesc)) return false;

  if (serverDesc.kind === 'enum' && clientDesc.kind === 'enum') {
    if (
      !Array.isArray(serverDesc.values) ||
      !Array.isArray(clientDesc.values) ||
      !canonicalEqual(serverDesc.default ?? null, clientDesc.default ?? null) ||
      Boolean(serverDesc.omitDefault) !== Boolean(clientDesc.omitDefault)
    ) {
      return false;
    }
    const serverValues = new Set(
      serverDesc.values.map((v) => JSON.stringify(canonicalJson(v)))
    );

    return clientDesc.values.every((v) =>
      serverValues.has(JSON.stringify(canonicalJson(v)))
    );
  }
  if (serverDesc.kind === 'union' && clientDesc.kind === 'union') {
    if (
      !Array.isArray(serverDesc.members) ||
      !Array.isArray(clientDesc.members) ||
      !canonicalEqual(serverDesc.default ?? null, clientDesc.default ?? null) ||
      Boolean(serverDesc.omitDefault) !== Boolean(clientDesc.omitDefault)
    ) {
      return false;
    }
    const serverMembers = new Set(
      serverDesc.members.map((m) => JSON.stringify(canonicalJson(m)))
    );

    return clientDesc.members.every((m) =>
      serverMembers.has(JSON.stringify(canonicalJson(m)))
    );
  }

  return false;
};

type TargetMatchInterval = Readonly<{ may: boolean; must: boolean }>;

const evaluateTargetIntervalForType = (
  target: SchemaTarget | null | undefined,
  type: string,
  serverGroups: ReadonlyMap<string, ReadonlySet<string>>
): TargetMatchInterval => {
  if (target === null || target === undefined) {
    return { may: true, must: true };
  }

  switch (target.kind) {
    case 'type': {
      const matches = target.type === type;

      return { may: matches, must: matches };
    }
    case 'types': {
      const matches = target.types.includes(type);

      return { may: matches, must: matches };
    }
    case 'group': {
      const matches = serverGroups.get(target.group)?.has(type) ?? false;

      return { may: matches, must: matches };
    }
    case 'root':
    case 'parent': {
      return { may: true, must: false };
    }
    case 'not': {
      const inner = evaluateTargetIntervalForType(
        target.target,
        type,
        serverGroups
      );

      return { may: !inner.must, must: !inner.may };
    }
    case 'and': {
      let may = true;
      let must = true;

      for (const child of target.targets) {
        const part = evaluateTargetIntervalForType(child, type, serverGroups);

        may &&= part.may;
        must &&= part.must;
      }

      return { may, must };
    }
    case 'or': {
      let may = false;
      let must = false;

      for (const child of target.targets) {
        const part = evaluateTargetIntervalForType(child, type, serverGroups);

        may ||= part.may;
        must ||= part.must;
      }

      return { may, must };
    }
    default: {
      return { may: true, must: false };
    }
  }
};

const targetMayMatchAnyClientType = (
  target: unknown,
  clientDeclared: ReadonlySet<string>,
  serverGroups: ReadonlyMap<string, ReadonlySet<string>>
): boolean => {
  if (target === null || target === undefined) return true;
  if (!isValidTargetAst(target)) return true;

  for (const type of clientDeclared) {
    if (
      evaluateTargetIntervalForType(target as SchemaTarget, type, serverGroups)
        .may
    ) {
      return true;
    }
  }

  return false;
};

const extractForeignKeyTargets = (spec: unknown): readonly string[] => {
  if (!isPlainRecord(spec) || !isPlainRecord(spec.constraints)) return [];
  const { foreignKeys } = spec.constraints;

  if (!Array.isArray(foreignKeys)) return [];
  const targets: string[] = [];

  for (const fk of foreignKeys) {
    if (isPlainRecord(fk) && typeof fk.references === 'string') {
      targets.push(fk.references);
    }
  }

  return targets;
};

/**
 * Pure monotonic capability-subset check (`server >= client`).
 *
 * Returns `true` iff every document and operation admitted by `client` is
 * identically interpreted by `server`, and every extra capability on `server`
 * stays strictly disjoint from `client`'s declared vocabulary so `client`
 * preserves it as opaque unknown without divergence.
 *
 * @internal
 */
export const isWireContractSuperset = (
  server: SyncWireContract,
  client: SyncWireContract
): boolean => {
  if (server.protocol !== client.protocol || server.rules !== client.rules) {
    return false;
  }
  if (
    !isPreserveSyncWireContract(server) ||
    !isPreserveSyncWireContract(client)
  ) {
    return canonicalEqual(server, client);
  }
  if (client.lineage === null) {
    if (server.lineage !== null) return false;
  } else if (
    server.lineage === null ||
    server.lineage.id !== client.lineage.id ||
    server.lineage.version < client.lineage.version
  ) {
    return false;
  }
  if (!canonicalEqual(server.authored, client.authored)) return false;

  const serverElements = new Map(server.elements);
  const clientElements = new Map(client.elements);
  const clientDeclared = new Set(clientElements.keys());

  for (const [type, clientEl] of clientElements) {
    const serverEl = serverElements.get(type);

    if (!serverEl) return false;
    if (
      serverEl.inline !== clientEl.inline ||
      serverEl.void !== clientEl.void ||
      serverEl.contentMarks !== clientEl.contentMarks
    ) {
      return false;
    }
    if (
      !contentProgramMatchesOnClientTypes(
        serverEl.content,
        clientEl.content,
        clientDeclared
      )
    ) {
      return false;
    }
  }

  const serverGroups = new Map(
    server.elementGroups.map(([group, members]) => [group, new Set(members)])
  );

  for (const [group, clientMembers] of client.elementGroups) {
    const serverMembers = serverGroups.get(group);

    if (!serverMembers) return false;
    const serverOnClient = [...serverMembers]
      .filter((type) => clientDeclared.has(type))
      .sort(compareStrings);

    if (!canonicalEqual(serverOnClient, clientMembers)) return false;
  }

  if (
    !contentProgramMatchesOnClientTypes(
      server.primaryRoot,
      client.primaryRoot,
      clientDeclared
    )
  ) {
    return false;
  }

  const serverRoots = new Map(server.roots);
  const clientRoots = new Map(client.roots);
  const clientContentRoots = new Map(client.contentRoots);
  const serverContentRoots = new Map(server.contentRoots);

  const clientHasWildcardRoot = client.roots.some(([name]) =>
    isWildcardSchemaRootName(name)
  );

  for (const [name, clientRoot] of clientRoots) {
    const serverRoot = serverRoots.get(name);

    if (
      !serverRoot ||
      !contentProgramMatchesOnClientTypes(
        serverRoot,
        clientRoot,
        clientDeclared
      )
    ) {
      return false;
    }
  }

  for (const [serverRootName] of serverRoots) {
    if (clientRoots.has(serverRootName)) continue;
    for (const [clientRootName] of clientRoots) {
      if (wildcardRootsOverlap(clientRootName, serverRootName)) {
        return false;
      }
    }
    if (
      isWildcardSchemaRootName(serverRootName) &&
      client.contentRoots.length > 0
    ) {
      return false;
    }
  }

  for (const [type, clientSlots] of clientContentRoots) {
    const serverSlots = serverContentRoots.get(type);

    if (!serverSlots || serverSlots.length !== clientSlots.length) return false;
    const serverSlotMap = new Map(serverSlots);

    for (const [slot, clientSpec] of clientSlots) {
      const serverSpec = serverSlotMap.get(slot);

      if (
        !serverSpec ||
        serverSpec.ownership !== clientSpec.ownership ||
        !canonicalEqual(
          serverSpec.structure ?? null,
          clientSpec.structure ?? null
        ) ||
        !contentProgramMatchesOnClientTypes(
          serverSpec.content,
          clientSpec.content,
          clientDeclared
        )
      ) {
        return false;
      }
    }
  }

  for (const [type] of serverContentRoots) {
    if (clientContentRoots.has(type)) continue;
    if (clientDeclared.has(type) || clientHasWildcardRoot) return false;
  }

  const checkDisjointPropertyEntries = (
    serverEntries: readonly unknown[],
    clientEntries: readonly unknown[],
    extraCheck?: (entry: Record<string, unknown>) => boolean
  ): boolean => {
    const serverSerialized = new Set(
      serverEntries.map((entry) => JSON.stringify(canonicalJson(entry)))
    );
    const clientSerialized = new Set(
      clientEntries.map((entry) => JSON.stringify(canonicalJson(entry)))
    );

    for (const serialized of clientSerialized) {
      if (!serverSerialized.has(serialized)) return false;
    }
    for (const entry of serverEntries) {
      const serialized = JSON.stringify(canonicalJson(entry));

      if (clientSerialized.has(serialized)) continue;
      if (!isPlainRecord(entry)) return false;
      if (
        targetMayMatchAnyClientType(entry.target, clientDeclared, serverGroups)
      ) {
        return false;
      }
      if (extraCheck && !extraCheck(entry)) return false;
    }

    return true;
  };

  if (
    !checkDisjointPropertyEntries(server.emptyTextKept, client.emptyTextKept)
  ) {
    return false;
  }

  const clientUniqueKeys = new Set<string>();

  for (const entry of client.lifecycle) {
    if (isPlainRecord(entry) && Boolean(entry.unique)) {
      clientUniqueKeys.add(JSON.stringify(canonicalJson(entry.key)));
    }
  }

  if (
    !checkDisjointPropertyEntries(
      server.lifecycle,
      client.lifecycle,
      (entry) => {
        if (
          entry.unique === true &&
          clientUniqueKeys.has(JSON.stringify(canonicalJson(entry.key)))
        ) {
          return false;
        }

        return true;
      }
    )
  ) {
    return false;
  }

  if (!checkDisjointPropertyEntries(server.setValued, client.setValued)) {
    return false;
  }

  const clientExclusiveGroups = new Set<string>();

  for (const entry of client.exclusiveMarks) {
    if (isPlainRecord(entry) && isStringArray(entry.exclusiveGroupIds)) {
      for (const groupId of entry.exclusiveGroupIds) {
        clientExclusiveGroups.add(groupId);
      }
    }
  }

  if (
    !checkDisjointPropertyEntries(
      server.exclusiveMarks,
      client.exclusiveMarks,
      (entry) => {
        if (!isStringArray(entry.exclusiveGroupIds)) return false;
        for (const groupId of entry.exclusiveGroupIds) {
          if (clientExclusiveGroups.has(groupId)) return false;
        }

        return true;
      }
    )
  ) {
    return false;
  }

  if (client.grid === null) {
    if (server.grid !== null) {
      for (const [type] of server.grid.grids) {
        if (clientDeclared.has(type)) return false;
      }
      for (const [type] of server.grid.rows) {
        if (clientDeclared.has(type)) return false;
      }
      for (const [type] of server.grid.cells) {
        if (clientDeclared.has(type)) return false;
      }
    }
  } else {
    if (server.grid === null) return false;
    const clientHasOpenGrid = client.grid.grids.some(
      ([type]) =>
        clientElements.get(type)?.content?.allowsUnknownElements === true
    );
    const clientHasOpenRow = client.grid.rows.some(
      ([type]) =>
        clientElements.get(type)?.content?.allowsUnknownElements === true
    );
    const checkGridSubset = (
      serverMap: ReadonlyMap<string, unknown>,
      clientEntries: ReadonlyArray<readonly [string, unknown]>,
      blockAddedWhenOpen: boolean
    ): boolean => {
      const clientKeys = new Set<string>();

      for (const [type, clientSpec] of clientEntries) {
        clientKeys.add(type);
        const serverSpec = serverMap.get(type);

        if (!serverSpec || !canonicalEqual(serverSpec, clientSpec)) {
          return false;
        }
      }
      for (const type of serverMap.keys()) {
        if (
          !clientKeys.has(type) &&
          (clientDeclared.has(type) || blockAddedWhenOpen)
        ) {
          return false;
        }
      }

      return true;
    };

    if (
      !checkGridSubset(new Map(server.grid.grids), client.grid.grids, false) ||
      !checkGridSubset(
        new Map(server.grid.rows),
        client.grid.rows,
        clientHasOpenGrid
      ) ||
      !checkGridSubset(
        new Map(server.grid.cells),
        client.grid.cells,
        clientHasOpenGrid || clientHasOpenRow
      )
    ) {
      return false;
    }
  }

  const serverPropsById = new Map(server.properties.map((p) => [p.id, p]));
  const clientPropsById = new Map(client.properties.map((p) => [p.id, p]));

  for (const [id, clientProp] of clientPropsById) {
    const serverProp = serverPropsById.get(id);

    if (
      !serverProp ||
      serverProp.placement !== clientProp.placement ||
      !canonicalEqual(serverProp.key, clientProp.key) ||
      (serverProp.required && !clientProp.required) ||
      !isDescriptorSuperset(serverProp.descriptor, clientProp.descriptor)
    ) {
      return false;
    }
    if (!canonicalEqual(serverProp.target, clientProp.target)) {
      for (const type of clientDeclared) {
        const clientInterval = evaluateTargetIntervalForType(
          clientProp.target,
          type,
          serverGroups
        );
        const serverInterval = evaluateTargetIntervalForType(
          serverProp.target,
          type,
          serverGroups
        );

        if (clientInterval.may && !serverInterval.must) {
          return false;
        }
      }
    }
  }
  for (const [id, serverProp] of serverPropsById) {
    if (clientPropsById.has(id)) continue;
    if (
      serverProp.required &&
      targetMayMatchAnyClientType(
        serverProp.target,
        clientDeclared,
        serverGroups
      )
    ) {
      return false;
    }
  }

  const serverDeclaredSets = new Map(server.declaredRecordSets);
  const clientDeclaredSets = new Map(client.declaredRecordSets);

  for (const [name, clientScope] of clientDeclaredSets) {
    if (serverDeclaredSets.get(name) !== clientScope) return false;
  }

  const serverPlainFields = new Map(server.plainRecordFields);

  for (const [name, clientFields] of client.plainRecordFields) {
    const serverFields = serverPlainFields.get(name);

    if (!serverFields) return false;
    const serverFieldMap = new Map(serverFields);
    const clientFieldMap = new Map(clientFields);

    for (const [fieldName, clientField] of clientFieldMap) {
      const serverField = serverFieldMap.get(fieldName);

      if (
        !serverField ||
        (serverField.required && !clientField.required) ||
        !isDescriptorSuperset(serverField.descriptor, clientField.descriptor)
      ) {
        return false;
      }
    }
    for (const [fieldName, serverField] of serverFieldMap) {
      if (!clientFieldMap.has(fieldName) && serverField.required) {
        return false;
      }
    }
  }

  const serverRecords = new Map(server.records);
  const clientRecords = new Map(client.records);

  for (const [name, clientSpec] of clientRecords) {
    const serverSpec = serverRecords.get(name);

    if (!serverSpec || !canonicalEqual(serverSpec, clientSpec)) {
      return false;
    }
  }

  for (const [name, serverSpec] of serverRecords) {
    if (clientRecords.has(name)) continue;
    if (clientDeclaredSets.has(name)) return false;
    for (const ref of extractForeignKeyTargets(serverSpec)) {
      if (clientDeclaredSets.has(ref)) return false;
    }
  }

  return true;
};
