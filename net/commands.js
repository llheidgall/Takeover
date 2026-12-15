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
      const TK = root.TakeoverNet;
      if (cmd.k === 'buy') {
        if (cmd.unitId != null) {
          // race-correct: the node's owner resolves the army state on each page
          const kn = TK && TK.keyNodeById ? TK.keyNodeById.get(cmd.node) : resolveKeyNode(level, cmd.node);
          if (kn && G.CombatUnitData) {
            const cmb = level.seekNodeContentOwner(kn.nodeDescription);
            const stat = cmb && cmb.getArmyStateByType(G.CombatUnitData.getUnitTypeByID(cmd.unitId));
            if (stat) level.buyUnit(stat, kn);
          }
        } else {
          const stat = G.ArmyStat && G.ArmyStat[cmd.unit];
          const kn = resolveKeyNode(level, cmd.node);
          if (stat && kn) level.buyUnit(stat, kn);
        }
      } else if (cmd.k === 'upgrade') {
        const kn = TK && TK.keyNodeById ? TK.keyNodeById.get(cmd.node) : resolveKeyNode(level, cmd.node);
        if (kn) {
          const cmb = level.seekNodeContentOwner(kn.nodeDescription);
          if (cmb) cmb.upgradeKeyNode(kn);
        }
      } else if (cmd.k === 'move') {
        // the squad description is an object reference that does not survive
        // the JSON relay — resolve by matching the squad's current position
        // (deterministically synced), falling back to the direct map lookup
        let sq = null;
        try { sq = level.m_squads && level.m_squads.getObject(cmd.squad); } catch (e) { }
        if (!sq && cmd.x0 != null) {
          const it = level.getSquadsIterator();
          while (it.hasNext()) {
            const cand = it.next();
            try {
              const p = cand.getMainUnit().getPosition();
              const px = p.x != null ? p.x : p.get_x();
              const py = p.y != null ? p.y : p.get_y();
              if (Math.abs(px - cmd.x0) < 2 && Math.abs(py - cmd.y0) < 2) { sq = cand; break; }
            } catch (e) { }
          }
        }
        if (sq && G.Position) sq.commandGotoPoint(new G.Position(cmd.x, cmd.y));
      } else if (cmd.k === 'build') {
        // cmd.node is either a keynode id or a build-place descriptor
        // (descKey of its nodeDescription); the game API takes the BuildPlace.
        // cmd.type arrives as the enum's _hx_index number (normalized at
        // capture) or as an enum/plain object after the JSON round-trip —
        // map any of them back to the real enum constant for this page
        const SBT = G.SupplyBuildingType;
        let type = cmd.type;
        if (SBT) {
          const idx = (type && type._hx_index != null) ? type._hx_index : type;
          if (typeof idx === 'number') {
            for (const k in SBT) {
              if (SBT[k] && SBT[k]._hx_index === idx) { type = SBT[k]; break; }
            }
          }
        }
        let place = null;
        if (TK && TK.descKey && level.getBuildPlace) {
          const it = level.getBuildPlace().getStorageIterator();
          while (it.hasNext()) {
            const bp = it.next();
            try { const k = TK.descKey(bp.nodeDescription); if (k === cmd.node || bp.nodeDescription === cmd.rawDesc) { place = bp; break; } } catch (e) { }
          }
        }
        if (place) level.buildSupplyBuilding(place, type);
        else {
          const kn = resolveKeyNode(level, cmd.node);
          if (kn) level.buildSupplyBuilding(kn, type);
        }
      } else if (cmd.k === 'boost') {
        // the ad-boost button (+150g / +70 mana / ultimate ready) as a relayed
        // command so both pages grant it to the same combatant
        const c = sideOf(level, side);
        c.addMana(70);
        c.addGold(150);
        if (c.__forceEnableUltimate) c.__forceEnableUltimate();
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
