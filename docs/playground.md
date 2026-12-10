# 网页体验版

不装 Node、不下载包，打开链接就能跑官方赛车模板：
**<https://deepseekv5.github.io/dao3play/>**。

它和介绍站是同一个渲染器、同一份 `game.js`——不是"演示视频"，也不是阉割版预览，
而是同一套运行时换了个不带服务端的装配层。

## 一条命令构建

```bash
npm run build:play         # → play/（90 个文件 · 8.58 MB）
npm run test:play-bundle   # 起静态服务把产物真跑一遍（CDP，无需 playwright）
npm run test:play          # 更深的一轮：桌面 + 手机 + CDN 解压（需要 playwright）
```

> **曾经的问题（3.9.1 已修）：`build:play` 过不了自己的审查（46 处）。**
> 根因不是路径写错，而是体验版**不该带上"跳到社区另一张图"这条路**：
> `game.js` 的世界之门分支里有一句 `await import("./pubs.js")`，闭包会照着它把
> `pubs.js` 整个拉进产物，而 `pubs.js` 走的是 `/api/community/...` 与
> `/assets/worlds/...` —— 静态托管的 `dao3play` 上这两样都不存在。
> 审查之所以设计上"连动态 import 一起跟"（见 `scripts/build-play.mjs` 开头），
> 就是为了不让这种"构建绿了、线上一按就 404"的口子悄悄合上。所以当时报的是真问题。
>
> **修法**：把运行时够得着服务端的那一层收进 `public/js/backend.js`
> （世界之门的目标解析与跳转、`db.sql`、世界频道读写、个人资料跳转），
> 构建时按 `SUBSTITUTES` 换成 `scripts/play-src/backend.play.js` 那份空实现。
> 运行时其余代码一个字不改，闭包里从此根本不出现 `pubs.js` / `social.js` / `auth.js`。
> 顺带把两个"点了必然 404"的出口从体验版菜单里拿掉（个人资料、世界频道那一格）。
> 没有放宽审查——放宽审查就是把这件事再留给下一个人。

`play/` 是**产物**，已进 `.gitignore`：源码在 `play-src/` 与 `scripts/build-play.mjs`。
它单独发布到 `deepseekv5/dao3play`，Pages 的构建源就是仓库根，
所以线上路径正好落在主页域名下的 `/dao3play/`。

## 装配层只有 290 行

`GameRuntime` 真正取用的编辑器字段就五个：`state`（含 `meta` / `models` / `entities` / `scripts`）、
`atlas`、`world`、`renderer`、`toast`，外加可选的 `applyTerrain`。
所以 `play-src/js/play.js` 走的是和 `public/js/main.js` 完全相同的一条链：

```
atlas.load("./data") → new VoxelRenderer(canvas, atlas) → 材质接上图集
  → 下载 ./world.json.gz → DecompressionStream("gzip") → JSON.parse
  → VoxelWorld.fromPayload → renderer.setWorld → applyTerrain → renderer.start
  → new GameRuntime(editor) → game.start({ scripts, assets, player })
```

编辑器的工具、UI、历史、存档、服务端 IO 一行都没带进来。

## 拷哪些文件不靠列清单

`scripts/build-play.mjs` 从四个入口出发**沿 `import` / `import()` 递归求闭包**，
只拷贝真正被引用的模块：

```
运行时（import 闭包：14 个 js + 4 个 vendor）
   js/atlas.js     js/avatar.js     js/backend.js   js/clientui.js
   js/console.js   js/game.js       js/gapi.js      js/net.js
   js/play.js      js/playshell.js  js/renderer.js  js/skin-rig.js
   js/skin3d.js    js/sun.js        js/world.js
   vendor/three/three.module.js  vendor/three/OrbitControls.js
   vendor/three/GLTFLoader.js    vendor/utils/BufferGeometryUtils.js
```

`js/backend.js` 落在这里的是**替换后的那份**（`scripts/play-src/backend.play.js`，
1.9 KB 的空实现），所以 `pubs.js` / `social.js` / `auth.js` 不在闭包里。

`io.js`（打 `/api/`）、`ui.js`、`features.js`、`main.js`、整个 `voxa/` 因此**自然落选**——
不需要维护一份"哪些文件属于体验版"的清单，也就不会出现清单和代码不同步的那种静默损坏。
代价是闭包解析器只认相对说明符，bare 说明符交给 `importmap`。

## 三条硬约束，构建时自检

体验版没有服务端，Pages 又把站点挂在主页域名的**子路径**下，所以：

| 约束 | 破坏后果 | 谁在守 |
|---|---|---|
| 不得出现 `/api/` | 全部 404，世界打不开 | `build-play.mjs` 的 `audit()` |
| 不得出现根绝对路径（`/js/` `/css/` `/data/` `/vendor/` `/assets/` `/img/`） | 本地能跑、上线全 404 | 同上，含 `css/editor.css` 里 1 处 `url(/img/…)` 会被就地改写 |
| 不得带未授权素材 | 公开镜像比本地分发严重得多 | `npm run check:dist` 第 4 个面 |

`check:dist` 现在扫**四处**：git 树、npm tarball、便携包目录、`play/`。
第四处的尺度比前三处更严——公开托管没有"发给朋友"这层缓冲，所以
`play/` 里只允许 `world.json.gz` 一个例外，连第二份 `.gz` 都不许有，
音频与模型目录整块禁掉，运行时必需的文件逐个断言在场（含 GLTFLoader、BufferGeometryUtils 与素材包代表文件）。

## 模型与音效：随包，确认点挪到首屏那张卡

官方音效与赛道模型（20 个 `.gltf`）著作权归 box3lab，**不在任何开源许可之下**；
它们由仓库所有者决定随包分发，桌面版靠服务端那道 `403` 闸门兜住。
静态托管没有服务端可点头，所以确认点改到首屏：那张卡列明来源、著作权，
以及"点「进入体验」即表示你确认自己有权获取并使用它们"。这是同一决定的等价实现，不是绕过。

`build-play.mjs` 把 `official-project/racing-assets/` 整目录复制进 `play/assets/`，
缺目录就直接失败——体验版不该在没模型没音效的情况下发布。

摆放走的是编辑器同一条路（`main.js` 的 `applySceneModels`）：把带 mesh 的实体克隆成
**外部对象**放进 `state.models`，`_buildRegistry` 才会带上 `orientation` 与 `scaleVec`。
一开始图省事只把网格交给运行时的 `_setMesh`，结果 199 个模型全按默认朝向堆在原点，
玩家一出生就被埋进一片青色围栏——截图整屏纯色，断言却全绿。
`play.js` 里那段注释就是为下一个想走捷径的人写的。

回归对应三条断言：控制台必须出现 `index.js 运行成功` 与 `clientIndex.js 运行成功`、
**不得**出现 `占位|未找到资产`、且实体必须真的挂上网格
（`_meshHolder.children.length > 0` 的超过 150 个）。第三条专门堵
"往 `assets.meshes` 塞空 Group 让告警消失"这种自欺做法——那样画面是一片空白，
而前两条照样全绿。

## 手机端是真能玩的

`game.js` 的 `_bindTouch` 认领的就是 `#joyBase` / `#joyKnob` / 七个 `#t*` 按钮，
体验版把这套 DOM 原样带上，于是触屏层直接复用。输入形态按能力判定
（`matchMedia("(hover: none)")` ∪ `ontouchstart` ∪ `maxTouchPoints`），不看 UA。

`test/play.mjs` 用 390×844、`hasTouch`、`deviceScaleFactor 3` 的上下文实测：

- 摇杆 120×120 落在可视区内，七个按钮全部在界内；
- 派发真 `TouchEvent` 推摇杆，角色在 1.8 秒内移动 7.66 格；
- 首屏与游玩画面的 `scrollWidth - innerWidth` 都是 0（无横向溢出）。

## 实测数字

| 项 | 值 |
|---|---|
| 产物 | 90 个文件 / 8.58 MB（`build:play` 审查通过） |
| 地图载荷 | `world.json.gz` 2,780 KB → 解压 19 MB → 1,523,592 格 / 199 实体 |
| 本地首屏到可进入 | 2.0~2.2 秒 |
| 回归 | `npm run test:play-bundle` 9 条：静态子路径加载 → 进入体验 → 合成帧不是纯色 → tick 在涨 → 菜单里没有服务端出口；另有 `test:play` 的桌面 + 手机 + CDN 三轮（需要 playwright） |
| 网络面 | 零 4xx、零 `/api/`、零未捕获异常 |
| 移动速度 | 按住 Shift+W 走 6.86 格 / 19 tick = 0.361 格/tick，按官方 64ms tick 折算是 ≈5.6 格/秒 |

`test/play.mjs` 里那个静态服务器会把 `/dao3play/` 前缀剥掉再落盘——
这是刻意的：产物必须在**它真实的部署形态**下被测，
否则"本地全绿、上线白屏"这类问题根本测不出来。

## BoxPlay 网页项目：同一个运行时，换一种交付格式

BoxPlay CLI 认的是“工程根 `boxplay.json` + 静态 `dist/`”，不是 `.boxproject`。
导出器直接复用体验版那套已经过真浏览器验证的运行时，只做三类必要改写：

- `world.json.gz` 解压成 `world.json`（CLI 的静态产物不接受 `.gz`），
  并把 `play.js` 的 `WORLD_URL` 常量一起改写；运行时本来就按首字节判断是否需要解压，
  所以这个改动只换格式、不换解析路径。
- 去掉 Pages 专用的 `.nojekyll`、README 和所有 CLI 不认的资产格式；
  世界自己的模型、音频、图片按相对路径落进 `dist/assets/`，音频索引同步更新。
- 写出 `boxplay.json`（`schemaVersion: 1`、`outputDir: dist`、`entry: index.html`）
  和最小 `package.json`，让导出的目录本身就能被 `boxplay check/upload` 识别。

四张官方图逐张用真实 CLI 检查过。武器试验场与哈哈小镇的 glTF 总量超过 48 MiB 预算，
导出器会自动切到 `.bin + .json` 紧凑模型格式：整目录复制模型资产（`.bin` 总量远低于预算），
脚本动态拼接的模型名也不会缺；网页运行时用官方
模型解码器还原几何。命令行 `--compact` 可以手动强制这一模式。

普通模式也会为缺 glTF 的模型补 `.bin + .json`，带点模型名只按已知扩展名裁剪。
导出前按运行时源码时间自动重建 `play/`，HTML 标题与首屏标题都跟随地图 `displayName`，
不会残留“赛车模板”。

导出还会把 glTF 内嵌的 `data:` buffer 拆成相对 `.glb.bin`，避免 BoxPlay 预览环境拦截
data URL；加载器按 `MODEL_BASE` 解析。发布时“版本已上传但首次公开未确认”按成功的私有版本处理，
保留作品 ID、版本 ID 与管理链接，由用户到网页完成首次发布。

世界元数据中的 `assetRoot` / `pictureRoot` / `audioRoot` 与 `/assets/worlds/<id>/` 绝对地址
也会全部改写成相对路径；材质 shader 在无贴图时不再引用 `vMapUv`，`localStorage` 访问一律可降级。
回归新增 BoxPlay CLI `dev --no-inspector` 真预览：带模型、图片与绝对资源根的小世界
在平台 CSP 下标题正确、模型加载、能运行并推进 tick，控制台零关键错误。

带模型实体保留官方 `mesh` 路径与物理/外观字段；平台 CSP 禁止 `eval` 时脚本走内联 script，
`onInteract` 能正常注册。CLI 真预览里按 E 触发 `onInteract` 已是回归断言。

glTF 图片也从 `bufferView/blob:` 拆成真实图片文件，并生成模型索引让运行时直接选
glTF 或 bin；线上版本包里刷屏的纹理错误和 404 都归零后才算通过。

导出HTML 的标题、描述、首屏大标题和游戏标题全部跟随地图 `displayName`；
每个项目带 `THIRD_PARTY_NOTICES.txt`，页面品牌条和发布面板都能查看版权与来源声明。
所有非 ASCII 资源名会统一改成安全名并同步改写引用，避免线上预览的编码/CORS 错误。
运行时提供 `world.saveGame(slot)` / `world.loadGame(slot)` 与 Ctrl+S 存档，
优先使用 BoxPlay 平台存储，声明 `storage: true`，未连接平台时回退本机存储。

编辑器顶栏、文件菜单与工作台都有入口。CLI 副本内置在 `vendor/boxplay-cli/`，
默认不需要用户另外安装；`LAOYOU_BOXPLAY_SYSTEM_CLI=1` 可强制改用 PATH 里的 CLI。
账号面板走 CLI 的设备码授权：显示验证码和授权页、轮询完成状态、支持取消、登出与关联已有作品；
应用不保存令牌，也不替用户点网页授权。
**上传必须由用户点击**：服务端只接受本机 POST，拒绝跨站 Origin；
首次上传只建私有作品，勾选“发布更新”且已有 `workId` 时才加 `--publish`，
作品 ID 与发布历史回写世界存档，后续改动更新同一个作品。测试用假 CLI 覆盖整条回写链路，
绝不把测试作品发到账号。

编辑器还有独立的 BoxPlay 控制台，把 CLI 的 23 条命令按真实参数全部接进来：
工程识别、SDK、导入、检查、预览、上传、封面、账号、体检、更新检查、setup、
MCP、CI 交付、素材与 Voxa。`dev` / `mcp` 是长驻会话，能看到地址、原始输出并停止；
会改账号或线上状态的命令先二次确认。发布对话框则带“仅检查 / 导出 ZIP / 本地预览 / 解除关联 / 复制命令”。
本地预览直接服务 staging 里的 `dist/`，不上传也不改世界；解除关联只删本机绑定，
不会动 BoxPlay 上的作品。工作台还能把多个世界打成一份项目集 ZIP，导出的 ZIP
也能从文件菜单重新导入编辑器。

`npm run test:boxplay` 的 53 项断言覆盖构建、内置 CLI 来源、CLI 检查、ZIP 下载、
紧凑模型解码、本地预览、批量导出、编辑器入口、账号登录/登出/关联/封面、
假 CLI 发布回写与解除关联，以及导出后的静态项目在真浏览器里进入运行态并推进 tick。
