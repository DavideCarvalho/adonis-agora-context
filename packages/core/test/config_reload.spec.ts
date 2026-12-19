import { configProvider } from '@adonisjs/core';
import { IgnitorFactory } from '@adonisjs/core/factories/core/ignitor';
import type { ApplicationService } from '@adonisjs/core/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ContextProvider from '../providers/context_provider.js';
import ContextMiddleware from '../src/context_middleware.js';
import { getContextHttpOptions, resetContextHttpOptions } from '../src/define_config.js';
import { Context, type ContextConfig, contextAccessor, defineConfig } from '../src/index.js';

/** Minimal ApplicationService stand-in: the provider only reads app.config.get. */
function fakeApp(config: unknown) {
  return {
    config: {
      get: (key: string, fallback?: unknown) => (key === 'context' ? config : fallback),
    },
  } as unknown as ApplicationService;
}

afterEach(() => {
  Context.resetConfig();
  resetContextHttpOptions();
  vi.restoreAllMocks();
});

describe('configProvider + live reload', () => {
  it('boots from a config/context.ts configProvider resolved through configProvider.resolve', async () => {
    let resolutions = 0;
    const holder: { app?: unknown } = {};
    const app = fakeApp(
      configProvider.create(async (resolvedApp) => {
        resolutions += 1;
        holder.app = resolvedApp;
        return defineConfig({
          traceHeader: 'x-provider-trace',
          carrier: ['traceId', 'tenantId', 'tenant', 'userRef'],
          tenancy: { enabled: true, kinds: ['organization'] },
        });
      }),
    );

    await new ContextProvider(app).boot();

    expect(resolutions).toBe(1);
    expect(holder.app).toBe(app);
    expect(getContextHttpOptions().traceHeader).toBe('x-provider-trace');
    expect(Context.tenancy()).toMatchObject({ enabled: true, kinds: ['organization'] });
    Context.run({ traceId: 't1', tenantId: 'org', userRef: { type: 'user', id: 7 } }, () => {
      expect(Context.serialize()).toEqual({
        traceId: 't1',
        tenantId: 'org',
        userRef: { type: 'user', id: 7 },
      });
    });
  });

  it('reload() re-resolves the source and applies new values in place', async () => {
    let current: ContextConfig = defineConfig({
      traceHeader: 'x-v1',
      traceId: () => 'trace-v1',
      initialize: () => ({ locale: 'pt' }),
      enrichers: [(store) => ({ tenantId: `enriched-${store.traceId}-v1` })],
      carrier: ['traceId', 'userRef'],
      baggage: { tenantId: 'v1.tenant' },
      tenancy: { enabled: false },
    });
    let resolutions = 0;
    const app = fakeApp(
      configProvider.create(async () => {
        resolutions += 1;
        return current;
      }),
    );
    await new ContextProvider(app).boot();

    expect(resolutions).toBe(1);
    expect(getContextHttpOptions().traceHeader).toBe('x-v1');
    const sameContext = Context;
    const sameAccessor = contextAccessor;

    current = defineConfig({
      traceHeader: 'x-v2',
      traceId: () => 'trace-v2',
      initialize: () => ({ locale: 'en' }),
      enrichers: [(store) => ({ tenantId: `enriched-${store.traceId}-v2` })],
      carrier: ['traceId', 'userRef'],
      baggage: {
        tenantId: 'v2.tenant',
        userRef: false,
        tenantKind: false,
      },
      tenancy: {
        enabled: true,
        kinds: ['organization'],
        personal: true,
      },
    });

    const applied = await Context.reload();

    expect(resolutions).toBe(2);
    expect(applied).toBe(current);
    expect(Context).toBe(sameContext);
    expect(contextAccessor).toBe(sameAccessor);
    expect(getContextHttpOptions().traceHeader).toBe('x-v2');
    expect(Context.tenancy()).toMatchObject({
      enabled: true,
      kinds: ['organization'],
      personal: true,
    });
    expect(contextAccessor.tenancy()).toMatchObject({ enabled: true, kinds: ['organization'] });

    // The middleware picks up the new HTTP population hooks (traceId/initialize/enrichers).
    let store = Context.get();
    await new ContextMiddleware().handle(
      {
        request: { headers: () => ({}), id: () => undefined },
      } as never,
      async () => {
        store = Context.get();
      },
    );
    expect(store?.traceId).toBe('trace-v2');
    expect(store?.locale).toBe('en');
    expect(store?.tenantId).toBe('enriched-trace-v2-v2');

    // Cross-boundary pieces swapped too: carrier/baggage/tenancy/enrichers.
    Context.run({ traceId: 't1', tenantId: 'org', userRef: { type: 'user', id: 1 } }, () => {
      expect(Context.serialize()).toEqual({
        traceId: 't1',
        tenantId: 'org',
        userRef: { type: 'user', id: 1 },
      });
      expect(Context.toBaggage()).toBe('v2.tenant=org');
    });
    expect(contextAccessor.tenancy().enabled).toBe(true);
  });

  it('keeps the previous config when the resolved config is invalid', async () => {
    let current: ContextConfig = defineConfig({
      traceHeader: 'x-good',
      carrier: ['traceId'],
      tenancy: { enabled: true, kinds: ['organization'] },
    });
    let resolutions = 0;
    const app = fakeApp(
      configProvider.create(async () => {
        resolutions += 1;
        return current;
      }),
    );
    await new ContextProvider(app).boot();

    current = { traceHeader: 42, carrier: ['traceId'] } as unknown as ContextConfig;

    await expect(Context.reload()).rejects.toThrow(/traceHeader/);
    expect(resolutions).toBe(2);
    expect(getContextHttpOptions().traceHeader).toBe('x-good');
    expect(Context.tenancy()).toMatchObject({ enabled: true, kinds: ['organization'] });
    Context.run({ traceId: 't1', tenantId: 'org', userRef: { type: 'user', id: 1 } }, () => {
      expect(Context.serialize()).toEqual({ traceId: 't1', tenantId: 'org' });
    });
  });

  it('keeps the previous config when the source itself throws', async () => {
    let fail = false;
    const app = fakeApp(
      configProvider.create(async () => {
        if (fail) throw new Error('config server unavailable');
        return defineConfig({
          traceHeader: 'x-ok',
          carrier: ['traceId', 'userRef'],
          tenancy: { enabled: false },
        });
      }),
    );
    await new ContextProvider(app).boot();

    fail = true;
    await expect(Context.reload()).rejects.toThrow('config server unavailable');

    expect(getContextHttpOptions().traceHeader).toBe('x-ok');
    Context.run({ traceId: 't1', userRef: { type: 'user', id: 2 } }, () => {
      expect(Context.serialize()).toEqual({
        traceId: 't1',
        userRef: { type: 'user', id: 2 },
      });
    });
  });

  it('direct reload(config) validates and applies, preserving previous on failure', async () => {
    const first = defineConfig({ traceHeader: 'x-first', carrier: ['traceId'] });
    await Context.reload(first);
    expect(getContextHttpOptions()).toBe(first);

    const second = defineConfig({
      traceHeader: 'x-second',
      carrier: ['traceId', 'userRef'],
      tenancy: { enabled: true, kinds: ['organization'] },
    });
    const applied = await Context.reload(second);
    expect(applied).toBe(second);
    expect(getContextHttpOptions()).toBe(second);
    expect(Context.tenancy().enabled).toBe(true);

    await expect(
      Context.reload({ tenancy: { enabled: 'yes' } } as unknown as ContextConfig),
    ).rejects.toThrow(/tenancy\.enabled/);
    expect(getContextHttpOptions().traceHeader).toBe('x-second');
    expect(Context.tenancy()).toMatchObject({ enabled: true });
  });

  it('keeps plain config objects working and re-resolves them on reload()', async () => {
    const plain = defineConfig({
      traceHeader: 'x-plain',
      carrier: ['traceId'],
      tenancy: { enabled: false },
    });
    const provider = new ContextProvider(fakeApp(plain));
    await provider.boot();

    expect(getContextHttpOptions()).toBe(plain);
    Context.run({ traceId: 't1', userRef: { type: 'user', id: 3 } }, () => {
      expect(Context.serialize()).toEqual({ traceId: 't1' });
    });

    const direct = defineConfig({ traceHeader: 'x-direct', carrier: ['traceId', 'userRef'] });
    await Context.reload(direct);
    expect(getContextHttpOptions().traceHeader).toBe('x-direct');

    const restored = await Context.reload();
    expect(restored).toBe(plain);
    expect(getContextHttpOptions()).toBe(plain);
    expect(getContextHttpOptions().traceHeader).toBe('x-plain');
  });

  it('reload() without a provider and without a config throws and keeps the previous config', async () => {
    await Context.reload(defineConfig({ carrier: ['traceId'], traceHeader: 'x-before' }));

    await expect(Context.reload()).rejects.toThrow(/ContextProvider/);
    expect(getContextHttpOptions().traceHeader).toBe('x-before');
    Context.run({ traceId: 't1', userRef: { type: 'user', id: 1 } }, () => {
      expect(Context.serialize()).toEqual({ traceId: 't1' });
    });
  });

  it('rejects an invalid config at boot', async () => {
    await expect(
      new ContextProvider(fakeApp({ tenancy: { enabled: 'yes' } })).boot(),
    ).rejects.toThrow(/tenancy\.enabled/);
  });

  it('validateContextConfig rejects malformed shapes with field-specific errors', () => {
    const cases: [unknown, RegExp][] = [
      [null, /must be an object/],
      [{ enrichers: [() => [], 'nope'] }, /enrichers\[1\]/],
      [{ carrier: 'traceId' }, /carrier/],
      [{ baggage: { tenantId: 5 } }, /baggage\.tenantId/],
      [{ tenancy: { kinds: [1] } }, /tenancy\.kinds\[0\]/],
      [{ tenancy: { label: 'nope' } }, /tenancy\.label/],
      [{ traceId: 'nope' }, /traceId/],
    ];
    for (const [candidate, error] of cases) {
      expect(() => defineConfig(candidate as ContextConfig)).toThrow(error);
    }
  });

  it('boots and reloads through a real AdonisJS app whose config/context.ts is a configProvider', async () => {
    let traceHeader = 'x-real-v1';
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        config: {
          context: configProvider.create(async () =>
            defineConfig({
              traceHeader,
              carrier: ['traceId', 'userRef'],
            }),
          ),
        },
        rcFileContents: {
          providers: [() => import('../providers/context_provider.js')],
        },
      })
      .create(new URL('./', import.meta.url));
    const app = ignitor.createApp('console');
    await app.init();
    await app.boot();
    try {
      expect(getContextHttpOptions().traceHeader).toBe('x-real-v1');

      traceHeader = 'x-real-v2';
      await Context.reload();

      expect(getContextHttpOptions().traceHeader).toBe('x-real-v2');
    } finally {
      await app.terminate();
    }
  });

  it('serializes overlapping reloads instead of interleaving swaps', async () => {
    let releaseFirst: (() => void) | undefined;
    let secondEntered!: () => void;
    const secondStarted = new Promise<void>((resolve) => {
      secondEntered = resolve;
    });
    let resolutions = 0;
    const app = fakeApp(
      configProvider.create(async () => {
        resolutions += 1;
        const n = resolutions;
        if (n === 2) {
          secondEntered();
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return defineConfig({ traceHeader: `x-${n}`, carrier: ['traceId'] });
      }),
    );
    await new ContextProvider(app).boot();

    const first = Context.reload();
    await secondStarted;
    const second = Context.reload();
    await Promise.resolve();
    // The second reload waits for the first instead of resolving concurrently.
    expect(resolutions).toBe(2);
    expect(getContextHttpOptions().traceHeader).toBe('x-1');

    releaseFirst?.();
    const [a, b] = await Promise.all([first, second]);
    expect(a.traceHeader).toBe('x-2');
    expect(b.traceHeader).toBe('x-3');
    expect(getContextHttpOptions().traceHeader).toBe('x-3');
  });
});
