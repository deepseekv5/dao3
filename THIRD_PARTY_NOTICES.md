第三方素材与授权说明 / THIRD-PARTY NOTICES
==========================================

本项目（DAO3 编辑器复刻）的**代码**按 Apache License 2.0 发布（见 `LICENSE`）。
但"代码"和"素材"是两件事，本文件说清楚每一类东西的来路与能否再分发。

## 0. 完整声明范围与总原则

本声明覆盖：老攸元宇宙（dao3复刻）的本地编辑器、桌面便携包、网页体验版、
从编辑器导出的 BoxPlay 网页项目、GitHub Pages 上的介绍站与文档、更新海报、
以及随这些产物一起分发的脚本、模型、贴图、音效、地图数据、示例工程与第三方工具副本。

一句话结论：**本仓库自行编写的代码按 Apache-2.0 发布；第三方代码、平台工具、
官方素材、用户地图与模型不因此自动获得 Apache-2.0 授权。** 版权边界按各自原始权利人的
许可与条件执行。任何“能在本项目里打开、导入、导出或播放”的事实，都不代表本项目对相关
内容拥有著作权，也不代表相关权利人授予了再分发、改编、商用或公开演出许可。

方块图集与两张 ID/规格表来自 Apache-2.0 的上游仓库，可再分发；官方赛道模型、音效、
赛车模板地图数据以及用户从官方平台导入的地图、实体、脚本、UI 资源，其权利归原作者或
box3lab / 神岛实验室及其权利人所有。官方赛车模板地图数据
（`official-project/racing-template.json.gz`）随包分发但默认不启用：首次启动时由用户在应用内
明确确认“我有权获取并使用该地图”之后，服务端才把它装进世界库。未经确认时运行的是程序化
生成的示例地形。该确认记录在 `server/data/consent.json`，随时可在工作台左侧「模板授权」改。

导出的 BoxPlay 网页项目会把当前世界引用的模型、音效、图片与脚本复制到 `dist/` 中。
这些资源只是对用户既有世界的技术性打包；如果其中含有官方素材、Voxa 素材库模型、
第三方音乐或其他受保护内容，使用者必须自行确认有权导出、托管和公开运行。点击
“进入体验”“生成并上传”“发布更新”或任何同类按钮，即表示使用者确认自己具备相应权利，
并同意仅在自己授权的范围内使用本项目进行兼容性研究、本地创作或交付。

本项目依据公开文档、类型声明与可公开访问的静态资源实现接口兼容；与 box3lab、
神奇代码岛、dao3.fun、BoxPlay 及其关联公司无任何隶属、背书、授权或合作关系。
“BoxPlay”“dao3”“神奇代码岛”“神岛”等名称与标识归各自权利人所有，本项目仅用于
说明兼容性，不主张商标权，也不暗示官方认可。

若你是某类素材或代码的权利人，认为本项目的分发超出了你授权的范围，请通过仓库
Issue 或介绍站提供的联系方式提出；仓库所有者会在核实后删除、替换或禁用对应内容。
本声明不构成法律意见，也不替代原始许可证或平台服务条款。


1. 本仓库自己编写的部分（Apache-2.0）
-------------------------------------
`server.js`、`start.mjs`、`public/js/*`、`public/css/*`、`public/*.html`、
`scripts/*`、`test/*`、`docs/*`，以及 `public/data/block-atlas.json` 的构建脚本。

这些代码依据官方**公开发布**的文档与类型声明独立编写，目标是接口兼容：
读得懂官方导出的地图、跑得动官方写法的脚本。未复制、未反编译、未分发任何官方源代码。


2. Three.js（MIT）
------------------
    路径：public/vendor/three/{three.module.js, GLTFLoader.js, GLTFExporter.js, OrbitControls.js}
    授权：MIT  © 2010-2023 Three.js Authors
    各文件头部保留了原始 license 注释。


2b. box3-local-engine 模型解码器（MIT）
---------------------------------------
    路径：public/vendor/box-model-decoder.js、public/js/box-model.js
    授权：MIT  © box3lab / 神岛实验室
      https://github.com/box3lab/box3-local-engine

    该 bundle 由官方开源工程中的 voxa-project 模型 schema 解码器与 mesher
    解包函数构建而来，仅用于读取用户已导出的官方 `.json+.bin` 模型；
    本项目自己的 Three.js 网格装配代码见 public/js/box-model.js。


2c. BoxPlay CLI（内置副本，许可声明不明确）
-------------------------------------------
    路径：vendor/boxplay-cli/{boxplay.cjs, voxa-worker.cjs, package.json}
    版本：0.1.27
    来源：用户本机已安装的 boxplay-cli；package.json 标为 UNLICENSED。

    内置它只是为了让编辑器的导出/检查/发布在本机零 npm 依赖地工作。
    命令行本体与其工作线程按原字节保存，没有再授权声明；使用它等于使用
    BoxPlay 提供的命令行工具，受 BoxPlay 自身的服务条款约束。
    若 BoxPlay 要求移除再分发副本，删除 vendor/boxplay-cli/ 后编辑器会自动
    回退到 PATH 里用户自己安装的 boxplay，功能边界不变。


3. 上游 Apache-2.0 素材（有授权，随仓库分发被明确允许）
------------------------------------------------------
    Box3Blocks-unityPackage   © 2026 神岛实验室   Apache-2.0
      https://github.com/box3lab/Box3Blocks-unityPackage
    ArenaPro-CLI（含 GameAPI.d.ts / ClientAPI.d.ts） © 2026 神岛实验室   Apache-2.0
    box3-product-document（产品与 API 文档）          © 2026 神岛实验室   Apache-2.0

    本仓库只带其中构建真正需要的两个数据表（副本，连同上游 LICENSE 一起）：
      data/upstream/block-id.json
      data/upstream/block-spec.json
      data/upstream/LICENSE.Box3Blocks.txt
    完整的上游仓库是各仓库自己的 clone，整体列在 .gitignore 的 vendor/ 之下，不入库。

    `public/data/block-atlas.png` 与 `public/data/thumbnails/` 是上述上游纹理的
    **派生产物**（由 `scripts/build-block-atlas.mjs` 在构建期合成），按 Apache-2.0
    的 Derivative Works 条款随本仓库分发，并在此声明来源与"经过修改"这一事实。

    上游 200MB+ 的完整仓库不镜像在本仓库里。需要从零重建图集时自行取回：
      git clone https://github.com/box3lab/Box3Blocks-unityPackage.git vendor/Box3Blocks-unityPackage
      npm run build:atlas


4. CC0 机甲模型（骨骼皮肤预设）
----------------------------------------
    atlas-09   © Ramon Linares   CC0 1.0 Universal
      https://github.com/RamonLinares/atlas-09

    随仓库分发：public/skins/atlas-09.glb（6.9 MB，18 关节 skinned mesh + 10 条自带剪辑）
    与 public/skins/LICENSE.CC0.txt（授权全文）。上游 README 原文：
    "All seven mecha models are free for everyone to use, modify, redistribute, and sell,
    for commercial or noncommercial purposes. No attribution or permission required."
    模型 CC0、代码 MIT；本仓库只用模型，不引入它的查看器代码。

    它作为「骨骼皮肤」这一类皮肤预设存在（玩家 → 项目皮肤库 → 内置机甲），
    关节名与官方 18 个 GameBodyPart 的映射见 public/js/skin-rig.js 的说明与
    test/skin.test.mjs 的实测断言。同一目录还能按上游 README 取另外六台，
    用「骨骼皮肤」按钮自行导入即可，本仓库不预先塞 40 MB 进包里。


5. 随仓库分发、但需应用内确认才启用的官方内容
--------------------------------------------
下列素材来自 dao3.fun 的内容服务（`static.dao3.fun/block/<CID>`），属于在线游戏内容，
**不在任何开源许可之下**，版权归 box3lab 及其权利人。

    official-project/racing-template.json.gz   官方赛车模板地图数据 2.8MB
                                               （1,523,592 体素 / 199 实体 / 2 个脚本）
    official-project/racing-assets/models/**   20 个赛道模型（由官方 .vb 网格转换而来的 .gltf）
    official-project/racing-assets/audio/**    40 个官方音效 mp3 + index.json
    official-project/cids.json                 纯哈希索引，不含素材本体

这些内容由**仓库所有者决定随包分发**。这不代表它们获得了 Apache-2.0 或任何再分发许可——
著作权归属没有变化；也不代表本项目获得官方的授权或背书。

因此本仓库**默认不放行**其中任何一项：

- 地图：服务端不会自动安装。首次启动时应用内弹出确认，要求使用者声明"我有权获取并在
  本地使用这些内容，仅用于学习与技术兼容性研究"。确认后才 copy 进
  `server/data/worlds/`；拒绝则保留程序化示例地形。已经由用户改过的示例世界不会被覆盖。
- 模型与音效：闸门在**服务端**。未确认前 `/assets/racing/models/*` 与
  `/data/assets/audio/*` 一律返回 `403`，确认后才按原样发出。
- 三项由同一次确认覆盖（授权依据是同一条声明），决定记在
  `server/data/consent.json`，之后可在工作台「官方素材授权」改主意；
  清掉该记录，素材立即退回 403。

网页体验版 <https://deepseekv5.github.io/dao3play/> 是静态托管，没有服务端可用来做这道
闸门，因此确认点改为首屏那张卡：它列明来源、著作权与"点「进入体验」即表示你确认有权
使用"。这是同一分发决定在浏览器侧的等价实现，不是绕过。

按 CID 重新取回（仓库被裁剪或字节对不上时用；取回 ≠ 放行，上面那道确认仍然生效）：

    npm run fetch:official
    npm run fetch:audio      # 只取音效，写回 official-project/racing-assets/audio/

脚本按 `official-project/cids.json` 里的 CID 逐个下载，并用
sha256 → base58btc 重算 CID 校验内容一致（校验实现已用官方音频 40/40 验证）。
可用 `DAO3_GATEWAY=` 指向你自己的镜像。

仍然**不**随仓库分发的：

    server/data/**                  本地地图存档与世界上传件（运行时产物）
    public/assets/**, public/data/assets/**   运行时产物位置，不是素材来源

    万一素材缺失（仓库被裁剪、手工删过）：编辑器与运行时功能仍然完整，199 个官方实体的
    名称、位置、标签、玩法逻辑照常；缺网格的实体显示为占位盒，缺音频的
    音效槽在玩家面板里标注"（缺文件）"而不是静默失效。
    未授权导致"读不到"时，实体仍会原样保存在地图里——读不到素材不会把数据弄丢。


6. 与官方的关系
--------------
本项目与 box3lab / 神奇代码岛（dao3.fun）官方**无任何隶属、授权或背书关系**。
站点内每次首次进入都会展示同一份免责声明。
