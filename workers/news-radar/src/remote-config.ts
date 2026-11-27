import type { FeedSourceConfig, RadarConfig } from '#src/config';
import { RssAtomAdapter } from '#src/rss-atom';
import { assertSafeHttpUrl } from '#src/safe-http';

const PRIORITY_VALUES = { S: 400, A: 300, B: 200, C: 100 } as const;

interface RemoteSource {
  key: string;
  name: string;
  platform: string;
  method: 'RSS' | 'ATOM';
  feedUrl: string;
  keywords: string[];
  priority: keyof typeof PRIORITY_VALUES;
  checkIntervalMinutes: number;
}

interface RemoteRuntimeConfig {
  schemaVersion: 'config-v1';
  ingestionSchemaVersion: '1.0';
  intervals: {
    heartbeatSeconds: number;
    heartbeatStaleSeconds: number;
    commandPollSeconds: number;
  };
  aiPolicy: {
    defaultProvider: 'OLLAMA';
    cloudProviderEnabled: false;
    directPublicationAllowed: false;
  };
  sources: RemoteSource[];
}

interface RemoteConfigResponse {
  data: { config: unknown };
}

interface RemoteConfigClient {
  fetchConfig(): Promise<unknown>;
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new Error(`${name} is invalid`);
  }
  return value.trim();
}

function positiveInteger(value: unknown, name: string, maximum: number): number {
  if (!Number.isInteger(value) || Number(value) <= 0 || Number(value) > maximum) {
    throw new Error(`${name} is invalid`);
  }
  return Number(value);
}

function parseSource(value: unknown, index: number): RemoteSource {
  const source = object(value, `sources[${index}]`);
  const method = source.method;
  if (method !== 'RSS' && method !== 'ATOM') {
    throw new Error(`sources[${index}].method is invalid`);
  }
  const priority = source.priority;
  if (priority !== 'S' && priority !== 'A' && priority !== 'B' && priority !== 'C') {
    throw new Error(`sources[${index}].priority is invalid`);
  }
  if (!Array.isArray(source.keywords) || source.keywords.length > 100) {
    throw new Error(`sources[${index}].keywords is invalid`);
  }
  const keywords = source.keywords.map((keyword, keywordIndex) =>
    requiredText(keyword, `sources[${index}].keywords[${keywordIndex}]`, 100),
  );
  return {
    key: requiredText(source.key, `sources[${index}].key`, 100),
    name: requiredText(source.name, `sources[${index}].name`, 200),
    platform: requiredText(source.platform, `sources[${index}].platform`, 100),
    method,
    feedUrl: assertSafeHttpUrl(
      requiredText(source.feedUrl, `sources[${index}].feedUrl`, 2048),
    ).toString(),
    keywords,
    priority,
    checkIntervalMinutes: positiveInteger(
      source.checkIntervalMinutes,
      `sources[${index}].checkIntervalMinutes`,
      7 * 24 * 60,
    ),
  };
}

export function parseRemoteRuntimeConfig(value: unknown): RemoteRuntimeConfig {
  const config = object(value, 'config');
  if (config.schemaVersion !== 'config-v1') throw new Error('config.schemaVersion is invalid');
  if (config.ingestionSchemaVersion !== '1.0') {
    throw new Error('config.ingestionSchemaVersion is unsupported');
  }
  const intervals = object(config.intervals, 'config.intervals');
  const aiPolicy = object(config.aiPolicy, 'config.aiPolicy');
  if (
    aiPolicy.defaultProvider !== 'OLLAMA' ||
    aiPolicy.cloudProviderEnabled !== false ||
    aiPolicy.directPublicationAllowed !== false
  ) {
    throw new Error('config.aiPolicy violates the local-only review boundary');
  }
  if (!Array.isArray(config.sources) || config.sources.length > 500) {
    throw new Error('config.sources is invalid');
  }
  const sources = config.sources.map(parseSource);
  if (new Set(sources.map((source) => source.key)).size !== sources.length) {
    throw new Error('config.sources contains duplicate keys');
  }
  return {
    schemaVersion: 'config-v1',
    ingestionSchemaVersion: '1.0',
    intervals: {
      heartbeatSeconds: positiveInteger(
        intervals.heartbeatSeconds,
        'config.intervals.heartbeatSeconds',
        86_400,
      ),
      heartbeatStaleSeconds: positiveInteger(
        intervals.heartbeatStaleSeconds,
        'config.intervals.heartbeatStaleSeconds',
        604_800,
      ),
      commandPollSeconds: positiveInteger(
        intervals.commandPollSeconds,
        'config.intervals.commandPollSeconds',
        86_400,
      ),
    },
    aiPolicy: {
      defaultProvider: 'OLLAMA',
      cloudProviderEnabled: false,
      directPublicationAllowed: false,
    },
    sources,
  };
}

export function remoteSourceToFeed(source: RemoteSource): FeedSourceConfig {
  return {
    key: source.key,
    name: source.name,
    url: source.feedUrl,
    enabled: true,
    intervalMs: source.checkIntervalMinutes * 60_000,
    priority: PRIORITY_VALUES[source.priority],
    platform: source.platform,
    method: source.method,
    keywords: [...source.keywords],
    managedBy: 'REMOTE',
  };
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/https?:\/\/[^\s]+/gi, '[url]').slice(0, 500);
}

export class RemoteConfigRuntime {
  private readonly options: RadarConfig['remoteConfig'];
  private readonly localSources: FeedSourceConfig[];
  private readonly agent: RemoteConfigClient;
  private readonly feeds: RssAtomAdapter;
  private timer: NodeJS.Timeout | null = null;
  private refreshing: Promise<boolean> | null = null;

  constructor(
    options: RadarConfig['remoteConfig'],
    localSources: FeedSourceConfig[],
    agent: RemoteConfigClient,
    feeds: RssAtomAdapter,
  ) {
    this.options = options;
    this.localSources = localSources.map((source) => ({ ...source, managedBy: 'LOCAL' }));
    this.agent = agent;
    this.feeds = feeds;
  }

  async start(): Promise<void> {
    if (!this.options.enabled) return;
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.options.refreshIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async refresh(): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.performRefresh();
    try {
      return await this.refreshing;
    } finally {
      this.refreshing = null;
    }
  }

  private async performRefresh(): Promise<boolean> {
    try {
      const response = (await this.agent.fetchConfig()) as RemoteConfigResponse;
      const data = object(response?.data, 'response.data');
      const config = parseRemoteRuntimeConfig(data.config);
      const remoteSources = config.sources.map(remoteSourceToFeed);
      const merged = new Map(this.localSources.map((source) => [source.key, source]));
      for (const source of remoteSources) merged.set(source.key, source);
      this.feeds.replaceConfiguredSources(
        [...merged.values()],
        new Set(remoteSources.map((source) => source.key)),
      );
      return true;
    } catch (error) {
      console.error(
        JSON.stringify({ event: 'remote_config_refresh_failed', error: boundedError(error) }),
      );
      return false;
    }
  }
}
