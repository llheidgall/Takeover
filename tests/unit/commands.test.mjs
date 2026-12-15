import { test } from 'node:test';
import assert from 'node:assert';
import '../../net/commands.js';

const fakeLevel = () => {
  const knByDesc = {};
  const nodeMap = { n1: { description: 'd1' }, n2: { description: 'd2' } };
  const kn1 = { description: 'd1', nodeDescription: 'dn1', owner: 'x', _defenders: [{ id: 'sq1' }] };
  knByDesc['d1'] = kn1;
  const node1 = nodeMap.n1;
  node1.description = 'dn1';               // node descriptions and keyNode.nodeDescription match
  const cmb = {
    getArmyStateByType: t => ({ tag: 'S' + t }),
    upgraded: [],
    upgradeKeyNode(kn) { this.upgraded.push(kn); },
  };
  const squad = { gotos: [], commandGotoPoint(p) { this.gotos.push(p); } };
  return {
    _nodeMap: nodeMap,
    ownerCmb: cmb,
    squadObj: squad,
    seekNodeContentOwner(desc) { return desc === 'dn1' ? cmb : null; },
    m_squads: { getObject: id => (id === 'sq9' ? squad : null) },
    getNodes() { return { h: nodeMap, getReserved: k => nodeMap[k] }; },
    getKeyNodes() {
      const items = [kn1];
      return {
        getStorageIterator() {
          let i = 0;
          return { hasNext: () => i < items.length, next: () => items[i++] };
        },
        getObject: d => knByDesc[d],
      };
    },
    player() { return { name: 'local' }; },
    m_def: { enemyPlayers: [{ name: 'remote', bonuses: 'rb' }] },
    bought: [], built: [], spells: [], ults: [], atks: [],
    buyUnit(a, n) { this.bought.push([a, n]); },
    buildSupplyBuilding(n, t) { this.built.push([n, t]); },
    castSpell(sd, c) { this.spells.push([sd, c]); },
    castUltimateSpell(c) { this.ults.push(c); },
    sendToAttackFrom(n, s) { this.atks.push([n, s]); },
  };
};

// fakes for the game globals commands.js resolves (browser gets them via __TK_GAME)
globalThis.__TK_GAME = {
  ArmyStat: { GUARDS_T1_W: { tag: 'G' } },
  SpellData: class { constructor(info, bonus) { this.info = info; this.position = { x: 0, y: 0 }; } },
  CombatUnitData: { getUnitTypeByID: id => 'T' + id },
  Position: class { constructor(x, y) { this.x = x; this.y = y; } },
};
globalThis.__TK_GAME.SpellData.getSpellInfo = id => ({ id });

test('TKCmd applies buy/build/spell/ult/atk to the requested side', () => {
  const level = fakeLevel();
  TKCmd.apply(level, { k: 'buy', unit: 'GUARDS_T1_W', node: 'n1' }, 'remote');
  assert.equal(level.bought[0][0].tag, 'G');
  assert.equal(level.bought[0][1].description, 'd1');

  TKCmd.apply(level, { k: 'build', node: 'n1', type: 1 }, 'remote');
  assert.equal(level.built[0][1], 1);

  TKCmd.apply(level, { k: 'spell', id: 3, x: 11, y: 22 }, 'remote');
  assert.equal(level.spells[0][0].info.id, 3);
  assert.equal(level.spells[0][0].position.x, 11);
  assert.equal(level.spells[0][0].position.y, 22);
  assert.equal(level.spells[0][1].name, 'remote');
  assert.equal(level.spells[0][1].bonuses, 'rb', 'spell uses remote combotant bonuses');

  TKCmd.apply(level, { k: 'ult' }, 'local');
  assert.equal(level.ults[0].name, 'local');

  TKCmd.apply(level, { k: 'atk', node: 'n1' }, 'remote');
  assert.equal(level.atks[0][1].id, 'sq1');
});

test('unknown node / unit / defenders are no-ops, never throws', () => {
  const level = fakeLevel();
  assert.doesNotThrow(() => TKCmd.apply(level, { k: 'buy', unit: 'GUARDS_T1_W', node: 'nope' }, 'remote'));
  assert.doesNotThrow(() => TKCmd.apply(level, { k: 'buy', unit: 'NOPE_T9', node: 'n1' }, 'remote'));
  assert.doesNotThrow(() => TKCmd.apply(level, { k: 'atk', node: 'n2' }, 'remote'));
  assert.equal(level.bought.length, 0);
});

test('unitId buy resolves the army state via the node owner (race-correct)', () => {
  const level = fakeLevel();
  TKCmd.apply(level, { k: 'buy', unitId: 2, node: 'n1' }, 'remote');
  assert.equal(level.bought.length, 1);
  assert.equal(level.bought[0][0].tag, 'ST2', 'army state from owner cmb for the unit type');
  assert.equal(level.bought[0][1].description, 'd1');
});

test('upgrade resolves the owner combotant and upgrades the node', () => {
  const level = fakeLevel();
  TKCmd.apply(level, { k: 'upgrade', node: 'n1' }, 'remote');
  assert.equal(level.ownerCmb.upgraded.length, 1);
  assert.equal(level.ownerCmb.upgraded[0].description, 'd1');
});

test('move drives the squad to the wire position', () => {
  const level = fakeLevel();
  TKCmd.apply(level, { k: 'move', squad: 'sq9', x: 33, y: 44 }, 'remote');
  assert.equal(level.squadObj.gotos.length, 1);
  assert.equal(level.squadObj.gotos[0].x, 33);
  assert.equal(level.squadObj.gotos[0].y, 44);
  TKCmd.apply(level, { k: 'move', squad: 'missing', x: 1, y: 2 }, 'remote');   // no-op
});
