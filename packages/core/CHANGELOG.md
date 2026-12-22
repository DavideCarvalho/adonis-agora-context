# @adonis-agora/context

## 1.1.1

### Patch Changes

- [#232](https://github.com/DavideCarvalho/adonis-agora-context/pull/232) [`e5d5810`](https://github.com/DavideCarvalho/adonis-agora-context/commit/e5d5810b12fbdaa8c760dc1b8afa9f80b4d9645b) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Speed up hot-path context operations: cache resolved baggage keys on config swap, avoid allocations in tenant matching, `tenantId()`, `toBaggage`/`fromBaggage`, and resolve the active store once per `contextWriter.set()` patch.

## 1.1.0

### Minor Changes

- [#224](https://github.com/DavideCarvalho/adonis-agora-context/pull/224) [`452baed`](https://github.com/DavideCarvalho/adonis-agora-context/commit/452baed575b49341e63d32f5c01d2065bfbf6637) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Support `configProvider` resolution and live config reload on the main singleton (`reload(nextConfig?)`), with validation, atomic swap, rollback to the previous config on failure, and boot-only field guards.

## 1.0.1

### Patch Changes

- [#215](https://github.com/DavideCarvalho/adonis-agora-context/pull/215) [`b2bede4`](https://github.com/DavideCarvalho/adonis-agora-context/commit/b2bede4abaac94afd4471a4634e2ebf01eda6e9d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - chore(deps): refresh dependency versions within patch/minor ranges.

## 1.0.0

### Major Changes

- [`582709b`](https://github.com/DavideCarvalho/adonis-agora-context/commit/582709b4a37d24393b4ced79f2b57e11480b711f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - **Security (behavior change):** `Context.fromBaggage()` no longer trusts identity from the incoming `baggage` header by default.
  
  A `baggage` header is unauthenticated: any client could send `tenantId=…,userRef=…` and pick the tenant (and with it the tenant database connection used by `tenantConnection`) and the user for the code running inside. Now `tenantId`, `tenantKind` and `userRef` are dropped unless the call opts in:
  
  - `trust: (claimed, baggage) => boolean | BaggageIdentity` — verify the claim (e.g. against a signed service token); return `true` to accept it, `false` to drop it, or your own verified `{ tenantId, userRef }`.
  - `trustIdentity: true` — accept it as-is, only on hops you control end to end.
  
  For a verifier that needs to await, use the new `Context.fromBaggageVerified(header, fn, { trust: async … })`, which returns a Promise. An async `trust` passed to the sync `fromBaggage` is a type error and throws a `TypeError` at runtime instead of being read as "yes". On both paths a verifier that throws or rejects fails closed: identity is dropped, `fn` still runs with the trace id, and the error is reported with `console.warn` (once per process in production).
  
  `tenancy.trustBaggage: true` keeps accepting the tenant (never the user) app-wide, now also with tenancy off. Outside production, a one-time `console.warn` reports dropped identity and how to opt in. New exported types: `FromBaggageOptions`, `FromBaggageVerifiedOptions`, `BaggageIdentity`, `BaggageVerdict`, `BaggageVerifier`.
  
  Migration: where you relied on `fromBaggage` restoring the tenant or user, add `{ trust }` (recommended) or `{ trustIdentity: true }` to that call.

- [#124](https://github.com/DavideCarvalho/adonis-agora-context/pull/124) [`8d83e6c`](https://github.com/DavideCarvalho/adonis-agora-context/commit/8d83e6c68881d0faa0560039be1b8b0010f383c2) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - 1.0.0: the API is now stable. No breaking API changes from 0.7: every export, accessor, config option and subpath is unchanged. Node.js 24 or later is required (`engines.node >=24`, as since 0.7.0). See the "Migrating to 1.0" docs page.

### Minor Changes

- [#135](https://github.com/DavideCarvalho/adonis-agora-context/pull/135) [`445c687`](https://github.com/DavideCarvalho/adonis-agora-context/commit/445c687399d1fbbd6b6e4d23d237edc4ed9693b8) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `node ace agora:doctor` and `node ace context:doctor`: one health check for every installed `@adonis-agora` lib. Context adds the checks `context.middleware`, `context.single-copy`, `context.tenancy`, `context.trust-baggage` and `context.carrier`. `node ace configure @adonis-agora/context` now registers `@adonis-agora/context/commands` in `adonisrc.ts`; existing apps add that line by hand.

- [#134](https://github.com/DavideCarvalho/adonis-agora-context/pull/134) [`30b28f0`](https://github.com/DavideCarvalho/adonis-agora-context/commit/30b28f00f362bbb761973e190c7711db145bb2fd) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Tenancy: the active tenant (organization) as a first-class part of the context, for every Agora lib to scope its data by.
  
  - `ContextStore.tenant` (`TenantRef`: `id`, `kind`, `source`, `slug`, `role`, `chain` for nested tenants, `family`), always kept in sync with `tenantId`. A plain `tenantId` reads as a `legacy` tenant.
  - `Context.setTenant()`, `Context.withTenant()`, `Context.allTenants()`, `Context.tenant()`, `Context.tenants()`, `Context.tenantChain()`, `Context.requireTenant()`, `Context.tenantFilter()`, `Context.tenantLabels()`; tenants of several families (`{ family }`).
  - `tenancy` in `config/context.ts`: `enabled` (off by default), `kinds`, `required` (`TenantRequiredError`, `E_TENANT_REQUIRED`), `personal`, `trustBaggage`, `label`.
  - With tenancy on, the tenant rides every carrier (even a `carrier` list or custom `serialize` that omits it) and `toBaggage()` adds `tenantKind`; a tenant in incoming baggage is ignored unless `trustBaggage` is set.
  - New global slot `Symbol.for('@agora/context:tenancy')` (`version: 1`) and `tenant()`, `tenancy()`, `tenantFilter()` on the accessor slot, so libs read the tenant without importing this package.

## 1.0.0-rc.3

### Major Changes

- [`582709b`](https://github.com/DavideCarvalho/adonis-agora-context/commit/582709b4a37d24393b4ced79f2b57e11480b711f) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - **Security (behavior change):** `Context.fromBaggage()` no longer trusts identity from the incoming `baggage` header by default.
  
  A `baggage` header is unauthenticated: any client could send `tenantId=…,userRef=…` and pick the tenant (and with it the tenant database connection used by `tenantConnection`) and the user for the code running inside. Now `tenantId`, `tenantKind` and `userRef` are dropped unless the call opts in:
  
  - `trust: (claimed, baggage) => boolean | BaggageIdentity` — verify the claim (e.g. against a signed service token); return `true` to accept it, `false` to drop it, or your own verified `{ tenantId, userRef }`.
  - `trustIdentity: true` — accept it as-is, only on hops you control end to end.
  
  For a verifier that needs to await, use the new `Context.fromBaggageVerified(header, fn, { trust: async … })`, which returns a Promise. An async `trust` passed to the sync `fromBaggage` is a type error and throws a `TypeError` at runtime instead of being read as "yes". On both paths a verifier that throws or rejects fails closed: identity is dropped, `fn` still runs with the trace id, and the error is reported with `console.warn` (once per process in production).
  
  `tenancy.trustBaggage: true` keeps accepting the tenant (never the user) app-wide, now also with tenancy off. Outside production, a one-time `console.warn` reports dropped identity and how to opt in. New exported types: `FromBaggageOptions`, `FromBaggageVerifiedOptions`, `BaggageIdentity`, `BaggageVerdict`, `BaggageVerifier`.
  
  Migration: where you relied on `fromBaggage` restoring the tenant or user, add `{ trust }` (recommended) or `{ trustIdentity: true }` to that call.

## 1.0.0-rc.2

### Minor Changes

- [#135](https://github.com/DavideCarvalho/adonis-agora-context/pull/135) [`445c687`](https://github.com/DavideCarvalho/adonis-agora-context/commit/445c687399d1fbbd6b6e4d23d237edc4ed9693b8) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `node ace agora:doctor` and `node ace context:doctor`: one health check for every installed `@adonis-agora` lib. Context adds the checks `context.middleware`, `context.single-copy`, `context.tenancy`, `context.trust-baggage` and `context.carrier`. `node ace configure @adonis-agora/context` now registers `@adonis-agora/context/commands` in `adonisrc.ts`; existing apps add that line by hand.

## 1.0.0-rc.1

### Minor Changes

- [#134](https://github.com/DavideCarvalho/adonis-agora-context/pull/134) [`30b28f0`](https://github.com/DavideCarvalho/adonis-agora-context/commit/30b28f00f362bbb761973e190c7711db145bb2fd) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Tenancy: the active tenant (organization) as a first-class part of the context, for every Agora lib to scope its data by.
  
  - `ContextStore.tenant` (`TenantRef`: `id`, `kind`, `source`, `slug`, `role`, `chain` for nested tenants, `family`), always kept in sync with `tenantId`. A plain `tenantId` reads as a `legacy` tenant.
  - `Context.setTenant()`, `Context.withTenant()`, `Context.allTenants()`, `Context.tenant()`, `Context.tenants()`, `Context.tenantChain()`, `Context.requireTenant()`, `Context.tenantFilter()`, `Context.tenantLabels()`; tenants of several families (`{ family }`).
  - `tenancy` in `config/context.ts`: `enabled` (off by default), `kinds`, `required` (`TenantRequiredError`, `E_TENANT_REQUIRED`), `personal`, `trustBaggage`, `label`.
  - With tenancy on, the tenant rides every carrier (even a `carrier` list or custom `serialize` that omits it) and `toBaggage()` adds `tenantKind`; a tenant in incoming baggage is ignored unless `trustBaggage` is set.
  - New global slot `Symbol.for('@agora/context:tenancy')` (`version: 1`) and `tenant()`, `tenancy()`, `tenantFilter()` on the accessor slot, so libs read the tenant without importing this package.

## 1.0.0-rc.0

### Major Changes

- [#124](https://github.com/DavideCarvalho/adonis-agora-context/pull/124) [`8d83e6c`](https://github.com/DavideCarvalho/adonis-agora-context/commit/8d83e6c68881d0faa0560039be1b8b0010f383c2) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - 1.0.0: the API is now stable. No breaking API changes from 0.7: every export, accessor, config option and subpath is unchanged. Node.js 24 or later is required (`engines.node >=24`, as since 0.7.0). See the "Migrating to 1.0" docs page.

## 0.7.1

### Patch Changes

- [#119](https://github.com/DavideCarvalho/adonis-agora-context/pull/119) [`e54c021`](https://github.com/DavideCarvalho/adonis-agora-context/commit/e54c021f70f1ccb09bc7b2f7b6da78699aeb92c7) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - perf: generate trace-ids and span-ids from a pooled CSPRNG buffer (refilled every 4 KiB) instead of one `randomFillSync` call per id. Minting the trace-id the middleware assigns to every request without an upstream `traceparent` drops from ~1.5µs to ~80ns; ids keep the same format and are still fresh, never-reused random bytes.

## 0.7.0

### Minor Changes

- [#97](https://github.com/DavideCarvalho/adonis-agora-context/pull/97) [`f4c63b0`](https://github.com/DavideCarvalho/adonis-agora-context/commit/f4c63b08a4b4bd16f54050eda8458491141232ad) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Drop Node.js 20 and 22: `engines.node` is now `>=24`. Node 20 reached end-of-life on 2026-04-30, and AdonisJS 7, which these packages require as a peer, needs Node 24 or later (`@adonisjs/core` declares `engines.node >=24.0.0`). The supported lines are the ones Node still maintains that AdonisJS 7 accepts: 24 and 26, both tested in CI.

## 0.6.2

### Patch Changes

- [`170f0b0`](https://github.com/DavideCarvalho/adonis-agora-context/commit/170f0b06ee62882ea567448a3bca7817786a560c) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Document that the exported `VERSION` literal is kept in lockstep with package.json by `scripts/sync-version.mjs` rather than by hand.

## 0.6.1

### Patch Changes

- [#34](https://github.com/DavideCarvalho/adonis-agora-context/pull/34) [`de3e843`](https://github.com/DavideCarvalho/adonis-agora-context/commit/de3e843c7a78cdfe40a201d65c43bc47273a4f9a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Ship TanStack Intent AI-agent skills with the package

  The package now carries three agent skills under `skills/`, published inside
  the npm tarball so coding agents (Claude Code, Cursor, Copilot, Codex…) can
  discover them via `npx @tanstack/intent list` after install:

  - **context-basics** — install/`node ace configure`, the server-stack
    middleware, reading/writing the store (`Context.traceId()` / `tenantId()` /
    `userRef()` / `set()`), module augmentation of `ContextStore`, testing
    helpers, and the lucid tenant-connection helper.
  - **context-cross-process** — `serialize()` / `deserialize()` carrier
    snapshots, the two-line queue pattern, `bind()`, W3C baggage, traceparent
    helpers, and durable auto-propagation.
  - **context-customization** — the five customization levels of `defineConfig`,
    enrichers/`Context.lazy`, process-global config + `resetConfig()`, and the
    `CONTEXT_ACCESSOR` / `CONTEXT_SET` / `CONTEXT_SCOPE` globalThis slots.

  No runtime code changes — this only adds skill files, the `_artifacts/`
  discovery documents, a skills-validation CI workflow, and dev tooling
  (`@tanstack/intent` devDependency).

## 0.6.0

### Minor Changes

- [`565432b`](https://github.com/DavideCarvalho/adonis-agora-context/commit/565432ba8ec8be49ab8124d3f6fcf823b9bfa3a6) - Novo subpath `@adonis-agora/context/lucid`: resolve a conexão Lucid do tenant ativo, fail-closed

  O contexto já carrega `tenantId`. Num app com **banco por tenant**, esse valor é
  a única coisa entre a request e a conexão certa — mas transformar um no outro
  era código solto em cada app, e o jeito errado de escrever é curto demais:

  ```ts
  db.connection(`tenant_${Context.tenantId()}`); // sem tenant → 'tenant_undefined'
  db.connection(map[Context.tenantId()]); // sem tenant → a conexão DEFAULT
  ```

  `defineTenantConnections({ resolve })` faz isso recusando adivinhar:

  - **Sem tenant no contexto → lança `NoTenantInContextError`.** Não cai na conexão
    default. Em banco-por-tenant, "não sei de quem é esta request, vou usar o banco
    padrão" é vazamento cross-tenant fantasiado de degradação elegante. Mesmo
    raciocínio do middleware `requireOrg` do authkit-client.
  - **`client(db)` resolve o nome ANTES de tocar no `db`** — uma chamada sem tenant
    nunca chega em `db.connection()`, porque chamar sem argumento É o vazamento.
  - **Tenant sem conexão mapeada → `UnknownTenantConnectionError`**, nunca o default.
  - **`sharedConnection` é opt-in explícito**, para os caminhos que de fato não têm
    tenant (job global, tabela compartilhada).
  - **`connectionName({ tenantId })`** resolve um tenant específico, para jobs que
    varrem vários.

  Fica num subpath porque o core da lib é deliberadamente livre de banco: o helper
  não importa `@adonisjs/lucid` (recebe o `db` por parâmetro), então o peer segue
  opcional e quem não usa o modelo não carrega nada.

  Pareia direto com o AuthKit: a ponte de contexto do `authkit-client` publica a
  claim `org_id` como `tenantId`, então o tenant já está no contexto quando a
  request chega no controller.

## 0.5.1

### Patch Changes

- [#26](https://github.com/DavideCarvalho/adonis-agora-context/pull/26) [`2ad6da5`](https://github.com/DavideCarvalho/adonis-agora-context/commit/2ad6da5dc5ccf2e303079970dc3173a59c0f54b1) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Fix the `traceId` sample in the published `config/context.ts` stub

  The commented sample read `traceId: (ctx) => ctx.request.header('x-request-id')`,
  which does not compile: `header()` returns `string | undefined` while the hook is
  typed `(ctx: HttpContext) => string`. Anyone who uncommented it — the whole point
  of a commented sample — got `TS2322` in their own config file. It now falls back
  to `randomTraceId()`, and the surrounding comment says the hook must always return
  a string and where `randomTraceId` comes from.

  Found by a new test that renders the stub into a scratch consumer app and compiles
  it with the samples uncommented, so the documentation inside the stub is checked
  code from now on rather than prose.

## 0.5.0

### Minor Changes

- [#21](https://github.com/DavideCarvalho/adonis-agora-context/pull/21) [`15248e7`](https://github.com/DavideCarvalho/adonis-agora-context/commit/15248e707e7db34044a3717e90468ea7d6db5472) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `ContextEnricher` now accepts an enricher that mutates the store in place

  The type declared a `Partial<ContextStore> | undefined` return, so the
  mutate-in-place style the JSDoc, the published `config/context.ts` stub and the
  docs all described did not actually compile — `(store) => { store.tenantId = 'x' }`
  failed with TS2322. The return type is widened to `Partial<ContextStore> | void`,
  so both styles work: return a partial and it is merged into the store, or write
  onto `store` directly and return nothing. Enrichers that return a partial behave
  exactly as before.

  The config stub now documents both styles, and that the enricher's second
  argument is the caller's request object typed as `unknown` (it also runs outside
  HTTP, via `Context.runEnrichers`), so it has to be narrowed before use.

### Patch Changes

- [#22](https://github.com/DavideCarvalho/adonis-agora-context/pull/22) [`0d67dc4`](https://github.com/DavideCarvalho/adonis-agora-context/commit/0d67dc4a5fc80c57130a0eb7aa6ed55a1cebeedd) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Declare `engines.node` as a range instead of one exact version

  The manifest pinned `"node": "v26.7.0"` — an exact version, not a range. npm reads
  that as "this build of Node and no other", so **every** consumer not running that
  exact version got an `EBADENGINE` warning on install, and anyone with
  `engine-strict` enabled (or a package manager that treats engines as a hard gate)
  failed the install outright. Nothing in the package justified it: the only runtime
  dependencies on Node itself are `node:async_hooks` (`AsyncLocalStorage`, including
  `enterWith`) and `node:crypto`'s `randomFillSync`, all stable long before Node 20.

  It is now `">=20.6.0"` — the floor the documentation already stated and the one the
  sibling packages declare. CI runs comfortably above it. Note that the floor an
  application actually gets is whichever is higher between this and the peer
  `@adonisjs/core`, which npm enforces from that package's own manifest; there is no
  reason for this package to restate it.

  A test now asserts that every published manifest in the workspace declares
  `engines.node` as a lower-bounded range, so an exact pin cannot come back unnoticed.

## 0.4.0

### Minor Changes

- [`d9babbd`](https://github.com/DavideCarvalho/adonis-context/commit/d9babbd217e93c9fb8971251fcc8d98029363d2d) - `contextAccessor.get(key)` agora aceita uma chave e devolve aquele campo do store; `get()` sem
  argumento segue devolvendo o store inteiro.

  O slot `@agora/context:accessor` tinha dois consumidores que discordavam do contrato de `get`:
  `@adonis-agora/telescope` e `@adonis-agora/resilience` chamam `get()` e esperam o store;
  `@adonis-agora/authz` chama `get('globalRoles')` e esperava o valor da chave. Como o accessor só
  implementava `get()`, o authz recebia o store inteiro, seu `Array.isArray` falhava, e
  `globalRolesFromContext()` devolvia `[]` — toda checagem de permissão baseada em role global negava,
  em silêncio. A forma sem argumento fica byte-idêntica, então telescope e resilience não mudam.

## 0.3.3

### Patch Changes

- [#4](https://github.com/DavideCarvalho/adonis-context/pull/4) [`0bcca12`](https://github.com/DavideCarvalho/adonis-context/commit/0bcca12d8934fb169fcc38894c845377caaa4f8d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Repopulate the `config/context.ts` stub, which shipped as a 0-byte file since 0.3.2. `node ace configure @adonis-agora/context` was publishing an empty config into consuming apps; `ContextProvider` reads it with `app.config.get('context', {})`, so this silently fell back to defaults with no error and no warning — most notably meaning a custom (module-augmented) `ContextStore` field would never be listed in `carrier` and would silently be dropped at every process boundary (queue/durable). The stub is rewritten without the backticks that broke the tempura stub renderer (the cause of the earlier emptying in 20ee5d0), documents every `ContextConfig` option, and is now covered by a test that renders it through the exact `@adonisjs/application` stub pipeline (tempura) to catch a regression before it ships.

## 0.3.2

### Patch Changes

- Export the `configure` hook from the package root so `node ace configure @adonis-agora/context` resolves it (ace imports the package root and looks for a `configure` export). Previously it lived only on the `./configure` subpath and ace could not find it.
- Remove markdown backticks from the published config stub comments; the AdonisJS (tempura) stub renderer treats the stub body as a template literal, so a stray backtick broke `node ace configure`.

## 0.3.1

### Patch Changes

- [`b3cdb20`](https://github.com/DavideCarvalho/adonis-context/commit/b3cdb20f570ccdffd527662407e7d557d5ccdc91) - fix: sync VERSION literal via sync-version guard; contextScope upholds the traceId invariant

## 0.3.0

### Minor Changes

- [`efdb64e`](https://github.com/DavideCarvalho/adonis-context/commit/efdb64ed958d0748d01860a7cc4ce3e14659f2e7) - feat: publish scoped @agora/context:scope slot; deserialize tolerates absent carrier; fix cross-process docs examples

### Patch Changes

- [`c4091a4`](https://github.com/DavideCarvalho/adonis-context/commit/c4091a4acb222bc4a73bc0e348059f35dd1cdb6b) - Better cross-process docs: concrete @adonisjs/queue example + note durable auto-propagates context

## 0.2.0

### Minor Changes

- [`1dc1eac`](https://github.com/DavideCarvalho/adonis-context/commit/1dc1eac813ad462878e2a0e5f44f2a18be89e1b9) - Publish a @agora/context:set write slot for structural context population by sibling libs

- [`93fe34b`](https://github.com/DavideCarvalho/adonis-context/commit/93fe34b0cc0f80383ec7f7f654d2992efeab98eb) - Require AdonisJS v7 (bump @adonisjs/core peer to the v7 line)
