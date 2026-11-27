import type { JsonSchema } from '#src/json-schema';
import { validateJsonSchema } from '#src/json-schema';

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: string[];
}

export interface OllamaProviderConfig {
  baseUrl: string;
  defaultModel: string;
  fallbackModel: string;
  contextTokens: number;
  timeoutMs: number;
  maxAttemptsPerModel: number;
}

export interface StructuredInferenceRequest {
  messages: OllamaMessage[];
  schema: JsonSchema;
  model?: string;
  allowFallback?: boolean;
  temperature?: number;
}

export interface StructuredInferenceResult<T> {
  data: T;
  model: string;
  elapsedMs: number;
  promptTokens?: number;
  completionTokens?: number;
}

type FetchLike = typeof fetch;
type Sleep = (milliseconds: number) => Promise<void>;

interface OllamaChatResponse {
  model?: string;
  message?: { content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
}

function assertLocalOllamaUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port !== '11434') {
    throw new Error('Ollama must use http://127.0.0.1:11434');
  }
  return url;
}

function hasImages(messages: OllamaMessage[]): boolean {
  return messages.some((message) => (message.images?.length ?? 0) > 0);
}

export class OllamaProvider {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly baseUrl: URL;
  private readonly config: OllamaProviderConfig;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: Sleep;

  constructor(
    config: OllamaProviderConfig,
    fetchImpl: FetchLike = fetch,
    sleep: Sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.sleep = sleep;
    this.baseUrl = assertLocalOllamaUrl(config.baseUrl);
    if (config.contextTokens <= 0) throw new Error('Ollama contextTokens must be positive');
  }

  runStructured<T>(request: StructuredInferenceRequest): Promise<StructuredInferenceResult<T>> {
    const task = this.chain.then(
      () => this.executeStructured<T>(request),
      () => this.executeStructured<T>(request),
    );
    this.chain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async isHealthy(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(this.config.timeoutMs, 5000));
    timer.unref();
    try {
      const response = await this.fetchImpl(new URL('/api/tags', this.baseUrl), {
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async executeStructured<T>(
    request: StructuredInferenceRequest,
  ): Promise<StructuredInferenceResult<T>> {
    const primaryModel = request.model ?? this.config.defaultModel;
    const models = [primaryModel];
    if (
      request.allowFallback !== false &&
      !hasImages(request.messages) &&
      this.config.fallbackModel &&
      this.config.fallbackModel !== primaryModel
    ) {
      models.push(this.config.fallbackModel);
    }

    const errors: string[] = [];
    for (const model of models) {
      for (let attempt = 1; attempt <= this.config.maxAttemptsPerModel; attempt += 1) {
        try {
          return await this.callModel<T>(model, request);
        } catch (error) {
          errors.push(
            `${model} attempt ${attempt}: ${error instanceof Error ? error.message : String(error)}`,
          );
          if (attempt < this.config.maxAttemptsPerModel) await this.sleep(250 * 2 ** (attempt - 1));
        }
      }
    }
    throw new Error(`Ollama structured inference failed: ${errors.join('; ')}`);
  }

  private async callModel<T>(
    model: string,
    request: StructuredInferenceRequest,
  ): Promise<StructuredInferenceResult<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    timer.unref();
    const startedAt = performance.now();
    try {
      const response = await this.fetchImpl(new URL('/api/chat', this.baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: request.schema,
          messages: request.messages,
          options: {
            num_ctx: this.config.contextTokens,
            temperature: request.temperature ?? 0.1,
          },
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
      }

      const payload = (await response.json()) as OllamaChatResponse;
      const content = payload.message?.content;
      if (!content) throw new Error('Ollama returned an empty message');
      let data: unknown;
      try {
        data = JSON.parse(content);
      } catch {
        throw new Error('Ollama response is not valid JSON');
      }
      const validationErrors = validateJsonSchema(request.schema, data);
      if (validationErrors.length > 0) {
        throw new Error(`Schema validation failed: ${validationErrors.slice(0, 5).join(', ')}`);
      }
      return {
        data: data as T,
        model: payload.model ?? model,
        elapsedMs: performance.now() - startedAt,
        promptTokens: payload.prompt_eval_count,
        completionTokens: payload.eval_count,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
