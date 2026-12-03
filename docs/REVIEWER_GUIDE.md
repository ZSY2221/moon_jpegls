# MoonJLS 两分钟评审指南

MoonJLS 面向科研栅格、高程数据等整数图像的 JPEG-LS 无损和有界近无损交换。一个 MoonBit 内核驱动 Native CLI、JS 与 Wasm GC SDK。流式解码允许下游在收到完整帧之前逐行接收重建。[源码地图](MOONBIT_IMPLEMENTATION_MAP.md)

0.12.6 的交付记录包含固定大图的样本交错计时、完整三候选比较和旧版独立恢复。评审可从三份码流摘要、每分量误差和写量追溯到固定输入。[本版验收](../reports/native-interleaved-20261203/README.md) · [发布记录](MOONCAKES_RELEASE.md)

0.12.1 的评审入口包含固定三候选的大图写量、配额和逐样本恢复证据，以及 Linux/WSL x86-64 的 Lily 独立恢复包入口。[资源验收和冷启动说明](../reports/native-resource-proof-20261202/README.md)

0.11.0 工作台允许导入自己的 2–4 个 PGM 或 U16 RAW 平面。逐分量预算决定 MoonBit 扫描计划，实际试编决定推荐，选中的文件可交给仓库外 Native 消费者。单分量文件输出、Native 大图与中断恢复继续沿用已有入口。[本版验收与发布入口](../reports/user-planes-20261202/README.md) · [项目说明书](PROJECT_OVERVIEW.zh-CN.md)

0.10.1 减少了多分量交换的预算进程启动，六组恢复文件和报告与 0.10.0 逐字节一致。[对照和当前交付入口](../reports/multiplane-budget-20261202/README.md)

## 一次运行

可打开公开工作台，或从仓库根目录构建同一工作台。[工作台](https://zsy2221.github.io/moon_jpegls/web/) · [部署记录](https://github.com/ZSY2221/moon_jpegls/deployments)

~~~sh
node sdk/build.mjs
node web/build.mjs
python -m http.server 8000 --bind 127.0.0.1 --directory web/dist
~~~

打开本机工作台的 `/web/`。选 16 位显微样例，设置 ILV=2 和 NEAR 后运行，检查扫描次序、分量尺寸、原始整数、重建整数和误差，再下载码流或运行报告。选择「采样 JPEG-LS」可观察 H/V、实际分量尺寸和末组补行。兼容证据区提供当前构建、固定源码和支持范围。[工作台说明](../web/README.md) · [16 位实跑截图](../reports/t87-m3b-20261126/public-delivery/microscopy-16-ilv2.png) · [采样结构截图](../reports/t87-m3b-20261126/public-delivery/microscopy-sampled-structure.png)

## 两分钟多分量演示

提前运行 `python scripts/verify_user_raster.py prepare lily-planes`，并在下载目录准备独立 Native 消费者。[Lily 来源与恢复](../reports/user-planes-20261202/README.md)

1. 导入三个 Lily PGM，填写分量 ID 11、4、19。按 [复跑参数](../reports/user-planes-20261202/README.md) 填标定。
2. 将 ID 19 的 epsilon 从 `1.50` 调到 `0`。确认共享 NEAR 从 1 到 0，独立扫描仍保留前两项的 2 和 3。
3. 使用「实际比较候选」。查看各行的真实 JLS 字节、sidecar 字节和逐分量误差。推荐标为「已测试候选中最小」。
4. 下载选中方案的 JLS 与 v2 sidecar。展开文件哈希，复制对应 Bash 或 PowerShell 命令，替换消费者路径后恢复并核对摘要。

## 单分量 90–120 秒演示

提前在仓库外构建 Native 恢复示例，记下可执行文件路径。[独立工程](../examples/raster-restore/README.md)

1. **0–20 秒**。打开工作台，选择「Lily · 物理预算」。核对首屏的构建版本、后端和 144×111、0–4095 输入范围。该单分量 PGM 取标本第一通道，比例 `-0.25`、偏移 `12.5`、单位 `count` 由使用者声明。
2. **20–45 秒**。运行编码。等 EOF 和全样本核验完成，检查请求的 `0.74999999999999 count`、所选 NEAR 2、物理误差上界与实测最大值 `0.5 count`。切到误差图，点选一个像素查看整数重建和精确物理差。
3. **45–75 秒**。在同一 runId 下下载 `lily-budget.jls`、`lily-budget.raster.json` 和报告。展开文件哈希，下载 Lily 源 PGM，复制本次恢复命令。浏览器报告的独立参考为 `not_run`。
4. **75–120 秒**。在下载目录运行恢复命令，把 consumer 占位路径换成预建的 Native 可执行文件。查看报告中的哈希与 15,984 个比较样本，最大整数误差为 2。省略原图参数时，恢复报告的 `originalComparison.status` 为 `not_run`。

兼容路径可另打开 C.3 文件、选 C.4 表流，再下载不透明表项的实际字节。[预算与恢复](RASTER_EXCHANGE.md)

## 从初审意见到当前证据

早期材料确立了受限 JPEG-LS 子集，对完整标准目标与阶段兼容路径交代不足。MoonJLS 将完整 ITU-T T.87 / ISO/IEC 14495-1 Part 1 的编码、解码和数据格式能力作为最终目标，并为各阶段规定独立参考和可复跑退出条件。[标准计划](T87_CONFORMANCE_PLAN.md) · [阶段路线](ROADMAP.md)

| 已交付阶段 | 可审查证据 |
| --- | --- |
| M2 编码精度、MAXVAL、NEAR 及 LSE1 | [388 组独立矩阵](../reports/t87-m2-20261125/synthetic-matrix.md) |
| M3-A 多分量非交错多扫描与扫描间参数 | [三后端验收](../reports/t87-m3a-20261125/README.md) |
| M3-B 行交错、样本交错、H/V 采样及边缘 MCU | [官方 12 条逐项证据](CONFORMANCE_RESULTS.md) |
| 无映射 Pt 与精确 32 位输出 | [独立参考、65,540 样本与复跑](POINT_TRANSFORM_RESULTS.md) |
| 内嵌 Wt=1–255 映射表编解码 | [LSE2/LSE3、重定义和逐分量选择](EMBEDDED_MAPPING_RESULTS.md) |
| C.4 表规范流与 C.3 简略图像 | [无帧表流](TABLE_STREAM_RESULTS.md) · [外部表编解码](ABBREVIATED_IMAGE_RESULTS.md) |
| DRI/RST 重启间隔 | [三后端和独立参考](RESTART_INTERVAL_RESULTS.md) |
| DNL、LSE4 和标记语法 | [延后与扩展几何](FRAME_GEOMETRY_RESULTS.md) |

JS、Wasm GC、Native 实跑 Annex E 12 条的两个方向，所有候选编码与官方码流逐字节一致，解码与本机 HP 1.00 重建逐样本一致。CI 的十条用例即时调用 CharLS Wasm。E.2-7/8 核对官方字节和归档 HP 重建哈希。工作台的原图比较由本次运行执行，兼容视图展示独立参考档案。[报告和重跑入口](CODEX_M3B_HANDOFF.md)

## 可继续核对

- 三后端执行 MoonBit 核心、黄金流、Native 流式尾部、SDK/Worker、TypeScript 和浏览器检查。官方向量来源、哈希、验收命令与 CI 的实际参考范围由[符合性结果](CONFORMANCE_RESULTS.md)说明。
- NASA LOLA 用于公开数据实验。固定码流的 1,036,800 个样本已由三后端和 CharLS 重建核对。[LOLA 数据](../tests/fixtures/LUNAR_DATA.md)
- 12 条 Annex E 均使用 Pt=0。非零 Pt、映射、简略格式、重启、延后与扩展尺寸各有独立证据。文档列出应用上限、兼容扩展与参考能力边界。[范围](SCOPE.md) · [路线](ROADMAP.md)
- [M3-B PR #2](https://github.com/ZSY2221/moon_jpegls/pull/2) · [Pt PR #3](https://github.com/ZSY2221/moon_jpegls/pull/3) · [映射 PR #4](https://github.com/ZSY2221/moon_jpegls/pull/4) · [复审前交付 PR #5](https://github.com/ZSY2221/moon_jpegls/pull/5) · [C.4 PR #8](https://github.com/ZSY2221/moon_jpegls/pull/8) · [C.3 PR #9](https://github.com/ZSY2221/moon_jpegls/pull/9) · [Mooncakes 在线消费](MOONCAKES_RELEASE.md)
