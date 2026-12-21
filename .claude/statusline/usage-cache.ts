import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import timers from "node:timers/promises";

import { recoverLockedUsage } from "./rollback-recovery.ts";
import type { Metric, Snapshot, UsageOptions, UsageRuntime } from "./types.ts";

/**
 * @param {unknown} value - Candidate object.
 * @returns {value is Record<string, unknown>} Whether the value has fields.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {unknown} value - Candidate timestamp or metric.
 * @returns {value is number} Whether the value is finite.
 */
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const MAX_STALE_MS = 5 * 60_000;
const DEFAULT_USAGE_CACHE_TTL_MS = 30_000;
const MAX_FAILURE_BACKOFF_STEPS = 5;
const FAILURE_BACKOFF_JITTER = 0.2;
const REFRESH_LEASE_MS = 15_000;
const REFRESH_DEADLINE_MS = 9000;
const PUBLISH_WAIT_MS = 40;
const CONTENTION_WAIT_MS = 4000;
const CONTENTION_RETRY_MS = 100;
export const CODEX_CONTENTION_WAIT_MS = 120_000;
const CODEX_CONTENTION_RETRY_MS = 250;

/**
 * @param {unknown} value - Untrusted metric.
 * @returns {value is Metric} A normalized metric.
 */
const isMetric = (value: unknown): value is Metric => {
  if (
    !isRecord(value) ||
    typeof value.label !== "string" ||
    (value.resetsInMs !== undefined && !isFiniteNumber(value.resetsInMs)) ||
    (value.currency !== undefined && typeof value.currency !== "string")
  ) {
    return false;
  }
  switch (value.type) {
    case "percentage": {
      return isFiniteNumber(value.percentage);
    }
    case "usage": {
      return isFiniteNumber(value.used) && isFiniteNumber(value.total);
    }
    case "budget": {
      return (
        isFiniteNumber(value.used) &&
        isFiniteNumber(value.total) &&
        isFiniteNumber(value.percentage)
      );
    }
    case "credit": {
      return isFiniteNumber(value.remaining);
    }
    default: {
      return false;
    }
  }
};
/**
 * @param {unknown} value - Persisted snapshot.
 * @returns {value is Snapshot} A normalized snapshot.
 */
const isSnapshot = (value: unknown): value is Snapshot =>
  isRecord(value) &&
  Array.isArray(value.groups) &&
  value.groups.every(
    (group) =>
      isRecord(group) &&
      (group.label === undefined || typeof group.label === "string") &&
      (group.deduplicateWithNativeQuota === undefined ||
        typeof group.deduplicateWithNativeQuota === "boolean") &&
      Array.isArray(group.metrics) &&
      group.metrics.every(isMetric)
  );

/**
 * @param {unknown} value - Current timestamp.
 */
const nowValue = (value: unknown) => {
  const time = value instanceof Date ? value.getTime() : value;
  return isFiniteNumber(time) ? time : Date.now();
};

const adjustedSnapshot = (snapshot: Snapshot, elapsed: number): Snapshot => ({
  ...snapshot,
  groups: snapshot.groups.map((group) => ({
    ...group,
    metrics: group.metrics.map((metric) =>
      "resetsInMs" in metric && isFiniteNumber(metric.resetsInMs)
        ? { ...metric, resetsInMs: Math.max(0, metric.resetsInMs - elapsed) }
        : metric
    )
  }))
});

/**
 * @param {string | null | undefined} value - Retry header.
 * @param {number} now - Current time.
 */
const retryDelay = (value: string | null | undefined, now: number) => {
  if (value === undefined || value === null || value === "") {
    return 0;
  }
  const milliseconds = Number(value) * 1000;
  if (Number.isFinite(milliseconds) && milliseconds >= 0) {
    return milliseconds;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
};

const schema = `
  CREATE TABLE IF NOT EXISTS usage (
    cache_key TEXT PRIMARY KEY,
    fetched_at REAL,
    next_attempt_at REAL NOT NULL,
    snapshot TEXT,
    lease_token TEXT,
    lease_until INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0
  ) STRICT
`;

/**
 * @param {DatabaseSync} db - Shared usage database opened for a claim.
 */
const migrate = (db: DatabaseSync) => {
  const columns = db.prepare("PRAGMA table_info(usage)").all();
  if (!columns.some(({ name }) => name === "failures")) {
    db.exec("ALTER TABLE usage ADD COLUMN failures INTEGER NOT NULL DEFAULT 0");
  }
};

/** Milliseconds of backoff after consecutive failed refreshes, with jitter. */
const failureDelay = (ttl: number, failures: number) => {
  const steps = Math.min(Math.max(0, failures - 1), MAX_FAILURE_BACKOFF_STEPS);
  const spread = 1 + (Math.random() * 2 - 1) * FAILURE_BACKOFF_JITTER;
  return ttl * 2 ** steps * spread;
};

/**
 * @param {DatabaseSync} db - Shared usage database.
 * @param {string} key - Hashed provider and query identity.
 */
const readRow = (db: DatabaseSync, key: string) =>
  db
    .prepare(
      "SELECT fetched_at, next_attempt_at, snapshot, lease_until, failures FROM usage WHERE cache_key = ?"
    )
    .get(key);

/**
 * @param {ReturnType<typeof readRow>} row - Persisted usage row.
 * @param {number} now - Current cache time.
 * @returns {Snapshot | null} Usable cached snapshot.
 */
const readSnapshot = (
  row: ReturnType<typeof readRow>,
  now: number,
  maxAge: number
): Snapshot | null => {
  if (
    typeof row?.snapshot !== "string" ||
    !isFiniteNumber(row.fetched_at) ||
    !Number.isFinite(new Date(row.fetched_at).getTime())
  ) {
    return null;
  }
  const elapsed = Math.max(0, now - row.fetched_at);
  if (elapsed > maxAge) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(row.snapshot);
    return isSnapshot(parsed)
      ? adjustedSnapshot({ ...parsed, fetchedAt: row.fetched_at }, elapsed)
      : null;
  } catch {
    return null;
  }
};

const sqliteErrorCode = (error: unknown) =>
  isRecord(error) && isFiniteNumber(error.errcode) ? error.errcode % 256 : null;

const isBusy = (error: unknown) => {
  const code = sqliteErrorCode(error);
  return code === 5 || code === 6;
};

const fallbackFile = (file: string) =>
  path.join(path.dirname(file), "usage-fallback.sqlite");

const fallbackSchema = `
  CREATE TABLE IF NOT EXISTS snapshots (
    cache_key TEXT PRIMARY KEY,
    fetched_at REAL NOT NULL,
    snapshot TEXT NOT NULL
  ) STRICT
`;

const rememberUsage = (
  file: string,
  key: string,
  fetchedAt: number,
  snapshot: string
) => {
  try {
    const fallback = fallbackFile(file);
    closeSync(openSync(fallback, "a", 0o600));
    using db = new DatabaseSync(fallback, { timeout: PUBLISH_WAIT_MS });
    if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal") {
      db.exec("PRAGMA journal_mode = WAL");
    }
    db.exec(fallbackSchema);
    db.prepare(`
      INSERT INTO snapshots (cache_key, fetched_at, snapshot)
      VALUES (?, ?, ?)
      ON CONFLICT (cache_key) DO UPDATE SET
        fetched_at = excluded.fetched_at,
        snapshot = excluded.snapshot
      WHERE excluded.fetched_at > snapshots.fetched_at
    `).run(key, fetchedAt, snapshot);
  } catch {
    if (process.env.STATUSLINE_DEBUG === "1") {
      console.error("[statusline] fallback cache unavailable");
    }
  }
};

const rememberRow = (
  store: UsageStore,
  key: string,
  row: ReturnType<typeof readRow>
) => {
  if (typeof row?.snapshot === "string" && isFiniteNumber(row.fetched_at)) {
    store.remember(key, row.fetched_at, row.snapshot);
  }
};

const readFallbackUsage = (
  file: string,
  key: string,
  now: number,
  maxAge: number
) => {
  try {
    using db = new DatabaseSync(fallbackFile(file), {
      readOnly: true,
      timeout: 0
    });
    const row = db
      .prepare("SELECT fetched_at, snapshot FROM snapshots WHERE cache_key = ?")
      .get(key);
    return readSnapshot(row, now, maxAge);
  } catch {
    return null;
  }
};

type ConnectionMode = "read" | "claim" | "publish";

export interface UsageStore {
  use: <T>(mode: ConnectionMode, operation: (db: DatabaseSync) => T) => T;
  remember: (key: string, fetchedAt: number, snapshot: string) => void;
  recover: (
    key: string,
    now: number,
    maxAge: number,
    error: unknown
  ) => Snapshot | null;
}

const fileStore = (file: string): UsageStore => ({
  use: (mode, operation) => {
    if (mode === "claim") {
      mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
      closeSync(openSync(file, "a", 0o600));
    }
    using db = new DatabaseSync(file, {
      readOnly: mode === "read",
      timeout: mode === "publish" ? PUBLISH_WAIT_MS : 0
    });
    return operation(db);
  },
  remember: (key, fetchedAt, snapshot) => {
    rememberUsage(file, key, fetchedAt, snapshot);
  },
  recover: (key, now, maxAge, error) =>
    (sqliteErrorCode(error) === 5
      ? recoverLockedUsage(file, (db) =>
          readSnapshot(readRow(db, key), now, maxAge)
        )
      : null) ?? readFallbackUsage(file, key, now, maxAge)
});

const readCommittedUsage = (
  store: UsageStore,
  key: string,
  now: number,
  maxAge: number
) => {
  try {
    return store.use("read", (db) => {
      const row = readRow(db, key);
      const snapshot = readSnapshot(row, now, maxAge);
      if (snapshot !== null) {
        rememberRow(store, key, row);
      }
      return snapshot;
    });
  } catch (error) {
    return store.recover(key, now, maxAge, error);
  }
};

const retryBusy = async <T extends { busy: boolean }>(
  attempt: () => T,
  deadline: number,
  interval = CONTENTION_RETRY_MS
): Promise<T> => {
  const result = attempt();
  if (result.busy && performance.now() < deadline) {
    await timers.setTimeout(interval);
    return await retryBusy(attempt, deadline, interval);
  }
  return result;
};

/**
 * @param {UsageStore} store - Usage storage.
 * @param {string} key - Hashed provider and query identity.
 * @param {number} now - Current cache time.
 * @param {string} token - Candidate lease token.
 */
const claimRefresh = (
  store: UsageStore,
  key: string,
  now: number,
  token: string,
  codex: boolean
) => {
  let row: ReturnType<typeof readRow>;
  let claimed = false;
  let waitingForLease = false;
  try {
    store.use("claim", (db) => {
      db.exec(schema);
      migrate(db);
      row = readRow(db, key);
      if (
        codex &&
        db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal"
      ) {
        db.exec("PRAGMA journal_mode = WAL");
      }
      const clock = Date.now();
      if (
        !row ||
        (isFiniteNumber(row.next_attempt_at) &&
          row.next_attempt_at <= now &&
          isFiniteNumber(row.lease_until) &&
          row.lease_until <= clock)
      ) {
        claimed =
          db
            .prepare(`
            INSERT INTO usage (cache_key, next_attempt_at, lease_token, lease_until)
            VALUES (?, 0, ?, ?)
            ON CONFLICT (cache_key) DO UPDATE SET
              lease_token = excluded.lease_token,
              lease_until = excluded.lease_until
            WHERE usage.next_attempt_at <= ? AND usage.lease_until <= ?
          `)
            .run(key, token, clock + REFRESH_LEASE_MS, now, clock).changes ===
          1;
        if (!claimed) {
          row = readRow(db, key);
        }
      }
      waitingForLease =
        !claimed &&
        isFiniteNumber(row?.lease_until) &&
        row.lease_until > clock &&
        isFiniteNumber(row.next_attempt_at) &&
        row.next_attempt_at <= now;
    });
  } catch (error) {
    return { busy: isBusy(error), claimed: false, row, waitingForLease };
  }
  return { busy: false, claimed, row, waitingForLease };
};

/**
 * @param {UsageStore} store - Usage storage.
 * @param {string} key - Hashed provider and query identity.
 * @param {string} token - Active lease token.
 * @param {number} now - Timestamp of a successful sample.
 * @param {number} nextAttemptAt - Cache expiry or server retry deadline.
 * @param {Snapshot | null} snapshot - New normalized usage on success.
 */
const finishRefresh = (
  store: UsageStore,
  key: string,
  token: string,
  now: number,
  nextAttemptAt: number,
  snapshot: Snapshot | null,
  maxAge: number,
  codex: boolean
) => {
  const fetched = snapshot === null ? null : { ...snapshot, fetchedAt: now };
  try {
    const encoded = snapshot === null ? null : JSON.stringify(snapshot);
    return store.use("publish", (db) => {
      const result = db
        .prepare(`
        UPDATE usage SET
          fetched_at = COALESCE(?, fetched_at),
          snapshot = COALESCE(?, snapshot),
          next_attempt_at = MAX(next_attempt_at, ?),
          lease_token = NULL,
          lease_until = 0,
          failures = CASE WHEN ? THEN failures + 1 ELSE 0 END
        WHERE cache_key = ? AND lease_token = ? AND (lease_until > ? OR ?)
      `)
        .run(
          snapshot === null ? null : now,
          encoded,
          nextAttemptAt,
          Number(snapshot === null),
          key,
          token,
          Date.now(),
          Number(codex)
        );
      if (codex && result.changes === 1 && encoded !== null) {
        store.remember(key, now, encoded);
      }
      return {
        busy: false,
        snapshot:
          result.changes === 1
            ? fetched
            : readSnapshot(readRow(db, key), now, maxAge)
      };
    });
  } catch (error) {
    return { busy: isBusy(error), snapshot: codex ? null : fetched };
  }
};

interface ClaimOptions {
  store: UsageStore;
  key: string;
  token: string;
  maxAge: number;
  codex: boolean;
  options: UsageOptions;
  deadline: number;
  interval: number;
}

const waitForClaim = async ({
  store,
  key,
  token,
  maxAge,
  codex,
  options,
  deadline,
  interval
}: ClaimOptions) => {
  const { onCachedUsage } = options;
  let cached = codex
    ? readCommittedUsage(store, key, nowValue(options.now), maxAge)
    : null;
  onCachedUsage?.(key, cached);
  const prior = await retryBusy(
    () => {
      const now = nowValue(options.now);
      const attempt = claimRefresh(store, key, now, token, codex);
      const snapshot = readSnapshot(attempt.row, now, maxAge);
      if (snapshot !== null) {
        const fetchedAt = snapshot.fetchedAt ?? 0;
        const previous = cached?.fetchedAt ?? Number.NEGATIVE_INFINITY;
        if (codex ? fetchedAt > previous : fetchedAt !== previous) {
          cached = snapshot;
          onCachedUsage?.(key, cached);
          if (codex) {
            rememberRow(store, key, attempt.row);
          }
        }
      }
      return {
        ...attempt,
        busy: attempt.busy || (codex && attempt.waitingForLease)
      };
    },
    deadline,
    interval
  );
  return { prior, cached };
};

const fetchUsage = async <T>(
  options: UsageOptions,
  fetchSnapshot: (options: UsageOptions) => T | Promise<T>
) => {
  let goodResponse = false;
  let usageError = false;
  let retryAt = nowValue(options.now);
  const fetch = options.fetch ?? globalThis.fetch;
  const deadline = AbortSignal.timeout(REFRESH_DEADLINE_MS);
  let snapshot: Snapshot | null;
  try {
    const candidate = await fetchSnapshot({
      ...options,
      fetch: async (url, init) => {
        goodResponse = false;
        usageError = false;
        deadline.throwIfAborted();
        const response = await fetch(url, {
          ...init,
          signal: AbortSignal.any([init.signal, deadline])
        });
        goodResponse = response.ok;
        const seenAt = nowValue(options.now);
        retryAt = Math.max(
          retryAt,
          seenAt + retryDelay(response.headers.get("retry-after"), seenAt)
        );
        return response;
      },
      onUsageError: () => {
        usageError = true;
      }
    });
    snapshot =
      !deadline.aborted && goodResponse && !usageError && isSnapshot(candidate)
        ? candidate
        : null;
  } catch {
    snapshot = null;
  }
  return { snapshot, retryAt };
};

export const createUsageCache =
  (
    codex: boolean,
    openStore: (file: string) => UsageStore
  ): UsageRuntime["withUsageCache"] =>
  async (provider, credentialIdentity, options, fetchSnapshot) => {
    if (options.cache === false || !/^[a-z0-9_-]+$/u.test(provider)) {
      return await fetchSnapshot(options);
    }
    const { onCachedUsage } = options;
    const keepLastKnown = onCachedUsage !== undefined;
    const maxAge = keepLastKnown ? Number.POSITIVE_INFINITY : MAX_STALE_MS;
    const contentionWait = keepLastKnown ? CONTENTION_WAIT_MS : 0;
    const ttl = isFiniteNumber(options.cacheTtlMs)
      ? Math.max(0, options.cacheTtlMs)
      : DEFAULT_USAGE_CACHE_TTL_MS;
    const store = openStore(
      path.join(
        options.cacheDir ??
          path.join(options.home ?? homedir(), ".cache", "statusline"),
        "usage.sqlite"
      )
    );
    const key = createHash("sha256")
      .update(JSON.stringify([provider, credentialIdentity]))
      .digest("hex");
    const token = randomUUID();
    const backgroundDeadline = performance.now() + CODEX_CONTENTION_WAIT_MS;
    const interval = codex ? CODEX_CONTENTION_RETRY_MS : CONTENTION_RETRY_MS;
    const { prior, cached } = await waitForClaim({
      store,
      key,
      token,
      maxAge,
      codex,
      options,
      deadline: codex ? backgroundDeadline : performance.now() + contentionWait,
      interval
    });
    let refreshed: Snapshot | null = null;
    if (prior.claimed) {
      const { snapshot, retryAt } = await fetchUsage(options, fetchSnapshot);
      const fetchedAt = nowValue(options.now);
      const nextAttemptAt = Math.max(
        fetchedAt +
          (snapshot === null
            ? failureDelay(ttl, Number(prior.row?.failures ?? 0))
            : ttl),
        retryAt
      );
      const result = await retryBusy(
        () =>
          finishRefresh(
            store,
            key,
            token,
            fetchedAt,
            nextAttemptAt,
            snapshot,
            maxAge,
            codex
          ),
        codex ? backgroundDeadline : performance.now() + contentionWait,
        interval
      );
      refreshed = result.snapshot;
    }
    return refreshed ?? cached;
  };

export const withUsageCache = createUsageCache(false, fileStore);
export const withCodexUsageCache = createUsageCache(true, fileStore);
