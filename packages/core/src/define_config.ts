import type { HttpContext } from '@adonisjs/core/http';
import type { BaggageKeyMap } from './baggage.js';
import type { ContextCarrier, ContextEnricher, ContextStore } from './context.js';
import type { TenancyConfig } from './tenancy.js';

/**
 * The shape of `config/context.ts` — the AdonisJS counterpart of the NestJS
 * `ContextModule.forRoot` options. Split conceptually into:
 *
 * - **population** (`traceHeader`, `traceId`, `initialize`, `enrichers`) — read
 *   by {@link ContextMiddleware} on every request to seed the store.
 * - **cross-boundary** (`carrier`, `serialize`, `deserialize`, `baggage`) —
 *   pushed onto the module-level singleton via `Context.configure`, so it works
 *   in queue workers / durable / ace commands too.
 *
 * Everything is optional; the defaults are sane (W3C `traceparent` in, random
 * trace id when absent, carrier of `traceId`+`tenantId`+`userRef`).
 */
export interface ContextConfig {
  // — population —

  /**
   * Header to read the incoming trace id from. Defaults to the W3C
   * `traceparent`. When absent or malformed, a fresh trace id is generated.
   */
  traceHeader?: string;

  /**
   * Override how the trace id is produced for a request. When provided, its
   * return value wins over the `traceHeader`/random default.
   */
  traceId?: (ctx: HttpContext) => string;

  /**
   * Extra fields merged into the initial store at request start. Lets the app
   * pre-populate custom (module-augmented) fields, `tenantId`, etc. `userRef`
   * still typically enters later via `Context.set()` after authentication.
   */
  initialize?: (ctx: HttpContext) => Partial<ContextStore>;

  /**
   * Eager enrichers run by the middleware right after it enters the context (and
   * after `initialize`), to populate DERIVED store fields — e.g. a `displayName`
   * from `tenantId`. Each enricher sees the assembled store and may return a
   * `Partial<ContextStore>` to merge, or mutate the store in place. For values
   * better computed on demand, prefer `Context.lazy`. Also pushed onto the
   * singleton so non-HTTP entrypoints can call `Context.runEnrichers()`.
   */
  enrichers?: ContextEnricher[];

  // — cross-boundary —

  /**
   * Which store fields `Context.serialize()` includes in the carrier. Defaults
   * to `['traceId', 'tenantId', 'userRef']`. Add custom (module-augmented)
   * fields here so they survive the queue/durable boundary.
   */
  carrier?: (keyof ContextStore)[];

  /** Full override of how the store is serialized to a carrier. */
  serialize?: (store: ContextStore) => ContextCarrier;

  /** Full override of how a carrier is re-hydrated into a store. */
  deserialize?: (carrier: ContextCarrier) => ContextStore;

  /**
   * Baggage key mapping for `Context.toBaggage()`/`Context.fromBaggage()` — the
   * standards-compliant W3C `baggage` propagation option. Defaults to the field
   * names (`tenantId`, `userRef`); set a custom key to namespace it, or `false`
   * to never propagate that field over baggage. Independent of the bespoke
   * carrier above.
   */
  baggage?: BaggageKeyMap;

  // — tenancy —

  /**
   * Scope data by the active tenant (organization) across every Agora lib.
   * Off by default: nothing changes until `enabled: true`. When on, the
   * tenant always rides the carrier, even if `carrier` does not list it.
   */
  tenancy?: TenancyConfig;
}

/**
 * Identity helper that gives `config/context.ts` full type-checking and
 * inference. Mirrors AdonisJS's own `defineConfig` convention.
 *
 * ```ts
 * import { defineConfig } from '@adonis-agora/context'
 * export default defineConfig({ traceHeader: 'traceparent' })
 * ```
 *
 * Validates the runtime shape of the config (wrong types, a non-function hook,
 * a malformed `tenancy` or `baggage` block) with a clear error. `ContextProvider`
 * runs it at boot and on every `Context.reload()`, so an invalid config never
 * replaces the one that is already serving.
 */
export function defineConfig(config: ContextConfig): ContextConfig {
  if (!isPlainObject(config)) {
    fail('config must be an object');
  }

  const value = config as Record<string, unknown>;

  if (
    value.traceHeader !== undefined &&
    (typeof value.traceHeader !== 'string' || value.traceHeader.length === 0)
  ) {
    fail('`traceHeader` must be a non-empty string');
  }

  for (const key of ['traceId', 'initialize', 'serialize', 'deserialize'] as const) {
    if (value[key] !== undefined && typeof value[key] !== 'function') {
      fail(`\`${key}\` must be a function`);
    }
  }

  if (value.enrichers !== undefined) {
    if (!Array.isArray(value.enrichers)) {
      fail('`enrichers` must be an array of functions');
    }
    value.enrichers.forEach((enricher, index) => {
      if (typeof enricher !== 'function') {
        fail(`\`enrichers[${index}]\` must be a function`);
      }
    });
  }

  if (value.carrier !== undefined) {
    if (!Array.isArray(value.carrier)) {
      fail('`carrier` must be an array of field names');
    }
    value.carrier.forEach((field, index) => {
      if (typeof field !== 'string' || field.length === 0) {
        fail(`\`carrier[${index}]\` must be a non-empty string`);
      }
    });
  }

  if (value.baggage !== undefined) {
    if (!isPlainObject(value.baggage)) {
      fail('`baggage` must be an object mapping fields to baggage keys');
    }
    for (const key of ['tenantId', 'userRef', 'tenantKind'] as const) {
      const mapped = value.baggage[key];
      if (mapped === undefined) {
        continue;
      }
      if (mapped !== false && (typeof mapped !== 'string' || mapped.length === 0)) {
        fail(`\`baggage.${key}\` must be a non-empty string or false`);
      }
    }
  }

  if (value.tenancy !== undefined) {
    if (!isPlainObject(value.tenancy)) {
      fail('`tenancy` must be an object');
    }
    for (const key of ['enabled', 'required', 'personal', 'trustBaggage'] as const) {
      if (value.tenancy[key] !== undefined && typeof value.tenancy[key] !== 'boolean') {
        fail(`\`tenancy.${key}\` must be a boolean`);
      }
    }
    if (value.tenancy.kinds !== undefined) {
      if (!Array.isArray(value.tenancy.kinds)) {
        fail('`tenancy.kinds` must be an array of strings');
      }
      value.tenancy.kinds.forEach((kind, index) => {
        if (typeof kind !== 'string' || kind.length === 0) {
          fail(`\`tenancy.kinds[${index}]\` must be a non-empty string`);
        }
      });
    }
    if (value.tenancy.label !== undefined && typeof value.tenancy.label !== 'function') {
      fail('`tenancy.label` must be a function');
    }
  }

  return config;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new TypeError(`[@adonis-agora/context] Invalid config/context.ts: ${message}`);
}

/**
 * The resolved per-request (population) options the middleware reads. Kept in a
 * module-level holder — set once by {@link ContextProvider} at boot — rather
 * than injected, mirroring the "singleton lives outside the container" stance of
 * the core: the middleware needs no constructor wiring and stays trivially
 * unit-testable. The cross-boundary subset of the same config is handed to
 * `Context.configure` separately.
 */
let httpOptions: ContextConfig = {};

/** Install the resolved config so the middleware can read its population hooks. */
export function setContextHttpOptions(options: ContextConfig): void {
  httpOptions = options;
}

/** The population options the middleware reads. Empty until the provider boots. */
export function getContextHttpOptions(): ContextConfig {
  return httpOptions;
}

/** Reset the population options to empty. Primarily for tests. */
export function resetContextHttpOptions(): void {
  httpOptions = {};
}
