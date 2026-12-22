# Board Race 开发交接

- **当前工作包**: 落水镜头让出恢复路线（分支 `devin/ten-06-board-race`，基线 `20fa115`，未推送）
  - 改动：[`chaseCamera.ts`](../src/game/chaseCamera.ts) 赛中落水由半屏入水改为画面下缘短促涌水，
    [`main.ts`](../src/main.ts) 单人与双打两席把 `lensDist` 传给弯月面。物理、输入、判定未改。
  - 实测（GTX 1050 Ti，1440×900）：第 1、4 飞落水后机位低于 1.5 m 的帧数 38 / 37 -> 0；双打两席 37 -> 0；
    单人船迹与改前逐位一致；正常入口键盘实玩一飞、第一人称落水均无 `pageerror`。
  - pending：`verify:smoke`、`verify:team`、`verify:portrait`，手机横竖屏与夜间落水截图，实体手机。
  - 下一步：收口人补跑 pending 后决定是否合入 `main`。
- **上一工作包**: 30 秒六幕玩梗开场序幕，记录见下。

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

## 30 秒六幕玩梗开场序幕（`2026 · 跑分已死，下海决胜` · 动态编排与平滑渐退）
- **节奏舒展与分幕动效语法（[introProloguePass.ts](../src/cel/introProloguePass.ts)、[introPrologue.ts](../src/hud/introPrologue.ts)、[introPrologue.css](../src/hud/introPrologue.css)）**：
  - 全长由 `26.0s` 舒展调校至 **`30.0s`**（`prefers-reduced-motion: reduce` 同步为 `8.5s`），每句玩梗台词均留足 `3.0s–4.2s` 舒适可读停留窗；
  - **Act 1 (`0.0s–6.4s` · `BENCHMARK_RIG`)**：`slotA` 采用水平扫描擦除（`terminal-wipe`），`slotB` 采用告警弹性弹出（`glitch-pop`），安全 DOM 高亮节点标注青/金/珊瑚关键字（`「地表最强」`、`99.9%`、`「服务器繁忙」`）；
  - **Act 2 (`6.4s–13.8s` · `PREDAWN_PADDOCK`)**：背景升级为深邃纯净的夜海平线与柔和聚光探照灯幕墙（移除旧版干扰阅读的多色翻牌棋盘格），`slotA` 以 3D 机械翻牌旋转跌落（`flap-drop`）进场，下方挂载上下微光轨道线包裹的 **六大顶流实时横向霓虹巡游长廊（`.intro-marquee`）**——按 `actP` 顺滑滚动走完 `01 GLM 盛唐俊杰` 至 `06 DeepSeek 梁圣梁子`，两侧卡片保持高可读性，中央卡片自动放大聚光并与右下角同步点名；
  - **Act 3 (`13.8s–20.6s` · `TURBINE_VORTEX`)**：`slotA`（规则宣言）采用上浮滚屏漂移（`scroll-drift`），`slotB`（`「身残志坚」` / `「猛男」`）采用重锤定格冲击（`grit-slam`）；
  - **Act 4 (`20.6s–25.0s` · `PORTAL_CORRIDOR`)**：`slotA` 纵深推进（`portal-zoom`），`slotB` 离场时竖向压扁（`slit-squeeze`）无缝衔接 Act 5 水平光弦；5 层对数深度水门透出实时 3D 海面与赛艇；
  - **Act 5 (`25.0s–26.8s` · `VACUUM_SLIT`)**：`25.60s–26.62s` `1.0s` 静默留白，末尾白金点火；
  - **Act 6 (`26.8s–30.0s` · `DAYBREAK_BREACH`)**：`是男人，就飞三次。` 以光学散景淡亮（`dawn-bloom`）入场；`finaleResolve` 提前至 `actP = 0.42..0.78`（`t ≈ 29.3s`）完成 100% 实景海面融合。
- **双向暗场呼吸转场与丝滑渐变退出（[introProloguePass.ts](../src/cel/introProloguePass.ts)、[driverSelect.css](../src/hud/driverSelect.css)、[teamExperience.css](../src/hud/teamExperience.css)）**：
  - 着色器新增 `uEnterBlend` 与 `uNextBlend` 双向协同，在 Act 1↔2↔3↔4 切幕边界执行深海暗场交叉呼吸融合并伴随一条微弱青金水平光缝，消除硬切；
  - `29.22s–30.0s` 期间 `.intro-prologue.is-finishing` 先将顶栏/底栏/进度条与边缘暗角柔和淡出至纯海面；`finish()` 在立即移除 `.is-visible` 与阻塞指针事件的同时启用 `.is-exiting`（`0.44s` `@keyframes introDissolveOut` 透明度与轻模糊溶解），配合 `.team-mode.on` 与 `.driver-select.on` 柔和淡入（`introMenuReveal`），实现自然完赛与跳过的零闪切交接。
- **渲染与 48 kHz 声场同步（[introPrologueAudio.ts](../src/audio/introPrologueAudio.ts)、[postPipeline.ts](../src/cel/postPipeline.ts)）**：
  - [`introPrologueAudio.ts`](../src/audio/introPrologueAudio.ts) 全部分幕时间窗、静默点火瞬态与回退节拍与 `30.0s` 剧本精准锁步，结尾 `0.62..1.0` 区间柔和淡出并平滑移交主菜单；D3D11 全流程保持零 `NaN`、零 LOOP 内 `fwidth()` 告警。
- **自动化与真机 GPU 验收**：
  - [`src/main.ts`](../src/main.ts)（`introPrologueCase`）与 [`harness/screenshot.mjs`](../harness/screenshot.mjs) 同步校验 `30.0s` 六幕节点及 Act 2 `marqueeVisible` 契约；
  - 全量验证全部一次通过：`npx tsc --noEmit && npm run build`（`753ms`）、`npm run verify:smoke`、`npm run verify:portrait`（5/5）、`npm run verify:audio`、`npm run verify:collision`、`npm run verify:team`、`node harness/kickstart.mjs`（14/14）、`node harness/missile-portrait.mjs`（8/8）；
  - Windows Edge（NVIDIA GeForce GTX 1050 Ti Direct3D11，1440×900 / 390×844 / 844×390）实机多分辨率截图巡检通过：Act 2 六强滚播、Act 3/4/6 动态字幕与海面渐变退出构图清晰、无遮挡重叠，0 `pageerror` / 0 `console.error` / 0 序幕着色器告警。

## 第二幕纯化、视觉玩梗升级、Claude（`kai.webp`）手部精修与竖屏「身残志坚」中置大字改造
- **第二幕视觉玩梗全面升级（[introProloguePass.ts](../src/cel/introProloguePass.ts)、[introPrologue.ts](../src/hud/introPrologue.ts)、[introPrologue.css](../src/hud/introPrologue.css)）**：
  - `ACT1_BODY` 保留中央安静阅读暗槽，同时在上方夜空加入 **6 根全息「99.9% SOTA 榜单」柱状图**（随进度顺序触发珊瑚红断网闪烁 glitch 并物理坍塌下沉），在下方深海面投射 **6 道匹配车手霓虹配色的 V 型水翼尾迹与弓浪亮斑**，将“PPT 跑分作废、全员断网下海”直接用画面讲出来；
  - 新增 `SOTA 99.9% ✕ 已拔网线 · 下海决胜` 印章徽标，并将 `.intro-marquee` 六强滚播名牌升级为 **3D 车手立绘头像 + AI 玩梗吐槽文案卡**，窄屏竖屏（`390×844`）同步抬升 Act 3/4 `lower` 字幕以防贴底。
- **Claude（打你嗷）立绘重绘修复（[kai.webp](../src/assets/drivers/kai.webp)、[LICENSES.md](../src/assets/drivers/LICENSES.md)）**：针对原立绘右手扭曲及左手反抓袖口错误重绘为「左前臂单手自然轻扶高领、右臂自然垂落」，严格裁切 `640×960` WebP 并更新 SHA-256（`73246c6e...`）。
- **手机竖屏「撞柱 · 身残志坚」主体视觉升级（[hud.css](../src/hud/hud.css)）**：移除此前被压在底部安全区里、仅 `40px` 高的小号单行缩略卡，改为锚定于 `--portrait-control-bottom + --portrait-action-height` 正上方中区开阔海面的**两行大片毛笔标题卡**（`clamp(44px, 12.2vw, 60px)`、`[命硬]` 印章同步等比放大，避让左上角排名塔/电台与底部触控圆键，保持零遮挡与零溢出）。
- **验证收口**：修改全部完成后通过 `npx tsc --noEmit && npm run build`（`589ms`）、`npm run verify:smoke`（双端均过）及 `npm run verify:portrait`（`320x568` / `360x640` / `390x844` / `430x932` / `390x844-real-start` 全部 5/5 通过）；并在 Windows Edge NVIDIA GeForce GTX 1050 Ti Direct3D 11 实机抓图目检通过（`1440×900` Act 2、`390×844` Act 2/3B/身残志坚、`320×568` 身残志坚、`844×390` Act 2），0 `pageerror` / 0 `console.error` / 0 序幕着色器告警。

## 开场手势启幕门禁（杜绝首屏无声哑巴播放）
- **交互式手势门禁（[introPrologue.ts](../src/hud/introPrologue.ts)、[introPrologue.css](../src/hud/introPrologue.css)、[main.ts](../src/main.ts)）**：
  - 真实首屏访问（`!HARNESS && !audio.isAudioUnlocked()`）启动开场序幕时传入 `requireGesture = true`：序幕时间轴冻结在 `t = 0`（不偷跑、不提前放音），居中呈现呼吸态暗场计时圆盘背景与视觉引导页 **`▶ 开启有声序幕 · 48kHz 声场`**（`.intro-gate` / `.intro-launch-btn`），同时保持顶栏 `.intro-topbar`（`z-index: 5`）右上角 `跳过序幕 ›` 随时可一键直达选角/大厅；
  - 玩家点击按钮、轻触屏幕或按下 `Enter` / `Space` 后同步触发 `audio.resume()`（含 `AudioContext.statechange` 异步就绪兜底监听），立即绑定 48 kHz 过程式声场并释放时间轴开播第 1 幕；
  - 大厅/选角页主动点击「重播序幕」时先恢复音频上下文再以 `requireGesture = false` 零二次确认立即有声开播。
- **验证收口**：
  - [`src/main.ts`](../src/main.ts) `introPrologueCase` 与 [`harness/screenshot.mjs`](../harness/screenshot.mjs) 新增门禁冻结/手势启幕契约断言；
  - 修改全部完成后通过 `npx tsc --noEmit && npm run build`（`542ms`）、`npm run verify:smoke`（双端均过）、`npm run verify:audio`、`npm run verify:portrait`（5/5）及 `node harness/kickstart.mjs`（14/14）；
  - Windows Edge Direct3D 11 真实无 `?harness` 加载（`1440×900` / `390×844` / `844×390`）实测：未点击前进度严格锁定 `0%`、点击 `开启有声序幕` 后声场一次解锁（`soundPillOn: 0`）并推进正片，0 `pageerror` / 0 告警。

## 遗留风险与唯一后续
- 浏览器自动化仍基于 WSL Chromium/SwiftShader 与 Windows Edge 桌面硬件 GPU，**实体手机（OnePlus 15 Chrome / iOS Safari）实机帧率、安全区与长时发热**待实机线上回归确认。
