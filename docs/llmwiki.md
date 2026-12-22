# Board Race AI 运行手册

状态：`current / schema-v12`

本文只记录接手代码必须知道的稳定结构和行为合同。每个任务都要完整读取本文、根目录
`AGENTS.md` 和 [`development-handoff.md`](development-handoff.md)。当前进度不写在本文；
玩家说明归 `README.md`；美术目标归 [`art-direction.md`](art-direction.md)。代码与用户最新
明确决定高于文档，发现冲突时先按真实实现修正文档。

## 一分钟恢复上下文

- Board Race 是支持桌面及手机横竖屏的 Three.js 街机赛艇游戏。主分支玩法目录只有“单人”和“双打”两项；
  未来资料片可以继续注册新条目。旧的固定分屏工位实验保留在
  `archive/team-expedition-it-takes-two`，不属于当前主分支入口。
- 单人自动前进，玩家控制转向、水面漂移 / 空中空刹，以及起飞 / 一次空中续航。
  双打复用同一条六艇竞速规则，由两名玩家各驾一艇、四名 AI 共同排名；双打仍允许用同一根
  手柄左摇杆同时给出转向和前进 / 制动方向。
- 核心循环是 `漂移到黄线 -> 松开入库 -> 在白雾入口起飞 -> 穿门 -> 落水回线`。
- 三飞完成基础资格；第七飞通过并完成 recovery 后，进入可双向穿越的 Final Station。
- `BoatInput`、60 Hz fixed-step、唯一 flight branch 和统一 boat transform 是最重要的跨模块合同。
- 双打在选角前固定左右席位：设备、屏幕侧与船 id 在入座后保持不变；每席消费完整且独立的
  `BoatInput`，镜头跟随当前仍存活的玩家。玩家淘汰不会自动结束另一席，淘汰席转入独立互动边沿。
- 本地修改、已推送、Actions 成功和 Pages 已更新是不同状态。常规发布只负责构建、冒烟、
  提交和普通推送，不等待或比对远端 SHA。

## 事实归属

| 事实 | 权威位置 |
| --- | --- |
| 玩家控制与可见玩法 | `README.md` |
| 跨模块类型和状态 | `src/contracts.ts` |
| 船与飞行物理 | `src/game/boat.ts` |
| 路线、门和视觉分支 | `src/game/course.ts`、`src/game/tribalCourseArt.ts` |
| 流体水花与着水涌浪 | `src/water/spray.ts` |
| 比赛生命周期、失败、排名与玩家淘汰 | `src/game/race.ts` |
| 导弹造型、轨迹、全息准星与爆炸 | `src/game/missileArt.ts`、`src/game/tacticalReticle.ts`、`src/game/missileBlast.ts` |
| 双打淘汰后的支援 / 浪花互动 | `src/game/duoInteraction.ts` |
| 荣誉目标、账本与稳定 id | `src/game/honors.ts` |
| 本地设备入座与双席输入 | `src/core/localMultiplayerInput.ts` |
| 玩法目录、选角与 HUD | `src/hud/driverSelect.ts`、`src/hud/kickstartGuide.ts`、`src/hud/hud.ts`、`src/hud/missileLaunchArt.ts`、`src/hud/teamExperience.ts`、`src/hud/honorHighlights.ts`、`src/hud/duoViewportHud.ts` |
| 实操新手引导策略 | `src/game/drivingCoach.ts`、`src/game/pcControlPrimer.ts` |
| 存档、荣誉统计和迁移 | `src/game/records.ts` |
| 当前任务进度 | `docs/development-handoff.md` |
| 稳定美术方向 | `docs/art-direction.md` |

不要再维护一份重复正文的 knowledge map。摘要文档只指向 owner，不复制参数和当前状态。

## 核心玩法合同

### 漂移、库存与飞行

1. 水面达到速度门槛后按住漂移才累积 `boostCharge`；达到黄线后松开才存入飞行格。
2. 库存上限只由 `MAX_FLIGHT_CHARGES` 定义，Boat、HUD、提示、音频和测试共同消费它。
3. 满仓仍结算正常水面 BOOST。起飞消耗一格；每次飞行最多再消耗一格续航一次。
   下降段首次触水后（`flightWaterContact`，phase 尚未交还 surface 的窗口）再按起飞键必须
   开始新一飞，绝不按本次飞行的续航计；未触水的巡航/下降段按起飞键仍是续航。
4. 穿门只计分并进入下降，不清位置、水平速度、船头或 yaw。
5. 普通落水同帧把仍按住的空刹交给水面漂移，只从该帧开始蓄力。Final arm 后 Shift
   是不蓄力的回港刹车，这是唯一例外。

### 路线所有权

- 视觉语法是绿色水面主线、升空入口、白雾飞行分支、白雾 recovery、再交回绿色主线。
- 同一时刻最多一个 active flight branch。通过门、下降和首次触水都不自动转交所有权；
  authored recovery 完成后才交回 surface。
- 玩家用保留库存接受下一飞时，新分支可在同一 fixed-step 原子接管；旧分支必须退场，
  但不得移动船或清速度。
- 连续水面运动围绕上一帧接受的 spline 区域投影，不能在折返赛道跳到空间上更近的另一段。
- 飞行端到端验证必须从过门跑到下降、落水和 handoff，不能用 teleport 冒充恢复。

### 失败与 Final

- `gate / gate_left / gate_right` 都向玩家显示“撞柱”；左右偏差只作为次级数字证据。
  真实柱体接触分两级：擦到弯道内侧门柱（`gateBendInnerSide` 由门位局部弯曲方向判定），
  或反弹横向投影 0.5s 仍留在白雾航道硬边界内且反弹速度 ≤ `SPARED_MAX_BOUNCE_SPEED`
  （24 m/s；门洞进近 42-50 m/s、反弹 0.72x，普通撞击必然超阈）的弱反弹接触记 `spared`
  ——本次飞行尝试照常失败、不淘汰，但**撞击物理不豁免**：所有柱体接触都有翻滚 +
  上抛 + 水花（spared 为轻档 vy 6.5/翻滚 1.0s/24 粒，深撞维持原弹球倒摔 vy 9.5/
  翻滚 1.25s/反转速度 + 淘汰），spared 船翻滚落水后按 AI 同款
  `recoverFailedFlightRoute` 下一圈重试，表现层打出「身残志坚」逐字喜剧字幕
  （`hud-grit` 底部中央电影字幕卡，见 HUD 节）；只有深撞柱心被弹出航道的接触维持
  原弹球倒摔 + 淘汰流程。`SPARED_MAX_BOUNCE_SPEED` 的存在就是让"大难不死"回到
  低概率：上一版纯几何 spared 把几乎全部接触判成不淘汰，撞击感被阉割。
- `corridor`、`landing`、`no_launch`、`off_course` 和 `wrong_way` 保持各自语义，不能伪造门号。
- 飞行 corridor 不是即死线：越界深度与持续时间合成连续 danger（0..1），同一数值驱动
  雾道撕裂、风推离航道、姿态扰动、失速下沉与警报；danger 到 1 才判负。贴边有回正窗口，
  深度越过硬边界立即判负；判定、物理和表现共用这一条危险曲线。横向外抛航线（第五飞）入口
  带数据级扩边 `corridorEntranceFlareM → corridorEntranceFlareToU` 线性淡出：mouth 处有效
  半宽加大、弯外绕入不积累危险，淡出点之后的航道与门前漏斗保持精确原值，硬边界/时长常量不变。
- 水面越过主线硬边后立即显示 `off_course` 警告，只有持续 15 秒未回线才判负；回线衰减平滑进行。
  `wrong_way`（逆向行驶）采用成熟商业大作标准，同样具备 15 秒纠偏窗口与 HUD 动态倒计时警报（`⚠️ 逆向行驶 · 请掉头 (Xs)`），掉头回正后平滑衰减恢复。
- 第七飞计分后路线失败永久退休，但该飞 recovery 仍完整播放。`冲线资格` 与 `排名资格` 是两个判定，
  不可混用：
  - **冲线资格是成就**：一艇只要完整清过一整套 `flightRoutes`（`flightsCleared >= routeCount`），
    就拿到穿过 swept Final portal 的资格，之后**随时可冲，也允许继续飞**——不再要求停在
    `flightsCleared % routeCount === 0` 的集合边界上（那样清掉第八门就会把刚到手的门关死）。
    物理门线本身不授予未合格船终局资格。
  - **武装与包络合同**：`main.ts` 在 `race.update(dt)` 前执行 `race.armFinale()` 与
    `course.armFinalStation()`（消除第 7 飞落水过线 1 帧空窗），并于步后消费 UI 脉冲；Final
    龙门通过宽度为水面半宽 `15m` / 空中 `16.5m` / 错失邻域 `14m`（覆盖外柱擦边与浪谷）；`race.update()`
    晋升任意合法未淘汰完赛人类席位。
  - **跨越判定覆盖碰撞修正步**：主循环先跑 `race.update` 的 swept 平面测试、后结算艇艇/门柱
    分离修正；修正把已资格船推过门线时，在 `syncCollisionCorrections` 重定追踪前通过 `crossFinalStation`
    与 `finalPortalBeyondGate` 补测并结算，避免越线被修正吞掉。传送级跳跃越线仍不结算。
  - **漏扫兜底**：armed+资格船位于门面近侧（≤14m）且横向处于龙门有效宽内时，swept 漏记或跨线修正均会按穿过结算并由 `finalWidePillarSkimCase` 回归守门。传送跳仍不结算。
  - **排名资格与实时名次**：未完赛车手在赛道上的实时名次完全由物理距离 `progress` 决定；被对手超越即如实落后。
    完成 7 飞授予穿过 Final portal 冲线结算资格，但不会在未冲线前直接瞬移超车。冲线后按精准 `finishTime` 结算。
- **合格不等于被锁死**。清完一整套后，该艇保留正常的飞行航道、起飞提示与起跳判定，想飞就飞、
  想冲门就冲门；只是不再被强制塞进航线——它在水面开过起飞区却没电池时，不再吃 `no_launch`
  失败（`Course` 只对未合格船保留这条惩罚）。
- Final 激活期间主玩家只暂停危险计时与失败判定，**门与圈的记账照常运行**。跳过记账会让圈窗口
  在没有门数记录的情况下关闭、整圈作废，玩家冲线第一却在继续比赛后凭空少一整圈掉到末位；
  距离也照常随船累计，名次保护交给上面的 contender 闩锁，不靠冻结进度。合格选手仍使用
  亚帧 crossing time 排名，已完赛车手继续保留实体和碰撞。
- Final 回港刹车不能触发漂移、BOOST、飞行库存变化、倒车或额外反馈。
- 起飞判负规则必须向玩家显式表达（教学只加表现，不改输入、物理或判定）：
  水面引导线在起飞窗口段以 FLIGHT_ROUTE_MARKER_COLOR 变色带标出，带尽头对齐
  `gateUs[0] − FLIGHT_GATE_BYPASS_U` 死线，不再画到 exitU+8；持电且处于 attempt span
  内时 HUD 横幅倒数死线（≤30m 升级为警示档，无电不提醒——无电另有电池提示卡；
  **移动端不倒数死线**：小屏上该横幅与偏离航线/航道警告共用同一槽位互相跳变，
  被视为骚扰，doomed 起跳沿提示卡与空中 orphan 横幅各端保留）；空中 route idle
  时分档提示：span 可达但横向出雾为 orphan「飞回雾道内」（soft），
  飞过 span、航程够不到 span 或偏出硬边界为 doomed「这一飞无法过门」（hard，只走
  共享警示横幅 + 电源面板 flight-alert，不弹提示卡）。早飞可达性按巡航速度规划（floor 22 m/s），
  不用起跳瞬间的水面速度，避免把正常早飞误报成 doomed。合格船（`flightsCleared >= 7`）
  不再产生任何起飞判负提示。

### 双打

- 双打运行同一个 `Race`、`Boat`、`Course` 和 AI 管线：六名实体竞速者中前两名是玩家、后四名是 AI。
  不另造一套“合作进度”或虚假的分屏排名；所有进度、碰撞、飞行和 Final 结算仍来自同一条 world transform。
- 选角前先入座。`keyboard-left` / `keyboard-right` 与 `gamepad:index` 是独立设备；一旦声明左 / 右，
  `PlayerSeat` 的 `side`、`deviceId`、`racerId` 和 `driverId` 在本局保持不变。
- 每席完整读取 `BoatInput`。双打水面默认自动前进；方向向量中的 X 轴转向、Y 轴前进 / 制动倒车，
  中立向量回到前进基线。空中仍使用同一席的漂移键空刹和独立起飞 edge。
- 任一席达到三飞资格时，双打只记录该席资格并继续同一场竞速，不启动单人使用的全局 medal freeze；
  单人资格仪式保持原有行为，避免一名玩家的进度暂停另一名玩家。
- 若一名玩家飞行失败，`Race.eliminatePlayer()` 只标记该席并把 guidance、镜头和 Final 责任提升给幸存者。
  两名玩家都淘汰才进入 `defeated`。淘汰席的分屏镜头默认追拍幸存者；当淘汰席发射飞毛腿导弹时，淘汰屏立刻切为
  导弹追踪第一视角（追随 45m/s 飞行的草绿/深红战斗部飞毛腿导弹，90% 致命命中并定格特写目标 720° 腾空旋转），
  随后平滑切回跟随幸存者；同时通过 `DuoInteractionController` 获得带冷却的支援 / 浪花边沿；
  支援只在幸存者处于水面安全窗口且未满仓时补一格飞行库存，绝不注入前进速度。
- 左右席各有一套完整的表现层：左右 50/50 画面各自追拍本席，每侧各有自己的名次塔（含六人排名与本席
  高亮）、自己的电台槽、自己的提示卡（渲染在自己的半屏内）、自己的艇边仪表（漂移蓄力轨 + 已存飞行
  菱形，投影走 `setDuoSeatCameras()` 给的席相机并钳在自己那半屏内），以及自己那条独立的飞行航道。共享的只有
  同一场比赛：赛道、四个 AI、六人排名与 Final 这一个开关。表现层不许再靠"主玩家是谁"的单槽分发。
  本席的航道在任何时候都归本席：即使另一席已经激活 Final，本席正在飞的分支和 recovery 也必须完整保留。
  手柄断连会冻结双打 fixed-step，重连后必须由已入座设备产生新的确认边沿才恢复。
- 每帧的事件反馈（过门、入库、续航、空刹、落水、撞浮漂、转向预警等）按席位各跑一遍，音效与镜头冲击
  各归本席；触觉同样每席一个协调器，震到本席自己的设备上。连续总线（引擎、音乐、水声）
  按合同保持居中。
- 提示卡同样按席位发牌：飞行边沿（起跳 / 续航 / 过门 / 航线通过）双打跑两遍，飞过几飞、七飞认证、
  三飞资格这类"谁挣的"归挣到的那一席；双打互动提示（支援 / 追踪鸭 / 浪花命中）路由到**被影响的那一席**
  （目标席），只有"互动被拒绝"才回到按键的那一席。凡是走 `showTransientNotice` 的提示都必须显式带
  `lane`，缺省值会把右席的新闻画到左半屏。
- 互动、目标命中、超车、飞行通过、逆风回航和清洁航线都写入 `HonorLedger`。赛后
  `HonorHighlights` 先播放一项 `PLAY OF THE RUN`，再展示最多四张荣誉卡、六人名次与总分；
  `RaceResultEnvelope` 使用 `board-race-race-result/v1`，可直接作为未来联网结算 DTO。
- 旧 `TeamExpedition` 工位流程只作为兼容代码留在封存分支 `archive/team-expedition-it-takes-two`，
  主分支入口、排名和记录不再依赖它。

## 输入、浏览器与生命周期

```text
玩法目录 -> 单人 -> READY -> opening -> countdown -> racing
       -> medal freeze -> resume countdown -> same run
       -> defeated -> highlight replay -> focused failure review -> honor wall -> retry / READY
       -> Final Station -> frozen finale -> auto honor review -> next-round countdown / retry / 玩法目录

玩法目录 -> 双打 -> 按键入座 -> 双席选角 -> opening -> countdown -> racing
       -> one-seat eliminated -> surviving-seat guidance + interaction edges
       -> both eliminated -> focused failure review -> high-light review -> same lineup retry / 玩法目录
```

- 键盘、手柄和移动输入最终合并为一个 `BoatInput`。一次性动作只接受首个 keydown；
  steering/drift 等持续动作允许 repeat 恢复 held state。
- 双打不合并设备。`keyboard-left`、`keyboard-right` 和每个 `gamepad:index` 都是独立设备；
  入座时按左 / 右声明席位。左区使用 `W/S + A/D + Left Shift + Space`，淘汰后 `Q/E`；右区使用
  `ArrowUp/Down/Left/Right + RightShift + NumpadEnter`，淘汰后 `U/O`。手柄左摇杆 X 轴负责转向、
  Y 轴负责前进 / 制动倒车，斜向同时生效；十字键上下作为数字输入备用，不读取 RT/LT。A、B、Y、Start
  分别承担确认 / 起飞、返回 / 支援、浪花互动和暂停。菜单边沿与物理 hold 分开，repeat 不造飞行 edge。
- 双打采用左右 50/50 独立追拍：左屏只跟左席、右屏只跟右席；每侧保留自己的船、路线和状态读数。
  一席淘汰后该侧保留 OUT / 互动提示，幸存者仍在另一侧继续比赛。手机保留单人触控方案，
  不强迫小屏同时管理两套方向键。暂停、页面隐藏或已占座设备断开时，fixed-step 和计时一起冻结，
  恢复时清边沿；结算层保留结果，确认重开同一席位配置，返回才退出到玩法目录。
- 页面隐藏和系统 UI 冻结模拟。旋转不阻断游戏，但会释放移动端持有与待消费边沿并重新校准已授权体感；恢复时不能让物理仍按住的 Shift 永久失效。
- iOS AudioContext 存在第三态 `interrupted`（来电 / Siri / 闹钟 / 其他 App 抢占音频会话）：
  `resume()` 对非 running 态统一尝试恢复；resume promise 永不 settle 时有看门狗释放重试守卫；
  页面可见且未处于刻意静音契约时每 2s 自愈重试。页面隐藏 → 恢复后保持静音、直到显式手势
  resume 仍是刻意契约（`expectSilentUntilResume` 门挡自愈）。
- 手机默认使用左侧触控方向区；比赛界面不显示体感切换按钮，右手漂移和飞行触区保持在右侧。
  竖屏触控簇随可用高度和安全区上抬，仍保持左右手归属、清晰触点和互不重叠。
- READY 选角页的雷达标题为“选手能力对比”，副说明明确它只影响本局手感，不承担输入。
- Safari 缩放抑制只在横屏或竖屏活跃游戏控制层生效，选角和资料片继续由浏览器拥有手势，不加
  viewport 锁、全局 touchmove 取消或缩放重置：捏合由 `gesturestart/gesturechange` 取消；
  双击缩放在 iOS WebKit 不产生 gesture 事件，改由控制层取消 400ms 窗口内第二次轻点的
  `touchstart/touchend` 默认行为，PointerEvent 所有权不动，按住中的转向/漂移指针不被清理。
- 控制层注册若被 WebView 拒绝（`setPointerCapture` 抛错），元素级 `pointerup` 可能永远不到；
  window 级 `pointerup/pointercancel` 兜底从持有表删除该 pointerId，只释放已真正结束的指针，
  不能让物理仍按住的漂移/转向掉线。
- Fullscreen 只由真实 GO、READY 全屏按钮或后续真实控制手势请求。iPhone 不支持时保持浏览器托管形态，
  不伪造全屏；READY 全屏按钮是大触点引导（图标 + 「全屏体验」 + 「隐藏地址栏」小字，呼吸光引导、
  reduced-motion 下静止），桌面锚选角层右下角，移动端落在垫高的页脚带内、不遮选手信息。仅当全屏
  可获得且本会话从未成功进入时显示——不支持/被拒/已成功进入过一次后自隐；GO 每局仍以自己的真实
  手势请求全屏，按钮消失不影响再进全屏。截图预览、结算和 dossier 必须隐藏并释放移动控制。
- READY 桌面、手机横屏和手机竖屏各有适配布局；竖屏窄栏用四行能力值取代重叠的雷达轴标签，仍可选择全部选手。桌面相机冻结。
- 单人手机竖屏随画幅连续调整追拍、开场及回放相机距离和视野，保持中央赛道与船可见；
  有库存、尚未取得 Final 资格并接近入口，或已接管飞行分支且仍在过门前时，追拍镜头沿该玩家实际拥有的飞行曲线平滑预瞄，
  过门、失败或不满足条件后平滑归位。它只改相机，不改输入、路线所有权、物理或统一世界变换；
  桌面、手机横屏及双打分屏沿用原构图。赛后回放暂停 governor 时，手机绘制倍率上限为 2×，
  桌面上限仍为 3×，避免高 DPR 手机触发过量 render target 分配。

## 教学、存档和反馈

- 首局 PC 提示只观察成功状态：按住 Shift、达到黄线、松开入库、到入口后 Space。
  移动端不显示这条 PC console。新档首次 GO 前显示可跳过的“三步上手”，选角页 `?` 可重开；
  文案跟随实际设备和手柄映射，竖屏为可滚动单列，确认边沿不得穿透到比赛。第一次真实失败可邀请完整聚光教学。
  双打在选人界面提供 `?` 操作指南，并在双席锁定就绪前呈现日式街机双席出击卡（依真实入座设备动态显示 1P/2P 巡航、漂移蓄力、起飞与淘汰后 Y/E/O 飞毛腿及 B/Q/U 电池支援键），搞清楚确认后再出击。
- 教学不能注入输入、改物理、降低难度、增加第二条路线或用提示覆盖危险信息。
- 当前存档 key 为 `board-race:challenge:v9`。迁移和导入必须清洗坏数据，localStorage
  写入失败不能阻塞当前比赛。
- 倒计时为 `3 -> 2 -> 1 -> GO`，GO 使用一次非语音合成信号。未审核的持续水声和空气
  白噪声保持关闭；碰撞、落水和触觉按真实事件、设备所有权与优先级处理。
- 双打淘汰、支援和浪花短事件按所属设备提供轻量反馈；音乐、发动机和其他连续总线保持居中。
- 强敌只能通过真实 `AIController -> BoatInput -> Boat.update` 追赶、漂移和 BOOST；禁止
  传送、假进度、碰撞免疫、玩家减速或脱离状态的循环特效。
- 正规水面路线上的 8 对 checkpoint 门浮标是基础实体障碍：水面船体接触会损失 20% 速度，
  把浮标撞飞并弹出旋转后爆开的鸭子气球；浮标落水后延迟归位，不判负、不触发碰撞电台/镜头冲击；飞行相位与
  足够高度的浪跳不触发。菱形升空入口和飞行分支 chevron 只作导航，不生成锥体、浮标或碰撞体。
  起终点门楼的左右门柱也是实体：水面船体撞上会被径向推出并弹回（慢速贴柱只分离不弹射），
  飞行相位不受影响；门柱碰撞产生位置修正时必须走 `syncCollisionCorrections` 重投影，
  不能因此吞掉或偷走圈门记账（harness `start-gantry-solid` 用例固化以上行为，
  浮漂计数仍恒为 16，门柱不是第 17 个 knockable floater）。
- 另外六个大型荣誉目标（六枚金币）由 `HonorTargetSystem` 负责
  视觉和 fixed-step 接触采样；每个目标都是水面实体浮标，根节点贴着实时浪高，由浮筒、泡沫圈、
  信号桅杆和实心徽记组成。金币使用锯齿外轮廓、双层轮缘、双面罗盘压印和局部铸造高光，
  绝不伪装成升空菱形或隐藏资源站；只放在离开起终点缓冲区的中段水面扇区。它们不直接改写 Boat 的世界变换、
  飞行库存或路线真相。命中半径内再区分 `center` / `edge`，两种精度都只写入对应稳定荣誉 id；
  每个目标对每名赛车手只记一次，事件进入预分配的金币爆发池。人类命中再触发一次金币音效
  （非谐分音 struck-metal，带通扫频噪声瞬态）和短正向 FOV pop；AI 命中只播世界特效，不抢玩家音频焦点。
  玩家在 `COIN_STREAK_WINDOW` 秒内连续拾取金币会进入 `target.coin` 的连击阶梯，基础分值
  `+` 连击步长 × `COIN_STREAK_BONUS`，上限 `COIN_STREAK_MAX` 步；音效分音按大三度/步升调，
  相机让位随连击步长增强。连击不影响飞行库存、BOOST 或路线。金币拾取不再弹任何提示卡
  （用户裁决：太突兀）：反馈 = 双音拾取音效 + 预分配金币爆发池 + 随连击增强的 FOV pop，
  荣誉照常入 `HonorLedger`。鸭子荣誉道具已删除——checkpoint
  浮漂已经会弹出真实鸭子气球，第二个鸭子标记只会让 `鸭鸭爆点` 提示来源含混；`target.duck` 降为历史 id。
  历史 ledger 仍保留
  `target.duck` / `target.ring` / `target.center` / `target.bell` / `target.star` / `target.crown` / `target.comet`
  旧 id 供迁移读取，但当前布局只产生 `target.coin`。

## HUD 与电台

- 单人导弹是“赛事领跑挑战”：第 2 至第 7 个水面检查点领跑者通过后，1 秒仍领先则发射。单人锁定保留渐变聚光锥和旋转勾丝，使用预分配几何、帧级更新及开局离屏预热；不创建公告牌 Canvas。右上角使用实时更新的极坐标雷达+导弹轮廓画布（`missileLaunchArt.ts`，挂载首帧同步绘制，不重绘赛道），竖屏使用紧凑画中画并与危险警告、锁定字幕、控制区避让，发射画中画出现时抑制同事件的重复冲击卡，不隐藏其他危险信息。双人淘汰席的 PC 导弹追拍与原锁定表现独立保留。
- 导弹被规避（单人凌空/漂移诱爆、双打背刺豁免）必须在脱靶点水面上呈现爆炸：预分配爆炸池
  （火球+烟团+水面冲击环，`missileBlast.ts`）配爆炸音效（`audio.explosion()`），物理冲击仍走
  `applyScudNearMiss`；被躲掉的导弹绝不静默消失——爆炸视效和爆炸声是同一个互动反馈。
- 导弹直击命中（单人吃弹/借刀炸人、双打背刺）在命中点水面引爆同一爆炸池（落点坐在真实浪高上），
  船从水波里被炸飞（`applyScudHit` 弹跳 + 翻滚 + 同级水柱），同样配爆炸音效；爆炸声主体必须含
  手机扬声器可闻的中频成分（`explosion()` 五声部：次低音 + 失谐 saw 主体 + 高频 crack + 带通
  火球 + 回声尾），不能只靠次低音。
- 爆炸声按听者空间门控：`explosion(x, z, seat)` 取该席相机的水平位置与前向作听者，爆点进入画面
  视锥（半锥约 ±58°）且 150m 内按距离衰减才发声，32m 近身半径内任意方向保留（覆盖"就在身后"），
  其余方位整段静默并返回 level 0；调用方用返回的 level 同步门控配套水花与镜头冲击。爆炸视效池
  不受门控影响，远处仍可远观；飞弹发射警报保持全场景广播。

- READY 选角标题固定为 `别懵逼，选最强`。模式目录只显示 `单人` 和 `双打`；双打入口固定带
  `PC 双打` 标注，触屏主设备（coarse pointer）点双打只提示需要键盘/手柄，不进入左右入座；
  双打先显示左右入座，再显示两张大幅选手卡。开场身份牌显示中文玩梗名；两位女选手还显示
  `女将` 标签，3D 追拍分别以尾翼导流盔（青）与越野帽檐盔（橙金）维持与立绘一致的远景辨识。
- Race radio 是一个 `RadioDirector` 单槽，危险和动作指导优先。高优先级出现时阅读时钟暂停，
  active notice 的 DOM、revision、`.on` 和 CSS 动画位置保持不变，仅隐藏并暂停；解除阻断后
  继续同一次呈现和剩余阅读时间，不能重跑入场或叠多个 timer。
- 只有尚未掌握 `drivingCoach.progress.mastery.airBrakedInTurn` 的玩家会收到 Gemini 空刹技巧，
  且一次页面会话中最多真正显示一次；retry 或新回合不重播，掌握后 fresh GO 不再入队。
- 首次有飞弹瞄准本档玩家时，屏幕最右缘竖向提示「飞弹专打第一名 · 入弯漂移/凌空可诱爆」；
  见识标记持久化在 `coach.knowledge.missileThreat`，每个存档档案只播一次，retry/新回合不重播。
  横屏移动广播使用头像与右侧等宽平衡轨，让 copy / body 几何中心对齐整张卡片；
  竖屏广播收在左侧排名列，起飞提示放在右侧独立列。正文允许自然换行、不溢出，
  并避开中央航线和全部触控热区。
- 艇边飞行库存和计时轨不能盖住车手。桌面根据车手投影选择相反一侧；横屏手机使用固定
  的右上安全通道，竖屏靠船右侧并夹在中段安全区域；均避开底部触控。
- 手机竖屏将危险警示和短时动作反馈分开到上下信息带；反馈出现期间名次塔标题/行短暂让位，
  顶栏名次保留；警示期间资格标签让位，警示消失后恢复。电台仍按原阻塞与恢复生命周期管理。
- 空中续航反馈不显示全屏闪白或速度线。桌面在船体上方的主视线中居中；横屏手机使用独立
  规则适度上移但仍留在主视线内，并避开船体、车手、门、紧急飞行航线和触控区，不能复用
  艇边库存的右上安全通道。
- 起飞 / 续航动作窗口复用同一张一次性提示卡，不新增教程层：桌面提示明确本飞最多使用两格，
  即起飞一格、续航一格；横屏手机使用右侧紧凑卡，竖屏使用排名栈下方的紧凑卡，完整规则仍在“续”按钮的无障碍
  说明。提示卡按 `drivingCoach.mastery` 静默——`launched` / `extendedFlight` 掌握后对应提示
  不再出现。空中续航用完后再次按起飞键会弹出同卡片的 spent 形态，明示“每飞限续 1 次”，
  不能让玩家读成按键失灵。
- 比赛短通知按 `data-kind` 分别避让中央动作区：起飞、路线完成（1/2/3 飞里程碑）
  和优秀锁定留在船体、车手、门与紧急航线上方；`gate` 过门卡与 `flight-pass`
  已删除（原 `flight-pass` 桌面右上紧凑形态随之取消）；禁止用全局偏移统一搬动。
- 「身残志坚」字幕（放过撞柱的喜剧反馈）逐字蹦出：毛笔展示字（自托管 6 字形
  Ma Shan Zheng 子集 身残志坚撞柱 + 系统楷体栈回落）、底部中央电影字幕卡——
  半透明羽化墨带底衬（峰值约 0.5 不透明度，桌面贴底部约 10%、移动端约 26%
  且带宽封 40vw 不遮触控键）+ 宣纸米白渐变题字 + 暖金柔晕，与 HUD 漫画
  语言一致；上方朱红毛笔「撞柱」主 kicker（用户点名要有气势）+
  米白「大难不死」副题，「命硬」朱红印章作为题字行 flex 尾项（绝不压坚）；
  逐字重砸 stagger 0.14s 配墨爆闪光与整卡冲击震颤，总时长 3.4s，
  双打整卡按席归半屏中轴；结果层/勋章/复盘/
  finale/高光出现时抑制；`prefers-reduced-motion` 四字静态同显。
- 语义冲击的两侧受光条带由 HUD CSS 所有；横屏粗指针端只使用更细条带，桌面宽度及颜色、数量、
  覆盖、透明度、动画和触发节奏保持不变。后处理 polar wind streak 与 air-brake bands 是独立效果。
  夜间由 `PostPipeline.setNightBlend` 写入 `uNight`：风速线增益约减半并转冷银蓝，白天行为不变。
- 同一时刻只允许一个教育提示；碰撞、路线危险、勋章和 Final 表现拥有更高优先级。
- 通知去重规则：单人超车 / 被超只走 `.hud-battle` 卡，电台不再为同一事件二次播报
  （双打席位电台保留）；被高优先级顶掉的短通知静默丢弃，不做 0.35s 残影回放；
  GO、三飞 / 七飞认证、撞柱与 final-ready 属长留通知，时长大于普通战术播报。桌面
  紧凑电台卡宽度必须容纳最长撞柱文案不换行。
- 移动端提示瘦身（粗指针端合同）：`gate`（门标判定）、`flight-pass`（第 4 飞起
  航段达成）与金币拾取卡整族静默，`route-clear` 只保留第 1/2/3 飞里程碑——过门
  与进阶信息仍由 `route-clear`、FLIGHT 计数与电台承担；桌面除金币卡外全量不变。
  反跳变：移动端非 critical 卡（priority < 85）最短驻留 0.85s，驻留期内高优先卡
  只排队不抢占；非 critical 弹出**跨通道全局间隔 1.2s**（冲击卡与超车 / 被超
  战斗卡共享同一预算，间隔内到达的丢弃或排队）；split-delta toast 移动端不弹
  （名次塔已有差距读数）。critical（priority ≥ 85，现仅 excellent 锁定）保留立即
  抢占。任何过滤不得删除危险信息。
- 以下庆祝/判负提示卡全端删除（用户裁决，信息由横幅或电台承担）：doomed 起跳
  「偏离起飞区」提示卡（doomed 判负只走共享警示横幅）、第七飞 route-clear
  「七飞全满贯」卡、Final arm 的「七飞完成 · 航线解除」卡——庆祝beat由电台
  与勋章/终点仪式接管，避免连续中央庆祝卡。起飞 spool 提示卡保留。
- 导弹 pip 激活期间独占右上角：艇边仪表（hud-driver-power）与起飞提示卡
  （hud-flight-prompt）必须让位（根级 `missile-pip-on`），任何卡片不得与
  发射画面重叠。
- 电台文案池化：GO / 超车 / 被超 / 三飞 / 七飞 / 空刹技巧各持多条人味文案按序轮换，
  碰撞台词按车手 mood 保留「接触 / 碰撞」关键词（碰撞专项诊断用正则断言）；轮换
  只改文案，dedup key、speaker、priority、duration 与 sessionKey 结构不变。
- 赛后结果是严格串行的冻结层：失败（淘汰/撞毁）发生时先自动播放真正的【高光时刻（PLAY OF THE RUN // 精彩视频回放）】，通过商业大作级多机位镜头（贴地低机位弯心追焦、无人机大俯冲子弹时间慢镜定格回旋、前置广角高速掠影）、变速升降格（Speed Ramping）、电竞赛事级视频播放器（4K 60FPS REC 指示、时间轴拖拽条、动态音波 EQ、慢镜特效与动作荣耀横幅）烘托本局最精彩的起飞/贴弯/破空时刻；回放结束或跳过进入失败回顾（带具体原因、米数 / 高度证据和操作建议），确认后进入【成就墙】（`HonorHighlights`）。成功结果先由 `FinaleOverlay` 播放七飞认证，确认后挂载【成就墙】。两层不会同时可见，荣誉计时也不会在终点演出期间偷跑。两个结果阶段都隐藏比赛 HUD、名次塔、混音与移动控制；成就墙使用不透底舞台，不让比赛画面与赛后信息混层。成就墙播放一项 `PLAY OF THE RUN` 最佳成就，切入最多四张可选荣誉卡、六人名次条、本局总分与累计 `honorScore`。最终冲线在 `HonorLedger` 写入稳定 id `finale.captain`，并由 `RecordsStore.recordHonors()` 同步到历史 `honors` 与 `honorScore`。
- 回放进度条支持点击、触控 / 鼠标拖拽和键盘方向键、Home / End；拖动期间暂停，松开后恢复原播放状态，手动定位到末尾保持暂停并可回拖，只有自然播放结束才自动进入复盘。取消、失焦、捕获丢失或隐藏时清除持有；聚焦控件的按键不能透传为全局跳过。
  失败回顾选择“不用引导”、Escape 或手柄返回时，先关闭提示并按原结果路径结算荣誉；同帧不得继续执行比赛表现或音频分支。复盘中隐藏残留赛中警报，比赛内危险警报不受影响。
- 成功结算是**不打断的自动流程**，点击只是加速：七飞认证在可读后（`FINALE_MIN_READ_S`）启动 5 秒倒计时，
  到点自己走进成就墙；成就墙结算后再启动 5 秒可见倒计时，自己调用继续回调回到同一场比赛。
  两个倒计时都必须在按钮上显示剩余秒数，玩家也可以立刻点掉。"神秘资料片"和"预览截图"**冻结并重置**
  认证页的倒计时——它们是主动阅读，不能让玩家回来时发现窗口已经烧完；成就墙播放期间不接受这类分支。
  认证页另有"直接下一轮"：老手一键跳过资料片与成就墙，直接走 `startNextRaceRound()`。
- 成就墙的出口按**进入方式**区分：倒计时把它推上台时（`autoEntered`）这场比赛还没结束，只保留
  "游戏尚未结束"倒计时按钮，"再来一局"和"玩法目录"必须隐藏；玩家自己点进来的（以及失败结算）才保留
  这两个出口。继续动作调用 `Race.startFinalContinueCountdown()` 保留已完成飞行进度，再清理本轮荣誉账本
  和目标库存；"再来一局"才走完整 `resetRace()`，退出回到玩法目录。

## 渲染与美术合同

- 单人由主 `PostPipeline` 出屏；双打由左右各自的 `PostPipeline` 渲染后，再经
  `SplitScreenRenderer` 合成 50/50 画面。每侧的深度纹理、分辨率、天空与海面相机值都必须先切到该侧相机。
  旧 `TeamExpedition` 仍只在封存分支维护，不得重新接回主分支入口。

- 高光回放（PLAY OF THE RUN）是特写展示层：回放期间经
  `Stage.setPresentationRatioOverride(min(devicePixelRatio, 3))` 按屏幕原生密度渲染并
  暂停 governor，退出回放必须清除恢复（resetRace 与 completeHighlightVideo 两条出口），
  回放结束后不得残留高分辨率缓冲。performance 档的比赛渲染上限不受影响。
- 落水镜头不得遮住恢复路线：触水首帧就能开始漂移蓄力，`ChaseCamera` 的落水涌水只允许爬上画面
  下缘，机位保持在能读出下一弯的高度，单人与双打各席同一规则。水线位置由机位经 `lensDist` 反推，
  不靠把机位压进水面。开场破水和 `setSubmersionOverride()` 的半屏水下构图不受此约束。
- 双打追拍距离长，尾随艇会夹在镜头与本席船之间。`src/cel/viewGhost.ts` 按席位把这类艇的船身抖动淡出，
  预通道不参与淡出，所以墨线轮廓始终完整。淡出只在本席渲染前写入、渲染后清空；与本席船近到可能碰撞的艇
  保持实体，第一人称不启用。船体、车手和描边的新材质要经过 `withViewGhost()`，否则会留下悬空零件。
- 海面深度纹理、分辨率、天空与海面相机跟随值必须在渲染每一侧前切到该侧相机，不能让
  右侧预通道覆盖左侧已经使用的泡沫 / 深度真相。

- `waves.ts` 是海面唯一真相：CPU 浮力与 GPU 使用同一组八向二阶高度波（128 m 涌浪 +
  48/27/15 m 能带各拆 ±15-20° 双分量形成短峰海 + 8.5 m 船身尺度碎浪），水面保持
  `y = f(worldXZ, time)`，不再存在只由 GPU 横向位移而 CPU 无法采样的近似。近场使用完整
  波谱，短波在进入稀疏地平线网格前连续退场，远场只保留主涌浪，质量档不得改物理结果。
  相位实现是游戏手感的一部分：改动谱或相位后必须验证起步窗口（GO 后 ~5 s）不出现
  重碰撞（strength>10 会抢开场广播）。
- `ocean.ts` 仍是一张 opaque/depth-writing 海面 draw。颜色、蓝色天空反射和白帽由共享高度、
  坡度、垂直速度与曲率驱动；禁止让长涌浪法线生成缓慢移动的宽白太阳斑。浪面体积感来自太阳
  方位有向坡度（`sunSlope`）的明暗对比、背阳自遮蔽和掠射天空反射，不用坡度幅值打光（两面
  同亮会抹平波形）。朝日暖光路和雾色转暖只随视线方位锚定，永不随涌浪法线调制。阳光水闪由
  多层旋转 hash cell 碎片构成，在 `SUN_DIR` 的 Blinn 微表面包络下随机短促闪烁，并收进朝日
  光路带内（全屏散布会把海面读成平地）；它只属材质表现，不改变波形或浮力。cell 距离场不
  连续，抗锯齿必须用解析像素足迹，禁止对其使用 `fwidth`（会在格界
  画出虚线格框）。禁止用绿色、加亮、连续白轨或脱离物理波峰的 shader 噪声伪装"更汹涌"。
  夜晚月光路复用同一条闪光芒方位，但 Blinn 闪光光源的仰角按 `uNightBlend` 抬升
  （真实月亮贴地平线时朝上的浪面法线永远点不亮 Blinn 瓣），方位保持月亮方向不变；
  夜晚反射光路加宽到 0.42 即止（更宽会把朝月海面洗白）。赛博月牙保持干净剪影：
  不挂十字闪光（闪光只属星星），只留月牙本体、柔冠与光晕。
- `VISIBLE_SUN_DIR` 是天空日盘和朝日镜头的低位可见光源；船、赛道和海面材质继续使用 `SUN_DIR`。
  太阳的可见呈现归 `sky.ts` 天空穹顶：暖色硬核、柔冠和局部眩光，以及仅向下到地平线收束、可被
  云层遮断的短丁达尔束；不改变共享光照方向，也不在海面之外另造光源或全屏放射线。
- 每艘船的尾流保持单 Mesh / 单 draw、预分配带状几何和原位 typed-array 更新。中央含气洗流承担
  主读形；左右 Kelvin 肩浪只用错相的短程断续节拍补充，不能叠亮中央或读成连续双轨。
  落水水花必须来自真实接触事件并在退场后归零。
- 船体、车手、路线和特效不能制造第二套 world transform。当前六材质批船体（shell、safety、mechanical、flight、reactor、decals）、16 骨骼
  连续光滑索引放样 `SkinnedMesh` 车手身体（[`riderMesh.ts`](../src/game/riderMesh.ts) 按 6 名角色体格缓存 `(driverId, color, detailed)`，由 [`riderMaterial.ts`](../src/game/riderMaterial.ts) 共享一份 `RiderAnatomicalSuit` 通过 `aSurface`/`aLivery` + `fwidth()` 驱动光滑 PBR-cel 与碳纤肌理）、硬绑 `head` 骨骼的刚性封闭头盔、实例化和 typed-array 池共同构成性能基线。
- 左右主动尾翼是船体子节点上的纯表现层，不改变 `BoatInput`、操控或碰撞。它必须读取当前固定步的
  实际转向值，漂移和飞行空刹分别提供夸张但不穿模的共模抬升与左右差动，松手由欠阻尼二阶弹簧回摆；
  `teleport()` / 重开必须同时清零翼面角度、速度和目标。动态验收必须走真实漂移、飞行空刹与转向
  输入，静态尾部截图不能代替动作证据。
- `LighthouseLandmark` 是固定在 `(110, 0, 190)` 的海上地标：34 m 象牙白塔身、低饱和海蓝分段、
  深蓝灯室。在白天保持冷灰熄灭外观；在黑夜模式下（通过 `timeOfDay` 轮转触发），灯塔顶部点亮金色灯芯，
  并开启 360° 缓慢旋转扫描夜空与海面的物理写实准直光束（`rotY = t * 0.32 rad/s`，直径 0.45m~6.8m，高斯截面与指数微粒散射，通透不遮挡夜空）。
  世界支持白天与黑夜一轮轮平滑轮流交替：首轮（round 0）由玩家本地时钟播种——18:00–05:59
  本地时间首局即夜晚，其余时段首局白天，之后逐轮交替（`(round + parity) % 2`）；
  `?tod=day|night` 覆盖优先，harness 固定白天 seed 保证截图确定性（`todSeedProbe` 钉住
  18:00–06:00 窗口合同）。白天太阳采用纯净正向 Mie 散射自然暖晕与金霞丁达尔光（杜绝任何蓝色光晕）；黑夜模式拥有专属赛博月牙（Crescent Moon）、多层闪烁四芒星（4-pointed cross stars）、
  夜间深海生物荧光，以及赛道与金币的 `EMISSIVE_FLOOR` 自发光保底。它不注册路线、
  AI 或碰撞所有权；低矮岩礁只承担轮廓落点与导弹静态发射架基底，不能扩成岛屿或港口。
- 固体描边预渲染通过 `markInk(root)` 管理：递归遍历遇 `userData.noInk === true` 节点对该子树统一 `disable(LAYER_INK)` 并剪枝返回；
  排除墨水预渲染的对象（如发光反应堆批次、贴纸等）需前置声明 `userData.noInk = true`、`userData.noOutline = true` 并确保 `layers.set(0)`。
- 车手头部是封闭 11 环风洞头盔（[`helmet.ts`](../src/game/helmet.ts)）：刚性网格直接挂载 `head` 骨骼（硬绑定，不走蒙皮、无每帧
  头饰计算），光滑放样气动尾翼 + 贴合全景虹膜面罩（`RiderHelmetIridiumVisor` 解析反射天空/地平线/太阳/海面耀斑），无面部五官、无发型骨骼、无弹簧骨。六款轮廓按 `driverId` 区分——axle 圆润、tide 尾翼导流、
  sol 越野帽檐、reef 棱角科技、kai 空力尾椎、jinx 非对称双鳍；切换车手按 `driverId` 重建对应体型与头盔并同步反壳描边几何。车身与头盔采用光滑索引顶点法线，维持开启 `LAYER_INK` PrePass 深度/法线写入，既可避免硬折边墨线噪点，又阻止后方船翼 Sobel 轮廓穿透人体；外部轮廓由轻量反壳描边（`width: 0.48`）承担。
- Sobel 内部描边是近场设备:按视深淡出(远处剪影归反壳描边),法线阈值只放行硬折边,
  平滑小圆柱(四肢、细件)不得整体吃墨——远景小物体被内部描边整涂曾把车手压成黑团。
  描边权重随绘制缓冲高度自适应：手机尺寸的小缓冲墨量减半档（约 0.45~0.75），防止低分辨率
  下追拍船尾/尾翼的密折边糊成黑团；桌面级缓冲（≥900px 高）保持满强度原样。
- 同 transform 且同生命周期的静态件优先按材质合并；重复几何优先实例化。独立动画、蒙皮、
  透明排序、剔除和显隐所有权确有需要时保持独立。
- 固定步进中避免无界分配。短命效果复用池，退场后活跃实例归零；不得删除真实动作信息换预算。
- 连续表现层（riders、ocean/sky/course.update、wakes、spray、HUD、音频总线、pipeline.update）只在每帧
  最后一个 fixed step 运行一次（`Loop` 的 `present` 标志，dt 为累计值）；物理、输入和单步事件边沿
  （`flightRouteMiss`、corridor 进档、seatEdges）保持每步。harness `advance()` 每步都跑表现层，
  截图确定性不变。
- 移动端（coarse pointer / maxTouchPoints / `?mobile`）默认 `performance` 画质档，`?quality=` 可强制
  覆盖；手机渲染下限恒为 1.0×（不低于 CSS 分辨率，performance 档不例外），弱机由 severe 快速降档
  兜底、50fps 上下的中端机不被 mild 降档误剃。调速器降档快（severe 立即大步降）、升档 AIMD（持续满帧才升、
  每次降档后升步减半防振荡），performance 档起步 1.5、天花板 2.0。调速器输入是实测渲染耗时而不是 rAF
  间隔——120Hz 屏上间隔恒为 ~8ms 会虚假判优，把分辨率和帧率同时顶满造成发热；呈现帧率与 60Hz
  fixed-step 对齐封顶，没有跑 sim step 的 rAF tick 不重绘（高刷屏约 60fps 呈现，画面逐帧不变），
  升降档带长冷却防抖档，任何一次换挡都会重建整套 render target。performance 档保留
  0.4 泡沫碎化（uFoamBreakup，曾禁用为 0 导致手机海面成片 AI 感平滑白纹）；弱机由
  severe 降档兜底。短时效果池（如爆炸池）必须在开局
  离屏预热材质，不许首次使用时当场编译 shader；夜晚专属材质（灯塔搜索光束组）的预热跟随
  首轮 seed：白天首轮在终点演出（finale presentation）内预热（演出停顿吸收编译开销），
  夜晚首轮（本地时间或 `?tod=night`）则在 boot 与其他效果池一起离屏预热。
- 视觉质量由桌面与 `844x390` 截图和人工评审决定。draw call、活跃实例、像素和帧时只证明
  资源/性能，不证明“好看”；也不使用 shader 字符串或固定像素差作为审美门禁。

## 验证与发布

常规改动：

```bash
npm run build
npm run verify:smoke
npm run verify:portrait
npm run verify:portrait-overlays
npm run verify:team
```

构建 HTML 的 `build-sha` 优先使用显式非 `dev` 的 `VITE_GIT_SHA`；Cloudflare Pages
Git 构建在缺省或 `dev` 时采用合法的 40 位 `CF_PAGES_COMMIT_SHA`，本地仍回退 `dev`。

`verify:smoke` 检查单人桌面和横屏手机能启动、画面非空，以及 Gemini、艇边库存、续航提示和
撞柱文案的关键布局。`verify:portrait` 使用真实 Chromium 与四个手机竖屏视口覆盖选角、触控、
旋转、安全区和指定游戏画面；`verify:portrait-overlays` 覆盖回放、Final、荣誉墙和组件级截图预览。浏览器模拟不能代替实体手机 GPU 和系统交互验收。截图使用 `npm run shot -- <scenario...>`；可加 `--mobile` 和
`--out <directory>`。

按需独立诊断：`node harness/kickstart.mjs` 查新手指南，`node harness/portrait-controls.mjs`
查触控及安全区，`node harness/portrait-route-preview.mjs` 查路线预瞄，
`node harness/missile-portrait.mjs` 查飞弹提示，`node harness/failure-review.mjs` 查失败结算，
`node harness/highlight-replay.mjs` 查回放交互。这些脚本使用隔离的 Chromium 会话；路线、重试和部分警报用例
有明确的 harness 布置，不能冒充从头完成一整场或实体手机验收，也不作为常规发布的额外重门禁。

实机瞬时卡顿用 `?debug=perf` 浮层排查：首行是 governor EMA 均值与当前 gap/sim/pr，
下方按时间序（最新在底）列出最近 stall 记录——卡顿后过几分钟截图仍能回溯，不用抢拍。
stall journal 常开于所有构建：原始 rAF 间隔 ≥60ms、渲染 ≥22ms 或 sim ≥22ms 记一条，
字段含 race 时刻、gap/render/sim/other 四项耗时分解与 phase/flightPhase/步数，并按来源打标：
shader 编译 `prog+N`、贴图上传 `tex+N`、调速器换挡 `pr a>b`、追帧 `simcatchup`、页面隐藏
`hidden`、WebGL 上下文丢失/恢复 `ctxlost/ctxrestored`；无法归因的耗时归浏览器侧 `other`。
桌面远程调试可用 `window.__boardRaceStalls()` 取全量 JSON。EMA 会抹平单帧毛刺，
journal 的四项分解才能区分"偶尔卡一下"是编译/上传/调速器/追帧还是浏览器侧。
金币爆发池等开局不可见的效果池必须同爆炸池一样在 boot 离屏 `warmup()` 一帧，
不许把首次编译/上传留到比赛中途。

`verify:team` 现在覆盖主分支单人 / 双打目录：左右入座、角色互斥、六艇（两名玩家加四名 AI）、
键盘和双标准手柄、左摇杆斜向同时转弯 / 推进、RT/LT 不参与移动、淘汰后的幸存者接管、支援 / 浪花互动、
荣誉墙和非空渲染。实体双手柄仍需实机复核；旧工位流程只在封存分支验证。

碰撞与音频改动分别按需运行：

```bash
npm run verify:collision
npm run verify:audio
```

这些是专项诊断，不是每次提交都重复的发布审计。相关改动仍不得通过放宽阈值掩盖回归。

暂存已审阅文件后发布：

```bash
npm run release:checked -- --no-wait-pages "type: message"
```

脚本只执行 staged diff 检查、build、smoke、commit 和普通 `git push origin main`。它不 fetch、
不做远端卫生、远端 SHA 比对、Pages 等待或大版本审计。普通 push 自身会拒绝非快进更新；
需要查看 Actions 或线上页面时单独检查，不阻塞提交。

## 任务交接

- 每个任务开始完整阅读 `AGENTS.md`、本文和 `development-handoff.md`。
- `development-handoff.md` 保持短小，只写活动目标、当前 base、已完成、pending、实际验证、
  改动 owner、遗留风险和下一步。新工作包覆盖旧流水账，不永久追加历史。
- 多会话大目标使用一份临时 workstream handoff 记录 milestone；每次会话更新它和主 handoff。
  只有形成稳定机制时才同步本文，避免每个小任务反复改三份文档。
- 不运行的验证保持 `pending`；未推送不写成已发布；未人工审图不写“视觉已改善”。
