import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
export const BRIDGE_MARKER = '/*__TAKEOVER_NET_BRIDGE__*/';
const ANCHOR = 'ApplicationMain.main();';
const TAIL = "} catch (e) { console.warn('[TakeoverNet] bridge disabled:', e); } })();";

function stripBridge(src) {
  const m = src.indexOf(BRIDGE_MARKER);
  if (m < 0) return src;
  const tail = src.indexOf(TAIL, m);
  if (tail < 0) throw new Error('bridge marker found but terminator missing; takeover.js is corrupted');
  return src.slice(0, m) + src.slice(tail + TAIL.length);
}

export async function injectBridge(takeoverPath, { rebuild = false } = {}) {
  let src = await fs.readFile(takeoverPath, 'utf8');
  if (src.includes(BRIDGE_MARKER)) {
    if (!rebuild) return false;
    src = stripBridge(src);
  }
  const bridge = await fs.readFile(fileURLToPath(new URL('../net/bridge.js', import.meta.url)), 'utf8');
  const at = src.indexOf(ANCHOR);
  if (at < 0) throw new Error('anchor ApplicationMain.main() not found');
  const insertAt = at + ANCHOR.length;
  const wrapped = `\n${BRIDGE_MARKER}\n;(function(){ try {\n${bridge}\n${TAIL}\n`;
  src = src.slice(0, insertAt) + wrapped + src.slice(insertAt);
  await fs.writeFile(takeoverPath, src);
  return true;
}

if (process.argv[1] === import.meta.filename) {
  const rebuild = process.argv.includes('--rebuild');
  injectBridge(process.argv[2] || 'takeover.js', { rebuild })
    .then(ok => console.log(ok ? (rebuild ? 'bridge rebuilt' : 'bridge injected') : 'already injected'))
    .catch(e => { console.error(e.message); process.exit(1); });
}
