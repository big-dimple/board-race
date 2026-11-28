# Board Race 开发交接

- **当前工作包**: 四原型流体水花重构 + Avatar Metkayina 水上部族雾桥与全赛道门美学升级

## 已完成与实测结果
- **四原型流体水花与入水潜隐 (`Phase 5`)**：[`src/water/spray.ts`](../src/water/spray.ts)、[`src/game/boat.ts`](../src/game/boat.ts) 与 [`src/contracts.ts`](../src/contracts.ts) 将原有硬水滴重构为接入 `OceanField` `uTN`（6 阶 fBm + 3 阶 Worley）的四类流体原型（海雾 `KIND_MIST`、撕裂水鞭 `KIND_STREAK`、水珠 `KIND_BEAD`、各向异性拉伸扇形水羽 `KIND_PLUME`），并实现双向船舷水花、随转弯强度削浪起扇、贴波沸腾圈着水体积，以及 `setSubmersion()` 水下切镜隐没。
- **Metkayina 水上部族全赛道重构 (`Phase 6`)**：新增 [`src/game/tribalCourseArt.ts`](../src/game/tribalCourseArt.ts) 并在 [`src/game/course.ts`](../src/game/course.ts) 与 [`src/main.ts`](../src/main.ts) 接入 `setOceanField()` 与 `warmup()`，完成：
  - 起点龙门顶部镂空鲸骨皇冠拱、中心灵珠、双侧浮木底座护套与迎风丝绸长帆（0 新增 `CanvasTexture`，保持 `START_GANTRY_PILLAR_RADIUS_M = 2.1`）；
  - 漂流木藤筏+贝壳灯笼海礁浮标（完整保留鸭子气球、描边及 `BUOY_HIT_RADIUS = 2.2`）；
  - Pandora 灵流雾桥（`uTN` + `uTCau` 焦散丝 + 有机双波流 + 贴波垂丝水幕帘 + 柔和生物藤脉栏杆）；
  - 7 组飞跃圣礁拱门（曲线浮木主柱、鲸骨穹顶肋条、背光 Reef-Silk 长幡与细分曼陀罗准星环）；
  - 终点 `final-station` 青金双螺旋能量柱、贴波焦散祭环与 28 枚飘升 `Atokirina` 灵种粒；
  - 同步清理 `course.ts` 遗留废弃浮标纹理与材质死代码（`makeStripeTexture`、`makeFlightLockTexture`、`makeStripeToon`、`checkpointConeMat`）。
- **实测验证**：
  - `npx tsc --noEmit && npm run build` 0 报错通过（`122` 模块，`585ms`）；
  - `npm run verify:smoke`（`desktop frameMs=11.41ms`, `mobile frameMs=8.90ms`, 全部 finale/honors/surface honor 断言通过）、`npm run verify:collision`、`npm run verify:team` 全量 `exit 0`；
  - Windows Edge NVIDIA GTX 1050 Ti（D3D11 WebGL2）全 11 个场景 + live 实跑截图实拍目检通过（`renderMs` 2.64ms–6.06ms，0 `pageerror` / 0 有效 Shader 告警）。

## 遗留风险与唯一后续
- 浏览器自动化仍基于 WSL Chromium/SwiftShader 与 Windows Edge 桌面硬件 GPU，**实体手机（OnePlus 15 Chrome / iOS Safari）实机帧率、安全区与长时发热**待实机线上回归确认。
