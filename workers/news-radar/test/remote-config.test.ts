import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { FeedSourceConfig, RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import { JobQueue } from '#src/queue';
import { RemoteConfigRuntime, parseRemoteRuntimeConfig } from '#src/remote-config';
import { RssAtomAdapter, type FeedSourceMetadata } from '#src/rss-atom';
import { StateStore } from '#src/state';

function feedConfig(sources: FeedSourceConfig[]): RadarConfig['feeds'] {
  return {
    lookbackDays: 7,
    schedulerIntervalMs: 60_000,
    maxRedirects: 3,
    maxResponseBytes: 1024 * 1024,
    userAgent: 'test',
    sources,
  };
}

function response(sources: unknown[]) {
  return {
    data: {
      config: {
        schemaVersion: 'config-v1',
        ingestionSchemaVersion: '1.0',
        intervals: {
          heartbeatSeconds: 60,
          heartbeatStaleSeconds: 300,
          commandPollSeconds: 15,
        },
        aiPolicy: {
          defaultProvider: 'OLLAMA',
          cloudProviderEnabled: false,
          directPublicationAllowed: false,
        },
        sources,
      },
    },
  };
}

function remoteSource(overrides: Record<string, unknown> = {}) {
  return {
    key: 'remote-only',
    name: 'Remote Source',
    platform: 'WEB',
    method: 'RSS',
    feedUrl: 'https://remote.example.com/feed.xml',
    keywords: ['Chilam'],
    priority: 'S',
    checkIntervalMinutes: 5,
    ...overrides,
  };
}

test('validates remote config and maps priority and intervals deterministically', () => {
  const parsed = parseRemoteRuntimeConfig(response([remoteSource()]).data.config);
  assert.equal(parsed.sources[0].priority, 'S');
  assert.throws(
    () => parseRemoteRuntimeConfig(response([remoteSource({ priority: 'Z' })]).data.config),
    /priority/,
  );
  assert.throws(
    () =>
      parseRemoteRuntimeConfig(
        response([remoteSource({ feedUrl: 'http://127.0.0.1/private' })]).data.config,
      ),
    /blocked|not allowed|URL/i,
  );
});

test('merges remote sources, restores local overrides, and disables removed remote-only sources', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-remote-config-'));
  const database = new RadarDatabase(join(directory, 'test.sqlite'));
  database.migrate();
  const state = new StateStore(database);
  const localSources: FeedSourceConfig[] = [
    {
      key: 'local-only',
      name: 'Local Only',
      url: 'https://local.example.com/feed.xml',
      enabled: true,
      intervalMs: 900_000,
      managedBy: 'LOCAL',
    },
    {
      key: 'overlap',
      name: 'Local Overlap',
      url: 'https://local.example.com/overlap.xml',
      enabled: true,
      intervalMs: 900_000,
      priority: 1,
      managedBy: 'LOCAL',
    },
  ];
  const adapter = new RssAtomAdapter(feedConfig([...localSources]), new JobQueue(database), state);
  adapter.syncConfiguredSources();
  const responses = [
    response([
      remoteSource(),
      remoteSource({
        key: 'overlap',
        name: 'Remote Overlap',
        feedUrl: 'https://remote.example.com/overlap.xml',
        priority: 'A',
      }),
    ]),
    response([]),
  ];
  const runtime = new RemoteConfigRuntime(
    { enabled: true, refreshIntervalMs: 60_000 },
    localSources,
    {
      async fetchConfig() {
        return responses.shift();
      },
    },
    adapter,
  );
  try {
    assert.equal(await runtime.refresh(), true);
    const remote = state.getSource<FeedSourceMetadata>('remote-only');
    const overlap = state.getSource<FeedSourceMetadata>('overlap');
    assert.equal(remote?.metadata.priority, 400);
    assert.equal(remote?.metadata.intervalMs, 300_000);
    assert.equal(remote?.metadata.managedBy, 'REMOTE');
    assert.equal(overlap?.metadata.url, 'https://remote.example.com/overlap.xml');
    assert.equal(overlap?.metadata.priority, 300);

    assert.equal(await runtime.refresh(), true);
    const removed = state.getSource<FeedSourceMetadata>('remote-only');
    const restored = state.getSource<FeedSourceMetadata>('overlap');
    assert.equal(removed?.status, 'DISABLED');
    assert.equal(removed?.metadata.enabled, false);
    assert.equal(restored?.metadata.managedBy, 'LOCAL');
    assert.equal(restored?.metadata.url, 'https://local.example.com/overlap.xml');
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('keeps the last valid remote config when a refresh is invalid', async () => {
  const database = new RadarDatabase(':memory:');
  database.migrate();
  const state = new StateStore(database);
  const adapter = new RssAtomAdapter(feedConfig([]), new JobQueue(database), state);
  const responses = [response([remoteSource()]), response([remoteSource({ method: 'WEB' })])];
  const runtime = new RemoteConfigRuntime(
    { enabled: true, refreshIntervalMs: 60_000 },
    [],
    {
      async fetchConfig() {
        return responses.shift();
      },
    },
    adapter,
  );
  const originalError = console.error;
  console.error = () => undefined;
  try {
    assert.equal(await runtime.refresh(), true);
    assert.equal(await runtime.refresh(), false);
    const retained = state.getSource<FeedSourceMetadata>('remote-only');
    assert.equal(retained?.status, 'ACTIVE');
    assert.equal(retained?.metadata.url, 'https://remote.example.com/feed.xml');
    assert.equal(retained?.metadata.enabled, true);
  } finally {
    console.error = originalError;
    database.close();
  }
});

test('retains persisted remote sources across restart when the first refresh is invalid', async () => {
  const database = new RadarDatabase(':memory:');
  database.migrate();
  const state = new StateStore(database);
  state.upsertSource({
    sourceKey: 'persisted-remote',
    sourceName: 'Persisted Remote',
    status: 'ACTIVE',
    metadata: {
      adapter: 'RSS_ATOM',
      url: 'https://remote.example.com/persisted.xml',
      enabled: true,
      intervalMs: 300_000,
      priority: 400,
      requestTimeoutMs: 30_000,
      maxItemsPerPoll: 50,
      managedBy: 'REMOTE',
    },
  });
  const adapter = new RssAtomAdapter(feedConfig([]), new JobQueue(database), state);
  const runtime = new RemoteConfigRuntime(
    { enabled: true, refreshIntervalMs: 60_000 },
    [],
    {
      async fetchConfig() {
        return response([remoteSource({ priority: 'INVALID' })]);
      },
    },
    adapter,
  );
  const originalError = console.error;
  console.error = () => undefined;
  try {
    assert.equal(await runtime.refresh(), false);
    adapter.syncConfiguredSources();
    const retained = state.getSource<FeedSourceMetadata>('persisted-remote');
    assert.equal(retained?.status, 'ACTIVE');
    assert.equal(retained?.metadata.enabled, true);
  } finally {
    console.error = originalError;
    database.close();
  }
});
