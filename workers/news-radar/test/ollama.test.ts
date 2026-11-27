import assert from 'node:assert/strict';
import test from 'node:test';

import { OllamaProvider } from '#src/ollama';

const schema = {
  type: 'object' as const,
  additionalProperties: false,
  required: ['summary', 'priority'],
  properties: {
    summary: { type: 'string' as const, minLength: 1 },
    priority: { type: 'string' as const, enum: ['S', 'A', 'B', 'C'] },
  },
};

function config() {
  return {
    baseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'qwen3.5:4b',
    fallbackModel: 'qwen3:8b',
    contextTokens: 4096,
    timeoutMs: 1000,
    maxAttemptsPerModel: 2,
  };
}

test('sends JSON Schema format and the configured context size', async () => {
  let requestBody: Record<string, unknown> | undefined;
  const fetchMock = (async (_input: URL | RequestInfo, init?: RequestInit) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        model: 'qwen3.5:4b',
        message: { content: JSON.stringify({ summary: '摘要', priority: 'A' }) },
        prompt_eval_count: 10,
        eval_count: 5,
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const provider = new OllamaProvider(config(), fetchMock, async () => undefined);
  const result = await provider.runStructured<{ summary: string; priority: string }>({
    messages: [{ role: 'user', content: 'classify' }],
    schema,
  });

  assert.deepEqual(requestBody?.format, schema);
  assert.equal((requestBody?.options as { num_ctx: number }).num_ctx, 4096);
  assert.equal(result.data.priority, 'A');
  assert.equal(result.model, 'qwen3.5:4b');
});

test('retries invalid output then falls back for text-only work', async () => {
  const models: string[] = [];
  const fetchMock = (async (_input: URL | RequestInfo, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    if (body.model === 'qwen3.5:4b') return new Response('busy', { status: 503 });
    return new Response(
      JSON.stringify({
        model: 'qwen3:8b',
        message: { content: JSON.stringify({ summary: 'fallback', priority: 'B' }) },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const provider = new OllamaProvider(config(), fetchMock, async () => undefined);
  const result = await provider.runStructured({
    messages: [{ role: 'user', content: 'classify' }],
    schema,
  });

  assert.deepEqual(models, ['qwen3.5:4b', 'qwen3.5:4b', 'qwen3:8b']);
  assert.equal(result.model, 'qwen3:8b');
});

test('serializes concurrent inference requests', async () => {
  let active = 0;
  let maxActive = 0;
  const fetchMock = (async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    return new Response(
      JSON.stringify({ message: { content: JSON.stringify({ summary: 'ok', priority: 'B' }) } }),
      { status: 200 },
    );
  }) as typeof fetch;
  const provider = new OllamaProvider(config(), fetchMock, async () => undefined);
  await Promise.all([
    provider.runStructured({ messages: [{ role: 'user', content: 'one' }], schema }),
    provider.runStructured({ messages: [{ role: 'user', content: 'two' }], schema }),
  ]);
  assert.equal(maxActive, 1);
});

test('does not use the text-only fallback for image input', async () => {
  const models: string[] = [];
  const fetchMock = (async (_input: URL | RequestInfo, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    return new Response('failed', { status: 500 });
  }) as typeof fetch;
  const provider = new OllamaProvider(config(), fetchMock, async () => undefined);
  await assert.rejects(
    provider.runStructured({
      messages: [{ role: 'user', content: 'image', images: ['base64'] }],
      schema,
    }),
  );
  assert.deepEqual(models, ['qwen3.5:4b', 'qwen3.5:4b']);
});
