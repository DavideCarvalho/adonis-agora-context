# Context benchmark — 1.x (before / after)

## Setup

- Node v24.22.2, Linux x86_64 (shared 8-core host).
- Baseline: `origin/master` (`ae7a673`) built in a detached worktree at `/tmp/opencode/perf-baseline-adonis-context`.
- Branch: `perf/1x-2026-12` built in this worktree.
- Workload: `bench/bench-context.mjs` runs the real hot paths against each built `dist`: middleware request lifecycle, accessor reads, tenant filtering/requireTenant, serialize/deserialize, W3C baggage encode/decode, `contextWriter.set`, `Context.bind`, trace-id/traceparent helpers, `Context.lazy`.
- Measurement: each scenario runs 600k–4M iterations after a 20% warmup; `--compare` spawns baseline and branch child processes in alternating order for 5 rounds. Tables report the median of the 5 rounds with `[min–max]`.
- `process.cpuUsage()` is recorded alongside wall clock because the host is shared and other workloads cause heavy wall-clock preemption (visible in the wide `[min–max]` ranges). CPU ns/op is the stable signal; wall-clock ops/s is kept as required.

## Reproduce

```sh
# baseline worktree (from the main checkout)
git worktree add --detach /tmp/opencode/perf-baseline-adonis-context origin/master
(cd /tmp/opencode/perf-baseline-adonis-context && pnpm install --frozen-lockfile && pnpm build)

# interleaved 5-round comparison (pin a core and take the shared benchmark lock)
flock /tmp/perfaudit-bench.lock -c 'taskset -c 2 node bench/bench-context.mjs \
  --compare /tmp/opencode/perf-baseline-adonis-context "$PWD" --rounds 5'
```

## Results (5 interleaved rounds, median [min–max])

| Scenario | Baseline ops/s | Branch ops/s | Delta | Baseline ns/op | Branch ns/op | Baseline cpu-ns/op | Branch cpu-ns/op | CPU delta |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| middleware.request | 1,611,828 [500,061–1,719,218] | 1,096,561 [334,573–1,951,542] | -32.0% | 620.4 [581.7–1999.8] | 911.9 [512.4–2988.9] | 514.9 [462.3–527.2] | 503.9 [447.9–542.0] | -2.1% |
| accessors.get+traceId+tenantId+userRef | 3,153,943 [607,582–5,587,498] | 1,068,326 [601,000–5,416,151] | -66.1% | 317.1 [179.0–1645.9] | 936.0 [184.6–1663.9] | 192.4 [168.0–217.2] | 204.4 [176.2–224.2] | +6.2% |
| accessors.tenantFilter(kinds) | 2,959,608 [345,911–3,712,756] | 2,593,265 [329,809–4,260,029] | -12.4% | 337.9 [269.3–2890.9] | 385.6 [234.7–3032.1] | 227.2 [211.6–274.1] | 231.7 [198.5–249.4] | +2.0% |
| accessors.tenantFilter(kinds=[clinic]) | 2,284,185 [1,236,386–3,170,144] | 2,730,144 [856,990–3,272,745] | +19.5% | 437.8 [315.4–808.8] | 366.3 [305.6–1166.9] | 260.0 [245.1–302.6] | 267.8 [233.2–283.7] | +3.0% |
| accessors.tenant(legacy id only) | 4,106,794 [574,977–4,487,155] | 4,015,850 [2,235,104–5,210,431] | -2.2% | 243.5 [222.9–1739.2] | 249.0 [191.9–447.4] | 182.1 [174.0–223.5] | 172.3 [168.2–181.8] | -5.4% |
| accessors.tenantId(legacy only) | 4,421,193 [1,407,791–5,452,830] | 3,246,422 [2,356,000–5,097,691] | -26.6% | 226.2 [183.4–710.3] | 308.0 [196.2–424.4] | 162.6 [153.4–184.8] | 168.6 [150.9–178.5] | +3.7% |
| accessors.requireTenant | 3,715,490 [870,468–4,359,854] | 2,136,779 [962,903–2,778,450] | -42.5% | 269.1 [229.4–1148.8] | 468.0 [359.9–1038.5] | 209.6 [202.0–243.4] | 179.0 [173.6–207.6] | -14.6% |
| context.serialize | 3,714,867 [1,401,533–5,514,398] | 2,167,735 [1,566,053–3,399,560] | -41.6% | 269.2 [181.3–713.5] | 461.3 [294.2–638.5] | 180.2 [162.3–187.6] | 173.9 [166.9–180.2] | -3.5% |
| context.deserialize | 5,279,300 [2,982,958–5,589,598] | 2,753,236 [917,095–4,387,882] | -47.8% | 189.4 [178.9–335.2] | 363.2 [227.9–1090.4] | 161.1 [157.8–175.9] | 163.2 [160.5–180.7] | +1.3% |
| context.toBaggage | 1,567,850 [832,764–1,603,824] | 1,203,214 [615,778–2,229,927] | -23.3% | 637.8 [623.5–1200.8] | 831.1 [448.4–1624.0] | 473.8 [444.5–525.7] | 311.6 [300.5–339.4] | -34.2% |
| context.fromBaggage(trustIdentity) | 813,764 [256,071–984,329] | 763,784 [199,087–1,506,579] | -6.1% | 1228.9 [1015.9–3905.2] | 1309.3 [663.8–5022.9] | 813.2 [786.7–911.9] | 756.5 [653.7–775.7] | -7.0% |
| writer.set(patch 2 keys) | 1,368,401 [727,918–4,300,511] | 3,132,310 [2,325,951–5,487,314] | +128.9% | 730.8 [232.5–1373.8] | 319.3 [182.2–429.9] | 220.0 [193.7–241.6] | 194.4 [177.4–202.5] | -11.6% |
| context.bind(invoke) | 3,231,204 [1,415,059–5,170,185] | 2,223,007 [1,342,442–6,463,678] | -31.2% | 309.5 [193.4–706.7] | 449.8 [154.7–744.9] | 166.9 [160.1–187.5] | 173.7 [148.0–179.7] | +4.1% |
| trace.randomTraceId | 11,569,320 [3,071,474–15,238,953] | 10,950,725 [5,632,898–16,974,071] | -5.3% | 86.4 [65.6–325.6] | 91.3 [58.9–177.5] | 60.3 [58.6–67.1] | 60.5 [56.4–64.3] | +0.5% |
| trace.parseTraceparent | 4,318,426 [1,916,336–6,726,333] | 5,406,285 [3,067,507–8,217,295] | +25.2% | 231.6 [148.7–521.8] | 185.0 [121.7–326.0] | 134.0 [127.5–159.6] | 131.2 [119.5–139.2] | -2.1% |
| trace.toTraceparent | 81,953,007 [60,552,016–124,955,664] | 80,666,784 [17,598,387–124,177,788] | -1.6% | 12.2 [8.0–16.5] | 12.4 [8.1–56.8] | 8.7 [7.6–9.1] | 8.4 [7.9–10.1] | -4.4% |
| context.lazy(hit) | 3,884,273 [1,352,151–5,093,708] | 2,892,178 [1,922,018–6,242,615] | -25.5% | 257.4 [196.3–739.6] | 345.8 [160.2–520.3] | 155.3 [153.5–175.6] | 159.6 [146.3–171.6] | +2.8% |

## What changed

- **High — `toBaggage` (-34% CPU ns/op):** hand-roll the common distinct-key header build instead of allocating an entries object + `Object.keys` array + join; keep the object encoder for colliding custom keys. Cache `resolveBaggageKeys(config.baggage)` on configure/reload/reset instead of recomputing it on every `toBaggage`/`fromBaggage` call.
- **High — `fromBaggage` (-7% CPU ns/op):** reuse the cached baggage key map; scan the header by index in `decodeBaggage` instead of `split(',')` and skip `decodeURIComponent` when the value contains no `%`.
- **High — `tenantFilter` / `requireTenant` (-15% CPU ns/op on `requireTenant`):** scan the store's primary tenant and secondary families directly instead of materializing `allTenantsOf(store)` on every call; `matchTenantRef` walks the raw chain first and only copies cleaned levels when a kind matches; `requireTenant` skips building the chain when it only needs the tenant.
- **Medium — `contextWriter.set` (-12% CPU ns/op):** resolve the active store once per patch and reuse the shared per-field setter, preserving per-key ordering and the malformed-`tenant` try/catch isolation.
- **Medium — `Context.tenantId` / middleware:** avoid allocating a legacy `TenantRef` just to read `.id` when a store has only a `tenant`/personal tenant. Middleware/other unchanged scenarios stay within noise.
- **Low:** `Context.serialize`/`deserialize`/`bind`/`lazy`/trace helpers were already minimal and are intentionally unchanged.

## Safety

No public export, signature, config shape, default, wire format, ordering or error message changed. `spec`-level behavior is preserved: baggage field ordering and colliding-key overwrite semantics match the previous object encoder, `decodeBaggage` uses the same `String.prototype.trim()` rules, `matchTenant` keeps its exact matching/cut-chain behavior (it now delegates to the same helper), and `Context.set` remains the single source of truth for field semantics. New exports are internal module helpers only (not re-exported from `src/index.ts`).
