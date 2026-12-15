import { test } from 'node:test';
import assert from 'node:assert';
import { injectBridge, BRIDGE_MARKER } from '../../tools/inject-bridge.mjs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function tmpCopy() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tk-'));
  const dst = path.join(dir, 'takeover.js');
  await fs.writeFile(dst, 'var x=1;\nApplicationMain.main();\n})(typeof exports != "undefined" ? exports : window);\n');
  return { dir, dst };
}

test('injects bridge after ApplicationMain.main() with marker', async () => {
  const { dst } = await tmpCopy();
  const changed = await injectBridge(dst);
  assert.equal(changed, true);
  const src = await fs.readFile(dst, 'utf8');
  assert.ok(src.includes(BRIDGE_MARKER));
  assert.ok(src.indexOf('ApplicationMain.main();') < src.indexOf(BRIDGE_MARKER));
  assert.ok(src.includes('window.TakeoverNet'));
  assert.ok(src.includes('$hxClasses'));
});

test('second injection is a no-op (idempotent)', async () => {
  const { dst } = await tmpCopy();
  await injectBridge(dst);
  const src1 = await fs.readFile(dst, 'utf8');
  const changed = await injectBridge(dst);
  assert.equal(changed, false);
  const src2 = await fs.readFile(dst, 'utf8');
  assert.equal(src1, src2);
  assert.equal(src2.split(BRIDGE_MARKER).length - 1, 1);
});

test('rebuild strips the old block and injects exactly one fresh copy', async () => {
  const { dst } = await tmpCopy();
  await injectBridge(dst);
  // mutate the injected copy to simulate a stale bridge
  let src = await fs.readFile(dst, 'utf8');
  src = src.replace('window.TakeoverNet', 'window.TakeoverNet_STALE_SENTINEL');
  await fs.writeFile(dst, src);
  const changed = await injectBridge(dst, { rebuild: true });
  assert.equal(changed, true);
  const after = await fs.readFile(dst, 'utf8');
  assert.ok(after.includes('window.TakeoverNet'));
  assert.ok(!after.includes('STALE_SENTINEL'), 'old bridge fully stripped');
  assert.equal(after.split(BRIDGE_MARKER).length - 1, 1);
  // marker block sits between anchor and the IIFE close
  assert.ok(after.indexOf('ApplicationMain.main();') < after.indexOf(BRIDGE_MARKER));
});

test('throws when anchor missing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tk-'));
  const dst = path.join(dir, 'takeover.js');
  await fs.writeFile(dst, 'var x=1;\n');
  await assert.rejects(() => injectBridge(dst), /anchor/);
});

test('bridge source file exists and exposes TakeoverNet', async () => {
  const bridgePath = fileURLToPath(new URL('../../net/bridge.js', import.meta.url));
  const src = await fs.readFile(bridgePath, 'utf8');
  assert.match(src, /window\.TakeoverNet/);
  assert.match(src, /activate/);
});
