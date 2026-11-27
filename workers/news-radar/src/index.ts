import { AgentClient } from '#src/agent-client';
import { AssetAcquisitionProcessor, MAX_ACQUISITION_BYTES } from '#src/asset-acquisition';
import { AssetPromotionRuntime } from '#src/asset-promotion';
import { loadConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import { EvaluationInputError, evaluateFile, evaluationErrorPayload } from '#src/evaluation';
import { HealthService, NvidiaSmiGpuMetricsProvider } from '#src/metrics';
import { HeartbeatRuntime } from '#src/heartbeat';
import {
  applyCleanup,
  checkDatabase,
  createBackup,
  planCleanup,
  recordCleanupPlan,
  verifyBackup,
} from '#src/maintenance';
import { OllamaProvider } from '#src/ollama';
import { JobQueue } from '#src/queue';
import { RssAtomAdapter } from '#src/rss-atom';
import { RemoteConfigRuntime } from '#src/remote-config';
import { SafeHttpClient } from '#src/safe-http';
import { StateStore } from '#src/state';
import { NewsRadarWorker } from '#src/worker';

const command = process.argv[2] ?? 'start';

async function runEvaluationCommand(): Promise<void> {
  try {
    const datasetPath = process.argv[3];
    if (!datasetPath) {
      throw new EvaluationInputError(
        'MISSING_ARGUMENT',
        'Evaluation dataset argument is required.',
      );
    }
    console.log(JSON.stringify(await evaluateFile(datasetPath), null, 2));
  } catch (error) {
    console.error(JSON.stringify(evaluationErrorPayload(error), null, 2));
    process.exitCode = 1;
  }
}

let activeDatabase: RadarDatabase | undefined;

async function main(): Promise<void> {
  if (command === 'evaluate') {
    await runEvaluationCommand();
    return;
  }

  const config = loadConfig();
  const database = new RadarDatabase(config.databasePath);
  activeDatabase = database;
  database.migrate();
  const queue = new JobQueue(database);
  const ollama = new OllamaProvider(config.ollama);

  if (command === 'migrate') {
    console.log(JSON.stringify({ migrated: true, database: database.path }));
    database.close();
    return;
  }

  if (command === 'health') {
    const health = new HealthService(
      database,
      queue,
      new NvidiaSmiGpuMetricsProvider(),
      () => ollama.isHealthy(),
      { maintenance: config.maintenance },
    );
    console.log(JSON.stringify(await health.snapshot(), null, 2));
    database.close();
    return;
  }

  if (command === 'database-check') {
    const result = await checkDatabase(database, config.maintenance);
    console.log(JSON.stringify(result, null, 2));
    database.close();
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === 'backup') {
    console.log(JSON.stringify(await createBackup(database, config.maintenance), null, 2));
    database.close();
    return;
  }

  if (command === 'verify-backup') {
    console.log(JSON.stringify(await verifyBackup(config.maintenance, process.argv[3]), null, 2));
    database.close();
    return;
  }

  if (command === 'cleanup-plan') {
    const plan = await planCleanup(database, config.maintenance);
    await recordCleanupPlan(config.maintenance, plan);
    console.log(JSON.stringify({ ...plan, applied: false }, null, 2));
    database.close();
    return;
  }

  if (command === 'cleanup-apply') {
    console.log(JSON.stringify(await applyCleanup(database, config.maintenance, true), null, 2));
    database.close();
    return;
  }

  if (command !== 'start') throw new Error(`Unknown command: ${command}`);
  const secret = process.env[config.agent.secretEnv];
  if (!secret)
    throw new Error(`Missing Agent secret environment variable: ${config.agent.secretEnv}`);
  const agent = new AgentClient({ ...config.agent, secret });
  const worker = new NewsRadarWorker(config, database, queue, ollama, agent);
  const feeds = new RssAtomAdapter(config.feeds, queue, new StateStore(database));
  const remoteConfig = new RemoteConfigRuntime(
    config.remoteConfig,
    config.feeds.sources,
    agent,
    feeds,
  );
  const heartbeat = new HeartbeatRuntime(config, agent, worker.health);
  const acquisition = config.assetPromotion.enabled
    ? new AssetAcquisitionProcessor(
        config.assetPromotion,
        agent,
        new SafeHttpClient({
          maxRedirects: config.assetPromotion.maxDownloadRedirects,
          maxResponseBytes: MAX_ACQUISITION_BYTES,
          timeoutMs: config.assetPromotion.downloadTimeoutMs,
          userAgent: config.feeds.userAgent,
        }),
        ollama,
      )
    : null;
  const promotions = config.assetPromotion.enabled
    ? new AssetPromotionRuntime(
        config.assetPromotion,
        agent,
        queue,
        undefined,
        acquisition ?? undefined,
      )
    : null;
  worker.registerProcessor('fetch_job', (job) => feeds.process(job));
  if (promotions) worker.registerProcessor('asset_job', (job) => promotions.process(job));
  await worker.start();
  await heartbeat.start();
  await remoteConfig.start();
  await feeds.start();
  if (promotions) await promotions.start();
  console.log(
    JSON.stringify({
      event: 'worker_started',
      workerId: config.workerId,
      metrics: `http://${config.metrics.host}:${config.metrics.port}/health`,
    }),
  );

  const stop = async () => {
    heartbeat.stop();
    remoteConfig.stop();
    if (promotions) await promotions.stop();
    feeds.stop();
    await worker.stop();
    database.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      event: 'worker_failed',
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  activeDatabase?.close();
  process.exitCode = 1;
});
