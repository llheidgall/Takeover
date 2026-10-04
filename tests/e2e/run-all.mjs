import { spawnSync } from 'node:child_process';

const all = process.argv.includes('--all');
const tests = process.argv.slice(2).filter(a => !a.startsWith('--'));
const list = tests.length ? tests : (all ? ['bridge-init', 'command-inject', 'lockstep-determinism', 'regression-singleplayer', 'lobby-full-flow', 'pvp-match', 'scenario-match', 'editor-smoke', 'custom-map', 'seats-match', 'four-player-match', 'custom-map-alltypes'] : []);

if (!list.length) {
  console.log('usage: node tests/e2e/run-all.mjs [--all | test1 test2 ...]');
  process.exit(0);
}
for (const t of list) {
  console.log(`\n=== E2E ${t} ===`);
  const r = spawnSync('node', [`tests/e2e/${t}.mjs`], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`E2E FAILED: ${t}`); process.exit(1); }
}
console.log('\nE2E ALL PASS');
