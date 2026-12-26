import { sameValue } from '../../../core';
import { isBareAutolinkLiteral } from '../../../interchange';
import type {
  Heading,
  Link,
  Nodes,
  Paragraph,
  Root,
  TableCell,
} from '../mdast';
import { joinMarkdownTexts } from './markdownIntrinsics';

type BareLinkContainer = Heading | Paragraph | TableCell;

const MAX_CANDIDATES_PER_CONTAINER = 512;
const EMPTY_BARE_LINKS: ReadonlySet<Link> = new Set();
// oxlint-disable-next-line no-control-regex -- reject ASCII C0 and DEL control characters in bare autolinks
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

const isBareLinkCandidate = (node: Link, inTableCell: boolean): boolean =>
  !node.title &&
  node.children.length === 1 &&
  node.children[0]?.type === 'text' &&
  node.children[0].value === node.url &&
  isBareAutolinkLiteral(node.url) &&
  !CONTROL_CHAR_RE.test(node.url) &&
  (!inTableCell || !node.url.includes('|'));

const collectContainerLinks = (
  node: Nodes,
  inTableCell: boolean,
  allLinks: Link[],
  candidates: Array<{ allLinkIndex: number; link: Link }>
) => {
  if (node.type === 'link') {
    const allLinkIndex = allLinks.length;

    allLinks.push(node);
    if (isBareLinkCandidate(node, inTableCell)) {
      candidates.push({ allLinkIndex, link: node });
    }
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectContainerLinks(child, inTableCell, allLinks, candidates);
    }
  }
};

type CandidateContainerEntry = Readonly<{
  allLinkCount: number;
  candidates: ReadonlyArray<Readonly<{ allLinkIndex: number; link: Link }>>;
  container: BareLinkContainer;
}>;

const collectCandidateContainers = (
  node: Nodes,
  entries: CandidateContainerEntry[]
) => {
  if (
    node.type === 'paragraph' ||
    node.type === 'heading' ||
    node.type === 'tableCell'
  ) {
    const allLinks: Link[] = [];
    const candidates: Array<{ allLinkIndex: number; link: Link }> = [];

    collectContainerLinks(
      node,
      node.type === 'tableCell',
      allLinks,
      candidates
    );
    if (
      candidates.length > 0 &&
      candidates.length <= MAX_CANDIDATES_PER_CONTAINER
    ) {
      entries.push({
        allLinkCount: allLinks.length,
        candidates,
        container: node,
      });
    }

    return;
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectCandidateContainers(child, entries);
    }
  }
};

const wrapContainer = (container: BareLinkContainer): Root =>
  container.type === 'tableCell'
    ? {
        children: [
          {
            align: [null],
            children: [{ children: [container], type: 'tableRow' }],
            type: 'table',
          },
        ],
        type: 'root',
      }
    : {
        children: [container],
        type: 'root',
      };

const unwrapContainer = (
  root: Root,
  kind: BareLinkContainer['type']
): BareLinkContainer | null => {
  if (root.children.length !== 1) return null;
  const [first] = root.children;

  if (kind === 'tableCell') {
    if (
      first?.type !== 'table' ||
      first.children.length !== 1 ||
      first.children[0]?.children.length !== 1
    ) {
      return null;
    }

    return first.children[0].children[0] ?? null;
  }

  return first?.type === kind ? first : null;
};

const stripLocations = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripLocations);
  if (typeof value !== 'object' || value === null) return value;

  const result: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (key === 'data' || key === 'position' || entry === undefined) continue;
    result[key] = stripLocations(entry);
  }

  return result;
};

const sameChildren = (left: readonly Nodes[], right: readonly Nodes[]) =>
  left.length === right.length &&
  left.every((child, index) => sameMdastNode(child, right[index]));

const sameMdastNode = (left: Nodes, right: Nodes): boolean => {
  if (left.type !== right.type) return false;

  switch (left.type) {
    case 'break':
    case 'thematicBreak': {
      return true;
    }
    case 'html':
    case 'inlineCode':
    case 'text': {
      return left.value === (right as typeof left).value;
    }
    case 'heading': {
      const other = right as Heading;

      return (
        left.depth === other.depth &&
        sameChildren(left.children, other.children)
      );
    }
    case 'link': {
      const other = right as Link;

      return (
        left.url === other.url &&
        (left.title ?? null) === (other.title ?? null) &&
        sameChildren(left.children, other.children)
      );
    }
    case 'image': {
      const other = right as typeof left;

      return (
        left.url === other.url &&
        (left.title ?? null) === (other.title ?? null) &&
        (left.alt ?? '') === (other.alt ?? '')
      );
    }
    case 'delete':
    case 'emphasis':
    case 'paragraph':
    case 'strong':
    case 'tableCell': {
      return sameChildren(left.children, (right as typeof left).children);
    }
    default: {
      return sameValue(stripLocations(left), stripLocations(right));
    }
  }
};

type LinkSnapshot = Readonly<{
  label: string | null;
  next: Nodes | undefined;
  parentType: string;
  prev: Nodes | undefined;
  title: string | null;
  url: string;
}>;

const collectLinkSnapshots = (
  parent: Readonly<{ children: readonly Nodes[]; type: string }>,
  snapshots: LinkSnapshot[]
) => {
  parent.children.forEach((child, index) => {
    if (child.type === 'link') {
      const label =
        child.children.length === 1 && child.children[0]?.type === 'text'
          ? child.children[0].value
          : null;

      snapshots.push({
        label,
        next: parent.children[index + 1],
        parentType: parent.type,
        prev: parent.children[index - 1],
        title: child.title ?? null,
        url: child.url,
      });
    }
    if ('children' in child) {
      collectLinkSnapshots(child, snapshots);
    }
  });
};

const sameLinkSnapshot = (left: LinkSnapshot, right: LinkSnapshot) =>
  left.url === right.url &&
  left.title === right.title &&
  left.label === right.label &&
  left.parentType === right.parentType &&
  (left.prev === undefined || right.prev === undefined
    ? left.prev === right.prev
    : sameMdastNode(left.prev, right.prev)) &&
  (left.next === undefined || right.next === undefined
    ? left.next === right.next
    : sameMdastNode(left.next, right.next));

const parseContainer = (
  parse: (source: string) => Root,
  kind: BareLinkContainer['type'],
  markdown: string
): BareLinkContainer | null => {
  const root = parse(markdown);

  if (/[&\\]/.test(markdown)) joinMarkdownTexts(root);

  return unwrapContainer(root, kind);
};

export type BareLinkProbeIo = Readonly<{
  parse: (source: string) => Root;
  stringify: (tree: Root) => string;
  withBareLinks: <T>(bareLinks: ReadonlySet<Link>, run: () => T) => T;
}>;

const renderAndParseContainer = (
  container: BareLinkContainer,
  bareLinks: ReadonlySet<Link>,
  { parse, stringify, withBareLinks }: BareLinkProbeIo
): BareLinkContainer | null =>
  parseContainer(
    parse,
    container.type,
    withBareLinks(bareLinks, () => stringify(wrapContainer(container)))
  );

const siblingKey = (node: Nodes | undefined) =>
  node === undefined
    ? ''
    : node.type === 'text' || node.type === 'html' || node.type === 'inlineCode'
      ? `${node.type}:${node.value}`
      : node.type;

const snapshotKey = (snapshot: LinkSnapshot) =>
  `${snapshot.url}\0${snapshot.title ?? ''}\0${snapshot.parentType}\0${snapshot.label ?? ''}\0${siblingKey(snapshot.prev)}\0${siblingKey(snapshot.next)}`;

export const collectSafeBareLinksWith = (
  tree: Root,
  io: BareLinkProbeIo
): ReadonlySet<Link> => {
  const entries: CandidateContainerEntry[] = [];

  collectCandidateContainers(tree, entries);
  if (entries.length === 0) return EMPTY_BARE_LINKS;

  const accepted = new Set<Link>();

  for (const { allLinkCount, candidates, container } of entries) {
    const trial = new Set(candidates.map((entry) => entry.link));
    const parsedTrial = renderAndParseContainer(container, trial, io);

    if (parsedTrial && sameMdastNode(parsedTrial, container)) {
      for (const link of trial) accepted.add(link);
      continue;
    }

    const parsedBaseline = renderAndParseContainer(
      container,
      EMPTY_BARE_LINKS,
      io
    );

    if (!parsedBaseline) continue;
    if (parsedTrial && sameMdastNode(parsedTrial, parsedBaseline)) {
      for (const link of trial) accepted.add(link);
      continue;
    }
    if (!parsedTrial || candidates.length <= 1) continue;

    const baseSnapshots: LinkSnapshot[] = [];
    const trialSnapshots: LinkSnapshot[] = [];

    collectLinkSnapshots(parsedBaseline, baseSnapshots);
    collectLinkSnapshots(parsedTrial, trialSnapshots);
    if (baseSnapshots.length !== allLinkCount) continue;

    const trialByKey = new Map<string, number[]>();

    trialSnapshots.forEach((snapshot, index) => {
      const key = snapshotKey(snapshot);
      const list = trialByKey.get(key);

      if (list) list.push(index);
      else trialByKey.set(key, [index]);
    });

    const trialKeyCursor = new Map<string, number>();
    const survivors = new Set<Link>();
    let cursor = 0;

    for (const { allLinkIndex, link } of candidates) {
      const expected = baseSnapshots[allLinkIndex];

      if (!expected) continue;

      const key = snapshotKey(expected);
      const indices = trialByKey.get(key);

      if (!indices) continue;

      let pos = trialKeyCursor.get(key) ?? 0;

      while (pos < indices.length && indices[pos] < cursor) {
        pos += 1;
      }

      let matched = -1;

      for (let scan = pos; scan < indices.length; scan += 1) {
        const trialIndex = indices[scan];

        if (sameLinkSnapshot(expected, trialSnapshots[trialIndex])) {
          matched = trialIndex;
          pos = scan + 1;
          break;
        }
      }
      trialKeyCursor.set(key, pos);
      if (matched !== -1) {
        survivors.add(link);
        cursor = matched + 1;
      }
    }

    if (survivors.size === 0) continue;

    const parsedRetry = renderAndParseContainer(container, survivors, io);

    if (parsedRetry && sameMdastNode(parsedRetry, parsedBaseline)) {
      for (const link of survivors) accepted.add(link);
    }
  }

  return accepted;
};
