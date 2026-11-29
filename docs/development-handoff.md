# Board Race 开发交接

- **当前工作包**: 终点站（Final Station）圈序激活、擦柱免淘汰（`spared`）脱节与折返续赛对齐修复

## 已完成与实测结果
- **3D 开场海域环拍与选角交互联动**：
  - [`src/game/chaseCamera.ts`](../src/game/chaseCamera.ts) 收紧 READY `orbit` 取景（`ORBIT_RADIUS = 8.6`、`ORBIT_HEIGHT = 2.35`、`ORBIT_OMEGA = TAU / 20`、桌面 `look.y -= 0.34`），新增阻尼鼠标微视差（`setReadyPointer`）与切角冲量微调；
  - [`src/main.ts`](../src/main.ts) 在切换车手时触发船体周边真实水波纹（`ocean.triggerLandingRing`），[`src/audio/audio.ts`](../src/audio/audio.ts) 补强切角泛音并新增引导里程碑五声音阶提示音 `coachStepComplete(stepIndex)`。
- **商业级全息选角展台与遥测舱**：
  - [`src/hud/driverSelect.ts`](../src/hud/driverSelect.ts)、[`src/hud/driverSelect.css`](../src/hud/driverSelect.css) 与 [`src/hud/teamExperience.css`](../src/hud/teamExperience.css) 打造中上开放 3D 赛艇视窗 + 下沉羽化名牌、全息棱镜扫光与水波焦散立绘框、实时涂装同步徽章、流派推荐徽章、四项物理微调条、`0%` 虚线基准盘双层雷达、桌面 `? 新手指南` 明确入口及直立金属渐变大字；严格保留赛手称号、雷达标题与双女将标签契约。
- **手把手三层新手引导系统**：
  - [`src/hud/kickstartGuide.ts`](../src/hud/kickstartGuide.ts) / [`kickstartGuide.css`](../src/hud/kickstartGuide.css)：新增赛前简报头标与 3 组动态战术 SVG 示意图（窄屏/矮屏自动隐藏保零裁切）；
  - [`src/game/pcControlPrimer.ts`](../src/game/pcControlPrimer.ts)：打通入库后直接衔接 `waiting-launch -> launch -> success`（`2.2s`）三步不断档接力，补齐实时按键按压高亮与步骤音效；
  - [`src/game/drivingCoach.ts`](../src/game/drivingCoach.ts)、[`src/hud/hud.ts`](../src/hud/hud.ts) / [`hud.css`](../src/hud/hud.css)：保留首局 `dormant` 与全部既有测试状态机，新增四步进度胶囊（`转向/蓄能/起飞/过门`）、斜切黑曜石教练卡与首飞穿门庆祝阶段；
  - [`src/core/mobileControls.ts`](../src/core/mobileControls.ts) / [`mobileControls.css`](../src/core/mobileControls.css)：真实触屏首局在既有 `漂/飞` 触控圆键挂载零遮挡脉冲光环指引（`HARNESS` 下保持静默）。
- **实测验证**：
  - `npx tsc --noEmit && npm run build` 0 报错通过（`123` 模块，`512ms`）；
  - 最终调整后复跑 `npm run verify:smoke`（`smoke contract: OK`，`desktop frameMs=10.78ms`、`mobile frameMs=8.22ms`）与 `npm run verify:portrait`（5/5 用例通过）；
  - 核心变更后全量跑通 `harness/kickstart.mjs`（14/14）、`harness/failure-review.mjs`（5/5）、`npm run verify:portrait-overlays`（25/25）、`node harness/missile-portrait.mjs`（8/8）、`npm run verify:team`、`npm run verify:collision`，全部 `exit 0`；
  - Windows Edge（Intel UHD 630 D3D11 WebGL2，1440×900 & 390×844）全套实拍截图目检通过，0 `pageerror` / 0 `console.error`。

## Phase 9 手机横屏主视线保护
- **改动范围**（仅作用于移动端横屏 `@media (pointer: coarse) and (orientation: landscape)` 及 `positionCoach()` 移动端横屏分支）：
  - [`src/hud/hud.css`](../src/hud/hud.css)：文末新增 `@media (pointer: coarse) and (orientation: landscape)` 最终层，将通用字幕 `.hud-impact-copy`、逆行/偏航警告 `.hud-wrongway`、`撞柱·身残志坚` 卡片、`.hud-toasts` / `.hud-battle-sky` 压缩停靠至顶部边缘区（`y <= 80px`），取消新手引导黑屏暗角与斜穿连线，右缘收敛 `.hud-flight-prompt` 与 `.hud-missile-pip` / `.hud-missile-tutor`，保留 `flight-extend` 与 `missile-launch` 既有契约。
  - [`src/hud/hud.ts`](../src/hud/hud.ts)：`positionCoach()` 新增 `landscapeMobile` 分支，将引导卡精准居中停泊在左上战况与右上按钮之间顶部（`height <= 56px`），竖屏与桌面端逻辑完全不动。
  - [`src/hud/raceTower.css`](../src/hud/raceTower.css)：收窄横屏左侧排名与对称居中三列广播条（`224px`，实测 `right=250 <= 354px`）。
  - [`src/core/mobileControls.css`](../src/core/mobileControls.css)：收紧横屏触屏手把手微指引胶囊（`drift` / `release` / `flight`）紧贴拇指圆键上方。
- **Phase 9 最终实测**：
  - 最终微调后复跑通过 `npx tsc --noEmit && npm run build`（`681ms`）、`npm run verify:smoke`（`smoke contract: OK`，`desktop frameMs=10.02ms`，`mobile-844x390 frameMs=8.66ms`）、`node harness/missile-portrait.mjs`（8/8 含 `queue-844x390`）、`npm run verify:portrait`（5/5 竖屏零回归）；
  - 修改前全套同步跑通 `verify:portrait-overlays`、`portrait-controls.mjs`、`kickstart.mjs`、`verify:collision`；
  - Windows Edge（Intel UHD 630 D3D11 WebGL2，`844×390`）实景抓图 8 场景（字幕/警告叠加/起飞提示/续航反馈/撞柱/导弹/新手引导/车队广播）全部通过几何与目视验收。

## 终点站（Final Station）圈序激活与折返容错修复
- **根因排查结论**：
  1. **「身残志坚（`spared`）」擦柱后游标与净过门数脱节**：[`src/game/boat.ts`](../src/game/boat.ts) 的 `recoverFailedFlightRoute()` 会递增 `flightRouteCursor` 但不增加 `flightsCleared`。当玩家在某轮出现过一次 `spared` 擦柱免淘汰、飞过第 7 门到达 `u ≈ 0.96` 时，`flightRouteCursor = 7` 但 `flightsCleared = 6`；旧逻辑只在 `flightsCleared % 7 === 0` 时激活 `FINAL` 并在 [`src/game/race.ts`](../src/game/race.ts) 校验 `flightsCleared >= 7`，导致过第 7 门后 `FINAL` 仍未激活、玩家直冲过终点线后被迫飞下一圈第 1 门才在身后激活 `FINAL`。
  2. **第 7 门自身 `spared` 从未触发激活**：[`src/main.ts`](../src/main.ts) 在第 7 门擦柱 `spared` 时直接走恢复分支 `continue`，既不在翻滚期也不在落水时激活 `FINAL`。
  3. **折返过线与续赛游标错位 & `no_launch` 误判**：过第 1 门（`cursor = 8`）后折返跨过 `FINAL` 进入下一轮时，`startNextRaceRound()` 未将起点线前的游标对齐回电路起点（`cursor % 7 === 0`），造成下一轮第 1 门失效；同时 [`src/game/course.ts`](../src/game/course.ts) 以 `flightsCleared >= 7` 判断可选分支，存在 `spared` 完赛后的 `no_launch` 误淘汰风险。
- **修复与加固**：
  - [`src/main.ts`](../src/main.ts)：新增圈数状态 `armedFinalCircuit` 与 `completedFlightCircuit()`，在每次跨过第 7 门完成一圈（含途中或第 7 门本身 `spared` 免淘汰且至少有 1 飞净过门）立即于第 7 门位置激活 `FINAL`（并在 `resetRace()` 正确清零）；`startNextRaceRound()` 在玩家处于起终点区域且游标偏离整圈边界时，保持 `flightsCleared` 不变并将 `flightRouteCursor` 重对齐至 `circuit * routeCount`（第 1 门即时恢复可用）。
  - [`src/game/race.ts`](../src/game/race.ts)：`hasFinalQualification()` 在保留 `0` 过门 AI 绝不结算契约的同时，允许至少 1 飞净过门且 `flightRouteCursor >= routeCount`（或第 7 门 `spared` 翻滚中）的人类玩家过线结算。
  - [`src/game/course.ts`](../src/game/course.ts)：新增 `hasCompletedFlightCircuit()` 统一可选起飞/死线判定，并将终点天门判定半宽由 `15.0m / 16.5m` 微扩至 `16.5m / 17.5m`（仍严格小于 `20m` 绕门拒判边界）。
  - [`src/hud/hud.ts`](../src/hud/hud.ts)：第 7 门达成或 `FINAL` 已激活时不再误播「6 飞达成 · 迎战终点天门」。
- **新增回归契约与实测**：
  - 在 [`src/main.ts`](../src/main.ts) 新增 `finalSparedCircuitCase`（4 场景：途中 `spared` 第 7 门激活结算、第 7 门本身 `spared` 翻滚期激活结算、宽距冲出+过第 1 门+逆向折返过线+续赛第 1 门对齐、第 2 轮起点未误激活且第 7 门正确激活）并接入 [`harness/screenshot.mjs`](../harness/screenshot.mjs)；
  - 修改后全量通过 `npx tsc --noEmit && npm run build`（`505ms`）、`npm run verify:smoke`（双端含 `finalSparedCircuitCase`、`desktop frameMs=10.20ms`、`mobile frameMs=7.42ms`）、`npm run verify:team`、`npm run verify:collision`、`npm run verify:portrait`（5/5）、`node harness/missile-portrait.mjs`（8/8）。

## 遗留风险与唯一后续
- 浏览器自动化仍基于 WSL Chromium/SwiftShader 与 Windows Edge 桌面硬件 GPU，**实体手机（OnePlus 15 Chrome / iOS Safari）实机帧率、安全区与长时发热**待实机线上回归确认。
