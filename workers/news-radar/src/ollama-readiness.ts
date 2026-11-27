export interface OllamaReadinessProbeResult {
  serviceHealthy: boolean;
  installedModels: string[];
  defaultModelAvailable: boolean;
  fallbackModelAvailable: boolean;
  activeModel: string | null;
  missingModels: string[];
  error: string | null;
}

export interface OllamaReadinessStatus extends OllamaReadinessProbeResult {
  ready: boolean;
  checkedAt: string;
  nextCheckAt: string;
  failureCount: number;
}

export interface OllamaReadinessGateOptions {
  readyTtlMs?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  onUpdate?: (status: OllamaReadinessStatus) => void;
}

type ReadinessProbe = () => Promise<OllamaReadinessProbeResult>;

const DEFAULT_READY_TTL_MS = 30_000;
const DEFAULT_INITIAL_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;

function positiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be positive`);
  return value;
}

export class OllamaReadinessGate {
  private readonly probe: ReadinessProbe;
  private readonly readyTtlMs: number;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;
  private readonly onUpdate?: (status: OllamaReadinessStatus) => void;
  private cached: OllamaReadinessStatus | null = null;
  private nextCheckAtMs = 0;
  private inFlight: Promise<OllamaReadinessStatus> | null = null;

  constructor(probe: ReadinessProbe, options: OllamaReadinessGateOptions = {}) {
    this.probe = probe;
    this.readyTtlMs = positiveInteger(options.readyTtlMs ?? DEFAULT_READY_TTL_MS, 'readyTtlMs');
    this.initialBackoffMs = positiveInteger(
      options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS,
      'initialBackoffMs',
    );
    this.maxBackoffMs = positiveInteger(
      options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS,
      'maxBackoffMs',
    );
    if (this.maxBackoffMs < this.initialBackoffMs) {
      throw new Error('maxBackoffMs must be greater than or equal to initialBackoffMs');
    }
    this.now = options.now ?? Date.now;
    this.onUpdate = options.onUpdate;
  }

  peek(): OllamaReadinessStatus | null {
    return this.cached;
  }

  check(options: { force?: boolean } = {}): Promise<OllamaReadinessStatus> {
    const now = this.now();
    if (!options.force && this.cached && now < this.nextCheckAtMs) {
      return Promise.resolve(this.cached);
    }
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.performCheck(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async performCheck(startedAtMs: number): Promise<OllamaReadinessStatus> {
    let result: OllamaReadinessProbeResult;
    try {
      result = await this.probe();
    } catch (error) {
      result = {
        serviceHealthy: false,
        installedModels: [],
        defaultModelAvailable: false,
        fallbackModelAvailable: false,
        activeModel: null,
        missingModels: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }

    const ready = result.serviceHealthy && result.defaultModelAvailable;
    const failureCount = ready ? 0 : (this.cached?.failureCount ?? 0) + 1;
    const delayMs = ready
      ? this.readyTtlMs
      : Math.min(this.maxBackoffMs, this.initialBackoffMs * 2 ** Math.max(0, failureCount - 1));
    const checkedAtMs = Math.max(startedAtMs, this.now());
    this.nextCheckAtMs = checkedAtMs + delayMs;
    this.cached = {
      ...result,
      ready,
      checkedAt: new Date(checkedAtMs).toISOString(),
      nextCheckAt: new Date(this.nextCheckAtMs).toISOString(),
      failureCount,
    };
    this.onUpdate?.(this.cached);
    return this.cached;
  }
}
