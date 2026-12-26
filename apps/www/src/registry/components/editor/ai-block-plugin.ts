import { BaseAiBlockPlugin } from 'platejs/ai';

export {
  AI_BLOCK_TYPE,
  type AiBlockConfig,
  type AiBlockElement,
  BaseAiBlockPlugin,
  flattenNestedAiBlocks,
  insertAiBlock,
  mintAiBlockId,
  sanitizeAiBlockProps,
  setAiBlockConfig,
} from 'platejs/ai';

export const BaseAiBlockKit = [BaseAiBlockPlugin] as const;
