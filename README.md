# Takeover
A h5 game,which named Takeover

## 联机对战（PvP）
1. `npm install && npm start`（默认 http://localhost:8080，一个进程同时提供游戏与联机服务）
2. 两个浏览器标签页（或局域网设备）打开该地址
3. 右下角「联机对战」→ 一方「创建房间」，把 4 位房间码告诉对方，「加入」房间
4. 房主选关卡 + 选阵营（「我的阵营」= 关卡己方或关卡敌方，对方自动执另一边）→ 双方点「准备」→ 自动开局（联机可选全部关卡：3 个战役 × 各 10 关，levelId = 战役×10+关卡号）
5. 自定义开局（可选）：大厅面板 →「自定义开局编辑器」→ 选关卡（自动加载预览）→ 设定双方开局金币/法力、改任意节点的归属、放置初始驻军（步兵/弓箭手/骑兵/攻城/魔法，1-5 队）→ 勾选「启用」→ 随选关自动同步给对方，开局两端确定性应用；支持存到本地、导出/导入 JSON 文本
6. 对战规则与单机相同：一人执关卡己方、一人执关卡敌方；断线=对局结束；检测到状态不同步会显示橙色横幅

### 架构
- `server/`：Node 房间中转（静态文件 + WebSocket：建房/加入/准备/开局、指令帧与哈希中继）
- `net/`：客户端大厅 UI（`lobby.js`）、自定义开局编辑器（`editor.js`）、指令应用（`commands.js`）、桥接源码（`bridge.js`，经 `tools/inject-bridge.mjs` 注入 takeover.js 尾部，改游戏入口需 `node tools/inject-bridge.mjs takeover.js --rebuild`）
- 同步模型：lockstep 定步长（50ms/tick，指令帧按双方到齐后重放）、mulberry32 种子随机、每 40 tick 状态哈希比对

### 测试
- 单元：`npm test`（房间/协议/指令/注入器等，纯 Node）
- 端到端：`npm run test:e2e -- --all`（Playwright，默认用系统 Edge；`TK_EDGE_PROFILE=0` 用临时配置）
- 单跑某个 E2E：`node tests/e2e/<name>.mjs`，如 `bridge-init`、`command-inject`、`lockstep-determinism`、`regression-singleplayer`、`lobby-full-flow`、`pvp-match`

