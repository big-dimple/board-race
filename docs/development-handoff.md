# Board Race 开发交接

## 当前工作：手机竖屏体验

- 工作基线为 `f6e217d1962763ccc961ad6010d87c75af3bdca9`。竖屏触控按高度和安全区上抬，新手指南改为简短单列；单人竖屏在门前和飞行中沿实际路线平滑预瞄，不改变物理、输入或路线所有权。
- 窄屏导弹提示改为紧凑画中画；失败后选择“不用引导”仍结算荣誉；回放支持拖动、键盘定位和末尾回拖。桌面从模式目录进入选角时同步交接焦点，避免快速确认重置输入。

## 已验证

- Windows Edge / Chromium 模拟：新手指南 14/14，包括真实桌面目录、首次 Enter / Space、键盘和模拟手柄；重复 Enter 防误触及手柄释放后重按也分别验证。最终竖屏主回归 5/5；控件多视口、安全区和 144 组轨迹检查通过。
- 路线专项覆盖 320×568、390×844 和横屏，第 4、5 飞从接近到过门、落水及恢复，并检查双指、失败和旋转。飞弹提示 8 项通过，覆盖窄屏、安全区、告警并存、减少动态效果和横屏 / 桌面通报。
- `node harness/failure-review.mjs`、`node harness/highlight-replay.mjs` 和碰撞专项通过：包括失败回顾退出的荣誉结算、正式游戏页触控拖动及自然结束。单人 / 双人目录与竞赛回归通过。截图与机器结果在本地忽略目录 `shots/`。
- 这些是 Chromium 模拟与 SwiftShader，部分安全区通过注入；**不是实体手机或 iOS Safari 验收**。简化组件夹具的 390 视口快速点击差异尚未解释；正式游戏页 320 / 390 的快速触控均收到原生 click。

## 后续验证

- 对应提交的 CI 以 GitHub Actions 为准；部署由用户负责，不把推送或 CI 结果等同于正式站已更新。
- 用实体手机（尤其 OnePlus 15 Chrome）和 iOS Safari 检查安全区、触控、浏览器系统栏、真实 GPU 性能及发热。既有 Final 入口问题仍需硬刷新后的 console 证据（`[race] Final portal seatbelt` 与 `finale=`），本轮不视为该问题的实机复验。
## 2026-11-27 电影级海景、分水线潜入与 HDR 管线重构

### 新增/重构核心模块
- `src/water/oceanField.ts` [NEW]: GPU 烘焙 `tN` / `tA` / `tB` / `tCau` / `tSky` 与共享 `SKY_SHARED_GLSL`；内置软件光栅器（SwiftShader/llvmpipe）识别以轻量适配本地无头 CI，真实硬件 GPU 维持满血分辨率。
- `src/water/ocean.ts`, `src/cel/sky.ts`, `src/cel/toonMaterial.ts`, `src/water/wake.ts`, `src/water/spray.ts`: 统一升级至 Linear HDR、`tSky` 反射、波峰 SSS、落水波环、船体 `uWetness` 与水下 `tCau` 焦散投影；`waves.ts` 物理契约与 `prePass.depthTexture` 未翻转采样保持 100% 不变。
- `src/water/underwaterWorld.ts` [NEW], `src/water/meniscusPass.ts` [NEW]: 视口跟随焦散海底/海草/礁石/鱼群/升腾气泡群 + GLSL3 弯月面折射/体积光/湿镜水滴（干态 2×2 target 休眠）。
- `src/game/chaseCamera.ts`, `src/game/boat.ts`, `src/main.ts`, `src/audio/mixerControls.ts`: 新增 `triggerSplashDive`、开场第 0 幕水下破水、`cockpit` 第一人称视角（`KeyV` + SOUND 面板开关）、`onSplashVisual` 纯视觉下沉/湿润弹簧（零物理改动）。
- `src/cel/postPipeline.ts`, `src/cel/transitions.ts` [NEW], `src/core/splitScreenRenderer.ts`, `src/audio/hydroAudio.ts` [NEW], `src/audio/audio.ts`, `src/hud/openingShowcase.ts/.css`: `HalfFloatType` Linear HDR + Karis Bloom + AgX/ACES + 抖动；`wash` / `daybreak` / `slam` / `portal-in` 物理光学转场；双打光学玻璃分割线；48 kHz 程序化水声与浸水滤波器。

### 扩展验收场景与实机测试结果
- `src/main.ts` 扩展 8 个确定性 Harness 场景：`ocean-hero`、`splash-dive-mid`、`splash-resurface-wet`、`night-ocean-dive`、`opening-breach`、`cockpit-pov`、`transition-wash`、`transition-daybreak`（并在 `scenario()` 入口统一清理跨场景的夜间 override）。
- **构建检查**：`npx tsc --noEmit && npm run build` 退出码 `0`（117 个模块，666ms 完成打包）。
- **Windows 硬件 GPU 实测（NVIDIA GeForce GTX 1050 Ti Direct3D11 + Windows Edge & 内置桌面浏览器）**：
  - `1440×900` / `844×390` / `390×844` 共 22 场景渲染全部通过，**`0` Console Errors、`0` Page Errors**，昼夜天空零接缝、弯月十字星锐利、分水线/水下世界/第一人称/转场视觉达标。
  - `radio-technique` 在 `1440×900` 硬件 GPU 顺利呈现于视口内（`left: 622.11, right: 1427.11`）。
  - `390×844` 实机模式（`?mobile=1`）从点击 GO、破水开场到进入 `.mobile-controls.racing` 全程实测 **`14.711s` 通过**，`KeyV` 视角热键与 `SOUND` 面板同步切换通过。
- **WSL 无头自动化回归（于回退 `sky.ts` SwiftShader 低分采样分支前执行）**：`verify:audio`、`verify:collision`、`verify:team`（含双人分屏键盘/手柄）、`verify:portrait-overlays`（25/25）、`verify:portrait` 4 档竖屏视口（`320×568` / `360×640` / `390×844` / `430×932`）全部通过。

## 2026-11-27 Phase 2 全域电影感五刀重构

### 新增/重构核心模块
- `src/cel/transitions.ts`, `src/cel/postPipeline.ts`, `src/cel/cinemaTypography.ts` [NEW], `src/cel/hdrCelebration.ts` [NEW]: 完整 10 种 GLSL3 物理/光学转场（非激活 `2×2` 休眠，`accelerate()` `3.5×` 快进）、`PostPipeline.setTypographyPass()` 与 `setReplayOptics()`、28-tap Vogel 散景 WebGL 实例字形引擎 `CinemaTypography`、3D HDR 冲击波/火花庆典 `HdrCelebrationSystem`。
- `src/game/course.ts`, `src/hud/finaleCelebration.ts`, `src/hud/medalCeremony.ts`: 碳纤空气动力学 `START` 龙门（`0` `CanvasTexture`，实例化字形与方格旗、`setCountdownLights(0..4)`）、流体光学丝带与金属光学庆典画布。
- `src/hud/expansionGallery.ts/.css`, `src/hud/highlightVideo.ts/.css`, `src/audio/cinemaAudio.ts` [NEW], `src/audio/audio.ts`, `src/main.ts`: `ExpansionGallery` 2.5D 视差倾斜 + 7 生态粒子场 + `tear`/`portal-out` 钩子；`HighlightVideo` `REC 4K 60FPS · HDR` 转播取景框；48 kHz `CinemaAudioBank` 转场拟音 + `airGust` + `2.2s` 立体声飞行大厅混响及回放慢动作 LPF。

### 扩展验收场景与实机测试结果
- `src/main.ts` 新增 10 个确定性 Harness 场景：`start-gantry-hero`、`countdown-bokeh`、`transition-fold`、`transition-line`、`transition-slam`、`transition-flaps`、`transition-tear`、`transition-portal-out`、`finale-hdr-slam`、`expansion-dossier`。
- **构建与契约套件**：`npx tsc --noEmit && npm run build` 退出码 `0`（120 模块）；`verify:audio`（`audio contract: OK`）、`verify:collision`（`collision contract: OK`）、`verify:team`（PASSED）、`harness/portrait-overlays.mjs`（25/25）、`harness/failure-review.mjs`（5/5）全部通过。
- **Windows 硬件 GPU 实测（NVIDIA GeForce GTX 1050 Ti Direct3D11 + Edge Playwright）**：`1440×900` / `844×390` / `390×844` 全量 25 张截图通过，`0` Console Errors、`0` Page Errors，`START_GANTRY_STATUS: {"canvasTextures":0,"meshes":66,"glyphInstances":18,"checkerInstances":24}`、`RADIO_TECHNIQUE_PASS: true`、`REPLAY_UI_PASS: {"overlay":true,"play":true,"cont":true}`、`EXPANSION_DOSSIER_PASS: {"open":true,"name":"沙漠：圣甲虫","hasReturn":true}`。
