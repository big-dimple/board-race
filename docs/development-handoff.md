# Board Race 开发交接

- **基准提交**: `98010e0`（`main`）
- **当前工作包**: 赛艇 3D 车手人体/头盔/着色器/动力学重塑（去积木化、无五官封闭头盔）

## 已完成与实测结果
- **PBR-cel 涂装与虹膜镜片着色器**：[`src/cel/toonMaterial.ts`](../src/cel/toonMaterial.ts) 导出共享环境 uniform；[`src/game/riderMaterial.ts`](../src/game/riderMaterial.ts) 实现全员共享的单材质衣料/盔壳（光滑半兰伯特 + GGX + 清漆 + 湿润 + 水下焦散 + `fwidth()` 锐利 V 字标与 2×2 碳纤编织）与全景虹膜反射镜片。
- **连续解剖学人体与 11 环风洞头盔**：[`src/game/riderMesh.ts`](../src/game/riderMesh.ts) 移除所有方块/独立球体与 `noInk`，改为 6 角色差异体格的连续索引放样体（躯干驼峰护颈、一体肩臂前臂收窄握把曲指、大腿膝盖小腿与流线短靴）；[`src/game/helmet.ts`](../src/game/helmet.ts) 升级为 11 环颌线坡度头盔与贴合镜片。
- **活人动力学与轮廓平衡**：[`src/game/rider.ts`](../src/game/rider.ts) 新增过弯骨盆内挂与上身进弯转向、垂荡吸波膝髋缓冲（基于 `boat.position.y` 差分）、高速气动伏低、全速域错相呼吸微动与脚踝踩踏补偿；反壳描边收敛至 `0.48`。
- **实测验证**：`tsc --noEmit && npm run build`（121 模块，497ms）、`npm run verify:rider`（全 6 位车手桌面/移动多视口 `rider diagnostic: OK`）、`npm run verify:team`、`npm run verify:smoke`（`calls=740`, `triangles=244506`, `frameMs=9.66ms`）与 Windows Edge D3D11 WebGL2 全部 11 张近景/追尾截图目检通过（`0` Errors，`raceStraight frameMs=9.71ms`）。

## 遗留风险与唯一后续
- 浏览器测试仍为 WSL Chromium/SwiftShader 与 Windows Edge 硬件渲染，**实体手机（OnePlus 15 Chrome / iOS Safari）实机帧率、安全区、触控热区与发热表现**仍为 `pending`。
- 下一步：真机发布上线后在实体手机核对近景车手渲染清晰度与全程满帧表现。
