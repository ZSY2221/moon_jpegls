# MoonJLS

[English](README.md) · [两分钟评审指南](docs/REVIEWER_GUIDE.md) · [项目技术说明书](docs/PROJECT_OVERVIEW.zh-CN.md) · [多分量文件与规划验收](reports/user-planes-20261202/README.md) · [工作台](https://zsy2221.github.io/moon_jpegls/web/)

MoonJLS 用于高精度整数图像的无损或有界近无损 JPEG-LS 交换。一个 MoonBit 核心同时驱动 Native CLI、JS 与 Wasm GC SDK。核心保留预测行，命令行管道和 Worker 可以在输入仍到达时交付重建行。

## 运行工作台

在仓库根目录执行以下命令。

~~~sh
node sdk/build.mjs
node web/build.mjs
python -m http.server 8000 --bind 127.0.0.1 --directory web/dist
~~~

打开[本机工作台](http://127.0.0.1:8000/web/)，加载 8 位或 16 位显微图像，选择 ILV 和 NEAR 后运行。扫描检查器展示实际编码次序和分量尺寸，误差计算使用原始整数样本。可下载 JPEG-LS 码流与运行报告。[浏览器检查](web/README.md)

单张 PGM 可在高级设置启用物理预算。缓冲交换单文件上限 4 MiB，支持浏览器文件输出时单分量上限为 128 MiB。在「多分量物理交换」添加 2–4 个同规格的 PGM 或 U16 RAW 平面，逐分量填写标定后运行 MoonBit 生成的候选。体积来自实际编解码与全样本核验，选择的 JLS、v2 sidecar 和报告可交给仓库外 Native 工程恢复。[栅格交换](docs/RASTER_EXCHANGE.md) · [Native 编码与恢复](examples/raster-stream/README.md)

Native CLI 可从管道压缩一张小图并检查结果。

~~~sh
printf 'P5\n3 2\n255\n\000\177\377\001\052\020' |
  moon run --target native cmd/moonjls -- encode-pgm 0 - sample.jls 7
moon run --target native cmd/moonjls -- inspect sample.jls --json
~~~

有 H/V 采样的图像可从独立分量 PGM 编码，并解码到各自尺寸的 PGM。[CLI 与 SDK 接口](docs/API.md) · [流式管道示例](examples/stream_pipeline.sh) · [MoonBit 消费示例](examples/consumer/README.md)

Native ILV=1/2 用有界定位窗口读取常规 planar 文件，逐行编码并合并写出。`encode-scans` 可声明同一帧的混合扫描和原始分量文件。独立大文件工具用精确物理误差预算压缩并验收已知高度的 PGM 或 U16 RAW。[混合扫描配置](docs/API.md#native-mixed-scan-configuration) · [大文件栅格交换](examples/raster-stream/README.md)

Native 的 `plan-raster-scans` 从 v2 请求生成候选。独立工具的 `compare` 子命令按累计暂存配额实际试编。固定的 67,117,056 B 输入在 160 MiB 下完成原来的三个候选并发布赢家。[写量、验证与独立恢复](reports/native-resource-proof-20261202/README.md)

固定用例上，0.12.6 相对 0.12.5 的完整三候选比较墙钟和进程树 CPU 分别下降 14.39% 和 13.00%。赢家的独立恢复另行计时，墙钟下降 30.63%。各结果为 WSL 上四对实测的配对降幅中位数。[计时与核验](reports/native-interleaved-20261203/README.md)

## 已验收范围

| 阶段 | 交付能力 | 核验记录 |
| --- | --- | --- |
| M2 | 2–16 位编码精度、独立 MAXVAL、合法 NEAR、LSE1 预置 | [388 组 M2 矩阵](reports/t87-m2-20261125/synthetic-matrix.md) |
| M3-A | 多分量非交错扫描、跨扫描 LSE1 默认值 | [M3-A 验收](reports/t87-m3a-20261125/README.md) |
| M3-B | ILV=1 行交错、ILV=2 样本交错、H/V 采样与边缘 MCU | [JS、Wasm GC、Native 的官方 Annex E 12/12](docs/CONFORMANCE_RESULTS.md) |
| 点变换 | 无映射 Pt=0–15、双误差域和精确 32 位输出 | [Pt 与采样独立验收](docs/POINT_TRANSFORM_RESULTS.md) |
| M4 已交付增量 | 交换格式内嵌 Wt=1–255 LSE2/LSE3 编解码，覆盖重定义和按分量选择 | [映射向量与复跑](docs/EMBEDDED_MAPPING_RESULTS.md) |
| M4 表规范流 | C.4 无帧流读写、替换与不可变表快照 | [C.4 验收](docs/TABLE_STREAM_RESULTS.md) |
| M4 简略图像 | C.3 编解码从显式外部快照引用映射表 | [C.3 验收](docs/ABBREVIATED_IMAGE_RESULTS.md) |
| M4 重启间隔 | 三种交错模式的 DRI 与 RST 状态复位 | [重启验收](docs/RESTART_INTERVAL_RESULTS.md) |
| M4 延后高度与扩展尺寸 | DNL、LSE4 和合法标记位置 | [几何与标记验收](docs/FRAME_GEOMETRY_RESULTS.md) |

HP 1.00 独立双向验证了全部 12 条。CharLS Wasm 0.10.0 验证其支持的 10 条，E.2-7/8 的采样超出该参考版本的能力。报告记录源码、产物、输入、重建和候选码流的身份。NASA LOLA 是公开高程数据实验，核对同一码流的 1,036,800 个重建样本。[复跑与证据](docs/CODEX_M3B_HANDOFF.md) · [LOLA 数据出处](tests/fixtures/LUNAR_DATA.md)

~~~sh
moon test core --target js --deny-warn
moon test core --target wasm-gc --deny-warn
CC=clang moon test core --target native --deny-warn
~~~

纯 MoonBit 编解码实现位于[编码器](core/encoder.mbt)、[解码器](core/decoder.mbt)与[上下文模型](core/model.mbt)。[Native CLI](cmd/moonjls/main.mbt)链接同一个核心，[MoonBit 桥接](cmd/bridge/bridge.mbt)生成 JS 与 Wasm GC 产物。[SDK](sdk/index.mjs)、[Worker](sdk/worker.mjs)与[工作台](web/app.mjs)负责宿主传输和呈现。[实现地图](docs/MOONBIT_IMPLEMENTATION_MAP.md)

## T.87 Part 1 路线

MoonJLS 在已公开的资源上限内实现 ITU-T T.87 / ISO/IEC 14495-1 Part 1 的编码、解码和数据格式。官方 Annex E 12 条均使用 Pt=0。Pt、映射和简略格式、重启、扩展尺寸与标记语法另有补充验证。[验收矩阵](docs/T87_CONFORMANCE_PLAN.md) · [支持范围](docs/SCOPE.md) · [发布证据](docs/MOONCAKES_RELEASE.md)
