# Board Race 开发交接

- **当前工作包**: 拥抱挑战导弹、右上角战术画中画与全屏字幕排版美学+交互天花板重构 (`Phase 7`)

## 已完成与实测结果
- **超音速导弹、全息锁定框与贴波体积爆炸 (`Phase 7`)**：
  - 新增 [`src/game/missileArt.ts`](../src/game/missileArt.ts)（12 站位放样弹体、GGX 钛合金+`fwidth()` 警示条纹、红宝石导引头、马赫环尾焰、Prandtl-Glauert 音障锥及 48 点零分配 `MissileContrail` 轨迹带）；
  - 重构 [`src/game/tacticalReticle.ts`](../src/game/tacticalReticle.ts) 为双环 `fwidth()` GLSL 全息瞄准框（单人保持 0 张 `CanvasTexture`）与锁定光柱；
  - 重构 [`src/game/missileBlast.ts`](../src/game/missileBlast.ts) 为体积火球 + 喷涌水柱 + 随 `OceanField` 起伏的 `WAVES_GLSL` 冲击波环 + 16 枚实例化余烬（保留 `POOL_SIZE = 4` 与开局预热）；
  - 在 [`src/game/singlePlayerMissiles.ts`](../src/game/singlePlayerMissiles.ts)、[`src/game/duoInteraction.ts`](../src/game/duoInteraction.ts) 与 [`src/main.ts`](../src/main.ts) 接入 `OceanField`、昼夜融合与 `MissileContrailShader` 预热。
- **右上角战术雷达画中画与竖向提示带**：
  - 重写 [`src/hud/missileLaunchArt.ts`](../src/hud/missileLaunchArt.ts) 为 HiDPI（`460×204`）极坐标威胁雷达与动态导弹轮廓画布，返回 `update(telemetry, time)` 并在 [`src/hud/hud.ts`](../src/hud/hud.ts) 逐帧驱动；
  - 统一清理赛道/HUD 文本 Emoji，保持切角黑曜石框与竖排 `hud-missile-tutor` 在全分辨率下清晰可读且互不遮挡。
- **字体排印与中央字幕/提示体系升级**：
  - [`src/hud/hud.css`](../src/hud/hud.css)、[`src/hud/raceTower.css`](../src/hud/raceTower.css) 与 [`index.html`](../index.html) 建立 `--font-display` / `--font-ui` / `--font-mono` 直立清晰字阶体系（取消中文强迫斜体）；
  - 中央 `.hud-impact-copy` 升级为双向羽化电影字幕板+扫光激光细线+金属渐变标题，保留 `flight-extend` / `flight-pass` 既有尺寸与时序契约；
  - `.hud-flight-prompt` 换装立体钛金键帽，修复桌面端与 `.hud-wrongway` 重叠、以及竖屏锁定字幕动画二发不重播与冷编译过渡停滞问题；[`src/cel/cinemaTypography.ts`](../src/cel/cinemaTypography.ts) 补充柔和金属高光扫掠。
- **实测验证**：
  - `npx tsc --noEmit && npm run build` 0 报错通过（`123` 模块，`613ms`）；
  - `node harness/missile-portrait.mjs` 8/8 用例全部通过（`320x568-safe0/34`、`360x640-safe0/34` 及 4 个 `queue-*`）；
  - `npm run verify:smoke` 通过（`smoke contract: OK`，`desktop-1440x900 frameMs=10.47ms`、`mobile-844x390 frameMs=8.34ms`）；
  - `npm run verify:portrait`（5/5）、`npm run verify:portrait-overlays`（25/25）、`npm run verify:collision`、`npm run verify:team` 全部 `exit 0`；
  - Windows Edge NVIDIA GTX 1050 Ti（D3D11 WebGL2）7 张专项截图实拍目检通过（`renderMs` 2.31ms–5.51ms，0 `pageerror` / 0 有效 Shader 告警）。

## 遗留风险与唯一后续
- 浏览器自动化仍基于 WSL Chromium/SwiftShader 与 Windows Edge 桌面硬件 GPU，**实体手机（OnePlus 15 Chrome / iOS Safari）实机帧率、安全区与长时发热**待实机线上回归确认。
