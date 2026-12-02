import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const suite = resolve(process.argv[2] ?? 'practice');
const manifest = JSON.parse(readFileSync(join(suite, 'manifest.json'), 'utf8'));
const output = mkdtempSync(join(tmpdir(), 'tiny-sheet-test-'));
let mismatches = 0, total = 0, passed = 0;
const numeric = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
try {
  const run = spawnSync(process.execPath, [resolve('main.ts')], {
    env: { ...process.env, MAKEFUN_INPUT_DIR: join(suite, 'input'), MAKEFUN_OUTPUT_DIR: output }, encoding: 'utf8'
  });
  if (run.status !== 0) throw new Error(`Evaluator failed (${run.status}): ${run.stderr || run.error}`);
  for (const instance of manifest.instances) {
    const path = join(output, instance.id, 'values.txt');
    const contents = readFileSync(path, 'utf8');
    const got = new Map();
    let bad = 0;
    function mismatch(ref, expected, actual) {
      console.log(`${instance.id} ${ref}: expected ${expected}, got ${actual}`);
      mismatches++; bad++;
    }
    if (Buffer.byteLength(contents) > 65536) mismatch('(file)', '<=65536 bytes', Buffer.byteLength(contents));
    if (contents && !contents.endsWith('\n')) mismatch('(file)', 'final newline', 'missing');
    for (const line of contents.split('\n').filter(Boolean)) {
      const tab = line.indexOf('\t'), ref = line.slice(0, tab), value = line.slice(tab + 1);
      if (got.has(ref)) mismatch(ref, 'one output line', 'duplicate');
      got.set(ref, value);
    }
    const expectedRefs = new Set(instance.key.cells.map(([ref]) => ref));
    for (const [ref, expected] of instance.key.cells) {
      total++;
      const actual = got.get(ref);
      const equal = numeric.test(expected) && actual !== undefined && numeric.test(actual)
        ? Number.isFinite(Number(actual)) && Math.abs(Number(expected) - Number(actual)) <= 1e-9 * Math.max(1, Math.abs(Number(expected)))
        : actual === expected;
      if (!equal) mismatch(ref, expected, actual ?? '(missing)');
    }
    for (const ref of got.keys()) if (!expectedRefs.has(ref)) mismatch(ref, '(no formula)', got.get(ref));
    // Independently ensure that the manifest and output cover every formula cell.
    const formulas = readFileSync(join(suite, 'input', instance.id, 'workbook.txt'), 'utf8')
      .split('\n').filter(line => line.slice(line.indexOf('\t') + 1).startsWith('='))
      .map(line => line.slice(0, line.indexOf('\t')));
    for (const ref of formulas) if (!expectedRefs.has(ref)) mismatch(ref, 'manifest expectation', '(missing)');
    if (bad === 0) passed++;
    console.log(`${instance.id}: ${instance.key.cells.length} expected cells, ${bad} mismatches`);
  }
  console.log(`${passed}/${manifest.instances.length} instances passed; ${total - mismatches}/${total} cells matched; ${mismatches} mismatches.`);
  process.exitCode = mismatches ? 1 : 0;
} finally {
  rmSync(output, { recursive: true, force: true });
}
