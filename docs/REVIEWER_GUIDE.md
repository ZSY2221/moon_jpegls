# MoonJLS 两分钟评审指南

MoonJLS 面向科研栅格、高程数据等整数图像的 JPEG-LS 无损和有界近无损交换。一个 MoonBit 内核驱动 Native CLI、JS 与 Wasm GC SDK。流式解码允许下游在收到完整帧之前逐行接收重建。[源码地图](MOONBIT_IMPLEMENTATION_MAP.md)

## 一次运行

可打开公开工作台，或从仓库根目录构建同一工作台。[工作台](https://zsy2221.github.io/moon_jpegls/web/) · [部署记录](https://github.com/ZSY2221/moon_jpegls/deployments)

~~~sh
node sdk/build.mjs
node web/build.mjs
python -m http.server 8000 --bind 127.0.0.1 --directory web/dist
~~~

打开本机工作台的 `/web/`。选 16 位显微样例，设置 ILV=2 和 NEAR 后运行，检查扫描次序、分量尺寸、原始整数、重建整数和误差，再下载码流或运行报告。选择「采样 JPEG-LS」可观察 H/V、实际分量尺寸和末组补行。兼容证据区提供当前构建、固定源码和支持范围。[工作台说明](../web/README.md) · [16 位实跑截图](../reports/t87-m3b-20261126/public-delivery/microscopy-16-ilv2.png) · [采样结构截图](../reports/t87-m3b-20261126/public-delivery/microscopy-sampled-structure.png)

用 90–120 秒演示文件恢复：上传一张 P5 PGM，保持 Pt=0 和缓冲下载。在高级设置启用物理预算。普通图像由使用者声明比例、偏移和单位。运行后检查 NEAR、误差上界、实测误差与核验样本数，下载 JLS、栅格元数据和报告。最后用仓库外的示例恢复同一批整数。有原图时对每个样本核对。兼容路径可另打开 C.3 文件、选 C.4 表流，再下载不透明表项的实际字节。[预算与恢复](RASTER_EXCHANGE.md) · [独立工程](../examples/raster-restore/README.md)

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
