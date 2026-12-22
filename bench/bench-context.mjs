// Reproducible benchmark for @adonis-agora/context hot paths.
//
// Usage:
//   node bench/bench-context.mjs [--root <repo-root>] [--json]
//   node bench/bench-context.mjs --compare <baseline-root> <branch-root> [--rounds 5]
//
// Runs against the built dist of <repo-root> (defaults to this repo). With
// --compare it alternates baseline/branch child processes for N rounds and
// reports median [min-max] ops/sec, ns/op and CPU us/op. Wrap wall-clock runs
// in `flock /tmp/perfaudit-bench.lock -c '...'` on a shared machine.
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const args = process.argv.slice(2);

function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i === -1 ? fallback : args[i + 1];
}

const compareAt = args.indexOf('--compare');
if (compareAt !== -1) {
  const baseline = resolve(args[compareAt + 1]);
  const branch = resolve(args[compareAt + 2]);
  const rounds = Number(argValue('--rounds', '5'));
  const results = { baseline: [], branch: [] };
  for (let r = 0; r < rounds; r++) {
    const order =
      r % 2 === 0
        ? [
            ['baseline', baseline],
            ['branch', branch],
          ]
        : [
            ['branch', branch],
            ['baseline', baseline],
          ];
    for (const [label, root] of order) {
      const out = execFileSync(
        process.execPath,
        ['--expose-gc', fileURLToPath(import.meta.url), '--root', root, '--json'],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      );
      results[label].push(JSON.parse(out.trim().split('\n').at(-1)));
    }
  }
  printCompare(results, rounds);
  process.exit(0);
}

const root = resolve(argValue('--root', repoRoot));
const dist = (p) => pathToFileURL(join(root, 'packages/core/dist', p)).href;

const { default: ContextMiddleware } = await import(dist('src/context_middleware.js'));
const { Context } = await import(dist('src/context.js'));
const { contextWriter } = await import(dist('src/writer.js'));
const { parseTraceparent, randomTraceId, toTraceparent } = await import(dist('src/traceparent.js'));
const { setContextHttpOptions } = await import(dist('src/define_config.js'));

const gc = globalThis.gc ?? (() => {});

function measure(fn, { iterations, warmup = Math.floor(iterations / 5) }) {
  for (let i = 0; i < warmup; i++) fn(i);
  gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const cpuBefore = process.cpuUsage();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn(i);
  const elapsedNs = Number(process.hrtime.bigint() - t0);
  const cpu = process.cpuUsage(cpuBefore);
  const heapAfter = process.memoryUsage().heapUsed;
  return {
    iterations,
    nsPerOp: elapsedNs / iterations,
    opsPerSec: (iterations / elapsedNs) * 1e9,
    cpuUsPerOp: (cpu.user + cpu.system) / iterations,
    cpuNsPerOp: ((cpu.user + cpu.system) * 1000) / iterations,
    heapDeltaBytes: heapAfter - heapBefore,
  };
}

const scenarios = [];
function scenario(name, fn, iterations) {
  scenarios.push({ name, result: measure(fn, { iterations }) });
}

// ---- Middleware per-request path -------------------------------------------
Context.configure({ tenancy: { enabled: true, kinds: ['clinic', 'unit'] } });
setContextHttpOptions({
  initialize: () => ({ tenantId: 'clinic-1' }),
  enrichers: [
    (store) => {
      store.region = store.tenantId === 'clinic-1' ? 'us' : 'eu';
    },
  ],
});
const headers = {
  traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
  'user-agent': 'bench',
};
const fakeCtx = {
  request: {
    headers: () => headers,
    id: () => 'req-123',
  },
};
const middleware = new ContextMiddleware();
function requestOnce() {
  return middleware.handle(fakeCtx, () => {
    const store = Context.get();
    const traceId = Context.traceId();
    const tenantId = Context.tenantId();
    const userRef = Context.userRef();
    Context.set('userRef', { type: 'user', id: 'u1' });
    const carrier = Context.serialize();
    const filter = Context.tenantFilter();
    return store && traceId && tenantId && userRef !== undefined && carrier && filter;
  });
}
scenario('middleware.request', requestOnce, 600_000);

// tenantId() when only the legacy tenantId field is set (no tenant ref).
const legacyStore = { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', tenantId: 'clinic-1' };

// ---- Accessor reads inside a request store --------------------------------
const activeStore = {
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  tenantId: 'unit-7',
  tenant: {
    id: 'unit-7',
    kind: 'unit',
    source: 'app',
    chain: [
      { id: 'clinic-1', kind: 'clinic' },
      { id: 'unit-7', kind: 'unit' },
    ],
  },
  userRef: { type: 'user', id: 'u1' },
};
scenario(
  'accessors.get+traceId+tenantId+userRef',
  () => {
    Context.run(activeStore, () => {
      Context.get();
      Context.traceId();
      Context.tenantId();
      Context.userRef();
    });
  },
  1_200_000,
);

scenario(
  'accessors.tenantFilter(kinds)',
  () => {
    Context.run(activeStore, () => Context.tenantFilter());
  },
  1_200_000,
);

scenario(
  'accessors.tenantFilter(kinds=[clinic])',
  () => {
    Context.run(activeStore, () => Context.tenantFilter({ kinds: ['clinic'] }));
  },
  1_200_000,
);

scenario(
  'accessors.tenant(legacy id only)',
  () => {
    Context.run(legacyStore, () => Context.tenant());
  },
  1_600_000,
);

scenario(
  'accessors.tenantId(legacy only)',
  () => {
    Context.run(legacyStore, () => Context.tenantId());
  },
  2_000_000,
);

scenario(
  'accessors.tenantChain',
  () => {
    Context.run(activeStore, () => Context.tenantChain());
  },
  1_600_000,
);

scenario(
  'accessors.tenants',
  () => {
    Context.run(activeStore, () => Context.tenants());
  },
  1_600_000,
);

scenario(
  'accessors.requireTenant',
  () => {
    Context.run(activeStore, () => Context.requireTenant());
  },
  1_600_000,
);

// ---- Serialize / deserialize / baggage ------------------------------------
const carrier = { traceId: activeStore.traceId, tenantId: 'unit-7', userRef: activeStore.userRef };
scenario(
  'context.serialize',
  () => {
    Context.run(activeStore, () => Context.serialize());
  },
  1_600_000,
);
scenario(
  'context.deserialize',
  () => {
    Context.deserialize(carrier, () => undefined);
  },
  1_600_000,
);
scenario(
  'context.toBaggage',
  () => {
    Context.run(activeStore, () => Context.toBaggage());
  },
  1_600_000,
);
const baggageHeader = 'tenantId=unit-7,tenantKind=unit,userRef=user%3Au1';
scenario(
  'context.fromBaggage(trustIdentity)',
  () => {
    Context.fromBaggage(baggageHeader, () => undefined, { trustIdentity: true });
  },
  1_200_000,
);

// ---- Writer patch (auth guard) --------------------------------------------
const writerStore = { traceId: activeStore.traceId, tenantId: 'clinic-1' };
scenario(
  'writer.set(patch 2 keys)',
  () => {
    Context.run(writerStore, () =>
      contextWriter.set({ userRef: { type: 'user', id: 'u1' }, tenantId: 'clinic-1' }),
    );
  },
  1_600_000,
);

// ---- Snapshot/bind --------------------------------------------------------
const boundTarget = () => 1;
const bound = Context.run(activeStore, () => Context.bind(boundTarget));
scenario('context.bind(invoke)', () => bound(), 2_000_000);

// ---- ID generation / traceparent ------------------------------------------
scenario('trace.randomTraceId', () => randomTraceId(), 4_000_000);
const traceparentHeader = {
  traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
};
scenario('trace.parseTraceparent', () => parseTraceparent(traceparentHeader), 4_000_000);
const parsed = parseTraceparent(traceparentHeader);
scenario('trace.toTraceparent', () => toTraceparent(activeStore.traceId, parsed), 4_000_000);

// ---- Lazy ------------------------------------------------------------------
scenario(
  'context.lazy(hit)',
  () => {
    Context.run(activeStore, () => Context.lazy('userRef', () => ({ type: 'user', id: 'x' })));
  },
  1_600_000,
);

if (args.includes('--json')) {
  console.log(JSON.stringify({ root, scenarios }));
} else {
  console.log(`# context benchmark — ${root}`);
  for (const { name, result } of scenarios) {
    console.log(
      `${name.padEnd(42)} ${Math.round(result.opsPerSec).toLocaleString('en-US').padStart(12)} ops/s  ` +
        `${result.nsPerOp.toFixed(1).padStart(8)} ns/op  ${result.cpuUsPerOp.toFixed(3)} cpu-us/op`,
    );
  }
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}
function stats(values) {
  return { median: median(values), min: Math.min(...values), max: Math.max(...values) };
}
function printCompare(results, rounds) {
  const names = results.baseline[0].scenarios.map((s) => s.name);
  console.log(`# context benchmark — interleaved ${rounds} rounds, median [min–max]`);
  console.log(
    '| Scenario | Baseline ops/s | Branch ops/s | Delta | Baseline ns/op | Branch ns/op | Baseline cpu-ns/op | Branch cpu-ns/op | CPU delta |',
  );
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const name of names) {
    const pick = (side, field) =>
      stats(results[side].map((r) => r.scenarios.find((s) => s.name === name).result[field]));
    const b = pick('baseline', 'opsPerSec');
    const c = pick('branch', 'opsPerSec');
    const bns = pick('baseline', 'nsPerOp');
    const cns = pick('branch', 'nsPerOp');
    const bcpu = pick('baseline', 'cpuNsPerOp');
    const ccpu = pick('branch', 'cpuNsPerOp');
    const delta = ((c.median - b.median) / b.median) * 100;
    const cpuDelta = ((ccpu.median - bcpu.median) / bcpu.median) * 100;
    const fmtOps = (s) =>
      `${Math.round(s.median).toLocaleString('en-US')} [${Math.round(s.min).toLocaleString('en-US')}–${Math.round(s.max).toLocaleString('en-US')}]`;
    const fmtNs = (s) => `${s.median.toFixed(1)} [${s.min.toFixed(1)}–${s.max.toFixed(1)}]`;
    console.log(
      `| ${name} | ${fmtOps(b)} | ${fmtOps(c)} | ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}% | ${fmtNs(bns)} | ${fmtNs(cns)} | ${fmtNs(bcpu)} | ${fmtNs(ccpu)} | ${cpuDelta >= 0 ? '+' : ''}${cpuDelta.toFixed(1)}% |`,
    );
  }
}
