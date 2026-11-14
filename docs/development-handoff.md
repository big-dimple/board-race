# Board Race 开发交接

## 当前工作：手机竖屏适配

- 本次工作基于 `ab72bf69cae445df466c9cd204dba9fda96ce5dc`，在独立目录实现。竖屏不再阻止开赛：保留左侧转向、右侧漂移/刹车及飞行；旋转、失焦和取消触摸时清理输入。
- 镜头、选角、赛中 HUD、排行榜、回放、荣誉墙和 Final 分别适配窄屏及安全区，手机回放限制渲染倍率。桌面和横屏保留既有交互。
- 构建版本标记：普通本地构建为 `dev`；Cloudflare Pages 提供有效的 `CF_PAGES_COMMIT_SHA` 时采用该值；显式的非 `dev` `VITE_GIT_SHA` 优先。

## 已验证

- `npm run build`、`npm run verify:smoke`（桌面及 844×390 横屏）、`npm run verify:portrait`、`npm run verify:portrait-overlays`、`npm run verify:team`、`npm run verify:audio` 通过。移动回归覆盖 320×568、360×640、390×844、430×932，真实 Chromium/WebGL2 软件渲染、双指组合操作、方向切换、安全区、HUD、回放和荣誉墙；另外检查桌面与横屏覆盖层。音频测试可用 `CHROME_PATH` 指定本机浏览器。
- 这些是 Windows Edge/Chromium 的浏览器模拟，安全区部分通过测试注入，**不是实体手机验收**；截图预览只做了组件级检查，未恢复退休入口。截图与机器可读结果在本地忽略目录 `shots/`，不进入仓库。
- `npm audit --omit=dev` 为 0；完整开发依赖审计目前有 2 个 high 项。不要将开发服务器暴露给不可信网络；升级工具链需要单独验证。

## 待跟进

- 需要实体手机，尤其 OnePlus 15 Chrome，以及 iOS Safari：核查安全区、触控手感、方向传感器、真实 GPU 性能、发热和浏览器系统栏。模拟测试不能替代这些结果。
- 既有 Final 入口问题仍需用户硬刷新后提供 console 证据：查看 `[race] Final portal seatbelt` 与 `finale=`。此前修复已进入原基线，不能把本次竖屏测试视为该问题的实体设备复验。
- 发布后核对 CI/部署状态及线上页面 `meta[name="build-sha"]` 是否与提交一致；GitHub Pages 和 `man.hp666.cc` 的 Cloudflare Pages 是不同部署链，不能仅凭一条链成功断言另一条已更新。