# Board Race 开发交接

- **当前工作包**: 3D 全息选角英雄舞台 · 工程遥测舱 · 手把手三层新手引导重构 (`Phase 8`)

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

## 遗留风险与唯一后续
- 浏览器自动化仍基于 WSL Chromium/SwiftShader 与 Windows Edge 桌面硬件 GPU，**实体手机（OnePlus 15 Chrome / iOS Safari）实机帧率、安全区与长时发热**待实机线上回归确认。
