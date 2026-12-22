import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type Baggage,
  type BaggageKeyMap,
  decodeBaggage,
  decodeUserRef,
  encodeBaggage,
  encodeUserRef,
  type ResolvedBaggageKeys,
  resolveBaggageKeys,
} from './baggage.js';
import {
  defineConfig,
  type ContextConfig as PublicContextConfig,
  setContextHttpOptions,
} from './define_config.js';
import {
  chainOf,
  legacyTenant,
  matchTenantRef,
  type ResolvedTenancy,
  resolveTenancy,
  type SetTenantOptions,
  type TenancyConfig,
  type TenantFilter,
  type TenantFilterOptions,
  type TenantInput,
  type TenantLabelResolver,
  type TenantLevel,
  type TenantRef,
  TenantRequiredError,
  toTenantRef,
} from './tenancy.js';
import { extractTraceparent, type ParsedTraceparent, randomTraceId } from './traceparent.js';

/**
 * Stable reference to a principal — `{ type, id }`, never the full user object.
 * Keeping a ref (not the entity) is what makes the store serializable across
 * boundaries (queue, durable worker, sub-process). See DESIGN §2/§5.
 */
export interface UserRef {
  type: string;
  id: string | number;
}

/**
 * The per-request context held in the module-level AsyncLocalStorage.
 *
 * Open for extension via module augmentation — other ecosystem libs add fields:
 *
 * ```ts
 * declare module '@adonis-agora/context' {
 *   interface ContextStore {
 *     locale?: string;
 *   }
 * }
 * ```
 */
export interface ContextStore {
  traceId: string;
  requestId?: string;
  userRef?: UserRef;
  /**
   * The active tenant id. Always equal to `tenant.id` when a tenant is set:
   * writing either one keeps the other in sync.
   */
  tenantId?: string;
  /**
   * The active tenant (most specific level; `chain` holds the nested path).
   * Write it with {@link Context.setTenant}; read it with {@link Context.tenant}.
   */
  tenant?: TenantRef;
  /** Tenants of other families active in this request (each with a `family`). */
  tenantFamilies?: TenantRef[];
  /** `'all'` only inside {@link Context.allTenants}: libs do not narrow by tenant. */
  tenantScope?: 'all';
  /**
   * The parsed upstream `traceparent` (span-id + trace-flags), captured at
   * request start. Lets a re-emitted `traceparent` faithfully continue the
   * distributed trace — propagating the parent span-id and the upstream
   * sampling decision — instead of fabricating a new one. Process-local only:
   * intentionally NOT part of the default cross-process carrier. See
   * {@link toTraceparent}.
   */
  traceparent?: ParsedTraceparent;
}

/**
 * Plain, serializable snapshot of the context safe to send across a process /
 * queue / durable boundary. Carries no user entity nor DB connection — just the
 * refs needed to re-hydrate on the other side. See DESIGN §5.
 */
export interface ContextCarrier {
  traceId: string;
  tenantId?: string;
  /** Present when tenancy is enabled (or listed in `carrier`). */
  tenant?: TenantRef;
  /** Present when tenancy is enabled and the request has more than one tenant family. */
  tenantFamilies?: TenantRef[];
  userRef?: UserRef;
}

/**
 * Module-level singleton store. Lives outside the DI container on purpose so it
 * can be read from places Nest cannot inject into: ORM subscribers, queue
 * workers, the durable worker, plain functions. Mirrors `telescope-context.ts`
 * and `filterAls` from the sibling libs.
 */
const als = new AsyncLocalStorage<ContextStore>();

/**
 * An enricher: a function that populates derived values onto the active context.
 * Run eagerly by {@link Context.runEnrichers} (the middleware calls it right
 * after entering the context).
 *
 * Both styles are supported and can be mixed freely:
 *
 * - return a `Partial<ContextStore>`, which is merged into the store;
 * - or mutate the passed `store` directly and return nothing.
 *
 * The optional `req` is whatever the caller forwarded — the AdonisJS
 * `HttpContext` when the middleware runs the enrichers, and whatever was passed
 * to `Context.runEnrichers(req)` otherwise. It is typed `unknown` because the
 * store is also populated outside HTTP, so narrow it before use.
 *
 * Errors thrown by one enricher are swallowed so they never break the request or
 * the other enrichers.
 */
// The `void` in the return union is load-bearing: it is what makes a mutate-in-place
// enricher (a body that assigns onto `store` and returns nothing) assignable to this
// type. Narrowing it back to `undefined` breaks that documented style with TS2322 —
// see test/fixtures/enricher_types.ts, which type-checks every accepted shape.
// biome-ignore lint/suspicious/noConfusingVoidType: see the note above.
export type ContextEnricher = (store: ContextStore, req?: unknown) => Partial<ContextStore> | void;

/**
 * Configures the cross-boundary behaviour of the singleton. Comes from
 * `ContextModule.forRoot` (DI) but lands here once at module init via
 * {@link Context.configure}, because the singleton lives outside the container.
 * See DESIGN §4.1 level 4.
 */
export interface ContextConfig {
  /** Store fields included by the default {@link Context.serialize}. */
  carrier?: (keyof ContextStore)[];
  /** Full override of {@link Context.serialize}. */
  serialize?: (store: ContextStore) => ContextCarrier;
  /** Full override of {@link Context.deserialize}'s carrier→store step. */
  deserialize?: (carrier: ContextCarrier) => ContextStore;
  /**
   * Baggage key mapping for {@link Context.toBaggage}/{@link Context.fromBaggage}
   * — the standards-compliant W3C `baggage` propagation option. Defaults to the
   * field names (`tenantId`, `userRef`); set a custom key to namespace it, or
   * `false` to never propagate that field over baggage. Independent of the
   * bespoke {@link ContextCarrier} path, which is unaffected.
   */
  baggage?: BaggageKeyMap;
  /**
   * Eager enrichers run by {@link Context.runEnrichers} (which the middleware
   * calls right after entering the context) to populate derived store fields —
   * e.g. a `displayName` derived from `tenantId`, a region from a header. For
   * values better computed on first use, prefer the lazy {@link Context.lazy}.
   */
  enrichers?: ContextEnricher[];
  /** Tenancy switch and options. See `config/context.ts` → `tenancy`. */
  tenancy?: TenancyConfig;
}

/**
 * Module-level config. Empty until `forRoot` calls {@link Context.configure},
 * so `serialize`/`deserialize` keep their default behaviour out of the box.
 *
 * PROCESS-GLOBAL: this is shared across every `ContextModule.forRoot` in the
 * process. In multi-app (one process hosting several Nest apps) or multi-test
 * scenarios, call {@link Context.resetConfig} between apps/tests so one app's
 * carrier/serialize/deserialize never bleeds into another. See DESIGN §4.1.
 */
let config: ContextConfig = {};

/** Whether {@link Context.configure} has already set a non-empty config. */
let configured = false;

/** {@link ContextConfig.tenancy} with defaults applied. Recomputed on configure. */
let tenancy: ResolvedTenancy = resolveTenancy(undefined);

/** {@link ContextConfig.baggage} with defaults applied. Recomputed on configure. */
let baggageKeys: ResolvedBaggageKeys = resolveBaggageKeys(undefined);

/** Label resolver registered at runtime (e.g. by authkit). `tenancy.label` wins over it. */
let registeredLabeler: TenantLabelResolver | undefined;

/**
 * Resolver registered by `ContextProvider` at boot: re-reads `config/context.ts`
 * (through `configProvider.resolve` when it is a config provider). `Context.reload()`
 * without an argument calls it.
 */
export type ContextConfigSource = () => PublicContextConfig | Promise<PublicContextConfig>;

let configSource: ContextConfigSource | undefined;

/** Serializes overlapping reloads so two resolutions never race to swap state. */
let reloadQueue: Promise<void> = Promise.resolve();

/**
 * Register the `config/context.ts` resolver used by `Context.reload()` without an
 * argument. Called by {@link ContextProvider} at boot; `undefined` clears it.
 */
export function setContextConfigSource(source: ContextConfigSource | undefined): void {
  configSource = source;
}

/**
 * Build the next cross-boundary state without mutating the live singleton. Kept
 * separate from the swap so a reload validates/builds everything before the
 * previous config is replaced.
 */
function buildContextState(next: PublicContextConfig): {
  config: ContextConfig;
  tenancy: ResolvedTenancy;
} {
  const replacement: ContextConfig = {};
  if (next.carrier !== undefined) {
    replacement.carrier = next.carrier;
  }
  if (next.serialize !== undefined) {
    replacement.serialize = next.serialize;
  }
  if (next.deserialize !== undefined) {
    replacement.deserialize = next.deserialize;
  }
  if (next.baggage !== undefined) {
    replacement.baggage = next.baggage;
  }
  if (next.enrichers !== undefined) {
    replacement.enrichers = next.enrichers;
  }
  if (next.tenancy !== undefined) {
    replacement.tenancy = next.tenancy;
  }
  return { config: replacement, tenancy: resolveTenancy(replacement.tenancy) };
}

/**
 * Resolve, validate and swap a `config/context.ts` config. Overlapping calls are
 * serialized; a throw from the source or from `defineConfig` leaves the previous
 * config (both the cross-boundary config and the middleware's HTTP options) intact.
 */
async function performReload(nextConfig?: PublicContextConfig): Promise<PublicContextConfig> {
  let input = nextConfig;
  if (input === undefined) {
    if (!configSource) {
      throw new Error(
        '[@adonis-agora/context] reload() without a config needs the ContextProvider booted (config/context.ts as a config provider). Register the provider, or call Context.reload(config).',
      );
    }
    input = await configSource();
  }

  const defined = defineConfig((input ?? {}) as PublicContextConfig);
  const nextState = buildContextState(defined);

  // Everything resolved and validated: swap both halves of the live config in
  // one synchronous turn, on the same module-level singleton.
  config = nextState.config;
  tenancy = nextState.tenancy;
  baggageKeys = resolveBaggageKeys(config.baggage);
  configured = true;
  setContextHttpOptions(defined);
  return defined;
}

function configsConflict(a: ContextConfig, b: ContextConfig): boolean {
  const carrierA = JSON.stringify(a.carrier);
  const carrierB = JSON.stringify(b.carrier);
  const baggageA = JSON.stringify(a.baggage);
  const baggageB = JSON.stringify(b.baggage);
  return (
    carrierA !== carrierB ||
    baggageA !== baggageB ||
    a.serialize !== b.serialize ||
    a.deserialize !== b.deserialize ||
    JSON.stringify(a.tenancy) !== JSON.stringify(b.tenancy) ||
    a.tenancy?.label !== b.tenancy?.label ||
    // Enrichers are function arrays — compare by reference (same approach as the
    // serialize/deserialize fns): a distinct array is treated as a config change.
    a.enrichers !== b.enrichers
  );
}

/** One-shot guard so the missing-traceId warning is not spammed per request. */
let warnedMissingTraceId = false;

/** One-shot guard so the out-of-context `set` warning is not spammed. */
let warnedSetOutsideContext = false;

/** One-shot guard for the "identity dropped from untrusted baggage" warning. */
let warnedUntrustedBaggage = false;

/** In production a failing baggage verifier is reported once per process. */
let warnedVerifierErrorInProduction = false;

/**
 * The identity fields `Context.fromBaggage` can restore from a `baggage`
 * header. Shown to a {@link FromBaggageOptions.trust} verifier, and returned by
 * one that wants to substitute its own verified values.
 */
export interface BaggageIdentity {
  tenantId?: string;
  /** Only read/written when tenancy is enabled. */
  tenantKind?: string;
  userRef?: UserRef;
}

/**
 * What a baggage verifier returns: `true` accepts the claimed identity,
 * `false`/`undefined`/`null` drops it, a {@link BaggageIdentity} replaces it.
 * (`then?: never` keeps a Promise from type-checking as an identity, so an
 * async verifier is rejected by the sync `fromBaggage`.)
 */
export type BaggageVerdict = boolean | (BaggageIdentity & { then?: never }) | undefined | null;

/** A baggage identity verifier. Receives the claimed identity and the full decoded map. */
export type BaggageVerifier<R> = (identity: BaggageIdentity, baggage: Baggage) => R;

interface BaggageOptionsBase {
  /**
   * W3C `traceparent` header value to seed `traceId` from. Falls back to a
   * fresh random id when absent or invalid.
   */
  traceparent?: string;
  /**
   * Accept the identity in the header as-is. Only for hops you control end to
   * end (an internal service behind a gateway that strips client baggage).
   * @default false
   */
  trustIdentity?: boolean;
}

/** Options for {@link Context.fromBaggage}. */
export interface FromBaggageOptions extends BaggageOptionsBase {
  /**
   * Decide whether the identity (`tenantId`, `tenantKind`, `userRef`) found in
   * the header may be used. A `baggage` header is plain text any client can
   * send, so without this (or `trustIdentity`) identity is dropped.
   *
   * Return `true` to accept what the header says, `false`/`undefined` to drop
   * it, or a {@link BaggageIdentity} to use those (verified) values instead —
   * e.g. the tenant and user of a signed service token. Must be synchronous;
   * use {@link Context.fromBaggageVerified} for an async verifier. A verifier
   * that throws fails closed: identity is dropped and the error is reported.
   */
  trust?: BaggageVerifier<BaggageVerdict>;
}

/** Options for {@link Context.fromBaggageVerified}. */
export interface FromBaggageVerifiedOptions extends BaggageOptionsBase {
  /**
   * Like {@link FromBaggageOptions.trust}, but may be async. A verifier that
   * throws or rejects fails closed: identity is dropped and the error reported.
   */
  trust?: BaggageVerifier<BaggageVerdict | PromiseLike<BaggageVerdict>>;
}

interface ParsedBaggage {
  traceId: string;
  decoded: Baggage;
  /** What the header claims. Nothing here is trusted yet. */
  claimed: BaggageIdentity;
}

export function ensureTraceId(store: ContextStore): ContextStore {
  // A cross-process carrier may arrive missing/empty `traceId` (e.g. produced by
  // a different runtime). The ContextStore.traceId invariant is `string`, so we
  // synthesize one rather than propagate `undefined` (which breaks telescope/
  // durable correlation). See P9 / DESIGN §5.
  if (!store.traceId) {
    if (!warnedMissingTraceId) {
      warnedMissingTraceId = true;
      console.warn(
        '[@adonis-agora/context] Received a carrier with no traceId; generating a ' +
          'fresh one to preserve the ContextStore.traceId invariant.',
      );
    }
    store.traceId = randomTraceId();
  }
  return store;
}

function fromCarrier(carrier: ContextCarrier): ContextStore {
  if (config.deserialize) {
    const custom = ensureTraceId(config.deserialize(carrier));
    // The admin bypass never crosses a boundary, whatever a custom deserialize returns.
    delete custom.tenantScope;
    // With tenancy on the tenant always crosses the boundary, even through a
    // custom `deserialize` that does not know about it.
    if (tenancy.enabled && custom.tenantId === undefined && custom.tenant === undefined) {
      if (carrier.tenant !== undefined) {
        custom.tenant = asCarried(carrier.tenant);
      } else if (carrier.tenantId !== undefined) {
        custom.tenantId = carrier.tenantId;
      }
    }
    if (
      tenancy.enabled &&
      custom.tenantFamilies === undefined &&
      Array.isArray(carrier.tenantFamilies)
    ) {
      custom.tenantFamilies = carrier.tenantFamilies.map(asCarried);
    }
    return syncTenantFields(custom);
  }
  const store: ContextStore = { traceId: carrier.traceId };
  if (carrier.tenantId !== undefined) {
    store.tenantId = carrier.tenantId;
  }
  if (carrier.userRef !== undefined) {
    store.userRef = carrier.userRef;
  }
  if (carrier.tenant !== undefined) {
    store.tenant = asCarried(carrier.tenant);
  }
  if (Array.isArray(carrier.tenantFamilies)) {
    store.tenantFamilies = carrier.tenantFamilies.map(asCarried);
  }
  return syncTenantFields(ensureTraceId(store));
}

/** A tenant restored from a carrier: same tenant, `source: 'carrier'`. */
function asCarried(ref: TenantRef): TenantRef {
  return ref !== null && typeof ref === 'object' ? { ...ref, source: 'carrier' } : ref;
}

/**
 * Keep `tenantId` and `tenant` consistent on a store assembled in bulk (by the
 * middleware's `initialize`, a carrier, a snapshot): a `tenant` without a
 * `tenantId` fills it; a `tenant` that disagrees with `tenantId` is dropped (the
 * plain id wins and reads as a `legacy` tenant).
 */
export function syncTenantFields(store: ContextStore): ContextStore {
  const ref = store.tenant;
  if (ref !== undefined) {
    if (ref === null || typeof ref !== 'object' || typeof ref.id !== 'string') {
      delete store.tenant;
    } else if (store.tenantId === undefined) {
      store.tenantId = ref.id;
    } else if (store.tenantId !== ref.id) {
      delete store.tenant;
    }
  }
  return store;
}

/** Resolve the primary tenant of a store (see {@link Context.tenant}). */
function primaryTenant(store: ContextStore): TenantRef | undefined {
  const ref = store.tenant;
  const id = store.tenantId;
  if (ref !== undefined && (id === undefined || ref.id === id)) {
    return ref;
  }
  if (id !== undefined && id !== '') {
    return legacyTenant(String(id));
  }
  if (tenancy.enabled && tenancy.personal && store.userRef !== undefined) {
    return { id: String(store.userRef.id), kind: 'user', source: 'personal' };
  }
  return undefined;
}

function allTenantsOf(store: ContextStore): TenantRef[] {
  const primary = primaryTenant(store);
  const families = store.tenantFamilies ?? [];
  return primary === undefined ? [...families] : [primary, ...families];
}

/**
 * `matchTenant(allTenantsOf(store), …)` without materializing the flattened
 * tenant array: check the primary tenant, then each secondary family in order.
 */
function matchTenantInStore(
  store: ContextStore,
  kinds: string[] | undefined,
  family: string | undefined,
  needChain: boolean,
): { tenant: TenantRef; chain?: TenantLevel[] } | undefined {
  const primary = primaryTenant(store);
  if (primary !== undefined) {
    const match = matchTenantRef(primary, kinds, family, needChain);
    if (match) return match;
  }
  const families = store.tenantFamilies;
  if (families !== undefined) {
    for (const ref of families) {
      const match = matchTenantRef(ref, kinds, family, needChain);
      if (match) return match;
    }
  }
  return undefined;
}

/** The tenant fields the carrier always carries once tenancy is enabled. */
function addTenantToCarrier(store: ContextStore, carrier: ContextCarrier): ContextCarrier {
  if (!tenancy.enabled) {
    return carrier;
  }
  if (carrier.tenantId === undefined && store.tenantId !== undefined) {
    carrier.tenantId = store.tenantId;
  }
  if (carrier.tenant === undefined && store.tenant !== undefined) {
    carrier.tenant = store.tenant;
  }
  if (
    carrier.tenantFamilies === undefined &&
    store.tenantFamilies !== undefined &&
    store.tenantFamilies.length > 0
  ) {
    carrier.tenantFamilies = store.tenantFamilies;
  }
  return carrier;
}

const SYSTEM_FILTER: TenantFilter = Object.freeze({ mode: 'system' });
const ALL_FILTER: TenantFilter = Object.freeze({ mode: 'all' });
const TENANTLESS_FILTER: TenantFilter = Object.freeze({ mode: 'tenantless' });

function warnUntrustedBaggage(dropped: string[]): void {
  if (warnedUntrustedBaggage || process.env.NODE_ENV === 'production') {
    return;
  }
  warnedUntrustedBaggage = true;
  console.warn(
    `[@adonis-agora/context] Context.fromBaggage() ignored ${dropped.join(' and ')} from an incoming baggage header: baggage is unauthenticated, so any client could set it. Pass { trust: (identity) => … } to verify it (e.g. against a signed service token), or { trustIdentity: true } on a hop you control. See https://davidecarvalho.github.io/agora/docs/context/cross-process#w3c-baggage--the-standards-compliant-option. This warning fires once per process and never in production.`,
  );
}

function reportVerifierError(error: unknown): void {
  if (process.env.NODE_ENV === 'production') {
    if (warnedVerifierErrorInProduction) {
      return;
    }
    warnedVerifierErrorInProduction = true;
  }
  console.warn(
    '[@adonis-agora/context] The trust verifier passed to Context.fromBaggage()/fromBaggageVerified() threw, so the identity in the baggage header was dropped (fail closed) and the work ran without a tenant or user. Return false to reject a header instead of throwing. In production this warning fires once per process.',
    error,
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function parseBaggage(header: string | string[] | undefined, traceparent?: string): ParsedBaggage {
  const keys = baggageKeys;
  const decoded = decodeBaggage(header);
  const traceId =
    (traceparent !== undefined ? extractTraceparent({ traceparent }) : undefined) ??
    randomTraceId();

  const claimed: BaggageIdentity = {};
  if (keys.tenantId !== false) {
    const tenantId = decoded[keys.tenantId];
    if (tenantId !== undefined && tenantId !== '') {
      claimed.tenantId = tenantId;
      const kind = keys.tenantKind === false ? undefined : decoded[keys.tenantKind];
      if (tenancy.enabled && kind) {
        claimed.tenantKind = kind;
      }
    }
  }
  if (keys.userRef !== false) {
    const token = decoded[keys.userRef];
    const userRef = token === undefined ? undefined : decodeUserRef(token);
    if (userRef !== undefined) {
      claimed.userRef = userRef;
    }
  }
  return { traceId, decoded, claimed };
}

/** Identity when the call did not opt in: only an app-wide `trustBaggage` tenant. */
function unverifiedIdentity(claimed: BaggageIdentity): BaggageIdentity {
  const identity: BaggageIdentity = {};
  if (tenancy.trustBaggage && claimed.tenantId !== undefined) {
    identity.tenantId = claimed.tenantId;
    if (claimed.tenantKind !== undefined) {
      identity.tenantKind = claimed.tenantKind;
    }
  }
  const dropped: string[] = [];
  if (claimed.tenantId !== undefined && identity.tenantId === undefined) {
    dropped.push('tenantId');
  }
  if (claimed.userRef !== undefined) {
    dropped.push('userRef');
  }
  if (dropped.length > 0) {
    warnUntrustedBaggage(dropped);
  }
  return identity;
}

function identityFromVerdict(verdict: BaggageVerdict, claimed: BaggageIdentity): BaggageIdentity {
  if (verdict === true) {
    return claimed;
  }
  if (verdict !== null && typeof verdict === 'object') {
    return verdict;
  }
  return {};
}

function runInBaggageContext<T>(traceId: string, identity: BaggageIdentity, fn: () => T): T {
  const store: ContextStore = { traceId };
  if (identity.tenantId !== undefined && identity.tenantId !== '') {
    store.tenantId = identity.tenantId;
    if (tenancy.enabled) {
      store.tenant = {
        id: identity.tenantId,
        kind: identity.tenantKind || 'unknown',
        source: 'baggage',
      };
    }
  }
  if (identity.userRef !== undefined) {
    store.userRef = identity.userRef;
  }
  return als.run(store, fn);
}

function warnSetOutsideContext(what: string): void {
  if (!warnedSetOutsideContext) {
    warnedSetOutsideContext = true;
    console.warn(
      `[@adonis-agora/context] ${what} was called with no active context, so it was a no-op and the value was dropped. This usually means the code (e.g. an auth guard) ran on a path the ContextMiddleware did not cover, or outside any Context.run/enterWith scope. Ensure the context is established first. This warning fires once per process.`,
    );
  }
}

/** Apply a tenant write to a store (primary or a named family). */
function writeTenant(
  store: ContextStore,
  input: TenantInput | null | undefined,
  family: string | undefined,
): void {
  if (family !== undefined) {
    const others = (store.tenantFamilies ?? []).filter((ref) => ref.family !== family);
    if (input) {
      others.push(toTenantRef({ ...input, family }));
    }
    if (others.length > 0) {
      store.tenantFamilies = others;
    } else {
      delete store.tenantFamilies;
    }
    return;
  }
  if (input) {
    const ref = toTenantRef(input);
    store.tenant = ref;
    store.tenantId = ref.id;
  } else {
    delete store.tenant;
    delete store.tenantId;
  }
}

/**
 * Apply one `Context.set` field write to an already-resolved store. Internal
 * helper shared with the context writer so a multi-key patch resolves the
 * active store once instead of once per key.
 */
export function setContextField<K extends keyof ContextStore>(
  store: ContextStore,
  key: K,
  value: ContextStore[K],
): void {
  if (key === 'tenant') {
    // Writing `tenant` keeps `tenantId` in sync (and validates the ref).
    writeTenant(store, value as TenantInput | undefined, undefined);
    return;
  }
  if (key === 'tenantId') {
    // A plain id from an older writer: drop a `tenant` that no longer matches,
    // so `Context.tenant()` reads it back as a `legacy` tenant.
    if (value === undefined || value === null) {
      delete store.tenantId;
      delete store.tenant;
      return;
    }
    store.tenantId = value as string;
    if (store.tenant !== undefined && store.tenant.id !== value) {
      delete store.tenant;
    }
    return;
  }
  store[key] = value;
}

function defaultSerialize(store: ContextStore): ContextCarrier {
  const fields = config.carrier;
  // Fast path: the default carrier (no `config.carrier` override) is the common
  // case, so hand-roll it and skip the per-iteration `traceId` filter + loose
  // Record. Behaviour is identical to the generic loop over the former
  // default carrier `['traceId', 'tenantId', 'userRef']`.
  if (fields === undefined) {
    const c: ContextCarrier = { traceId: store.traceId };
    if (store.tenantId !== undefined) {
      c.tenantId = store.tenantId;
    }
    if (store.userRef !== undefined) {
      c.userRef = store.userRef;
    }
    return addTenantToCarrier(store, c);
  }
  // `traceId` is always present on a carrier.
  const carrier: Record<string, unknown> = { traceId: store.traceId };
  for (const field of fields) {
    if (field === 'traceId' || field === 'tenantScope') {
      continue;
    }
    const value = store[field];
    if (value !== undefined) {
      carrier[field] = value;
    }
  }
  return addTenantToCarrier(store, carrier as unknown as ContextCarrier);
}

export const Context = {
  /** Run `fn` with `store` as the active context for `fn` and its descendants. */
  run<T>(store: ContextStore, fn: () => T): T {
    return als.run(store, fn);
  },

  /**
   * Establish `store` as the active context for the current async execution and
   * all its descendants, WITHOUT a callback scope. Used by the middleware so the
   * context survives the middleware return and reaches the async handler,
   * guards, and interceptors. See DESIGN §3.
   */
  enterWith(store: ContextStore): void {
    als.enterWith(store);
  },

  /** The active store, or `undefined` outside any context. Never throws. */
  get(): ContextStore | undefined {
    return als.getStore();
  },

  /**
   * Mutate a field on the active store (e.g. the auth guard sets `userRef`
   * after the middleware already entered the context).
   *
   * Outside an active context this is a no-op that never throws (other Agora
   * libs write through the `CONTEXT_SET` slot best-effort), but it emits a
   * one-shot `console.warn`, because a silently
   * dropped `set` is a common footgun: e.g. an auth guard calls
   * `Context.set('userRef', …)` on a route the middleware was excluded from, so
   * the value is lost without a trace. The warning fires once per process; call
   * {@link Context.resetSetWarning} to re-arm it (primarily for tests).
   */
  set<K extends keyof ContextStore>(key: K, value: ContextStore[K]): void {
    const store = als.getStore();
    if (store) {
      setContextField(store, key, value);
      return;
    }
    warnSetOutsideContext(`Context.set(${String(key)}, …)`);
  },

  /** Re-arm the one-shot out-of-context `set` warning. Primarily for tests. */
  resetSetWarning(): void {
    warnedSetOutsideContext = false;
  },

  /**
   * Snapshot the active context and return a wrapped `fn` that re-enters that
   * snapshot every time it is later invoked — even outside any context. Mirrors
   * `AsyncResource.bind` / nestjs-cls's snapshot helpers, and is the safe way to
   * carry context across boundaries AsyncLocalStorage does not follow on its
   * own: `setTimeout`/`setInterval`, `EventEmitter` listeners, and queue/job
   * callbacks registered now but run later.
   *
   * Captures whatever is active at bind time (possibly nothing — then the bound
   * fn runs with no active store). Arguments, `this`, and the return value all
   * pass through unchanged.
   *
   * ```ts
   * emitter.on('done', Context.bind(() => log(Context.traceId())));
   * setTimeout(Context.bind(handler), 1000);
   * ```
   */
  bind<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    const snapshot = als.getStore();
    if (snapshot === undefined) {
      return fn;
    }
    return function (this: unknown, ...args: A): R {
      return als.run(snapshot, () => fn.apply(this, args));
    };
  },

  traceId(): string | undefined {
    return als.getStore()?.traceId;
  },

  /** The active tenant id (`tenant().id`), or `undefined`. */
  tenantId(): string | undefined {
    const store = als.getStore();
    if (!store) {
      return undefined;
    }
    if (store.tenantId !== undefined) {
      return store.tenantId;
    }
    // Mirror `primaryTenant(store)?.id` without allocating a legacy ref just
    // to read its id.
    const ref = store.tenant;
    if (ref !== undefined) {
      return ref.id;
    }
    if (tenancy.enabled && tenancy.personal && store.userRef !== undefined) {
      return String(store.userRef.id);
    }
    return undefined;
  },

  /**
   * The active tenant, or `undefined`. A store that only has a plain `tenantId`
   * reads as `{ id, kind: 'unknown', source: 'legacy' }`. With
   * `tenancy.personal`, a signed-in user with no tenant reads as
   * `{ id: userRef.id, kind: 'user', source: 'personal' }`.
   */
  tenant(): TenantRef | undefined {
    const store = als.getStore();
    return store ? primaryTenant(store) : undefined;
  },

  /** Every active tenant: the primary one first, then the other families. */
  tenants(): TenantRef[] {
    const store = als.getStore();
    return store ? allTenantsOf(store) : [];
  },

  /**
   * The active tenant chain, root first (e.g. `[clinic, unit]`). Pass a family
   * name to read another family's chain.
   */
  tenantChain(family?: string): TenantLevel[] {
    const store = als.getStore();
    if (!store) {
      return [];
    }
    const ref =
      family === undefined
        ? primaryTenant(store)
        : store.tenantFamilies?.find((candidate) => candidate.family === family);
    return ref ? chainOf(ref) : [];
  },

  /**
   * Set the active tenant on the current context (and `tenantId` with it).
   * `null` clears it. Pass `{ family }` to set a tenant of another family
   * alongside the primary one.
   *
   * ```ts
   * Context.setTenant({ id: clinic.id, kind: 'clinic' })
   * Context.setTenant({ id: unit.id, kind: 'unit', chain: [{ id: clinic.id, kind: 'clinic' }] })
   * Context.setTenant({ id: account.id, kind: 'account' }, { family: 'account' })
   * ```
   */
  setTenant(input: TenantInput | null, options?: SetTenantOptions): void {
    const store = als.getStore();
    if (!store) {
      warnSetOutsideContext('Context.setTenant(…)');
      return;
    }
    writeTenant(store, input, options?.family);
  },

  /**
   * Run `fn` with `input` as the active tenant. Works with or without an active
   * context (a fresh one is created for ace commands, seeders, webhook handlers
   * and tests). The outer context is left untouched. `null` runs `fn` with no
   * tenant (in any family).
   */
  withTenant<T>(input: TenantInput | null, fn: () => T, options?: SetTenantOptions): T {
    const base = als.getStore();
    const store: ContextStore = base ? { ...base } : { traceId: randomTraceId() };
    delete store.tenantScope;
    if (store.tenantFamilies !== undefined) {
      store.tenantFamilies = [...store.tenantFamilies];
    }
    if (input === null && options?.family === undefined) {
      // `withTenant(null, fn)` runs `fn` with no tenant at all, in any family.
      delete store.tenantFamilies;
    }
    writeTenant(store, input, options?.family);
    return als.run(store, fn);
  },

  /**
   * Run `fn` across every tenant: libs that scope by tenant see all rows,
   * including rows with no tenant. The only way around tenant scoping, so keep
   * it to admin code. Not carried into jobs dispatched from inside.
   */
  allTenants<T>(fn: () => T): T {
    const base = als.getStore();
    const store: ContextStore = base ? { ...base } : { traceId: randomTraceId() };
    store.tenantScope = 'all';
    return als.run(store, fn);
  },

  /**
   * How a lib must scope data right now. `system` (no context: do not filter),
   * `all` (inside {@link allTenants}), `tenantless` (no matching tenant) or
   * `tenant` (with the level matching `kinds`). Throws
   * {@link TenantRequiredError} instead of returning `tenantless` when a tenant
   * is required.
   */
  tenantFilter(options?: TenantFilterOptions): TenantFilter {
    const store = als.getStore();
    if (!store) {
      return SYSTEM_FILTER;
    }
    if (store.tenantScope === 'all') {
      return ALL_FILTER;
    }
    const match = matchTenantInStore(store, options?.kinds ?? tenancy.kinds, options?.family, true);
    if (match) {
      return { mode: 'tenant', tenant: match.tenant, chain: match.chain as TenantLevel[] };
    }
    if (options?.required ?? (tenancy.enabled && tenancy.required)) {
      throw new TenantRequiredError();
    }
    return TENANTLESS_FILTER;
  },

  /**
   * The active tenant (matching `kinds`/`family` when given), or throw
   * {@link TenantRequiredError}. For routes and jobs that only make sense
   * inside a tenant.
   */
  requireTenant(options?: Omit<TenantFilterOptions, 'required'>): TenantRef {
    const store = als.getStore();
    const match =
      store && store.tenantScope !== 'all'
        ? matchTenantInStore(store, options?.kinds ?? tenancy.kinds, options?.family, false)
        : undefined;
    if (!match) {
      throw new TenantRequiredError();
    }
    return match.tenant;
  },

  /** The resolved `tenancy` options from `config/context.ts`. */
  tenancy(): ResolvedTenancy {
    const copy: ResolvedTenancy = { ...tenancy };
    if (tenancy.kinds !== undefined) {
      copy.kinds = [...tenancy.kinds];
    }
    return copy;
  },

  /**
   * Display labels for tenant ids, from `tenancy.label` (or a resolver a lib
   * registered with {@link setTenantLabeler}). Ids without a label are absent
   * from the result; never throws.
   */
  async tenantLabels(ids: string[], kind?: string): Promise<Record<string, string>> {
    const resolver = config.tenancy?.label ?? registeredLabeler;
    if (!resolver || ids.length === 0) {
      return {};
    }
    try {
      const labels = await resolver([...ids], kind === undefined ? {} : { kind });
      return labels && typeof labels === 'object' ? { ...labels } : {};
    } catch {
      return {};
    }
  },

  /**
   * Register a label resolver (used by libs such as authkit). `tenancy.label`
   * in `config/context.ts` always wins. `undefined` unregisters it.
   */
  setTenantLabeler(resolver: TenantLabelResolver | undefined): void {
    registeredLabeler = resolver;
  },

  userRef(): UserRef | undefined {
    return als.getStore()?.userRef;
  },

  /**
   * Configure the singleton's cross-boundary behaviour (which fields the
   * carrier includes, or full serialize/deserialize overrides). Called by
   * `ContextModule.forRoot`.
   *
   * The config is **process-global** and is REPLACED wholesale on each call —
   * each `forRoot`'s options are treated as the complete carrier/serialize/
   * deserialize config, never merged. This guarantees you can never end up with
   * one app's `serialize` paired with another app's `deserialize`.
   *
   * Because it is process-global, a SECOND `forRoot` with a config that differs
   * from the first emits a `console.warn`: in multi-app or multi-test scenarios
   * the last `forRoot` wins, which is rarely what you want. Call
   * {@link Context.resetConfig} between apps/tests to silence the warning and
   * start from defaults. See DESIGN §4.1 level 4.
   */
  configure(next: ContextConfig): void {
    // Validate the shape (same checks defineConfig runs for the provider/reload).
    const defined = defineConfig(next as PublicContextConfig);
    // Treat each forRoot's options as the COMPLETE config (replace, not merge),
    // so a mixed serialize-from-A / deserialize-from-B pair is impossible. Only
    // the carrier/serialize/deserialize keys are carried over; everything else
    // is dropped on purpose.
    const nextState = buildContextState(defined);

    if (configured && configsConflict(config, nextState.config)) {
      console.warn(
        '[@adonis-agora/context] Context.configure() called a second time with a ' +
          'different config. The config is process-global and is replaced ' +
          'wholesale — the last forRoot wins. In multi-app or multi-test setups ' +
          'call Context.resetConfig() between apps/tests. See DESIGN §4.1.',
      );
    }

    config = nextState.config;
    tenancy = nextState.tenancy;
    baggageKeys = resolveBaggageKeys(config.baggage);
    configured = true;
  },

  /**
   * Reload the context config in place, keeping the same singleton (`Context`
   * is a plain module-level object, so every holder sees the new values).
   *
   * - Without an argument: re-resolves `config/context.ts` through the source
   *   registered by `ContextProvider` (a plain config object, or a
   *   `configProvider` from `@adonisjs/core` resolved again).
   * - With a config: validates and applies it directly.
   *
   * The next config is validated by `defineConfig` before anything is swapped.
   * If resolving or validating fails this throws and the previous config keeps
   * working. Swapping updates both the cross-boundary config used by
   * `Context.serialize()`/`deserialize()`/baggage/tenancy/enrichers and the HTTP
   * population options read by `ContextMiddleware` on the next request. Requests
   * already in flight keep the options they started with.
   *
   * Every field of `config/context.ts` is reloadable; there are no config-driven
   * boot-only resources or routes to rebuild/remount.
   */
  reload(nextConfig?: PublicContextConfig): Promise<PublicContextConfig> {
    const run = reloadQueue.then(
      () => performReload(nextConfig),
      () => performReload(nextConfig),
    );
    reloadQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  },

  /** Reset the singleton config to its defaults. Primarily for tests. */
  resetConfig(): void {
    config = {};
    tenancy = resolveTenancy(undefined);
    baggageKeys = resolveBaggageKeys(undefined);
    registeredLabeler = undefined;
    configured = false;
    configSource = undefined;
    warnedUntrustedBaggage = false;
    warnedVerifierErrorInProduction = false;
  },

  /**
   * Plain carrier for cross-boundary transport, or `undefined` outside any
   * context. Defaults to `{ traceId, tenantId, userRef }`; the `carrier` /
   * `serialize` options (via `configure`) tune which fields travel. The carrier
   * is a snapshot taken at call time — not a live view. See DESIGN §5.
   */
  serialize(): ContextCarrier | undefined {
    const store = als.getStore();
    if (!store) {
      return undefined;
    }
    if (config.serialize) {
      const carrier = config.serialize(store);
      if (!carrier) {
        return carrier;
      }
      delete (carrier as { tenantScope?: unknown }).tenantScope;
      return addTenantToCarrier(store, carrier);
    }
    return defaultSerialize(store);
  },

  /**
   * Re-hydrate a context from a carrier and run `fn` inside it. Tolerates an
   * absent carrier: when `carrier` is nullish (a job from an external producer,
   * an older job that never serialized one) `fn` runs with NO active store
   * instead of throwing — so a job that arrives without a carrier still works.
   */
  deserialize<T>(carrier: ContextCarrier | undefined, fn: () => T): T {
    if (!carrier) {
      return fn();
    }
    return als.run(fromCarrier(carrier), fn);
  },

  /**
   * Build a W3C `baggage` header value from the active context, or `undefined`
   * when there is no context or no mappable field. This is the standards-
   * compliant propagation option: instead of (or alongside) the bespoke
   * {@link ContextCarrier}, the context can ride a real `baggage` header that any
   * W3C-baggage-aware peer (OTel SDKs, gateways) understands.
   *
   * By default maps `tenantId` and `userRef` (`userRef` as a compact `type:id`
   * token); tune the keys — or disable a field — via the `baggage` config (see
   * {@link ContextConfig}). The bespoke carrier path is unaffected.
   */
  toBaggage(): string | undefined {
    const store = als.getStore();
    if (!store) {
      return undefined;
    }
    const keys = baggageKeys;
    const tenantKey = keys.tenantId;
    const kindKey = keys.tenantKind;
    const userKey = keys.userRef;
    const tenantId = store.tenantId;
    const userRef = store.userRef;
    const hasTenant = tenantKey !== false && tenantId !== undefined;
    const kind = hasTenant && tenancy.enabled && kindKey !== false ? store.tenant?.kind : undefined;
    const hasKind = kind !== undefined && kind !== 'unknown';
    const hasUser = userKey !== false && userRef !== undefined;
    if (!hasTenant && !hasUser) {
      return undefined;
    }
    // Custom key maps could map two fields onto the same key; the object-based
    // encoder lets the later field overwrite the earlier one, so keep that path
    // for colliding keys and hand-roll the common (distinct-key) case.
    const collision =
      (hasTenant && hasKind && tenantKey === kindKey) ||
      (hasUser && ((hasTenant && userKey === tenantKey) || (hasKind && userKey === kindKey)));
    if (collision) {
      const entries: Record<string, string> = {};
      if (hasTenant) entries[tenantKey as string] = tenantId as string;
      if (hasKind) entries[kindKey as string] = kind as string;
      if (hasUser) entries[userKey as string] = encodeUserRef(userRef);
      const header = encodeBaggage(entries);
      return header === '' ? undefined : header;
    }
    let header = '';
    if (hasTenant) {
      header = `${tenantKey}=${encodeURIComponent(tenantId as string)}`;
    }
    if (hasKind) {
      const part = `${kindKey}=${encodeURIComponent(kind as string)}`;
      header = header === '' ? part : `${header},${part}`;
    }
    if (hasUser) {
      const part = `${userKey}=${encodeURIComponent(encodeUserRef(userRef))}`;
      header = header === '' ? part : `${header},${part}`;
    }
    return header === '' ? undefined : header;
  },

  /**
   * Re-hydrate a context from a W3C `baggage` header (the symmetric counterpart
   * of {@link toBaggage}) and run `fn` inside it. Tolerant of a malformed/absent
   * header — it simply yields a context with those fields unset.
   *
   * **Identity is not trusted by default.** A `baggage` header is unauthenticated
   * text, so `tenantId`, `tenantKind` and `userRef` are dropped unless the call
   * opts in with `opts.trust` (a verifier) or `opts.trustIdentity: true` (a hop
   * you control). `tenancy.trustBaggage` in config still accepts the tenant (not
   * the user) app-wide, for apps behind a gateway that sets it.
   *
   * Baggage carries no trace-id, so the `traceId` invariant is satisfied from
   * `opts.traceparent` (a W3C `traceparent` header value, when supplied and
   * valid) else a freshly generated id — mirroring the middleware's seeding.
   */
  fromBaggage<T>(header: string | string[] | undefined, fn: () => T, opts?: FromBaggageOptions): T {
    const { traceId, decoded, claimed } = parseBaggage(header, opts?.traceparent);
    if (opts?.trustIdentity === true) {
      return runInBaggageContext(traceId, claimed, fn);
    }
    const trust = opts?.trust;
    if (trust === undefined) {
      return runInBaggageContext(traceId, unverifiedIdentity(claimed), fn);
    }
    let verdict: unknown;
    try {
      verdict = trust({ ...claimed }, decoded);
    } catch (error) {
      reportVerifierError(error);
      return runInBaggageContext(traceId, {}, fn);
    }
    if (isThenable(verdict)) {
      // An async verifier would always look "truthy" here. Refuse loudly
      // instead, and keep its eventual rejection from going unhandled.
      verdict.then(undefined, () => {});
      throw new TypeError(
        '[@adonis-agora/context] Context.fromBaggage() got a trust verifier that returned a Promise. ' +
          'fromBaggage is synchronous and cannot wait for it, so nothing ran. ' +
          'Use `await Context.fromBaggageVerified(header, fn, { trust })` for an async verifier.',
      );
    }
    return runInBaggageContext(
      traceId,
      identityFromVerdict(verdict as BaggageVerdict, claimed),
      fn,
    );
  },

  /**
   * Async counterpart of {@link fromBaggage} for a verifier that needs to await
   * (fetch a key, look up a service token). Waits for `opts.trust`, then runs
   * `fn` inside the re-hydrated context and resolves with its result.
   *
   * Fails closed: if the verifier throws or rejects, the identity is dropped,
   * `fn` still runs with the trace id (and no tenant/user), and the error is
   * reported with a `console.warn`. Errors thrown by `fn` itself reject the
   * returned promise as usual.
   */
  async fromBaggageVerified<T>(
    header: string | string[] | undefined,
    fn: () => T,
    opts?: FromBaggageVerifiedOptions,
  ): Promise<Awaited<T>> {
    const { traceId, decoded, claimed } = parseBaggage(header, opts?.traceparent);
    let identity: BaggageIdentity;
    if (opts?.trustIdentity === true) {
      identity = claimed;
    } else if (opts?.trust === undefined) {
      identity = unverifiedIdentity(claimed);
    } else {
      try {
        identity = identityFromVerdict(await opts.trust({ ...claimed }, decoded), claimed);
      } catch (error) {
        reportVerifierError(error);
        identity = {};
      }
    }
    return await runInBaggageContext(traceId, identity, fn);
  },

  /**
   * Run the configured eager {@link ContextConfig.enrichers} against the active
   * store, merging each one's returned `Partial<ContextStore>` (or letting it
   * mutate the store directly). The middleware calls this right after entering
   * the context, but it can also be invoked from non-HTTP entrypoints after a
   * `Context.run`/`enterWith`.
   *
   * No-op (never throws) when there is no active context or no enrichers. A
   * throwing enricher is isolated — it neither breaks the caller nor the
   * remaining enrichers.
   */
  runEnrichers(req?: unknown): void {
    const store = als.getStore();
    if (!store) {
      return;
    }
    const enrichers = config.enrichers;
    if (enrichers === undefined || enrichers.length === 0) {
      return;
    }
    for (const enricher of enrichers) {
      try {
        const patch = enricher(store, req);
        if (patch) {
          Object.assign(store, patch);
        }
      } catch {
        // An enricher must never break the request or the other enrichers.
      }
    }
  },

  /**
   * Lazily compute a derived store field on first access and memoize it onto the
   * active store, so subsequent reads (this request) are free. The on-demand
   * counterpart to eager {@link runEnrichers} — use it for values that are
   * expensive or rarely needed.
   *
   * If the field is already present on the store, its value is returned and the
   * factory is not called. Returns `undefined` outside any context (nowhere to
   * cache). The factory runs at most once per store per key.
   *
   * ```ts
   * const name = Context.lazy('displayName', (s) => lookupName(s.userRef));
   * ```
   */
  lazy<K extends keyof ContextStore>(
    key: K,
    factory: (store: ContextStore) => NonNullable<ContextStore[K]>,
  ): ContextStore[K] | undefined {
    const store = als.getStore();
    if (!store) {
      return undefined;
    }
    const existing = store[key];
    if (existing !== undefined) {
      return existing;
    }
    const value = factory(store);
    store[key] = value;
    return value;
  },
};
