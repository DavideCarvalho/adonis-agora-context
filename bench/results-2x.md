# Context benchmark — 2.x (breaking performance changes)

## Breaking changes

- **Zero-copy tenant chains:** `chainOf()` / `matchTenant()` / `matchTenantRef()` / `Context.tenantChain()` / `Context.tenantFilter()` now return the tenant ref's stored `chain` array and level objects directly instead of cloning/cleaning every level on each call. Callers must treat the returned chain (and the levels inside it) as read-only; clone before mutating. For flat tenants (no stored chain) a cleaned one-element array is still produced.
- Nested tenants (the common hierarchical case) avoid allocating a fresh chain array + one object per level on every `tenantFilter`/`tenantChain`/`requireTenant` call. Cut chains for upper-level `kinds` matching reuse the stored levels and only allocate the sliced array + cut tenant object.

No API shape, signature, or config changed beyond the read-only ownership contract of returned chain arrays.

## Setup / reproduce

- Baseline: `perf/1x-2026-12` worktree built at `/home/dudousxd/personal/oss/adonis/adonis-context-worktrees/perf-1x-2026-12`.
- Branch: `perf/next-major` (this worktree, based on `perf/1x-2026-12`), built `dist`.
- Command: `flock /tmp/perfaudit-bench.lock -c 'taskset -c 2 node bench/bench-context.mjs --compare <1x-worktree> "$PWD" --rounds 5'`
- 5 interleaved rounds, median [min–max], Node v24.22.2, shared 8-core host. Wall clock is noisy under host contention; `process.cpuUsage()` ns/op is included as the stable signal. `tenantChain` and `tenants` scenarios were added to the 2.x bench script.

## Results (2.x vs 1.x, 5 interleaved rounds)

| Scenario | Baseline ops/s | Branch ops/s | Delta | Baseline ns/op | Branch ns/op | Baseline cpu-ns/op | Branch cpu-ns/op | CPU delta |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| middleware.request | 1,920,506 [1,035,313–2,134,881] | 2,059,144 [905,057–2,261,843] | +7.2% | 520.7 [468.4–965.9] | 485.6 [442.1–1104.9] | 476.4 [462.1–510.1] | 451.3 [431.3–548.2] | -5.3% |
| accessors.get+traceId+tenantId+userRef | 5,124,174 [1,760,974–5,648,831] | 5,119,662 [3,992,734–5,870,992] | -0.1% | 195.2 [177.0–567.9] | 195.3 [170.3–250.5] | 182.4 [174.7–196.7] | 184.1 [168.3–202.2] | +0.9% |
| accessors.tenantFilter(kinds) | 4,711,306 [2,518,867–4,872,638] | 5,332,325 [4,562,265–5,472,441] | +13.2% | 212.3 [205.2–397.0] | 187.5 [182.7–219.2] | 202.8 [196.4–225.5] | 180.9 [179.0–218.5] | -10.8% |
| accessors.tenantFilter(kinds=[clinic]) | 4,084,525 [2,358,651–4,150,022] | 4,773,474 [4,333,951–5,024,172] | +16.9% | 244.8 [241.0–424.0] | 209.5 [199.0–230.7] | 239.7 [230.1–246.4] | 200.8 [197.4–229.4] | -16.2% |
| accessors.tenant(legacy id only) | 4,805,340 [3,969,608–5,869,586] | 5,889,440 [4,356,623–5,934,476] | +22.6% | 208.1 [170.4–251.9] | 169.8 [168.5–229.5] | 167.8 [164.6–175.0] | 168.4 [161.9–217.1] | +0.3% |
| accessors.tenantId(legacy only) | 6,152,077 [4,883,884–6,539,108] | 6,182,518 [5,574,289–6,523,245] | +0.5% | 162.5 [152.9–204.8] | 161.7 [153.3–179.4] | 156.4 [148.8–158.7] | 161.4 [149.9–173.2] | +3.2% |
| accessors.tenantChain | 4,770,324 [3,427,358–5,352,164] | 5,776,139 [5,331,873–6,029,513] | +21.1% | 209.6 [186.8–291.8] | 173.1 [165.9–187.6] | 184.8 [180.2–196.4] | 164.8 [155.0–180.2] | -10.8% |
| accessors.tenants | 5,207,494 [4,090,067–6,053,176] | 6,083,914 [5,377,724–6,552,509] | +16.8% | 192.0 [165.2–244.5] | 164.4 [152.6–186.0] | 164.5 [157.3–195.2] | 159.6 [152.4–175.3] | -3.0% |
| accessors.requireTenant | 5,398,138 [4,862,820–5,522,067] | 5,821,331 [4,647,635–6,065,097] | +7.8% | 185.2 [181.1–205.6] | 171.8 [164.9–215.2] | 177.1 [173.4–188.2] | 170.9 [164.5–207.0] | -3.5% |
| context.serialize | 5,919,479 [4,586,055–6,053,786] | 5,731,980 [5,081,695–6,160,885] | -3.2% | 168.9 [165.2–218.1] | 174.5 [162.3–196.8] | 166.1 [159.3–198.4] | 161.9 [159.5–184.7] | -2.5% |
| context.deserialize | 6,242,097 [4,712,418–6,685,255] | 6,041,242 [5,873,351–6,378,595] | -3.2% | 160.2 [149.6–212.2] | 165.5 [156.8–170.3] | 155.3 [149.0–178.8] | 153.0 [150.6–156.6] | -1.5% |
| context.toBaggage | 3,066,422 [2,797,223–3,271,717] | 2,848,147 [2,428,781–3,374,789] | -7.1% | 326.1 [305.6–357.5] | 351.1 [296.3–411.7] | 310.2 [280.4–337.6] | 302.1 [289.3–360.3] | -2.6% |
| context.fromBaggage(trustIdentity) | 1,318,564 [1,238,194–1,431,405] | 1,411,815 [1,148,012–1,446,388] | +7.1% | 758.4 [698.6–807.6] | 708.3 [691.4–871.1] | 704.4 [687.8–712.2] | 688.2 [677.2–704.0] | -2.3% |
| writer.set(patch 2 keys) | 4,945,930 [3,420,618–5,489,692] | 5,178,161 [3,780,150–5,762,066] | +4.7% | 202.2 [182.2–292.3] | 193.1 [173.5–264.5] | 194.5 [179.5–203.2] | 185.5 [172.8–191.3] | -4.6% |
| context.bind(invoke) | 6,071,470 [3,495,485–6,370,935] | 6,541,628 [5,385,281–6,656,725] | +7.7% | 164.7 [157.0–286.1] | 152.9 [150.2–185.7] | 159.3 [151.8–174.9] | 152.2 [148.8–160.4] | -4.5% |
| trace.randomTraceId | 16,762,886 [10,981,056–17,895,248] | 16,242,467 [14,158,723–17,936,841] | -3.1% | 59.7 [55.9–91.1] | 61.6 [55.8–70.6] | 57.3 [55.7–60.9] | 56.9 [54.7–59.0] | -0.8% |
| trace.parseTraceparent | 6,843,010 [3,331,553–8,110,582] | 6,420,726 [4,424,353–7,894,557] | -6.2% | 146.1 [123.3–300.2] | 155.7 [126.7–226.0] | 126.0 [122.1–148.7] | 131.4 [123.1–143.4] | +4.3% |
| trace.toTraceparent | 127,505,576 [23,477,337–131,909,694] | 125,241,242 [53,812,423–137,516,210] | -1.8% | 7.8 [7.6–42.6] | 8.0 [7.3–18.6] | 7.8 [7.5–9.6] | 8.0 [7.2–9.7] | +2.4% |
| context.lazy(hit) | 5,949,349 [4,376,754–7,003,103] | 4,562,953 [3,064,926–6,384,406] | -23.3% | 168.1 [142.8–228.5] | 219.2 [156.6–326.3] | 159.7 [140.9–167.9] | 156.2 [151.5–183.3] | -2.2% |

## Impact

- `tenantFilter(kinds)` -11% CPU, `tenantFilter(kinds=[clinic])` -16% CPU, `tenantChain` -11% CPU, middleware -5% CPU, `requireTenant` -3.5% CPU, `tenants` -3% CPU.
- Unchanged paths (serialize/deserialize/baggage/trace) are within noise.
- Tests, lint, typecheck, build pass with the new ownership semantics (existing tests use `toEqual` and do not mutate returned chains).
