import { spawnSync } from 'node:child_process';

// 不传参数 = 跑全套。此前无参时打印 usage 然后 exit 0，CI/自检看起来"全绿"，
// 实际上一个用例都没跑；desync-soak 也一直不在清单里。这里修掉这两处。
//   node tests/e2e/run-all.mjs            -> 全套（含 desync-soak，约 3 分钟）
//   node tests/e2e/run-all.mjs --fast     -> 全套但跳过 desync-soak
//   node tests/e2e/run-all.mjs lobby-full-flow pvp-match
const fast = process.argv.includes('--fast');
const names = process.argv.slice(2).filter(a => !a.startsWith('--'));

const ALL = [
  'bridge-init', 'command-inject', 'lockstep-determinism', 'regression-singleplayer',
  'choose-flags', 'factions-4', 'lobby-full-flow', 'pvp-match', 'scenario-match', 'editor-smoke', 'custom-map',
  'seats-match', 'four-player-match', 'custom-map-alltypes', 'desync-soak',
];
const list = names.length ? names : (fast ? ALL.filter(t => t !== 'desync-soak') : ALL);

const failed = [];
for (const t of list) {
  console.log(`\n=== E2E ${t} ===`);
  const r = spawnSync('node', [`tests/e2e/${t}.mjs`], { stdio: 'inherit' });
  // 跑完整个清单再汇总，失败不会让后面的用例被跳过
  if (r.status !== 0) failed.push(t);
}
if (failed.length) {
  console.error(`\nE2E FAILED (${failed.length}/${list.length}): ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\nE2E ALL PASS (${list.length} 个用例)`);
