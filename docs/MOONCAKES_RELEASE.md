# Mooncakes 与复审前交付

## 0.12.6 · 2026-12-03

样本交错的常规编解码批量处理向量并保留逐字节流式语义。多分量 v2 独立恢复复用精确整数误差检查。完整三候选和独立恢复各运行四对核验。冻结源码、包、CI 和 Pages 的身份见交付 PR。[计时与产物](../reports/native-interleaved-20261203/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-deep-0125-20261203)

## 0.12.5 · 2026-12-03

独立扫描和行交错的常规模式复用上下文索引检查，编码复用梯度查表的既有范围检查。四对标量和四对完整任务分别验收，保持码流、预算和独立恢复身份。[性能与正确性](../reports/native-scalar-20261203/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%3Fmoonjls-native-scalar-20261203)

## 0.12.4 · 2026-12-03

核心以值传递预测邻域，按可用位批量读取 Golomb 前缀，并合并可安全打包的短码写入。固定三候选四对对照核对所有产物和累计写入，旧消费者重新比对全部样本。包身份、CI 与线上构建见交付 PR。[性能与正确性](../reports/native-entropy-20261203/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%3Fmoonjls-native-entropy-20261203)

## 0.12.3 · 2026-12-03

在适用的正 NEAR 规范行上用已实测最大误差进行快速证明，保留超界时的精确归约。ILV2 复用首分量上下文。固定三候选四对实测、文件一致性和仓库外恢复均已验证。包身份和线上状态见交付 PR。[性能与正确性](../reports/positive-near-ilv2-20261203/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-positive-near-20261203)

## 0.12.2 · 2026-12-03

Native `encode-scans` 和支持私有比较路径的独立消费者使用有界写缓冲，宿主在实际存储类型保证范围时省略冗余遍历，NEAR=0 候选分量使用规范字节比较。四对完整对照核对原三个候选、配额和独立恢复。归档、受测源码和线上构建由交付 PR 对应。[性能证据](../reports/native-compare-performance-20261203/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-native-compare-performance-20261202)

## 0.12.1 · 2026-12-02

Native v2 保留原扫描候选、预算和恢复格式。顺序独立扫描直接计算重建摘要，全无损候选在逐行相等和逐分量摘要核对后复用冻结输入的规范摘要。其他布局继续重排暂存。实测 160 MiB 配额和旧消费者恢复记录见本版报告，包源码与交付记录由对应 PR 绑定。[本版验收](../reports/native-resource-proof-20261202/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-resource-proof-20261202)

## 0.12.0 · 2026-12-02

Native CLI 从 v2 请求生成与 SDK 一致的扫描规划。独立工具使用一次原始输入暂存和累计中间文件限额执行并比较实际候选；仍发布既有 v2 sidecar。[Native 本版实测](../reports/native-plans-20261202/README.md)

## 0.11.0 · 2026-12-02

新增公共 MoonBit 扫描规划和工作台用户平面导入。浏览器按验证完成的候选实测体积，继续生成既有 v2 sidecar。受测源码、独立归档消费和公开包身份见交付 PR。[本版验收与复现](../reports/user-planes-20261202/README.md)

## 0.10.2 · 2026-12-02

工作台在输出写入和可选摘要更新完成后，把可独占的整块 JLS 缓冲直接转交给解码 Worker。Chrome 的两种后端均验证 348,756 B 中继复制降至零，码流和完整重建摘要保持一致。[实测和复现](../reports/worker-relay-20261202/README.md) · [包版本元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.10.2)

## 0.10.1 · 2026-12-02

多分量 v2 交换在同次任务中按分量复用 MoonBit 的精确预算和物理误差结果。三种扫描布局的预算进程由 15 次降到 3–5 次。六组码流、sidecar、重建文件和恢复报告与 0.10.0 字节一致。[对照与复跑](../reports/multiplane-budget-20261202/README.md) · [包版本元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.10.1)

## 0.10.0 · 2026-12-02

本版增加 Native 明示暂存策略、逐分量精确预算与 v2 sidecar 示例、Linux/WSL 交换任务恢复及工作台文件输出。受测源码、打包源码、合并提交和部署分别核对，公开注册表与独立安装见交付 PR 的发布记录。[0.10.0 验收](../reports/overnight-20261201/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-overnight-20261201) · [包版本元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.10.0) · [Pages 构建](https://zsy2221.github.io/moon_jpegls/web/build-info.json)

## 0.9.2 · 2026-12-01

`ZSY2221/moon_jpegls@0.9.2` 优化 Native 常规 planar 文件的输出写入。完整码流一致性、系统调用实测、管道与最终刷新回归随 0.9.2 记录。[0.9.2 实测](../reports/native-output-batch-20261201/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-planar-output-batch-20261201) · [匿名包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.9.2) · [公开 ZIP](https://download.mooncakes.io/user/ZSY2221/moon_jpegls/0.9.2.zip)

## 历史发布 0.9.1 · 2026-12-01

`ZSY2221/moon_jpegls@0.9.1` 将 Native 常规 planar 文件读取合并到有界分量窗口。码流兼容性、三档高度实测和仓库外消费入口见本版记录。[0.9.1 实测](../reports/native-read-ahead-20261201/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-planar-read-ahead-20261201) · [匿名包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.9.1) · [公开 ZIP](https://download.mooncakes.io/user/ZSY2221/moon_jpegls/0.9.1.zip)

## 历史发布 0.9.0 · 2026-12-01

`ZSY2221/moon_jpegls@0.9.0` 增加 Native 常规 planar 文件定位读取和混合扫描配置。独立大栅格示例使用已公开的 MoonBit API，保留 0.8.1 作为可复跑的精确依赖。本版验证、发布身份和仓库外消费记录见验收索引与交付 PR。[0.9.0 验收索引](../reports/host-streaming-20261201/README.md) · [匿名包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.9.0) · [公开 ZIP](https://download.mooncakes.io/user/ZSY2221/moon_jpegls/0.9.0.zip)

## 历史发布 0.8.1 · 2026-12-01

`ZSY2221/moon_jpegls@0.8.1` 已公开。受测和打包源码为 `dda7d97e8be5c4fe59cd37f24ea5bf07c46cea7c`，GitHub 交付提交为 `62e75284df727b7688f7bf7f6d0d25847673164d`。公开 ZIP 为 779,470 B，SHA-256 为 `688a7b293243947c01d6b18ab96c4278f9217e877fca79e376331ba00f061dc5`。[PR #14](https://github.com/ZSY2221/moon_jpegls/pull/14) · [匿名包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.8.1) · [公开 ZIP](https://download.mooncakes.io/user/ZSY2221/moon_jpegls/0.8.1.zip)

在仓库外使用全新工具目录在线安装，Native、JS、Wasm GC 均通过公开核心与栅格 API 探针。独立 Native 工程恢复发布时 Chrome 导出的 15,984 个 Lily 样本。提供原图时最大整数误差为 2，物理误差界限为 0.5 count。省略原图时，恢复报告的 `originalComparison.status` 为 `not_run`。[公开验收索引](../reports/080-audit-20261201/README.md) · [机器可读收据](../reports/080-audit-20261201/release-0.8.1.json)

## 公开发布 0.8.0 · 2026-12-01

以下旧版本段落保留各自发布时的历史状态。

ZSY2221/moon_jpegls@0.8.0 已公开。冻结产品与打包源码为 93632e505cecc88c9e19d74918bade73203a0339。归档 744,260 B，SHA-256 为 c41ef11b7cd82850ff2e147d0c26b8263030ff9a3e39b957261da130525d372e。公共注册表全新安装后，Native、JS、Wasm GC 验证精确十进制 NEAR 与整数恢复。独立 Native 工程恢复实际 NASA LOLA 和 Lily 的四份下载，并核对 sidecar、尺寸、样本字节、原图误差和严格尾部。仅有 JLS 和 sidecar 时，原图误差记录为 not_run。

[PR #13](https://github.com/ZSY2221/moon_jpegls/pull/13) · [匿名包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.8.0) · [版本绑定](../reports/raster-exchange-20261201/version-bindings.json) · [公开消费收据](../reports/raster-exchange-20261201/package-public.json)

## 公开发布 0.7.1 · 2026-12-01

ZSY2221/moon_jpegls@0.7.1 已公开。Native、JS、Wasm GC 在仓库外通过公共注册表安装并通过组合用例。归档 713,119 B，SHA-256 为 7d0c79a6b611a15b9934dc0af8048a881bb19c6484b584332f4dba4a0b047589。源代码、基准、Pages 资产复核和包收据分开绑定。[PR #12](https://github.com/ZSY2221/moon_jpegls/pull/12) · [交付收据](../reports/round2-20261201/delivery.json) · [匿名包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.7.1)

## 0.7.0 Part 1 项目验收（2026-11-30）

`ZSY2221/moon_jpegls@0.7.0` 已公开发布。归档 709,709 B，SHA-256 为 `62057a73439e94fcb740613a724562109acdd5bdcedda7de238c70d1a643f0ea`。受测产品与打包源码均为 `6f12a5704a92a202bcf8236e80066c3439cf72c7`。公共注册表全新安装后，Native、JS、Wasm GC 各通过 65,536×1 的 LSE4 与 DNL 组合编解码。PR 的交付提交包含后续证据。[公共版本元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.7.0) · [发布收据](../reports/part1-20261130/mooncakes-publication.json) · [PR #11](https://github.com/ZSY2221/moon_jpegls/pull/11)

## 0.6.0 DRI/RST 重启间隔（2026-11-30）

`ZSY2221/moon_jpegls@0.6.0` 已发布。归档 682,989 B，SHA-256 为 `eb7084f3fd2a7df913b4341a68d3a9ccd03d6f97b270ea0e1df210a552d5610f`。受测产品及打包源码为 `161bb83f4ff2f18d223b101da538fc89dbb4b459`。Native、JS、Wasm GC 从公共注册表全新安装并验证 39 B 重启流、两行重建和 RST0 计数。[公开包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.6.0) · [发布收据](../reports/m4-restart-20261130/mooncakes-publication.json) · [PR #10](https://github.com/ZSY2221/moon_jpegls/pull/10)

## 0.5.0 C.3 简略图像（2026-11-30）

`ZSY2221/moon_jpegls@0.5.0` 已发布。归档 669,435 B，SHA-256 为 `727b2e3f23b400d49d180f5721e16aed057aaea7ab3b0095b7618e7661017478`。受测产品和打包源码均为 `4692684c37f0c300ef083f5b6b73470677a4ce40`。全新在线安装在 Native、JS 和 Wasm GC 独立运行 C.3 编解码，核对 29 B 码流与四个映射样本。[公开包元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.5.0) · [发布收据](../reports/m4-c3-20261130/mooncakes-publication.json) · [PR #9](https://github.com/ZSY2221/moon_jpegls/pull/9)

## 0.4.0 正式发布（2026-11-30）

`ZSY2221/moon_jpegls@0.4.0` 已公开。归档大小 656,510 B，SHA-256 为 `1e13323092eabc6a262ea747d6c43bd348143984305fddf44c4cc9385756be65`。在仓库外全新工程在线安装，Native、JS、Wasm GC 各通过 10 项核心 API 检查，包括 15 B 的独立 C.4 编码与原快照隔离。候选离线消费和发布预检也通过。[匿名版本元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.4.0) · [发布与在线消费记录](../reports/m4-tables-20261130/mooncakes-publication.json)

受测产品与包源码均为 `e9d516f2df378cd0780df2027ab1d8058eefd211`。后续提交追加验证与发布记录。发布后的 Web SDK 由 main 的 Pages 产物交付。[PR #8](https://github.com/ZSY2221/moon_jpegls/pull/8) · [候选 CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/46415610455) · [工作台构建](https://zsy2221.github.io/moon_jpegls/web/build-info.json)

## 0.3.0 正式发布（2026-11-30）

`ZSY2221/moon_jpegls@0.3.0` 已公开，归档为 640,228 B，SHA-256 为 `dcf51d901a05e45eabcfae505e6c9d1ec0dbbe58aaae7af4aa4e4fa61afd5f12`。仓库外的全新消费工程从公共注册表安装后，Native、JS、Wasm GC 各通过 9 项核心 API 检查，包括 Annex H.4.5 的精确编码、编码索引和 36 B 交付。已通过候选离线安装和发布预检。[精确版本元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.3.0) · [发行与消费证据](../reports/m4-opaque-20261130/mooncakes-publication.json)

受测产品和包来源为 `7b4e592d92ac3848469fee55dcc519d58a60931a`。其后的证据提交记录发布与回归，对应最终合并与 Pages 构建。浏览器使用静态部署的 SDK 和生成产物。[PR #7](https://github.com/ZSY2221/moon_jpegls/pull/7) · [候选 CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/46400951320) · [构建标识](https://zsy2221.github.io/moon_jpegls/web/build-info.json)

## 0.2.0 正式发布（2026-11-30）

`ZSY2221/moon_jpegls@0.2.0` 已公开。Native、JS、Wasm GC 从全新仓库外项目安装同一版，各通过 8 项公共 API 检查，包括实际生成并核对 40 B 的 Wt=1 码流。离线候选同样通过。注册表与公开归档均返回 HTTP 200，归档为 627,951 B，SHA-256 为 `8bf39d59a22a8c0305b1f84e563a0e0a85c059296b743a092b8a904cbdc7538a`。[匿名版本元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.2.0) · [归档与新环境消费记录](../reports/m4-wt1-20261130/mooncakes-publication.json)

| 对应项 | 固定版本与复跑 |
| --- | --- |
| 受测核心与包源码 | `38693dc65a6d5f29c402073d43d4600ab8d8034c` |
| SDK 标记快照交付 | `d4124cb00df64071a8285cef084770415ba78f04`。后续差异仅涉及手写 SDK 和测试、证据。核心、MoonBit 桥接、Native 和模块声明相同。浏览器加载 GitHub Pages 构建的 SDK 和生成文件。 |
| 最终 GitHub 交付及 CI | [PR #6](https://github.com/ZSY2221/moon_jpegls/pull/6) · [main 运行](https://github.com/ZSY2221/moon_jpegls/actions/workflows/verification.yml?query=branch%3Amain) |
| Pages 构建 | [工作台](https://zsy2221.github.io/moon_jpegls/web/) · [构建标识](https://zsy2221.github.io/moon_jpegls/web/build-info.json) |
| 回归与验收 | [标记预算和 Wt=1 结果](../reports/m4-wt1-20261130/) |

首次匿名请求遇到 TLS 握手错误，第二次下载的校验断言停止。确认直接下载和候选文件一致后，复跑器分别捕获 HTTP 状态和二进制正文，成功核对归档哈希后调用 `moon add ZSY2221/moon_jpegls@0.2.0`，并在三个目标执行 `moon run --release --frozen`。该消费工程使用公共包核心 API。

## 2026-11-26 正式发布

`ZSY2221/moon_jpegls@0.1.0` 已由现有 `ZSY2221` 账号正式发布。发布前匿名版本查询为 HTTP 404，`moon publish --frozen` 退出码 0、服务端 200。发布后匿名元数据和公开 ZIP 均返回 200，状态为 PUBLIC。归档为 615,635 B、219 个文件，SHA-256 与预先验收的包一致。

| 对应项 | 固定值或验收入口 |
| --- | --- |
| `tested_source_sha` | `e32c9161b4679656aa1aba7f01374150a1a9951a`。[回归记录](../reports/november-release-20261126/release-regressions.json) · [候选 CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/45823530089) |
| `package_source_sha` | `e32c9161b4679656aa1aba7f01374150a1a9951a`，由洁净 Git 归档打包。公开包 SHA-256 为 `09122f4a16ec828ff7b7e88a855bacdef5614ee313d33573dc94b2ee2180fffb`。[公开元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.1.0) · [公开 ZIP](https://download.mooncakes.io/user/ZSY2221/moon_jpegls/0.1.0.zip) |
| `delivery_sha` | 以 [PR #5 合并记录](https://github.com/ZSY2221/moon_jpegls/pull/5)的实际合并提交为准，与 [main CI](https://github.com/ZSY2221/moon_jpegls/actions/workflows/verification.yml?query=branch%3Amain)及[线上构建标识](https://zsy2221.github.io/moon_jpegls/web/build-info.json)核对。冻结后的提交记录发布证据和复跑器。模块、核心、SDK、Worker、Web 源码和构建配置沿用受测版本。 |
| 复审与演示 | [两分钟评审入口](REVIEWER_GUIDE.md) · [事实清单](../submission/2026-11/FACTS_FOR_APPLICANT.md) · [公开工作台](https://zsy2221.github.io/moon_jpegls/web/) |

包内检查了 `moon.mod`、BSD-3-Clause LICENSE、THIRD_PARTY_NOTICES 和必要 MoonBit 源码。模块无额外直接依赖。归档排除了缓存、报告、申报材料和生成的 SDK/Web 产物。SDK 和 Worker 使用 GitHub 源码构建，另行验收。

离线验证通过临时回环注册表安装候选。正式在线验证在仓库外建立全新的 Moon 工程和 `MOON_HOME`，禁用依赖缓存，通过公共注册表执行 `moon add ZSY2221/moon_jpegls@0.1.0`。公开 ZIP 校验匹配，安装后的核心源码哈希匹配。Native、JS、Wasm GC 各通过七项公开 API 检查，覆盖 16 位 NEAR=0/3、行交付与严格尾随、ILV=2、H/V 边缘几何、Pt 重建 65,540、Wt=1 映射以及 LSE3 续表。[离线与线上收据](../reports/november-release-20261126/mooncakes-publication.json)

复跑使用 Python、curl 和所示 MoonBit 工具链。Windows Native 运行使用实际 WSL 名称，可用 `--wsl-distro` 指定。将 `PATH_TO_ZIP` 换为上述公开 ZIP 的本地副本。复跑器再次从公共地址核对 ZIP，并在全新环境在线安装。

~~~sh
python reports/november-release-20261126/verify_release_consumer.py --mode public --version 0.1.0 --archive PATH_TO_ZIP --output online-consumer.json
~~~

早期匿名探测在安装前遇到传输断开和站点返回 HTML。修正到官方下载域并重跑后，完整线上安装通过。正式发布执行一次。

## 历史 M3-B 候选

2026-11-26（Asia/Singapore）。以下记录绑定 M3-B 历史候选 `ZSY2221/moon_jpegls@0.1.0` 的 [`8c5882f`](https://github.com/ZSY2221/moon_jpegls/commit/8c5882f292327393d36763450c886359bd6aa224)。该记录保留当时的打包、离线消费与匿名查询结果。[公开 API](API.md)

| 检查 | 结果 |
| --- | --- |
| 洁净候选打包 | `git archive` 导出固定提交，`moon package --frozen` 退出码 0、0 警告，ZIP 561,350 B、210 个条目。包内核对 LICENSE、moon.mod 与 MoonBit 核心，过滤报告、申报资料、本机工具和生成产物 |
| 离线消费 | 独立临时工程经回环 registry 装入该 ZIP，停服后以 `--frozen` 执行。JS、Wasm GC、Native 各通过 4 个公开 API 用例，覆盖 12/16 位、非默认 MAXVAL 与 RESET、NEAR=0/255 |
| 匿名查询 | 实查当前包及 0.1.0 均返回 HTTP 404。已发布控制包返回 HTTP 200 |
| 全新匿名在线安装 | 在独立 Moon 环境分别请求当前包与固定 0.1.0，均退出 255，注册表返回模块找不到或无权访问。线上消费测试仍待公开包安装 |
| 当时的正式线上发布 | `not_run` |

历史候选 ZIP SHA-256 为 `bdb5022e5cb2b16c4edb7b801c6799582f4ccc6e0b0d80b9b2d76ef5bc08b97f`。消费脚本从仓库根目录接收已固定的 `--commit` 值，构建并记录完整命令、安装来源和样本。[历史打包与消费记录](../reports/t87-m3b-20261126/public-delivery/package-consumer.json) · [历史复跑器](../reports/review-consumer-20261125/run.py)
