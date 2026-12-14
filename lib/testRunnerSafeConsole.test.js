import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const preload = fileURLToPath(new URL('../scripts/test-runner-safe-console.cjs', import.meta.url));
const childEnv = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env; };

test('console transport preload leaves ordinary application output unchanged', () => {
  const result = spawnSync(process.execPath, ['--require', preload, '--eval', "require('node:assert/strict').equal(console._stdout,process.stdout);console.log('normal-output')"], { env: childEnv(), encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'normal-output');
});

test('isolated test worker keeps application console away from the v8 event pipe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'padbol-test-console-'));
  try {
    const fixture = join(dir, 'transport.test.cjs');
    writeFileSync(fixture, `const {test}=require('node:test');const assert=require('node:assert/strict');
      test('worker transport and assertions remain active',async()=>{
        assert.equal(process.env.NODE_TEST_CONTEXT,'child-v8');
        assert.equal(console._stdout,process.stderr);
        for(let i=0;i<4;i++){console.log('QR application output ✓ █▀▄ '.repeat(25));await new Promise(r=>setImmediate(r));}
        assert.equal(2+2,4);
      });`);
    const result = spawnSync(process.execPath, ['--require', preload, '--test', fixture], { env: childEnv(), encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /# pass 1/);
    assert.match(result.stdout, /QR application output/);
    assert.match(result.stdout, /# fail 0/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
