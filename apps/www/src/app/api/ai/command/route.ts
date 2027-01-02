import { safeValidateUIMessages } from 'ai';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { commandDemoConfig } from '@/lib/ai-chat-demo';
import { postWithEmulatedGateway } from '@/lib/ai-gateway-emulator';
import {
  AI_COMMAND_BYOK_MAX_BODY_BYTES,
  AI_COMMAND_MAX_BODY_BYTES,
  AI_MAX_MESSAGES,
  PREPAID_AI_MODEL,
  consumeByokAiQuota,
  consumePrepaidAiQuota,
  createJsonPostRequest,
  isAiDisabled,
  isValidGatewayModelId,
  payloadTooLargeResponse,
  readBoundedJsonBody,
  sanitizePrepaidMessages,
} from '@/lib/ai-route-guard';
import {
  type AICommandRequestBody,
  POST as command,
} from '@/registry/app/api/ai/command/route';

export const maxDuration = 15;

const prepaidInlineBlockRefSchema = z.object({
  markdown: z.string(),
  ref: z.string(),
});

const prepaidInlineFieldsSchema = z.object({
  blocks: z.array(prepaidInlineBlockRefSchema).optional(),
  intent: z.enum(['ask', 'comment', 'edit', 'generate', 'table']).optional(),
  lockedContext: z.string().optional(),
  markdown: z.string().optional(),
  prompt: z.string().optional(),
  selectionMarkdown: z.string().optional(),
  tableCells: z.array(prepaidInlineBlockRefSchema).optional(),
});

const prepaidInlineRequestSchema = prepaidInlineFieldsSchema.extend({
  ctx: prepaidInlineFieldsSchema.optional(),
});

const prepaidAgentConfigSchema = z.strictObject({
  access: z.enum(['edit', 'suggest']).optional(),
  comments: z.boolean().optional(),
  debug: z.boolean().optional(),
  ink: z.boolean().optional(),
  prefix: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});

export async function POST(request: NextRequest) {
  const parsed = await readBoundedJsonBody<
    AICommandRequestBody & Record<string, unknown>
  >(request, AI_COMMAND_BYOK_MAX_BODY_BYTES);

  if (!parsed.ok) {
    return parsed.response;
  }

  const { body, byteLength } = parsed;
  const userApiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';

  if (!userApiKey && byteLength > AI_COMMAND_MAX_BODY_BYTES) {
    return payloadTooLargeResponse();
  }

  if (Array.isArray(body.messages) && body.messages.length > AI_MAX_MESSAGES) {
    return NextResponse.json(
      { error: `Too many messages (maximum ${AI_MAX_MESSAGES}).` },
      { status: 400 }
    );
  }

  if (userApiKey) {
    if (isAiDisabled()) {
      return NextResponse.json(
        { error: 'AI service is temporarily disabled.' },
        { status: 503 }
      );
    }

    const byokQuota = consumeByokAiQuota(request);

    if (!byokQuota.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please try again shortly.' },
        {
          headers: { 'Retry-After': String(byokQuota.retryAfterSeconds) },
          status: 429,
        }
      );
    }

    const requestedModel =
      typeof body.model === 'string' ? body.model.trim() : '';

    if (
      requestedModel &&
      requestedModel !== 'auto' &&
      !isValidGatewayModelId(requestedModel)
    ) {
      return NextResponse.json(
        { error: 'Invalid model identifier.' },
        { status: 400 }
      );
    }

    return command(
      createJsonPostRequest(request, { ...body, apiKey: userApiKey })
    );
  }

  const sanitizedBody = Array.isArray(body.messages)
    ? { ...body, messages: sanitizePrepaidMessages(body.messages) }
    : body;

  if (sanitizedBody.mode === 'agent') {
    const validatedMessages = await safeValidateUIMessages({
      messages: Array.isArray(sanitizedBody.messages)
        ? sanitizedBody.messages
        : [],
    });

    if (!validatedMessages.success) {
      return NextResponse.json(
        { error: validatedMessages.error.message },
        { status: 400 }
      );
    }

    const parsedAgent = prepaidAgentConfigSchema.safeParse(
      sanitizedBody.agent === undefined ? {} : sanitizedBody.agent
    );

    if (!parsedAgent.success) {
      return NextResponse.json(
        { error: 'Invalid agent configuration.' },
        { status: 400 }
      );
    }
  } else {
    const parsedInline = prepaidInlineRequestSchema.safeParse(sanitizedBody);

    if (!parsedInline.success) {
      return NextResponse.json(
        { error: 'Invalid command context.' },
        { status: 400 }
      );
    }
  }

  const serverApiKey = process.env.AI_GATEWAY_API_KEY?.trim();

  if (
    serverApiKey &&
    !isAiDisabled() &&
    (await consumePrepaidAiQuota(request))
  ) {
    return command(
      createJsonPostRequest(request, {
        ...sanitizedBody,
        apiKey: serverApiKey,
        model: PREPAID_AI_MODEL,
      })
    );
  }

  return postWithEmulatedGateway(
    command,
    request,
    { ...sanitizedBody, model: undefined },
    commandDemoConfig(sanitizedBody as AICommandRequestBody)
  );
}
