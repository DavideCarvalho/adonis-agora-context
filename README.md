# `@adonis-agora/context`

[![npm version](https://img.shields.io/npm/v/@adonis-agora/context)](https://www.npmjs.com/package/@adonis-agora/context) [![npm downloads](https://img.shields.io/npm/dm/@adonis-agora/context)](https://www.npmjs.com/package/@adonis-agora/context) [![CI](https://github.com/DavideCarvalho/adonis-agora-context/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/DavideCarvalho/adonis-agora-context/actions/workflows/ci.yml) [![license](https://img.shields.io/npm/l/@adonis-agora/context)](https://www.npmjs.com/package/@adonis-agora/context)

> Shared AsyncLocalStorage context for **AdonisJS** — carries `user` / `tenant` /
> `traceId` across the request **and** the [Agora](#the-agora-ecosystem)
> ecosystem (HTTP, queue workers, durable, ace commands).

AdonisJS already ships an ALS-backed `HttpContext` — but it only lives **inside an
HTTP request** (`HttpContext.getOrFail()` throws outside one). `@adonis-agora/context` is
the thin, serializable layer that crosses the boundaries `HttpContext` can't:
`@adonisjs/queue` workers, durable workflows, ace commands, and ORM hooks.

## Install

```sh
npm i @adonis-agora/context
node ace configure @adonis-agora/context
```

`configure` registers the provider, plugs the context middleware onto the `server`
stack, and publishes `config/context.ts`.

## Use

```ts
import { Context } from '@adonis-agora/context'

// anywhere — HTTP handler, service, queue worker, ace command:
Context.traceId()   // current trace id
Context.tenantId()  // current tenant
Context.userRef()   // { type, id } — never the full user entity

// after auth, stamp the principal onto the active context:
Context.set('userRef', { type: 'user', id: user.id })
```

Carry the context across a queue/process boundary:

```ts
await SendEmailJob.dispatch({ ...payload, __ctx: Context.serialize() })
// in the job's execute():
return Context.deserialize(this.payload.__ctx, () => this.send(this.payload))
```

See [`DESIGN.md`](./DESIGN.md) for the full contract (customization levels,
cross-boundary semantics, W3C baggage).

## Live config reload (no redeploy)

`config/context.ts` can stay a plain config object, or export a `configProvider` from
`@adonisjs/core` so its values are resolved from another source (a config server,
`@adonis-agora/config`) at boot and again on every reload:

```ts
// config/context.ts
import { configProvider } from '@adonisjs/core'
import { defineConfig } from '@adonis-agora/context'
import config from '@adonis-agora/config/services/main'

export default configProvider.create(async () =>
  defineConfig({
    traceHeader: config.context.traceHeader ?? 'traceparent',
    carrier: config.context.carrier,
    tenancy: config.context.tenancy,
  })
)
```

The singleton is `Context` itself (the package's public entry point — there is no
container binding to make). Call `Context.reload()`:

- **Without arguments** it re-resolves the stored `config/context.ts` source (runs
  the `configProvider` again, then validates with `defineConfig`).
- **With a config** (`Context.reload(nextConfig)`) it validates and applies that
  config directly. The stored source is unchanged, so a later `Context.reload()`
  goes back to `config/context.ts`.

Validation and the next state are built before anything is swapped; the swap is
synchronous and atomic on the same singleton. An invalid config, a throwing
`configProvider`, or a malformed field throws and the previous configuration keeps
working. Both halves of the config move together: the cross-boundary options
(`carrier`, `serialize`, `deserialize`, `baggage`, `enrichers`, `tenancy`) and the
HTTP population options (`traceHeader`, `traceId`, `initialize`, `enrichers`) read
by `ContextMiddleware` on the next request. Requests already in flight keep the
population options they started with.

Wire it to the config server's change events in a provider:

```ts
import config from '@adonis-agora/config/services/main'
import { Context } from '@adonis-agora/context'

config.onChange('context.*', () => {
  void Context.reload().catch((error) => {
    logger.warn({ err: error }, 'invalid context config; keeping the previous one')
  })
})
```

There are no config-dependent resources to close or rebuild: everything in
`config/context.ts` is reloadable, and overlapping reloads are serialized. Boot-time
wiring outside the config file — the middleware registration in `start/kernel.ts`
and the optional diagnostics bridge — is not remounted by a reload but is not
configured by `config/context.ts` either. `Context.reload()` without an argument
requires `ContextProvider` to have booted (which registers the source); without it,
pass a config or use `Context.configure()` for the cross-boundary subset by hand.

## Packages

| Entry point | What |
|---|---|
| [`@adonis-agora/context`](./packages/core) [![npm](https://img.shields.io/npm/v/@adonis-agora/context)](https://www.npmjs.com/package/@adonis-agora/context) | core — ALS, middleware, provider, config, serialize, baggage, traceparent |
| [`@adonis-agora/context/testing`](./packages/core/src/testing) | `runWithContext()` / `enterContext()` test helpers |

## The Agora ecosystem

Agora is the AdonisJS port of the [aviary](https://github.com/DavideCarvalho?tab=repositories)
NestJS ecosystem. `@adonis-agora/context` is the foundation other Agora libs build on
(diagnostics, telescope, authz, filter, durable).

## Sponsors

Every Agora library is MIT and stays free. The work is funded by partners and
sponsors — [become one](https://davidecarvalho.github.io/agora/partners).

## License

MIT © Davi Carvalho
