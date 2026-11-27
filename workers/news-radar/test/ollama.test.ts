import assert from 'node:assert/strict';
import test from 'node:test';

import { OllamaProvider } from '#src/ollama';
import { OllamaReadinessGate } from '#src/ollama-readiness';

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

test('parses installed tags and explicitly reports a missing fallback model', async () => {
  const fetchMock = (async () =>
    new Response(
      JSON.stringify({
        models: [{ name: 'qwen3.5:4b' }, { model: 'embedding-model:latest' }],
      }),
      { status: 200 },
    )) as typeof fetch;
  const provider = new OllamaProvider(config(), fetchMock);

  const readiness = await provider.checkReadiness();

  assert.equal(readiness.ready, true);
  assert.equal(readiness.serviceHealthy, true);
  assert.equal(readiness.defaultModelAvailable, true);
  assert.equal(readiness.fallbackModelAvailable, false);
  assert.equal(readiness.activeModel, 'qwen3.5:4b');
  assert.deepEqual(readiness.missingModels, ['qwen3:8b']);
  assert.deepEqual(readiness.installedModels, ['embedding-model:latest', 'qwen3.5:4b']);
});

test('requires the configured default model even when the fallback is installed', async () => {
  const fetchMock = (async () =>
    new Response(JSON.stringify({ models: [{ name: 'qwen3:8b' }] }), {
      status: 200,
    })) as typeof fetch;
  const provider = new OllamaProvider(config(), fetchMock);

  const readiness = await provider.checkReadiness();

  assert.equal(readiness.ready, false);
  assert.equal(readiness.defaultModelAvailable, false);
  assert.equal(readiness.fallbackModelAvailable, true);
  assert.equal(readiness.activeModel, null);
  assert.deepEqual(readiness.missingModels, ['qwen3.5:4b']);
  assert.equal(await provider.isHealthy(), false);
});

test('caches readiness and exponentially backs off failed probes', async () => {
  let now = Date.parse('2026-11-28T00:00:00.000Z');
  let probes = 0;
  let ready = false;
  const gate = new OllamaReadinessGate(
    async () => {
      probes += 1;
      return {
        serviceHealthy: ready,
        installedModels: ready ? ['qwen3.5:4b'] : [],
        defaultModelAvailable: ready,
        fallbackModelAvailable: false,
        activeModel: ready ? 'qwen3.5:4b' : null,
        missingModels: ready ? ['qwen3:8b'] : ['qwen3.5:4b', 'qwen3:8b'],
        error: ready ? null : 'not ready',
      };
    },
    {
      now: () => now,
      initialBackoffMs: 1_000,
      maxBackoffMs: 8_000,
      readyTtlMs: 30_000,
    },
  );

  const first = await gate.check();
  assert.equal(first.failureCount, 1);
  assert.equal(Date.parse(first.nextCheckAt) - Date.parse(first.checkedAt), 1_000);
  assert.equal((await gate.check()).failureCount, 1);
  assert.equal(probes, 1);

  now += 1_000;
  const second = await gate.check();
  assert.equal(second.failureCount, 2);
  assert.equal(Date.parse(second.nextCheckAt) - Date.parse(second.checkedAt), 2_000);
  assert.equal(probes, 2);

  now += 1_999;
  await gate.check();
  assert.equal(probes, 2);

  now += 1;
  ready = true;
  const recovered = await gate.check();
  assert.equal(recovered.ready, true);
  assert.equal(recovered.failureCount, 0);
  assert.equal(Date.parse(recovered.nextCheckAt) - Date.parse(recovered.checkedAt), 30_000);
  assert.equal(probes, 3);

  now += 29_999;
  await gate.check();
  assert.equal(probes, 3);
});
