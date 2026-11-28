# Board Race 开发交接

- **基准提交**: `5b91624`（`main`）
- **当前工作包**: 开场选角 3D 重构 + Final 终点站过门根治 + 7 图拓展图册打磨 + 全流程 UI 视觉收口

## 已完成与实测结果
- **统一 3D PBR 角色立绘**：[`src/assets/drivers/{axle,tide,sol,reef,kai,jinx}.webp`](../src/assets/drivers/LICENSES.md) 全部通过 img2img 重绘为 `640×960` 无水印海洋竞速渲染（75–131 KB，SHA-256 已更新）。
- **光学玻璃选角大厅与跨界面视觉统一**：[`src/hud/driverSelect.ts`](../src/hud/driverSelect.ts)/.css、[`src/hud/teamExperience.css`](../src/hud/teamExperience.css)、[`src/hud/finaleOverlay.css`](../src/hud/finaleOverlay.css)、[`src/hud/honorHighlights.css`](../src/hud/honorHighlights.css) 与 [`src/game/honors.ts`](../src/game/honors.ts) 统一改为径向透海视窗、光学玻璃胶囊与软光晕立体阴影，清除 `HONOR_DEFINITIONS` 23 处原生 Emoji；桌面对非 harness 模式开启实景动态海面、`driver-ocean-ambient` 海沫粒子、2.5D 倾斜镜面扫光与 `driverSwitchKick` 轨道相机冲量（`backdrop-filter` 限域桌面非 harness 态）。
- **Final 终点站过门根治**：[`src/game/course.ts`](../src/game/course.ts)（`FINAL_PORTAL_HALF_WIDTH_M=15.0`、`AIR=16.5`、`MISSED_MAX_M=14`）、[`src/main.ts`](../src/main.ts)（`armFinale`/`armFinalStation` 前置至 `race.update` 前）、[`src/game/race.ts`](../src/game/race.ts)（人类全席完赛晋升与 `syncCollisionCorrections` 保险带）及 [`harness/screenshot.mjs`](../harness/screenshot.mjs) `finalWidePillarSkimCase` 回归。
- **7 张拓展图册打磨**：[`src/hud/expansionGallery.ts`](../src/hud/expansionGallery.ts)/.css 去除遮挡海报中心的底框，标题退避至左下贴边并新增 `1.05s` 双层对角卷页+亮缝；[`src/cel/transitions.ts`](../src/cel/transitions.ts) 放慢 `tear`（`2.25s`）与 `portal-out`（`1.45s`）。
- **验证覆盖**：`tsc --noEmit && vite build`（120 模块）、`verify:smoke`（含 `finalWidePillarSkimCase`）、`verify:team`、`verify:portrait`（4 档竖屏 + real-start）、`verify:portrait-overlays`（25/25）、`kickstart.mjs`（14/14）及 Windows Edge Direct3D11 WebGL2 硬件 GPU 实机截图（`readyFps 56.4`、`playFps 47`、`0` errors）均已通过，历史 `shots/` 与空 `art/` 目录已清理。

## 遗留风险与唯一后续
- 浏览器验证为 Windows Edge D3D11 硬件 GPU 与 WSL Chromium/SwiftShader 模拟，**真实手机（OnePlus 15 Chrome / iOS Safari）安全区、触控热区、温控与真机 Final 偶发表现**仍为 `pending`。
- 下一步：真机发布后在实机手机回归检查首局选角、双打布局、Final 过门结算与 7 图图册滑页手感。
