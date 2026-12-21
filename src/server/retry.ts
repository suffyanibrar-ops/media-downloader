import { config } from "./config";
import { ErrorCode, type ErrorCodeValue } from "./errors";

const RATE_LIMIT_CODES = new Set<ErrorCodeValue>([
  ErrorCode.RATE_LIMITED,
  ErrorCode.FACEBOOK_RATE_LIMITED,
]);

export type RetryDelayOptions = {
  baseMs?: number;
  maxMs?: number;
  rateLimitBaseMs?: number;
  rateLimitMaxMs?: number;
  /** Injectable for deterministic tests; production uses Math.random. */
  random?: () => number;
};

/**
 * Bounded exponential backoff with ±20% jitter. The result is persisted on the
 * job before ownership is released, so every worker observes the same gate.
 * Provider rate limits use a longer policy; this never attempts to bypass them.
 */
export function retryDelayMs(
  code: ErrorCodeValue,
  attempt: number,
  options: RetryDelayOptions = {},
): number {
  const rateLimited = RATE_LIMIT_CODES.has(code);
  const base = Math.max(
    1,
    rateLimited
      ? options.rateLimitBaseMs ?? config.rateLimitRetryBaseMs
      : options.baseMs ?? config.retryBaseMs,
  );
  const maximum = Math.max(
    base,
    rateLimited
      ? options.rateLimitMaxMs ?? config.rateLimitRetryMaxMs
      : options.maxMs ?? config.retryMaxMs,
  );
  const exponent = Math.min(Math.max(Math.trunc(attempt) - 1, 0), 16);
  const exponential = Math.min(maximum, base * 2 ** exponent);
  const random = Math.min(Math.max(options.random?.() ?? Math.random(), 0), 1);
  return Math.round(Math.min(maximum, exponential * (0.8 + random * 0.4)));
}
