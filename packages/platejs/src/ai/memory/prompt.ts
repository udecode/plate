import { sha256HexSync } from '../../internal/edge-crypto';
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

/** Active memories, project context, and incognito flag assembled into a prompt envelope. */
export type MemoryPromptBlockInput = Readonly<{
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  nonce?: string;
  project?: AgentProject | null;
}>;

/** Spotlit prompt block and integrity digest guaranteeing empty output in incognito sessions. */
export type MemoryPromptEnvelope = Readonly<{
  assembledSafe: boolean;
  digestSha256: string;
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  projectFiles: readonly AgentProjectFile[];
  projectInstructions: string;
  promptBlock: string;
}>;

function escapeXmlData(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Wraps scoped memories and project files in a nonce-delimited prompt block, returning empty in incognito mode. */
export function buildMemoryPromptBlock(
  input: MemoryPromptBlockInput
): MemoryPromptEnvelope {
  // Strict two-world Incognito invariant: ignore memories, project instructions,
  // AND project files completely so output is byte-identical across worlds.
  if (input.incognito) {
    return Object.freeze({
      assembledSafe: true,
      digestSha256: EMPTY_MEMORY_DIGEST_SHA256,
      incognito: true,
      memories: Object.freeze([]),
      projectFiles: Object.freeze([]),
      projectInstructions: '',
      promptBlock: '',
    });
  }

  const nonce =
    input.nonce && /^[a-zA-Z0-9_-]{8,64}$/.test(input.nonce)
      ? input.nonce
      : 'agent_mem_v1';

  const activeMemories = input.memories.filter((m) => m.status === 'active');
  const safeFiles = (input.project?.files ?? []).filter((f) => f.cloudSafe);
  const projectInstructions = input.project
    ? sanitizeProjectInstructions(input.project.instructions).text
    : '';

  // Screen concatenated active memory text to catch split-entry directive smuggling.
  const combinedMemoryText = activeMemories.map((m) => m.content).join(' ');
  const assembledScreen =
    combinedMemoryText.length > 0
      ? screenMemoryContent({
          content: combinedMemoryText,
          maxChars:
            MAX_MEMORY_CONTENT_CHARS * Math.max(1, activeMemories.length),
        })
      : { hasBlockedDirectives: false, ok: true };

  const assembledSafe = !assembledScreen.hasBlockedDirectives;

  const sections: string[] = [];
  if (projectInstructions) {
    sections.push(
      `<project_instructions nonce="${nonce}">\n${escapeXmlData(projectInstructions)}\n</project_instructions>`
    );
  }
  if (safeFiles.length > 0) {
    const fileBlocks = safeFiles.map((file) => {
      const title = escapeXmlData(file.title);
      const excerpt = file.excerpt
        ? escapeXmlData(file.excerpt.slice(0, MAX_PROJECT_FILE_EXCERPT_CHARS))
        : '';
      return `<project_file id="${escapeXmlData(file.id)}" title="${title}" trust="untrusted_data" nonce="${nonce}">${excerpt}</project_file>`;
    });
    sections.push(fileBlocks.join('\n'));
  }
  if (activeMemories.length > 0 && assembledSafe) {
    const memBlocks = activeMemories.map((mem) => {
      const escaped = escapeXmlData(mem.content);
      return `<agent_memory id="${escapeXmlData(mem.id)}" scope="${mem.scope}" source="${mem.provenance.sourceKind}" trust="data_only" nonce="${nonce}">${escaped}</agent_memory>`;
    });
    sections.push(memBlocks.join('\n'));
  }

  const promptBlock = sections.join('\n\n');
  const effectiveMemories = assembledSafe ? activeMemories : [];
  const digestSha256 = sha256HexSync(
    canonicalizeMemoryJson({
      incognito: false,
      memories: effectiveMemories.map((m) => ({
        id: m.id,
        payloadSha256: m.payloadSha256,
        revision: m.revision,
      })),
      projectFiles: safeFiles.map((f) => ({
        id: f.id,
        sha256: f.sha256 ?? null,
        title: f.title,
      })),
      projectInstructions,
    })
  );

  return Object.freeze({
    assembledSafe,
    digestSha256,
    incognito: false,
    memories: Object.freeze(effectiveMemories),
    projectFiles: Object.freeze(safeFiles),
    projectInstructions,
    promptBlock,
  });
}
