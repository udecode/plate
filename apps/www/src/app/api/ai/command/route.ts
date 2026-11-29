import type { NextRequest } from 'next/server';

import { commandDemoConfig } from '@/lib/ai-chat-demo';
import { postWithEmulatedGateway } from '@/lib/ai-gateway-emulator';
import {
  type AICommandRequestBody,
  POST as command,
} from '@/registry/app/api/ai/command/route';

export async function POST(request: NextRequest) {
  const body = (await request.clone().json()) as AICommandRequestBody;

  if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
    return command(request);
  }

  return postWithEmulatedGateway(
    command,
    request,
    body,
    commandDemoConfig(body)
  );
}
