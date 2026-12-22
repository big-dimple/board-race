# Board Race 美术需求复盘

- 原始目标很简单：海面要有真实、汹涌、有尺度的大浪，而不是换成更绿、更亮的平面材质。
- 海面升级必须同时处理浪形、浪峰、船体起伏和水面接触；只调颜色、法线或闪点不算完成。
- 尾流不能是两条连续白轨；落水水花必须看得见；开场船体不能沉进动态浪面。
- 船体需要清楚的竞速轮廓、结构层次和速度感，不能只堆小零件。
- 选手需要更自然的重心、关节动作和比赛姿态，不能继续像僵硬卡通剪影。
- 车手定稿方向（2026-08-22 拍板）：露脸不立盔，发色肤色锁定立绘；白帆赛服为主色，
  战队色只给手套、V 背条、膝甲和滚边；关节与衣料同色，禁止异色球关节（机器人感根因）；
  六人呼吸相位必须错开，不许同步木偶。
- 2026-08-22 追拍：并肩互动只留侧头对视，删除单手举起（全员同步举拳读成机械木偶）；
  车手"一团黑"的根因是内部描边整涂细四肢，不是配色——内部描边按视深淡出、只放行硬折边；
  水面浮标是实体可撞飞；引导箭头只在近场出现，远端海面不许有悬浮白三角。
- 2026-08-22 船体与姿势追拍：船尾用高架后掠尾翼（队色主翼+端板鳍+发光尾缘），
  不许低平黑件堆成黑团；车手手套必须真实落在把套上（把位不得超出臂展），肩部反旋转
  抵消驼背保持握把；发型从背面必须可读——全发型后颈发量、bob 及肩帘、长辫过颈，
  禁止泳帽/头盔感。
- 2026-08-28 拍板：删除冲线定格的挥手 / 举臂循环（招手欢呼）。循环式手臂泵动在定格画面上
  读成机械木偶，车手全程保持握把姿势，冲线情绪由镜头与 HUD 承担；并肩挑衅只保留转头对视。
- Gemini 电台不能重复，桌面和移动字幕都要居中、可读且不遮操作与航线。
- 交通锥只允许出现在绿色水面主线的 checkpoint 门；菱形升空入口和飞行分支不得生成任何
  锥体、浮标、黑色投影器或随指引显隐的实体支架。
- 水面荣誉目标只保留浮漂结构和铸造金币；鸭子道具已删除，鸭子的戏剧性交给 checkpoint 浮漂弹飞的真实
  气球，不要再放第二个鸭子标记。金币必须有锯齿边、双层轮缘、清晰罗盘压印和克制的
  金色高光，命中时用环形扩散、碎片飞散和专属拾取卡表达价值。海铃、星标、王冠、彗星不再生成，金币不得放进
  起终点视线或伪装成升空提示；拾取文字固定在顶部安全带，移动端还必须避开触控热区。
- 两位女选手不能只靠低模五官区分：ChatGPT 保留蓝黑 bob 与青色发梢，Gemini 保留醒目的
  暖橙高马尾；开场放大立绘并明确标出“女将”，不改变两人的竞技装备与驾驶姿态。
- 队伍协作选角是并行操作面板，但沿用独立竞技的主视觉节奏：两侧各有可看清全身轮廓的
  2:3 主立绘卡、显著左右切换键、候选人轨道和确认按钮；桌面立绘宽度约 280-340 px，
  按可用高度缩放，不能把整侧做成不可读的满屏背景头像。
- 艇边库存菱形不能遮住角色；空中续航提示要上移并让出紧急飞行路线。
- 门柱相关失败统一说“撞柱”，方向和距离仅作为次级复盘证据。
- 六个常驻英文世界名牌已否决；只保留开场短身份互动。
- 玩梗 Logo 等用户提供正式 SVG 后再做，不生成占位 Logo，不常驻头顶。
- 立绘右下角 Gemini 水印清理属于独立资产编辑，不与本轮代码小修混做。
- 视觉是否达标只看真实桌面/横屏/竖屏手机视口截图和人工评审；机器指标不能替代审美结论。
- 未来美术任务先做一项可见原型，用户确认方向后再扩展，连续两轮不达标立即停下讨论。
- 2026-09-12 拍板（覆盖 2026-08-22“露脸不立盔”及两条发型追拍记录）：车手头方案整体改为
  封闭式头盔。废弃 3D 面部五官、立绘裁切 Face Patch、发型骨骼蒙皮附件与 Tide GLB 弹簧骨头
  （H5 上表情/发型骨骼开销偏大，面部效果也不达标）。六款头盔纯外壳 + 反光面罩（烟熏底 +
  低阈值高光带），硬绑定 head 骨骼不做蒙皮；辨识度重点在后脑勺与侧面轮廓——圆润/尾翼导流/
  越野帽檐/棱角科技/空力尾椎/非对称双鳍六款轮廓，高饱和队色 + 高对比涂装，禁止同款换色。
  旧条目保留作历史，不再约束当前实现。
- 2026-09-16 拍板：performance 档海面恢复 0.4 泡沫碎化（uFoamBreakup，此前为 0）——
  手机海面整片平滑白纹读成 AI 水彩笔触，碎化后白帽碎成斑片；旗舰机由 severe 降档兜底，
  不再为弱机预设抹平海面。后续美术调整继续遵守“一项可见原型 → 用户确认 → 再扩展”。
- 2026-09-17 拍板：「身残志坚」喜剧字幕走竞品跳字范式（跑跑/QQ飞车/综艺花字：超粗展示字
  + 厚描边 + 高饱和填充 + 逐字 squash-stretch），落在本作漫画 HUD 语言上。字体定为毛笔
  （Ma Shan Zheng 马善政，OFL），原因是移动端安卓无系统楷体——自托管仅 4 字形的
  woff2 子集（约 2.3KB，随 CSS 内联），保证所有设备同一气势；系统楷体栈仅作加载前回落。
  布局拍板：身残占左侧电台卡下方空海、志坚占右侧飞控件上方，永不遮中央竞速视野。
- 2026-09-17 二次拍板（覆盖上一条布局与配色）：用户实机裁决边角黄字为 5 毛特效，改
  中央电影字幕卡——屏幕中轴横排题字（约 33% 高度带，警示横幅之下、船体投影之上），
  半透明羽化墨带底衬（峰值约 0.5 不透明度，竞速视线穿透），宣纸米白渐变填色 +
  暖金柔晕（废弃 #ffd23f 太阳黄与硬投影），逐字重砸（scale 3.4→0.9→1.08→1，
  stagger 0.14s）+「撞柱 · 大难不死」kicker + 右下朱红「命硬」印章；总时长 3.4s；
  双打整卡归该席半屏中轴。用户明确接受半透明中央字幕，"永不遮中央"让位于
  "半透明底衬不遮竞速视线"。
- 2026-09-18 三次拍板（覆盖二次拍板布局，撞柱物理用户裁决）：①中央仍然挡视线，
  字幕卡挪到**正下方**——桌面贴底约 10%（FLIGHT/BANK 条之上），移动端约 26%
  且带宽封 40vw 不遮左右触控簇；②「撞柱」两字必须炸裂：升级为朱红渐变毛笔
  大 kicker（毛笔子集扩到 6 字形含撞柱），「大难不死」降为米白副题；③「命硬」
  印章改为题字行 flex 尾项，绝不再压「坚」；④逐字重砸配墨爆闪光 + 整卡冲击震颤。
  物理同轮裁决：上一版纯几何 spared 让撞柱全部不判负、撞飞翻滚被阉割——所有
  柱体接触恢复翻滚+上抛+水花（spared 轻档），spared 收紧为内柱接触或反弹
  ≤24 m/s 的弱擦，猛撞回弹球倒摔+淘汰。大难不死回到低概率。
- 2026-11-27 导演级海景与水下分水线重构（风格化电影写实，Arcane / 新海诚 × *The Last Boring Slide*）：
  - **昼景定调（金辉海风·明朗海岸）**：`SKY_SHARED_GLSL`（`src/water/oceanField.ts`）与 `src/cel/sky.ts`、`src/water/ocean.ts` 共用 `evalMarineSkyCore()` 与 HDR 烘焙天空反射图 `tSky`，保留暖金地平线晴带、透视立体云层、高光日轮与约 +20% 明朗海岸读路亮度，确保绿线竞速带、白雾空航桥与浮标在高速下锐利可读；夜场维持深靛夜空、弯月与十字星并平滑混合 `nightBlend`。
  - **多尺度海浪与水体物理**：`OceanField` 预烘焙 `tN`（6-oct fBm + 三层 Worley 泡沫蕾丝）、`tA`（28 波 46m Gerstner 高度/斜率/Jacobian）、`tB`（34 波 5.7m 毛细涟漪）与 `tCau`（折射聚焦焦散网格）；`ocean.ts` 双面渲染保留 `waves.ts` (`WAVES_GLSL`) 与非翻转 `prePass.depthTexture` 船首泡沫领口一致，叠加 Schlick 菲涅耳天光反射、波峰翠绿次表面散射、落水冲击波环及水下底面（`!gl_FrontFacing`）斯涅尔窗口全内反射。
  - **高飞落水分水线入水 & 车手第一人称视角**：`UnderwaterWorld`、`MeniscusPass`（GLSL3 三层弯月面折射 + 半分辨率体积光柱 + `GLSL_WATER_GLASS` 顺风排水滴，零水下时 2×2 显存休眠）与 `ChaseCamera` 实现追尾入水半屏分水线（约 45%–58% 视口展现水下青碧焦散海底、摇曳海草、礁石与3D气泡，上方保留地平线与下个门柱）、浮起甩水湿屏及落水 3.5 秒船体 `uWetness` 湿润高光；同时提供 `KeyV` 与 SOUND 设置抽屉内的追尾 / 第一人称头盔视角（`cockpit`）即时切换。开场展示同步改为从水下第 0 幕破水而出直入领航旗舰。
  - **Linear HDR 后处理、转场与水声**：全管线升级为 `HalfFloatType` Linear HDR + Sobel 线性墨线合成 + 6/4 级 Karis Bloom + 暖光晕 + 光学外周暗角色散 + `agx()`（日）/ `aces()`（夜）色调映射 + 三角时空抖动（`src/cel/postPipeline.ts`）；新增 `TransitionDirector`（`wash` / `daybreak` / `slam` / `portal-in`，非激活时全部 RT 2×2 休眠）与抗锯齿光学玻璃分屏分割条；新增 48 kHz 纯程序化 `HydroAudio` 水花/气泡/破水音效及下游 20 kHz → 420 Hz 浸水低通滤波（不修改原有音乐 `musicFilterHz` 与 `continuousAmbienceActive: false` 契约）。
- 2026-12-22 落水镜头收口（覆盖上条“入水半屏分水线 45%–58%”，仅限赛中落水）：半屏水下镜头每次
  过门都压住约 0.6 秒恢复路线，正好盖掉落水再蓄力的窗口。改为短促涌水爬到画面下部约四分之一，
  保留分水线、湿镜头和水声，落水水花冠重新可见；开场破水仍用原半屏构图。
- 2026-11-27 导演五刀全域电影感重构（Phase 2）：
  - **全套 10 种物理/光学 GLSL3 转场**：`portal-in`、`fold`（8 折面纸飞机 + 1024² 阴影）、`line`（3 段狭缝扫描 + 3 谐波振动弦）、`portal-out`、`slam`（冲击波纤维）、`flaps`（12 行机械翻页钟）、`tear`（120×96 3D 卷曲撕纸 + 46 碎屑）、`wash`、`daybreak`、`fade`；绑定全流程场景边界，非激活时内部 RT 全部 `2×2` 休眠，支持任意键 `3.5×` 极速跳过。
  - **赛道与庆典去积木化**：碳纤空气动力学 `START` 龙门（0 `CanvasTexture`，实例化字形与方格旗 + 5 联 `3-2-1-GO` 倒计时灯组）、流体光学丝带（波谷气囊 + 水流光丝）、3D `HdrCelebrationSystem`（冲击波/火花/双光柱）与金属光效 2D 庆典画布。
  - **28-tap Vogel 散景 WebGL 电影字幕**：`CinemaTypography` 实例字形图集与光条，驱动开场破水标题、`3/2/1/GO!`、`MACHO MEDAL` 与 `SEVEN FLIGHTS` 全息主标题。
  - **48 kHz 拟音 + 飞行大厅混响**：`CinemaAudioBank` 合成全 9 类转场拟音 + 升空风声 + `2.2s` 立体声混响 IR，叠加慢动作回放低通调制，保持 `continuousAmbienceActive: false` 与原 `musicFilterHz`。
  - **机密图鉴档案 & 赛事转播级回放**：`ExpansionGallery` 2.5D 指针视差倾斜 + 7 生态粒子场 + 档案标牌；`HighlightVideo` 去除表情符号，升级为 `REC 4K 60FPS · HDR` 转播取景框并联动 `PostPipeline.setReplayOptics()` 景深晕影。

- 2026-11-28 Phase 3 选角奢华海洋化、Final 终点站容错修复与 7 图拓展图册打磨：
  - **Nano Banana 3D PBR 选手立绘统一**：基于原立绘通过 `image-to-image` 重绘 6 名角色（`axle` / `tide` / `sol` / `reef` / `kai` / `jinx`），统一海洋流体装甲质感、逆光海天环境光与水珠细节并彻底无水印化，保留标志配色与发型特征，摘要写入 `src/assets/drivers/LICENSES.md`。
  - **通透光学玻璃选角大厅**：`DriverSelect` 取消死板不透明黑底，改为径向透海视窗 + 实时动态海面/巡航赛艇背景、海沫浮尘粒子画布（`driver-ocean-ambient`）、2.5D 指针视差与高光扫掠、斜切锋刃切角切换（`200ms` / `220ms`）及渐变发光能力雷达，并同步触发轻柔轨道相机冲量（`driverSwitchKick`）；桌面端 `backdrop-filter` 严格限定于 `body:not(.harness-mode)` 以兼顾软光栅 WebAudio 稳定。
  - **7 张拓展海报无遮挡布局与缓慢对角剥离翻页**：移除阻挡海报主体的居中半透明黑框与左侧 90% 重暗角，将说明压缩至左下角（`border-left` 生态色竖条 + `rgba(0, 0, 0, 0)` 透明底衬），放慢 `tear`（`2.25s`）、`portal-out`（`1.45s`）与图册入场时序，新增 `1.05s` 双层对角裁切卷页 + 光学亮缝过渡。
- 2026-11-28 Phase 4 车手 3D 人体与动力美学重塑：
  - **彻底告别积木拼接与硬色带**：废弃旧版方形 `armorPlate` 护甲片、独立肩球与脚部 `BoxGeometry` 方块，`riderMesh.ts` 改为四套连续索引光滑曲面放样体（实心骨盆/脊柱/速度驼峰/碳纤护颈圈、无缝三角肌-二头肌-小臂收窄-手套-握把曲指、大腿-护膝块-小腿肚-MotoGP 流线短靴），按 6 名角色体格比例差异（如女将 `tide`/`sol` 纤巧肩腰、重装 `reef` 宽肩）实时生成并缓存。
  - **像素级清晰涂装与编织碳纤着色器（`riderMaterial.ts`）**：统一使用 Arcane 风格平滑半兰伯特包裹漫反射 + GGX 微表面高光 + 清漆双高光 + 水花湿润光泽，通过 `aLivery` + `fwidth()` 在片元着色器绘制锐利背部 V 型标志、锁骨徽章、手套腕口与 2×2 斜纹碳纤编织肌理；全员共用一份衣料与头盔材质不增 draw call。
  - **11 环风洞头盔与无穿帮深度闭塞**：`helmet.ts` 升级为 11 环流线壳体配前掠颌线与曲面尾翼/鸭尾/帽檐，虹膜镜片平贴入框并用 `reflect(-V, N)` 解析反射天空地平线与海面耀斑；车手与头盔维持开启 `LAYER_INK` PrePass 写入，阻断船身轮廓线穿透人体。
- 2026-11-28 Phase 5 四原型流体水花重构：
  - **摒弃卡通硬水滴与纸片墙**：[`src/water/spray.ts`](../src/water/spray.ts) 接入 `OceanField.waterTexture`（Mip-mapped 6 阶 fBm + 3 阶 Worley `uTN`），替换为四类真实流体原型（`KIND_MIST=0` 丝滑海雾、`KIND_STREAK=1` 撕裂水鞭、 `KIND_BEAD=2` 阳光水珠、`KIND_PLUME=3` 各向异性拉伸尾羽水扇），并由船艏/舷边双侧连续喷涌、转弯外舷随 `turnIntensity` 切水起扇；着水改用克制 3D 马蹄形涌浪环 + 贴波沸腾圈并随 `setSubmersion()` 隐没，保留 `splash-dive` 水下切镜冲击力。
- 2026-11-28 Phase 6 Metkayina 水上部族雾桥与全赛道门重塑：
  - **5MB 参考着色手法深化落地**：新增 [`src/game/tribalCourseArt.ts`](../src/game/tribalCourseArt.ts)，集成 `tN`/`tCau`、`02-tower` 丝绸飘动解析法线与背光透射（`bannerWob`）、三层物理受光与毛细水线浸润、以及有机双波扫掠雾桥流体着色；所有新增程序材质共享线性 HDR 色阶与零 `CanvasTexture` 热路径。
  - **全赛道部族海礁视觉协同**：浮标升级为漂流木藤筏+生物贝壳灯笼（保留小黄鸭气球与碰撞/击飞契约）；7 组飞行门升级为镂空鲸骨浮木拱顶+珊瑚肋条+双侧随风摇曳 Reef-Silk 长幡+细分曼陀罗准星环；雾桥演化为夜间发亮、白天流动的 Pandora 灵流天桥配水线垂丝帘；起点龙门新增顶部鲸骨皇冠拱、中心灵珠、下部浮木护套与双侧礁丝长帆；终点 `final-station` 升级为双螺旋青金能量柱 + 贴波焦散祭环 + 28 枚 `Atokirina` 灵种粒，完整保留全部 `layer`/`collision`/`harness` 契约。
- 2026-11-28 Phase 7 导弹、右上角战术画中画与全屏字幕排版天花板重构：
  - **超音速拦截弹与全息锁定体系**：新增 [`src/game/missileArt.ts`](../src/game/missileArt.ts)，以 12 站位放样超音速弹体、三层 GGX 钛合金着色 + `fwidth()` 警示条纹、红宝石光学导引头、马赫环等离子尾焰与 Prandtl-Glauert 音障锥，配 48 点零分配环形轨迹带；[`src/game/tacticalReticle.ts`](../src/game/tacticalReticle.ts) 重构为双环 `fwidth()` GLSL 全息瞄准框（单人保持 0 张 `CanvasTexture` 契约）+ 轨道锁定光柱；[`src/game/missileBlast.ts`](../src/game/missileBlast.ts) 升级为黑体火球 + 贴波水柱 + `WAVES_GLSL` 涌浪冲击环 + 16 枚实例化余烬（保留 `POOL_SIZE = 4` 与开局预热）。
  - **右上角战术雷达画中画与竖向提示带**：[`src/hud/missileLaunchArt.ts`](../src/hud/missileLaunchArt.ts) 改为 HiDPI（`460×204`）实时极坐标威胁雷达与动态导弹轮廓画布（挂载首帧同步绘制，接入 [`src/hud/hud.ts`](../src/hud/hud.ts) 帧级 `update(telemetry, time)`），配合切角黑曜石遥测框、状态色阶（追踪红 / 诱爆警戒琥珀 / 已诱爆翡翠绿）与竖排 `hud-missile-tutor` 右缘提示带。
  - **直立字体栈、羽化电影字幕与立体钛金键帽**：[`src/hud/hud.css`](../src/hud/hud.css)、[`src/hud/raceTower.css`](../src/hud/raceTower.css) 与 [`index.html`](../index.html) 废弃全屏强迫中文斜体，确立直立展示体（`--font-display`）、清晰正文（`--font-ui`）与等宽数字体（`--font-mono` `tabular-nums`）；中央 `.hud-impact-copy` 重做为双向羽化电影字幕带、扫光激光细线与金属渐变大字；`.hud-flight-prompt` 改用立体钛金键帽，并与 `.hud-wrongway` 建立不重叠堆叠（桌面端警示亮起时下移避让，竖屏下锁定字幕与画中画并肩分栏）；WebGL [`src/cel/cinemaTypography.ts`](../src/cel/cinemaTypography.ts) 为倒计时增加柔和金属高光扫掠，清理赛道/HUD 冗余 Emoji 保持纯正影视级质感。
- 2026-11-29 Phase 8 3D 选角英雄舞台、工程遥测舱与手把手三层新手引导重构：
  - **开场 3D 海域环拍与双通道联动**：[`src/game/chaseCamera.ts`](../src/game/chaseCamera.ts) 收紧 READY `orbit` 镜头（`ORBIT_RADIUS = 8.6`、`ORBIT_HEIGHT = 2.35`、`ORBIT_OMEGA = TAU / 20`、`look.y -= 0.34`），将实机赛艇与头盔车手精准托举于桌面端中上开放海面视窗，并接入桌面鼠标阻尼微视差（`setReadyPointer`）、选角微推冲与切换水面波纹（`ocean.triggerLandingRing`）及五声音阶泛音确认（`driverSelected` / `coachStepComplete`）。
  - **全息立绘展台与工程遥测舱**：[`src/hud/driverSelect.ts`](../src/hud/driverSelect.ts)、[`src/hud/driverSelect.css`](../src/hud/driverSelect.css) 与 [`src/hud/teamExperience.css`](../src/hud/teamExperience.css) 废弃斜体黑体标题，启用直立几何渐变大字、多层全息折射立绘框（棱镜扫光箔膜 + 焦散底辉 + 精密四角标尺 + 实机涂装同步标签 + 8 字形微呼吸悬浮）及环境斜向海面焦散光柱；右侧雷达升级 `0%` 虚线基准盘、外周方位刻度、适用流派标签（`.driver-fit-badge`）与四项桌面平滑数值条；底部名牌沉底让出中央 3D 视窗。
  - **手把手三层引导链**：[`src/hud/kickstartGuide.ts`](../src/hud/kickstartGuide.ts) 嵌入三幅轻量化动态战术 SVG 简图（窄屏/矮屏自动隐去保安全区）；[`src/game/pcControlPrimer.ts`](../src/game/pcControlPrimer.ts) 打通 `01 漂移蓄电 -> 02 空格起飞 -> 03 穿门降落` 不断档接力（含实机按键按压高亮与阶梯音效）；[`src/game/drivingCoach.ts`](../src/game/drivingCoach.ts) 保留 `dormant` 首局契约，升级斜切黑曜石教练卡 + 四步进度胶囊 + 首飞穿门庆祝反馈；[`src/core/mobileControls.ts`](../src/core/mobileControls.ts) 为真实触屏首局在既有 `漂/飞` 键上挂载零遮挡脉冲光环微指引。
- 2026-11-29 Phase 9 手机横屏主视线零遮挡适配（保持竖屏与 PC 100% 不变）：
  - **顶部边缘影院字幕丝带与逆行警告**：在 [`src/hud/hud.css`](../src/hud/hud.css) 末尾通过 `@media (pointer: coarse) and (orientation: landscape)` 统一接管被早期泛用紧凑规则覆盖的横屏样式，将 `.hud-impact-copy`（除 `flight-extend` 保持 `14%..34%` 契约且去除深色底框外）与 `.hud-wrongway` 压缩至视口最上方 `y <= 80px`（`844×390` 实测分别仅占高 `50px` / `23px`），并移除全屏 `.hud-impact-flash` / `.hud-impact-lines` 遮挡，完整让出中央海面地平线、雾桥与前导船视野。
  - **边缘泊位重构**：`.hud-flight-prompt` 固定右侧紧凑贴边卡并修复聚焦居中偏移，`.hud-grit-card` 上移为顶中单行条，`.hud-coach` 压缩为顶部单行低剖面卡片并取消 `--coach-dim: .5` 黑幕与跨船虚线，[`src/hud/hud.ts`](../src/hud/hud.ts) 中 `positionCoach()` 仅对手机横屏动态居于左上榜单与右上设置按钮之间的顶栏安全区；[`src/hud/raceTower.css`](../src/hud/raceTower.css) 收窄左侧榜单/广播条，[`src/core/mobileControls.css`](../src/core/mobileControls.css) 收紧右拇指脉冲提示胶囊防贴边裁切，`.hud-missile-tutor` 下方保留与触控键的安全净空。
