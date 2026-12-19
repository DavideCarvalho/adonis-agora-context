import { configProvider } from '@adonisjs/core';
import type { ApplicationService } from '@adonisjs/core/types';
import { Context, setContextConfigSource } from '../src/context.js';
import type { ContextConfig } from '../src/define_config.js';
import { wireContextIntoDiagnostics } from '../src/diagnostics_bridge.js';
import { registerContextDoctorChecks } from '../src/doctor/checks.js';

/**
 * Wires `@adonis-agora/context` into the AdonisJS application.
 *
 * `boot()` runs after config is loaded, so it reads `config/context.ts` — a
 * plain config object, or a `configProvider` from `@adonisjs/core` resolved
 * through `configProvider.resolve` (so values can come from a config server /
 * `@adonis-agora/config`) — and applies it in place (`Context.reload()`, which
 * updates both the cross-boundary singleton config and the middleware's HTTP
 * options). The provider keeps the raw source so a later `Context.reload()`
 * re-resolves it and swaps the new config atomically.
 *
 * It also registers the trace accessor with `@adonis-agora/diagnostics` when
 * that optional peer is present.
 *
 * The per-request context itself is established by the server middleware, which
 * `node ace configure @adonis-agora/context` registers on the `server` stack.
 */
export default class ContextProvider {
  constructor(protected app: ApplicationService) {}

  register() {
    // Health checks for `node ace agora:doctor` (descriptors only; they read config when run).
    void registerContextDoctorChecks(this.app);
  }

  /**
   * The raw `config/context.ts` value: a plain config object, or a config provider
   * (`configProvider.create(async (app) => ...)`) resolved again on every
   * `Context.reload()` so a config server / `@adonis-agora/config` can feed it.
   */
  async #configInput(): Promise<ContextConfig> {
    const raw = this.app.config.get<unknown>('context', {});
    const resolved = (await configProvider.resolve<unknown>(this.app, raw)) ?? raw;
    return (resolved ?? {}) as ContextConfig;
  }

  async boot() {
    setContextConfigSource(() => this.#configInput());
    // The singleton lives outside the container so it can be read by queue
    // workers, durable, ace commands, and ORM hooks — push the cross-boundary
    // config (carrier/serialize/deserialize/baggage/enrichers) and the HTTP
    // options onto it here, validated through defineConfig.
    const config = await Context.reload();
    announceTenancy(config);
    await wireContextIntoDiagnostics();
  }
}

/**
 * One boot line when tenancy is on and the configured carrier would not carry
 * the tenant by itself: the tenant is added anyway, and the app should know.
 */
function announceTenancy(config: ContextConfig): void {
  if (config.tenancy?.enabled !== true) {
    return;
  }
  if (config.serialize !== undefined) {
    console.info(
      '[@adonis-agora/context] tenancy is enabled: the tenant (tenant, tenantId) is added to the output of your custom `serialize` when it is missing.',
    );
    return;
  }
  const carrier = config.carrier;
  if (carrier !== undefined && !(carrier.includes('tenantId') && carrier.includes('tenant'))) {
    console.info(
      '[@adonis-agora/context] tenancy is enabled: the tenant (tenant, tenantId) is added to every carrier, even though `carrier` in config/context.ts does not list it.',
    );
  }
}
