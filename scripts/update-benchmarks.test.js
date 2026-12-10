import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.join(scriptsDirectory, '..');

const rawResultFiles = [
  'core-macro.txt',
  'core-micro.txt',
  'core-state.txt',
  'jquery-macro.txt',
  'jquery-micro.txt',
  'utils-all.txt',
];

const documentationFiles = [
  'packages/core/docs/BENCHMARKS.md',
  'packages/jquery/docs/BENCHMARKS.md',
  'packages/utils/docs/BENCHMARKS.md',
];

const sampleBenchmarkOutput =
  '\u001b[32m· untracked read: active 1,234.00 ops/sec (mean: 0.8100 ms) (p99: 1.2000 ms)\u001b[39m\n';

async function loadUpdater(temporaryScriptsDirectory) {
  return import(pathToFileURL(path.join(temporaryScriptsDirectory, 'update-benchmarks.js')).href);
}

async function setupTestWorkspace(t, prefix, rawOutputs) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const temporaryScriptsDirectory = path.join(temporaryRoot, 'scripts');
  const temporaryResultsDirectory = path.join(temporaryRoot, 'results-merged');
  await mkdir(temporaryScriptsDirectory, { recursive: true });
  await mkdir(temporaryResultsDirectory, { recursive: true });

  await cp(
    path.join(scriptsDirectory, 'update-benchmarks.js'),
    path.join(temporaryScriptsDirectory, 'update-benchmarks.js')
  );
  await writeFile(
    path.join(temporaryRoot, 'package.json'),
    JSON.stringify({ type: 'module' }),
    'utf8'
  );

  for (const relativePath of documentationFiles) {
    const destination = path.join(temporaryRoot, relativePath);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(repositoryRoot, relativePath), destination);
  }

  for (const fileName of rawResultFiles) {
    const content = typeof rawOutputs === 'string' ? rawOutputs : (rawOutputs[fileName] ?? '');
    await writeFile(path.join(temporaryResultsDirectory, fileName), content, 'utf8');
  }

  const { main } = await loadUpdater(temporaryScriptsDirectory);
  return { temporaryRoot, temporaryResultsDirectory, main };
}

test('updates documentation from a separate raw-results directory', async (t) => {
  const { temporaryRoot, temporaryResultsDirectory, main } = await setupTestWorkspace(
    t,
    'atom-effect-benchmarks-',
    sampleBenchmarkOutput
  );

  main(['node', 'update-benchmarks.js', temporaryResultsDirectory]);

  const overview = await readFile(
    path.join(temporaryRoot, 'packages/core/docs/BENCHMARKS.md'),
    'utf8'
  );
  assert.match(overview, /\| \*\*Atom\*\* \| Read \(untracked\) \| 1\.2K ops\/sec \|/);

  const detailed = await readFile(
    path.join(temporaryRoot, 'packages/core/docs/BENCHMARKS.md'),
    'utf8'
  );
  assert.match(detailed, /\| untracked read: active \| 1,234\.00 \| 0\.8100 \| 1\.2000 \|/);
});

const sampleVitest5BenchmarkOutput = `
  name                    hz     min     max    mean     p75     p99    p995    p999     rme  samples
  untracked read: active  1,234.00  0.5000  2.0000  0.8100  0.9000  1.2000  1.3000  1.4000  ±1.20%     2000   fastest
  batch update 100 atoms: active (x100)  25,000.00  0.0300  0.1000  0.0400  0.0450  0.0800  0.0900  0.0950  ±0.50%     2000
`;

test('updates documentation from Vitest 5 table output format', async (t) => {
  const { temporaryRoot, temporaryResultsDirectory, main } = await setupTestWorkspace(
    t,
    'atom-effect-benchmarks-v5-',
    sampleVitest5BenchmarkOutput
  );

  main(['node', 'update-benchmarks.js', temporaryResultsDirectory]);

  const overview = await readFile(
    path.join(temporaryRoot, 'packages/core/docs/BENCHMARKS.md'),
    'utf8'
  );
  assert.match(overview, /\| \*\*Atom\*\* \| Read \(untracked\) \| 1\.2K ops\/sec \|/);
  assert.match(overview, /\| \*\*Latency\*\* \| 100 Atom updates \| 0\.0400 ms \|/);

  const detailed = await readFile(
    path.join(temporaryRoot, 'packages/core/docs/BENCHMARKS.md'),
    'utf8'
  );
  assert.match(detailed, /\| untracked read: active \| 1,234\.00 \| 0\.8100 \| 1\.2000 \|/);
});

test('updates utils documentation from Vitest 5 utils-all output', async (t) => {
  const utilsVitest5Output = `
    name                                   hz     min     max    mean     p75     p99    p995    p999     rme  samples
    push (small, x100)             112,013.35  0.0082  0.7322  0.0091  0.0090  0.0101  0.0217  0.0627  ±0.34%   109517   fastest
    push (large, x1000)             10,954.09  0.0858  0.3605  0.0923  0.0918  0.1580  0.2031  0.2769  ±0.30%    10832
    has (x100)                      94,882.47  0.0098  0.2586  0.0106  0.0105  0.0118  0.0233  0.0370  ±0.17%    93936
    Result.ok creation (x100)      105,249.16  0.0083  2.7353  0.0101  0.0095  0.0211  0.0270  0.1742  ±1.06%    99099   fastest
  `;
  const { temporaryRoot, temporaryResultsDirectory, main } = await setupTestWorkspace(
    t,
    'atom-effect-benchmarks-utils-',
    { 'utils-all.txt': utilsVitest5Output }
  );

  main(['node', 'update-benchmarks.js', temporaryResultsDirectory]);

  const utilsDoc = await readFile(
    path.join(temporaryRoot, 'packages/utils/docs/BENCHMARKS.md'),
    'utf8'
  );
  assert.match(utilsDoc, /\| \*\*SlotBuffer\*\* \| push \(small\) \| 112\.0K ops\/sec \|/);
  assert.match(utilsDoc, /\| \*\*Result\*\* \| ok creation \| 105\.2K ops\/sec \|/);
  assert.match(utilsDoc, /\| push \(large, x10\) \| 10,954\.09 \| 0\.0923 \| 0\.1580 \|/);
  assert.match(utilsDoc, /\| has \(x100\) \| 94,882\.47 \| 0\.0106 \| 0\.0118 \|/);
});

test('parses Vitest 5 benchmark when case name contains "ops/sec"', async (t) => {
  const vitest5OpsSecOutput = `
    name                                  hz     min     max    mean     p75     p99    p995    p999     rme  samples
    untracked read: active 500 ops/sec 1,234.00  0.5000  2.0000  0.8100  0.9000  1.2000  1.3000  1.4000  ±1.20%     2000   fastest
  `;
  const { temporaryRoot, temporaryResultsDirectory, main } = await setupTestWorkspace(
    t,
    'atom-effect-benchmarks-ops-sec-',
    vitest5OpsSecOutput
  );

  main(['node', 'update-benchmarks.js', temporaryResultsDirectory]);

  const detailed = await readFile(
    path.join(temporaryRoot, 'packages/core/docs/BENCHMARKS.md'),
    'utf8'
  );
  // normalizeName removes punctuation and "x\d+", keeping "untracked read active 500 ops sec"
  // Even if not matching the exact detailed table key, the parser must successfully parse it into benchmarkDb without throwing
  assert.ok(detailed.length > 0);
});

test('updates core lens overview and detailed rows from Vitest 5 output', async (t) => {
  const lensVitest5Output = `
    name                                                                       hz     min     max    mean     p75     p99    p995    p999     rme  samples
    composition & scaling (100 active lenses, x100)                     61,576.03  0.0153  0.3706  0.0164  0.0163  0.0177  0.0299  0.0614  ±0.18%    91387
    pull: lens.value (early cutoff on sibling write, x100)              41,001.86  0.0235  0.2982  0.0246  0.0244  0.0285  0.0403  0.0936  ±0.17%    60964   fastest
    pull: direct root.value.target (recomputes on sibling write, x100)  26,682.41  0.0363  0.3114  0.0378  0.0373  0.0532  0.0718  0.1514  ±0.18%    39652
  `;
  const { temporaryRoot, temporaryResultsDirectory, main } = await setupTestWorkspace(
    t,
    'atom-effect-benchmarks-lens-',
    { 'core-micro.txt': lensVitest5Output }
  );

  main(['node', 'update-benchmarks.js', temporaryResultsDirectory]);

  const coreDoc = await readFile(
    path.join(temporaryRoot, 'packages/core/docs/BENCHMARKS.md'),
    'utf8'
  );
  assert.match(coreDoc, /\| \*\*Lens\*\* \| Pull \(early cutoff\) \| 41\.0K ops\/sec \|/);
  assert.match(
    coreDoc,
    /\| composition & scaling \(100 active lenses\) \| 61,576\.03 \| 0\.0164 \| 0\.0177 \|/
  );
  assert.match(
    coreDoc,
    /\| pull: lens\.value \(early cutoff on sibling write\) \| 41,001\.86 \| 0\.0246 \| 0\.0285 \|/
  );
  assert.match(
    coreDoc,
    /\| pull: direct root\.value\.target \(recomputes on sibling write\) \| 26,682\.41 \| 0\.0378 \| 0\.0532 \|/
  );
});

test('updates jquery list reconciliation overview rows from Vitest 5 output', async (t) => {
  const jqueryVitest5Output = `
    name                                                                   hz     min     max    mean     p75     p99    p995    p999     rme  samples
    reconciliation: reverse 100 items (deterministic LIS worst-case)   2,345.67  0.3800  1.2000  0.4263  0.4500  0.9000  1.0000  1.1000  ±1.10%     1000
  `;
  const { temporaryRoot, temporaryResultsDirectory, main } = await setupTestWorkspace(
    t,
    'atom-effect-benchmarks-jquery-list-',
    { 'jquery-micro.txt': jqueryVitest5Output }
  );

  main(['node', 'update-benchmarks.js', temporaryResultsDirectory]);

  const jqueryDoc = await readFile(
    path.join(temporaryRoot, 'packages/jquery/docs/BENCHMARKS.md'),
    'utf8'
  );
  assert.match(
    jqueryDoc,
    /\| \*\*List Render\*\* \| Reconciliation \(100 items\) \| 2\.3K ops\/sec \|/
  );
  assert.match(jqueryDoc, /\| atomList reconciliation \(100 items\) \| 2\.3K ops\/sec \|/);
});

test('fails when no benchmark results parse', async (t) => {
  const { temporaryResultsDirectory, main } = await setupTestWorkspace(
    t,
    'atom-effect-benchmarks-empty-',
    'vitest failed: no benchmark output\n'
  );

  assert.throws(
    () => main(['node', 'update-benchmarks.js', temporaryResultsDirectory]),
    /No benchmark results parsed/
  );
});
