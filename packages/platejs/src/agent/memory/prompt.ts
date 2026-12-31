import { sha256HexSync } from '../../internal/edge-crypto';
import { escapeXmlText } from '../../safety/untrusted';
import {
  type AgentMemoryEntry,
  type AgentProject,
  type AgentProjectFile,
  EMPTY_MEMORY_DIGEST_SHA256,
  MAX_MEMORY_CONTENT_CHARS,
  MAX_PROJECT_FILE_EXCERPT_CHARS,
  canonicalizeMemoryJson,
} from './entries';
import { sanitizeProjectInstructions, screenMemoryContent } from './screening';

/** The memory part of a prompt, and the digest of what went into it. */
export type MemoryPromptEnvelope = Readonly<{
  assembledSafe: boolean;
  digestSha256: string;
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  projectFiles: readonly AgentProjectFile[];
  projectInstructions: string;
  promptBlock: string;
}>;

const escapeData = (text: string): string =>
  escapeXmlText(text).replaceAll('"', '&quot;');

/** Puts the memories, instructions and files of a chat in one prompt block. */
export function buildMemoryPromptBlock(
  input: Readonly<{
    incognito: boolean;
    memories: readonly AgentMemoryEntry[];
    nonce?: string;
    project?: AgentProject | null;
  }>
): MemoryPromptEnvelope {
  // An incognito chat gets the same bytes whatever its owner has stored.
  if (input.incognito) {
    return {
      assembledSafe: true,
      digestSha256: EMPTY_MEMORY_DIGEST_SHA256,
      incognito: true,
      memories: [],
      projectFiles: [],
      projectInstructions: '',
      promptBlock: '',
    };
  }
  const { nonce: rawNonce = '', project } = input;
  const nonce = /^[a-zA-Z0-9_-]{8,64}$/.test(rawNonce)
    ? rawNonce
    : 'agent_mem_v1';
  const active = input.memories.filter(({ status }) => status === 'active');
  const projectFiles = (project?.files ?? []).filter(
    ({ cloudSafe }) => cloudSafe
  );
  const instructions = sanitizeProjectInstructions(project?.instructions ?? '');
  const projectInstructions = instructions.ok ? instructions.text : '';
  // An instruction may be split over several harmless memories.
  const areMemoriesSafe =
    !active.length ||
    screenMemoryContent({
      content: active.map(({ content }) => content).join(' '),
      maxChars: (MAX_MEMORY_CONTENT_CHARS + 1) * active.length,
    }).ok;
  const memories = areMemoriesSafe ? active : [];
  const sections = [
    projectInstructions &&
      `<project_instructions nonce="${nonce}">\n${escapeData(projectInstructions)}\n</project_instructions>`,
    projectFiles
      .map(
        ({ excerpt = '', id, title }) =>
          `<project_file id="${escapeData(id)}" title="${escapeData(title)}" trust="untrusted_data" nonce="${nonce}">${escapeData(excerpt.slice(0, MAX_PROJECT_FILE_EXCERPT_CHARS))}</project_file>`
      )
      .join('\n'),
    memories
      .map(
        ({ content, id, provenance, scope }) =>
          `<agent_memory id="${escapeData(id)}" scope="${scope}" source="${provenance.sourceKind}" trust="data_only" nonce="${nonce}">${escapeData(content)}</agent_memory>`
      )
      .join('\n'),
  ];

  return {
    assembledSafe: instructions.ok && areMemoriesSafe,
    digestSha256: sha256HexSync(
      canonicalizeMemoryJson({
        incognito: false,
        memories: memories.map(({ id, payloadSha256, revision }) => ({
          id,
          payloadSha256,
          revision,
        })),
        projectFiles: projectFiles.map(({ id, sha256, title }) => ({
          id,
          sha256: sha256 ?? null,
          title,
        })),
        projectInstructions,
      })
    ),
    incognito: false,
    memories,
    projectFiles,
    projectInstructions,
    promptBlock: sections.filter(Boolean).join('\n\n'),
  };
}
