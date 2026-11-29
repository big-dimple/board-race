# Board Race 开发交接

- **当前工作包**: 26 秒六幕玩梗开场序幕（`《2026 · 跑分已死，下海决胜》`）— GLSL3 多幕视觉管线、48 kHz 过程式声场、Co-Breathing 交互与全端自适应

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

## 26 秒六幕玩梗开场序幕（`2026 · 跑分已死，下海决胜`）
- **六幕戏剧结构与叙事视觉（[introProloguePass.ts](../src/cel/introProloguePass.ts)、[introPrologue.ts](../src/hud/introPrologue.ts)、[introPrologue.css](../src/hud/introPrologue.css)）**：
  - **Act 1 (`0.0s–5.4s` · `BENCHMARK_RIG`)**：冷蓝 SOTA 跑分控制台网格、三尺度波前与脉冲仪表环；吐槽 2026 年大模型「PPT 99.9%，真本事全在服务器繁忙」，指针悬停可拓出一圈暖金静态区。
  - **Act 2 (`5.4s–11.4s` · `FLAPS_ROLLCALL`)**：12 行对角机械翻牌屏（携带 `GLM 盛唐俊杰 / ChatGPT 山姆傲慢 / Gemini 美国豆包 / Kimi KK / Claude 打你嗷 / DeepSeek 梁圣梁子` 六色铭牌条纹），将虚高跑分一页页掀翻，露出远处碧蓝海域日出。
  - **Act 3 (`11.4s–17.2s` · `TURBINE_VORTEX`)**：Gargantua 级青金多普勒水涡事件视界 + 导弹战术准星刻度 + 径向浪花速度线；宣告「没有对齐税，没有降智，擦柱不死叫身残志坚，三飞封神才配叫猛男」。
  - **Act 4 (`17.2s–21.8s` · `PORTAL_CORRIDOR`)**：5 层（低配档 3 层）对数深度海上水门长廊透出实时 3D 海面与 6 艘赛艇实景，使用解析像素足迹 `aaRule` 杜绝循环内 `fwidth()` D3D11 告警。
  - **Act 5 (`21.8s–23.6s` · `VACUUM_SLIT`)**：纵向快门压缩坍缩为一根微颤水平光弦并维持 `1.0s` 静默留白，最后中心白金点亮爆燃。
  - **Act 6 (`23.6s–26.0s` · `DAYBREAK_BREACH`)**：24-tap 黄金角猫眼 Vogel 散景拉焦叠加海面晨光晕染与圆环散景，平稳交棒至「是男人，就飞三次。」与发车格实景。
- **渲染零冗余与 D3D11 安全约束（[postPipeline.ts](../src/cel/postPipeline.ts)）**：
  - 挂接 `IntroProloguePassLike`；前 3 幕（`needsLiveScene === false`）直接短路跳过 `PrePass`、3D 主场景、描边与泛光；第 4–6 幕复用主流程 `gradedTarget` 后按幕混合 Blender AgX / ACES 色调映射与三角时间抖动；全着色器以 `sq()` 替代可能出现负底数的 `pow(..., 2.0)`，实测 D3D11 ZERO `NaN` / ZERO 告警。
- **手势合规 48 kHz 过程式声场与 Co-Breathing 交互（[introPrologueAudio.ts](../src/audio/introPrologueAudio.ts)、[audio.ts](../src/audio/audio.ts)）**：
  - 复用 [`cinemaAudio.ts`](../src/audio/cinemaAudio.ts) DSP 原语与共轭对称 IFFT PADsynth，构造 4 轨谐波底噪、`2.2s` Hall 卷积混响与分幕打击/翻牌/晶铃/点火瞬态；提供 `setPrologueIsolated()` 隔离选角摇滚乐，未解锁时非阻塞展示「点击开启 48kHz 引擎声场」胶囊并在首次交互或异步解锁后自动贴合对齐时间轴。
  - 支持鼠标/触控视线偏移牵引、轻点涟漪+音阶回应、按住 `>=180ms` 放慢时光至 `0.35×`，以及右上角 `跳过序幕 ›` 与双按 `Esc`、`prefers-reduced-motion: reduce`（`7.5s` 温和版）、`?intro=0|1` 参数控制；并在 [`teamExperience.ts`](../src/hud/teamExperience.ts) 与 [`driverSelect.ts`](../src/hud/driverSelect.ts) 暴露柔和的重播序幕入口。
- **自动化与真机 GPU 验收**：
  - [`src/main.ts`](../src/main.ts) 新增 `introPrologueCase` 六幕状态机+自然完赛+重播跳过契约，已接入 [`harness/screenshot.mjs`](../harness/screenshot.mjs)；[`harness/portrait.mjs`](../harness/portrait.mjs) 与 [`harness/kickstart.mjs`](../harness/kickstart.mjs) 同步覆盖真实首屏序幕跳过入局流；
  - 构建与全量测试通过：`npx tsc --noEmit && npm run build`（`661ms`）、`npm run verify:smoke`、`npm run verify:audio`、`npm run verify:collision`、`node harness/missile-portrait.mjs`（8/8）、`npm run verify:team`、`npm run verify:portrait`（5/5）、`node harness/kickstart.mjs`（14/14）；
  - Windows Edge（Intel UHD 630 Direct3D11，1440×900 / 390×844 / 844×390）14 张真机抓图目检通过，0 `pageerror` / 0 `console.error` / 0 序幕着色器告警。

## 遗留风险与唯一后续
- 浏览器自动化仍基于 WSL Chromium/SwiftShader 与 Windows Edge 桌面硬件 GPU，**实体手机（OnePlus 15 Chrome / iOS Safari）实机帧率、安全区与长时发热**待实机线上回归确认。
