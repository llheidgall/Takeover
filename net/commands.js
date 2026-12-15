(function (root) {
  function game() { return root.__TK_GAME || root; }

  function sideOf(level, side) {
    return side === 'remote' ? level.m_def.enemyPlayers[0] : level.player();
  }

  function resolveNode(level, nodeId) {
    const nodes = level.getNodes();
    return nodes.h[nodeId] || (nodes.getReserved ? nodes.getReserved(nodeId) : null);
  }

  function resolveKeyNode(level, nodeId) {
    if (root.TakeoverNet && root.TakeoverNet.keyNodeById) {
      const kn = root.TakeoverNet.keyNodeById.get(nodeId);
      if (kn) return kn;
    }
    const node = resolveNode(level, nodeId);
    if (!node) return null;
    const kns = level.getKeyNodes();
    if (kns.getStorageIterator) {
      const it = kns.getStorageIterator();
      while (it.hasNext()) {
        const kn = it.next();
        if (kn.nodeDescription === node.description) return kn;
      }
      return null;
    }
    return kns.getObject ? kns.getObject(node.description) : null;
  }

  function apply(level, cmd, side) {
    try {
      const G = game();
      if (cmd.k === 'buy') {
        const stat = G.ArmyStat && G.ArmyStat[cmd.unit];
        const kn = resolveKeyNode(level, cmd.node);
        if (stat && kn) level.buyUnit(stat, kn);
      } else if (cmd.k === 'build') {
        const kn = resolveKeyNode(level, cmd.node);
        if (kn) level.buildSupplyBuilding(kn, cmd.type);
      } else if (cmd.k === 'spell') {
        const info = G.SpellData.getSpellInfo(cmd.id);
        const sd = new G.SpellData(info, sideOf(level, side).bonuses);
        sd.position.x = cmd.x;
        sd.position.y = cmd.y;
        level.castSpell(sd, sideOf(level, side));
      } else if (cmd.k === 'ult') {
        level.castUltimateSpell(sideOf(level, side));
      } else if (cmd.k === 'atk') {
        const kn = resolveKeyNode(level, cmd.node);
        if (kn && kn._defenders && kn._defenders[0]) level.sendToAttackFrom(kn, kn._defenders[0]);
      }
    } catch (e) {
      console.warn('[TKCmd] apply failed', JSON.stringify(cmd), e);
    }
  }

  root.TKCmd = { apply, resolveNode, resolveKeyNode, sideOf };
})(typeof window !== 'undefined' ? window : globalThis);
