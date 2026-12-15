# Takeover
A h5 game,which named Takeover

## 联机对战（PvP）
1. `npm install && npm start`（默认 http://localhost:8080，一个进程同时提供游戏与联机服务）
2. 两个浏览器标签页（或局域网设备）打开该地址
3. 右下角「联机对战」→ 一方「创建房间」，把 4 位房间码告诉对方，「加入」房间
4. 房主选关卡 + 分配**阵营席位**（每个阵营可指派 玩家1（房主）/ 玩家2 / 玩家3 / 玩家4 / 电脑；按加入顺序认领席位，多敌人关卡与多色自定义地图支持最多 4 名真人 + 电脑混战，电脑阵营由引擎战略 AI 执掌，全员确定性同步）→ **所有在线玩家**点「准备」→ 自动开局（联机可选全部关卡：3 个战役 × 各 10 关 + 自定义地图）
5. 自定义开局 / 自定义地图（可选）：大厅面板 →「自定义开局 / 地图编辑器」，两个标签页：
   - 「开局设置」：选关卡（自动加载预览）→ 设定双方开局金币/法力、改任意节点的归属、放置初始驻军（步兵/弓箭手/骑兵/攻城/魔法，1-5 队）→ 勾选「启用」→ 随选关自动同步给对方，开局两端确定性应用；支持存到本地、导出/导入 JSON 文本
   - 「自定义地图」：选地形（复用任一官方关卡的地图美术）→ 在画布上摆节点（城堡/城镇/营地/魔法塔/空地/宝箱/矿位/食人魔守卫，绿紫蓝红四色归属）、点两个节点连线 → 保存后自动加入关卡列表（编号 100+），联机时地图数据随选关消息同步给对方；画布改动即时在引擎内预览
     - 校验不通过时只能「保存草稿」，草稿仅留在本地编辑器列表、不进关卡下拉，也不会被同步到房间
     - 支持「试玩」（编辑器内直接起一局预览，敌方由电脑执掌，退出回到地图编辑器）、导出 / 导入 JSON、另存副本
     - 自定义地图的领地连接会按画布道路重新生成（`initCustomRoads` / `updateCustomRoads`），不再沿用官方关卡的道路层
     - 联机房间下发的自定义地图按房间关卡号注册并覆盖本地同号缓存，房主在开局前选中的地图会随 `LOBBY` / `LEVEL_SET` 同步给所有玩家
6. 对战规则与单机相同：一人执关卡己方、一人执关卡敌方；断线=对局结束；检测到状态不同步会显示橙色横幅
7. 联机对局中每个玩家的 3 个技能按**自己阵营**的 `getSpellInfoList(race)` 重建（新档未解锁也不会借用对方的技能/图标）；只有没有法术的阵营才退回对方技能保证能打

### 架构
- `server/`：Node 房间中转（静态文件 + WebSocket：建房/加入/准备/开局、指令帧与哈希中继）
- `net/`：客户端大厅 UI（`lobby.js`）、自定义开局编辑器（`editor.js`）、指令应用（`commands.js`）、桥接源码（`bridge.js`，经 `tools/inject-bridge.mjs` 注入 takeover.js 尾部，改游戏入口需 `node tools/inject-bridge.mjs takeover.js --rebuild`）
- 同步模型：lockstep 定步长（50ms/tick，指令帧按双方到齐后重放）、mulberry32 种子随机、每 40 tick 状态哈希比对

### 试玩后读日志
对局问题（不同步、卡住、开不了局）靠日志定位，服务端既有的诊断都会打到 `npm start` 的控制台，也会落盘到 `logs/server-*.log`。读的时候别肉眼扫，用分析器：

```bash
node tools/analyze-session-log.mjs logs/server-20261104-180000.log
node tools/analyze-session-log.mjs logs/*.log --room room-0   # 只看某个房间
node tools/analyze-session-log.mjs logs/*.log --json          # 机器可读
```

它会还原每个房间的时间线（建房 / 加入 / 准备 / 开局 / 离开 / 复位），并直接点出异常：
`ready-but-no-start`（全员准备却没开局）、`stuck-playing`（赛后没回大厅，再来一局会被拒）、
`tick-gap`（lockstep 停摆几秒）、`half-open`（靠 ping 超时才清掉的幽灵席位）、
`desync`（附首个分叉帧与前后上下文）。有异常时退出码为 1，可以接进 CI。

### 测试
- 单元：`npm test`（房间/协议/指令/注入器等，纯 Node）
- 端到端：`npm run test:e2e -- --all`（Playwright，默认用系统 Edge；`TK_EDGE_PROFILE=0` 用临时配置）
- 单跑某个 E2E：`node tests/e2e/<name>.mjs`，如 `bridge-init`、`command-inject`、`lockstep-determinism`、`regression-singleplayer`、`lobby-full-flow`、`pvp-match`

## 单机四阵营
选阵营界面 4 面旗帜，**旗位与 company 一一对应**（`button_start_N_` 就是 company N，从 1 到 4 从左到右排）：

| 旗位 | 阵营 | company | race | 关卡 |
| --- | --- | --- | --- | --- |
| 1 | 西利亚公国 Duchy of Westaria（绿旗） | 0 | 2 | 10 |
| 2 | 卡瑞米森部落 Crimson Horde（红旗） | 1 | 3 | 10 |
| 3 | 艾斯得雷教会 Icedales Cult（蓝旗） | 2 | 4 | 10 |
| 4 | 瑞瓦迪斯帝国 Rivadis Empire（黑旗，图集新增帧 900） | 3 | 1 | 10 |

- 四个阵营都是 10 关。公国第 9、10 关的文案是先占位的（「扫荡余孽 / 加冕」），后续可以再补正式内容。
- 公国战役开场文案（`ui/screens_data.json` + `img/screens.png/json`）已改为西利亚公国视角：「西利亚公国以战士闻名，尤其是它的步兵，而主的教会的神圣魔法与他们配合得恰到好处」。
- 其余三家用 10 关文案；帝国沿用项目里原有的那套 10 关（帝国再临 … 最后一战），不另写剧情。
- 帝国战斗单位/条令沿用亡灵那套，战役地图复用公国 1-10 关美术（关卡 UID 31-40 在 `level_LevelParser.init` 里 `-30` 映射）。
- 帝国的旗面是独立的：`img/screens.png` 右侧扩了 159px（总宽 2048）放黑旗，帧 `900` 是 159×308 的缩小版、显示时放大 1.415 倍；`ui_StartScr.ApplyEmpireBanner` 在初始化时把第 4 面旗的四个状态面都换成该帧，公国/部落/教会的旗各自仍是 326/327/325。
- 四个阵营都直接可选，不再需要先通关公国前 3 关解锁。
- 帝国的 10 关敌人配置避开了「自己打自己」（亡灵 vs 亡灵会让战斗初始化崩），改由公国/部落/教会按关卡组合。

