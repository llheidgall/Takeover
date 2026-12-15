# 联机界面视觉改版

把右下角的联机大厅从「一列裸控件」重做成「暗色战报指挥台」：深色分层底、金色主强调（沿用原有 #ffd766）、
紫色次要强调，标题用 fonts/ 里自带的 BebasNeue（本地字体，离线可用），正文 RobotoCondensed。

## 截图（tests/e2e/ui-shot.mjs 生成）

| 文件 | 内容 |
|---|---|
| `before-closed.png` / `before-lobby.png` | 改版前的右下角按钮与面板 |
| `after-closed.png` | 改版后的入口按钮（贴角、呼吸光晕） |
| `after-lobby.png` | 大厅空态：指挥官代号 / 房间创建 / 加入 / 战场选择 |
| `after-room.png` | 成房后：大字房间码（点击复制）、阵营席位、玩家卡片（头像色块 + 房主/席位徽章 + 就绪状态点）、聊天气泡 |
| `after-banners.png` | 对局中告警条：desync（橙）/ 等待对手（红），顶部居中、脉冲状态点 |
| `after-result.png` | 结算卡：战报 / 胜利 / 「返回大厅」+「复制房间码」动作按钮 |
| `after-editor.png` | 自定义开局 / 地图编辑器（同一设计语言，`--editor` 参数截） |

## 关键行为（与旧版功能等价，只换皮）

- 所有被 e2e 引用的选择器原样保留（.tk-create / .tk-join / .tk-join-code / .tk-level / .tk-ready-btn /
  .tk-name / .tk-code / .tk-players / .tk-status / .tk-seat-sel / .tk-ed-*）。
- 房间码点击复制（clipboard 失败降级为选中文本）；头像色块按 clientId 稳定取色，同一人每次进房颜色一致。
- 就绪状态用「颜色 + 文字」双编码（不只靠颜色）；状态行分 info / error 两态（lobby.js 的 status() 加了可选类型参数）。
- `prefers-reduced-motion` 下关闭动画；按钮均有 :focus-visible 焦点环。
- 结算卡新增「返回大厅」：整页 reload（服务端在 MATCH_END 后会把房间复位回 waiting，重载后凭房间码可再开一局）。
- `#tk-desync` / `#tk-stall` / `#tk-result` 是 bridge.js 用内联样式创建的，用 `!important` 覆盖样式；
  desync 与等待横幅同时出现时自动错开叠放（:has 检测）。

## 重新生成截图

```bash
node tests/e2e/ui-shot.mjs after --overlays --editor   # 全套
node tests/e2e/ui-shot.mjs before                       # 改版前对照
```

截图脚本只操作 DOM 拍照、不断言任何东西，不进 run-all（避免拖慢 CI）。
