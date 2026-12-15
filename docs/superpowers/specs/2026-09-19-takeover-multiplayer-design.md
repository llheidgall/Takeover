# Takeover 联机模式（PvP）设计文档

**日期**：2026-09-19
**状态**：已与用户逐节确认
**目标读者**：实施计划的编写者与执行者

## 1. 背景与目标

Takeover 是 IriySoft 的 Haxe/OpenFL 策略游戏（本项目持有的是经 EDA 改造的未混淆 Haxe 4.0.2 JS 输出，`takeover.js` 约 3.9MB，916 个类经 `$hxClasses` 注册表按名可达）。文件头的改造 TODO 中第 1 条"规定联机接口规范"与第 4 条"联机模式"即本设计所实现的内容。

**目标**：两名玩家在各自浏览器中进入同一场战斗，各控制一个阵营（发兵/买兵/施法/占点），通过本地 Node 服务器实时同步，完整打完一场 PvP 对战并双方得到一致的胜负结果。

**非目标（MVP 边界）**：见第 9 节 TODO 清单。

## 2. 已确认的需求决策

| 决策点 | 结论 |
|---|---|
| 联机形态 | 实时对战 PvP（远端玩家接管敌方阵营） |
| 运行形态 | 单个 Node.js 进程同时提供静态文件与 WebSocket（默认 `http://localhost:8080`） |
| 侵入方式 | 内嵌改造：takeover.js 尾部追加桥接桩 + 独立 `net/` 模块文件（用户选定 B'） |
| 交付标准 | 开发者自测（单元 + Playwright 双标签页端到端）全绿后交付 |

## 3. 总体架构

```
┌─ 浏览器 A ─────────────┐           ┌─ 浏览器 B ─────────────┐
│ index.html             │           │ index.html             │
│  ├ takeover.js         │           │  ├ takeover.js         │
│  │   └ 尾部桥接桩       │           │  │   └ 尾部桥接桩       │
│  │     window.TakeoverNet │        │  │     window.TakeoverNet │
│  └ net/client.js       │           │  └ net/client.js       │
│    net/proto.js        │           │    net/proto.js        │
│    net/lobby.js(+css)  │           │                       │
└──────────┬─────────────┘           └──────────┬─────────────┘
           └──────────── WebSocket ────────────┘
                         ┌─ Node ─────┐
                         │ server/    │
                         │  server.js │
                         │  rooms.js  │
                         │  proto.js  │
                         └────────────┘
```

### 文件职责

| 文件 | 职责 |
|---|---|
| `server/server.js` | HTTP 静态服务 + WS 升级 + 连接生命周期 |
| `server/rooms.js` | 房间状态机：创建/加入/准备/开局/解散/断线 |
| `server/proto.js` | 消息校验与转发（与客户端 proto 同源规范） |
| `net/proto.js`（客户端） | 消息编码/解码/校验 |
| `net/client.js` | WS 连接、指令缓冲、tick 调度、seed PRNG、desync 哈希 |
| `net/lobby.js` | DOM 覆盖层大厅 UI：昵称/房间码/Ready/聊天/错误提示 |
| `takeover.js` 尾部桩 | ~50 行引导：patch 游戏类原型，把 GameBattle 入口接到 `window.TakeoverNet` 回调 |

设计原则：桩只做"接线"，所有逻辑在 `net/` 与 `server/` 独立文件；桩内全部 try/catch，联机初始化失败自动降级为原版单机。

## 4. 消息协议（WebSocket, JSON）

沿用并修订 `message.schema.json`（该文件更新为最终协议的权威描述）：

| type | 方向 | 载荷 | 说明 |
|---|---|---|---|
| `join_lobby` | C→S | `lobbyId, displayName` | 房间码 4 位大写字母数字；不存在则创建 |
| `lobby_update` | S→C | `lobbyId, players[{playerId,displayName,ready}], state` | 房间状态广播 |
| `ready` | C→S | `ready: bool` | 切换准备 |
| `chat` | C↔S↔C | `text, playerId` | 大厅聊天，≤200 字符 |
| `match_start` | S→C | `matchId, seed, levelId, players[{playerId,team}], startInMs` | 双方都 Ready 后下发；seed 用于 PRNG；levelId 由主机选择 |
| `input` | C→S→C | `tick, seq, commands[]` | 玩家指令批次 |
| `input_ack` | S→C | `lastSeq` | 可靠性观测（MVP 不做重传） |
| `state_hash` | C↔S↔C | `tick, hash` | desync 检测 |
| `match_end` | C→S→C | `matchId, results{players[{playerId,score,win}]}` | 胜负上报与同步 |
| `opponent_left` | S→C | `reason` | 对手断线 |
| `ping/pong` | C↔S | `clientTime` | 延迟显示 |
| `error` | S→C | `code, message` | 房间满/不存在/对战中加入等 |

指令载荷 `commands[]` 元素：`{kind: "action"|"uspell"|"select_node", id, params}`，与桥接层捕获的三个入口一一对应（具体字段在实现第 1 个任务中以单机实测钉死）。

## 5. 对局生命周期

1. **大厅**：加载页面 → 右下角"联机对战"按钮 → 输入昵称 → 创建或加入房间 → 双方 Ready。
2. **开局**：服务器下发 `match_start`（seed、levelId、team 分配：team 0=房间创建者、team 1=加入者）。主机在大厅的关卡下拉列表中选定 levelId（列表来自 `data_LevelInfo` 可枚举关卡；首个联机验证关卡固定为一张双方对称的关卡）。
3. **直进战斗**：桥接桩拦截 `ui_BattleScr.prototype.initBattleBlock`：联机模式下 `batDef.player` = 本地玩家，`batDef.enemyPlayers` = `[createCombotantByRace(远端种族)]`，并登记远端 Combotant 抑制其关卡脚本 AI。
4. **对战**：见第 6 节同步模型。
5. **结束**：`signalMissionOver` 触发 → 编码 `match_end` 上报 → 双方显示一致结算 → 回大厅。

## 6. 同步模型：lockstep 定步长

- **固定 tick**：联机模式将 `updateBattleBlock(_timeElapsed)` 的实时驱动替换为"累积真实时间 → 每 50ms 推进一 tick"（20 tps）。双方每场对局的 tick 推进序列一致。
- **指令延迟生效**：本方指令打上目标 tick = 当前 tick + 2（100ms 输入延迟），先本地入队，同时经服务器转发；到 tick 边界时，双方都从缓冲取出该 tick 的全部指令按相同顺序（按 playerId 排序）注入。
- **确定性 PRNG**：对局期间 `Math.random` 替换为 mulberry32(seed)；局毕还原。若实测发现模拟内还有其他非确定源（Date/getTimer/浮点差异），按 desync 哈希定位并逐一处理。
- **desync 检测**：每 40 tick（2 秒）双方计算状态哈希（gold/mana/每个 keyNode 归属/各阵营小队数与总 HP 摘要的 FNV-1a）互发比对；不一致 → 屏幕横幅警示 + console 记录，不自动纠错。

## 7. 桥接层（takeover.js 尾部桩）

| Hook | 用途 |
|---|---|
| `ui_BattleScr.prototype.initBattleBlock` | 联机开局改写（batDef 构造、AI 抑制、关卡选择） |
| `GameBattle.prototype.onActionButtonID` | 捕获/注入 发兵与买兵 |
| `GameBattle.prototype.onUSpellButtonID` | 捕获/注入 终极技能 |
| `GameBattle.prototype.onSelectKeyNode` | 捕获/注入 节点选择 |
| `GameBattle` update 调用点（`ui_BattleScr.processScreen`） | 定步长驱动 + tick 指令泵 |
| `signalMissionOver` | 胜负上报 |

注入语义：远端指令走与本方相同的 GameBattle 方法，作用对象为敌方 Combotant 的上下文；参数映射（nodeId、squadId 等在不同玩家视角下的换算）在实现首任务中以单机实测确定并固化为映射表。

## 8. 错误处理与降级

- 服务器：非法消息丢弃 + warn；加入不存在的房间/满员/对战中 → `error`；客户端断线 → 对端收 `opponent_left`，房间回收。
- 客户端：WS 断开在对战中 → 游戏内弹窗"对手/网络断开"→ 回大厅；桩初始化任何异常 → 降级单机，游戏不崩。
- 服务器崩溃/重启：客户端提示重连大厅（对局不恢复）。

## 9. MVP 之外（TODO，后续迭代）

- [ ] 断线重连与对局恢复（当前：断线=对局终止）
- [ ] 观战模式
- [ ] 3+ 人 / 2v2
- [ ] 天梯/账号体系
- [ ] desync 自动纠错（快照回滚或重演）
- [ ] 联机对局录像与回放

## 10. 测试策略

1. **单元**（`node --test`）：rooms 状态机全转移、proto 编解码与非法消息、指令缓冲/tick 调度顺序、mulberry32 确定性、FNV-1a 哈希稳定性。
2. **端到端**（Playwright，双浏览器上下文）：建房/加入/Ready/开局 → 双方进入同一战斗画面（截图+游戏状态断言）→ A 发兵 → B 侧出现敌方小队 → 快进至一方胜利 → 双方 `match_end` 一致、无 desync 告警。
3. **回归**：不开联机时单机流程照常（桩零影响冒烟）。
4. 交付时更新 `README.md`：启动方式、双标签页对战步骤。

## 11. Git 工作流

`git init` → 初始提交（现状=单机可用基线，main）→ `feature/multiplayer` 分支按任务小步 TDD 提交 → 自测全绿 → 合回 `main` → 交付说明。`Takeover*.zip` 已被 .gitignore 排除。

## 12. 风险与对策

| 风险 | 对策 |
|---|---|
| 敌方 AI 抑制不干净（脚本仍出兵） | 实现首任务单机实测：构造双 Combotant 战斗，观察脚本驱动点并切断 |
| 模拟含未知非确定源 | desync 哈希定位 → 逐源修复（PRNG/时间） |
| 指令入口参数在不同玩家上下文有差异 | 首任务实测固化映射表 |
| tick 驱动改造影响单机 | 只在联机模式替换驱动，单机路径不变 |
