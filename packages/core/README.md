# `@adonis-agora/context`

[![npm version](https://img.shields.io/npm/v/@adonis-agora/context)](https://www.npmjs.com/package/@adonis-agora/context) [![npm downloads](https://img.shields.io/npm/dm/@adonis-agora/context)](https://www.npmjs.com/package/@adonis-agora/context) [![CI](https://github.com/DavideCarvalho/adonis-agora-context/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/DavideCarvalho/adonis-agora-context/actions/workflows/ci.yml) [![license](https://img.shields.io/npm/l/@adonis-agora/context)](https://www.npmjs.com/package/@adonis-agora/context)

Shared AsyncLocalStorage context for AdonisJS — carries `user` / `tenant` /
`traceId` across the request and the Agora ecosystem (HTTP, queue workers,
durable, ace commands).

```sh
npm i @adonis-agora/context
node ace configure @adonis-agora/context
```

```ts
import { Context } from '@adonis-agora/context'
Context.traceId()
Context.set('userRef', { type: 'user', id: user.id })
```

See the [repository README](https://github.com/DavideCarvalho/adonis-context) and
`DESIGN.md` for the full contract.

## Live config reload (no redeploy)

`config/context.ts` can stay a plain config object, or export a `configProvider` from
`@adonisjs/core`:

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

`Context` is the module-level singleton (import it directly — there is no container
binding). `Context.reload()` without arguments re-resolves `config/context.ts` (running
the `configProvider` again) and validates it with `defineConfig`; `Context.reload(next)`
validates and applies that config directly. The next state is built before the swap;
the swap is synchronous and updates both the cross-boundary config and the middleware's
HTTP options on the same singleton. Invalid configs throw and the previous config keeps
working; overlapping reloads are serialized.

Wire it to a config source:

```ts
import config from '@adonis-agora/config/services/main'
import { Context } from '@adonis-agora/context'

config.onChange('context.*', () => {
  void Context.reload().catch((error) => {
    logger.warn({ err: error }, 'invalid context config; keeping the previous one')
  })
})
```

All fields in `config/context.ts` are reloadable; there are no config-dependent
resources to close or rebuild. Boot-time wiring (`start/kernel.ts` middleware and the
optional diagnostics bridge) is unaffected but not config-driven. `Context.reload()`
without arguments requires the booted `ContextProvider`; without it pass a config or
use `Context.configure()` manually for the cross-boundary subset.

## License

MIT © Davi Carvalho
