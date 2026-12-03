# MoonJLS 续跑记录

## 2026-12-03 · 公开 0.12.5 的完整比较与独立恢复

专用工作树 `moonjls-audit-20261201/moon_jpegls`，分支 `codex/moonjls-deep-0125-20261203`，起点为公开 main `9e983a22`。从同一公开包构建的 Native CLI 与独立消费者作为 A。恢复宿主 `4a72431` 的四对独立计时已完成，固定赢家恢复墙钟配对降幅中位数为 30.63%，CPU 为 38.05%。核心 `e1ccef9` 保留 ILV2 常规向量直接编码、精确消费的解码读窗及写位优化。四对完整三候选比较的墙钟与 CPU 降幅中位数分别为 14.39% 和 13.00%。两项 20% 攻关目标仍开放。

原始结果见本机 `.evidence/moonjls-0125-deep/formal-01.json`、`formal-build-01/paired.json`、`restore-prototype/paired-01.json`。恢复时先检查该目录的 `progress.md`、运行进程和各阶段已有收据；正式计时及旧消费者恢复已退出。已封存阶段 ZIP `MoonJLS_Night_Interleaved-Stage_e1ccef9f_Review.zip`。桌面工具链与公网交付命令在同目录 `RELEASE-0.12.6.md`。下一阶段以逐线程 CPU 采样核对候选内剩余成本。

## 2026-12-03 Native 标量常规预测

- 从公开 0.12.4 `f91be7f77daf4303f15426eec2ada0093e2f7463` 接续。受测核心 `1eed6a1` 保留一次上下文检查和编码梯度检查复用。分布局四对及完整任务四对均完成，固定大图完整墙钟与 CPU 配对降幅中位数为 6.36% 和 6.16%。旧消费者核对全部 33,558,528 个样本。[收据与适用范围](../reports/native-scalar-20261203/README.md)
- 符号掩码与解码梯度读取候选已回退并保留原始观测。恢复先检查本机 `.evidence/moonjls-native-scalar-20261203/progress.txt`、活动进程和[交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%3Fmoonjls-native-scalar-20261203)。

## 2026-12-03 Native 邻域和 Golomb 读写

- 从公开 0.12.3 `a2eb2a8bfd64ff334ac462a1e748bcba7e35cd10` 接续。核心 `2943ce9` 通过 Native 核心 73 项及完整四对对照。固定大图墙钟中位数 7,351 → 6,439 ms，CPU 8,089 → 7,122 ms。旧版独立消费者重新核对全部样本，累计写入 155,499,899 B。[试验和产物收据](../reports/native-entropy-20261203/README.md)
- 候选 ILV2 槽位读取在实测中没有收益，已回退。原始样本、失败候选和活动门禁见本机 `.evidence/moonjls-native-entropy-20261203/progress.txt`。恢复先查该文件、活动进程以及[交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%3Fmoonjls-native-entropy-20261203)上的归档与 CI 状态。

## 2026-12-03 正 NEAR 归约和 ILV2 上下文

- 从公开 0.12.2 `3c95067b52b88a140dc7d13c7049d6b779fb4cd8` 接续。宿主 `f3c1b3c` 与核心 `b901c1f` 分开筛查，随后与公开基线跑四对。固定大图完整墙钟中位数 7,255 → 6,129 ms，CPU 7,977 → 6,710 ms，旧版独立消费者重新核对全部 33,558,528 个样本。[结果与原始观测](../reports/positive-near-ilv2-20261203/README.md)
- 本机复跑脚本、收据及交付检查点在 `.evidence/moonjls-next-positive-near/`。恢复前查看 `progress.txt` 与活动进程。归档身份、CI 与部署状态见[交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-positive-near-20261203)。

## 2026-12-03 Native 多候选比较性能

- 分支 `codex/moonjls-native-compare-performance-20261202` 从公开 `d4a0ba28f7ee10b63895863da4cb9f20de1558f7` 接续。宿主 `112a887`、Native 编码写出 `2b2b550`、私有验证写出 `3cede56` 通过最终四对固定大图对照。完整比较墙钟中位数 14,167 → 10,848 ms，CPU 16,173 → 12,020 ms。实际重跑全部三个候选与独立恢复。[性能数据](../reports/native-compare-performance-20261203/README.md)
- 复跑与原始日志在 `.evidence/moonjls-native-compare-performance-20261202/`，`progress.txt` 记录本机活动任务。公开源码与归档状态以[交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-native-compare-performance-20261202)为准。恢复后先查活动进程与已写入收据。

## 2026-12-02 Native 比较资源验证

- 当前分支 `codex/moonjls-resource-proof-20261202`，专用工作树 `moonjls-audit-20261201/moon_jpegls`，公开基线 `7d23e8e544c9fbe75c17014f3bcbc8c78729a460`（0.12.0）。上个本机检查点仍保留在 `codex/moonjls-native-plan-closeout-20261202`。
- G1 `997b76165d443aca9fadc20268e821caaac27c9a` 已完成三候选，累计写入 289,734,119 B，通过 320 MiB 和恰好配额。少 1 B 时保留三个已验证候选的收据并回滚发布。独立扫描直接按 SOF 顺序计算重建摘要，ILV1/2 各保留 67,117,056 B 重建暂存。旧版仓库外消费者核对 33,558,528 个样本。
- G2 `a2315ac67c07c3259b1e99abe375efbe172ae521` 的四对冻结比较完成，所有产物一致，CPU 与进程墙钟均单独记录。G3 `be2a3aa0222c3f9d903b60456166ba4845349916` 与写量预检通过定向验收，160 MiB 实测累计写入 155,500,007 B，旧消费者再次完成逐样本恢复。[本轮机器收据](../reports/native-resource-proof-20261202/resources.json)
- 原始收据、冻结对照、失败日志与复跑脚本位于 `.evidence/moonjls-resource-proof-20261202/`，WSL 目录见 `workspace.txt`。本版发布身份证据以[交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-resource-proof-20261202)为准。恢复后先核对活动任务和注册表，已发布归档只需重新验证。

## 2026-12-02 Native 扫描规划与比较

- 专用分支 `codex/moonjls-native-plan-20261202` 以 0.11.0 的公开 `1ef20c923823b0ca6a4cde22721be2acb3042415` 为基线。0.11.0 的正常发布与公众消费已完成。[上一轮发布收据](https://github.com/ZSY2221/moon_jpegls/pull/23)
- Native 只读的 `plan-raster-scans` 与 SDK 命中相同三个用例，另有 13 个拒绝用例。独立工具的 `compare` 用同一次源暂存比较实际数据。Lily 四候选与浏览器的长度及摘要相同，67,117,056 B 合成原始输入通过完整比较与独立恢复。大图的 CharLS 同流核对 33,558,528 个样本。[本轮收据](../reports/native-plans-20261202/README.md)
- 审查包重新解包会检查相对链接并应用补丁核对 Git 树。0.10.1 的两份修正版和 0.11.0 交付修正版已独立验证，原包保留。不存在扩大候选搜索的直接实测证据。
- 本轮本地任务已回收，原始日志存放在 `.evidence/moonjls-native-plan-20261202/`。下一步在冻结 Git 归档内执行 `moon package --frozen`，按交付 PR 完成 0.12.0 CI、发布和仓库外消费。

## 2026-12-02 用户多分量文件和扫描规划

专用分支 `codex/moonjls-user-planes-20261202` 以公开 0.10.2 的 `54e99411793870860b586b385228f23e6d3fa5aa` 为基线。之前的本机结项仍在 `codex/moonjls-relay-closeout-20261202`。

| 阶段 | 已执行和下一步 |
| --- | --- |
| R1 中继 | 已由 0.10.2 发布和验证，保留两后端每次 348,756 B 的复制载荷节省。已回收原结果。[PR #22](https://github.com/ZSY2221/moon_jpegls/pull/22) |
| R2-A 导入 | 通用 PGM/RAW 输入模型已接入真实文件选择。Node 定向测试覆盖 2/3/4 分量和非法文件。 |
| R2-B MoonBit 规划 | Native、JS、Wasm GC 的 raster 单元测试各 7/7，SDK 跨后端 3/3。源码提交 `fa9cbe3`，冻结公共候选后进行仓库外消费。 |
| R2-C 实测比较 | Chrome 双后端的 Lily 四方案已实际通过，JLS 实测 48,953、58,214、58,444、49,721 B。历史失败保留。报告汇总错误已在 `bd276d0` 修复。 |
| R3 独立交付 | 两种后端的独立选中和手动选中实际下载均由仓库外 0.10.1 验证。候选 0.11.0 的冻结归档消费、正式 CI、Pages 和新包消费待执行。[本轮实测和复跑](../reports/user-planes-20261202/README.md) |

R1 后的顺序独立扫描哈希探针已退出，证据在 `.evidence/moonjls-next-opt-20261202/` 并保留计量失败与纠正后的收据。该探索未改产品源码。R2-B 原始日志在 `.evidence/moonjls-planner-20261202/`，R3 本地浏览器和独立恢复记录在 `.evidence/moonjls-user-r3-20261202/`，最新浏览器原始目录为 `chrome-06`。下一步在候选 Git 归档内运行 `moon package --frozen`，随后以 `python3 scripts/verify_planner_consumer.py --mode offline --help` 核对独立候选消费参数。当前没有待回收的本地运行。暂无本轮 PR 或发布动作。

- 0.11.0 实际交付 `1ef20c923823b0ca6a4cde22721be2acb3042415`，受测和包源码 `6b95ba02db73732ec6c58c479efdca8f74ff35b8`，三者 Git 树 `63f60b579b6bf79499cae626899482c611d8c2b8`。PR 和主分支验收通过，Pages 的 34 项资源已核对。[正式交付收据](https://github.com/ZSY2221/moon_jpegls/pull/23)
- 冻结 ZIP 与公网 ZIP 的 SHA-256 为 `7c9331a8a4c4cffb4864a35a4e633b274e6a8014fdc12a4090495e185ebb7f17`，共 968,659 B。候选离线和公开全新安装的三种 Release 后端均通过。另一仓库外 Native 工程使用该公开安装的同一依赖构建，完成两个所选产物的恢复。网络失败原件保留。所有原始会话已回收。
- 本机交付审查包为 `MoonJLS_Night_Next-Delivery_6b95ba02_Review.zip`。从 origin/main 启动独立的后续分支 `codex/moonjls-native-plan-20261202`，先将规划器接到 v2 请求的 Native 入口，再试验一次输入暂存下的串行候选比较及累计磁盘配额。

## 2026-12-02 工作台 Worker 中继优化

- 从公开 0.10.1 主分支 `dfdfaa9e` 接续，分支 `codex/moonjls-worker-relay-20261202`。0.10.1 的本机交付检查点保留在 `codex/moonjls-budget-closeout-20261202`。
- 只有工作台在写入及摘要更新之后显式允许整块独占缓冲直传。Chrome 两后端各观察到 1,538 个缓冲和 348,756 B JLS 直接转移。端到端耗时变化随后端不同。两种队列峰值、码流、sidecar 和重建摘要一致。独占与部分交付的 Node 定向测试通过。[测量和复现](../reports/worker-relay-20261202/README.md)
- 本轮原始记录存于 `.evidence/moonjls-relay-20261202/`。必要的 Chrome 文件输出回归在 CI 验证缓冲仍附着至写入应答，再由解码 Worker 接管。版本与发布身份以交付 PR 机器收据为准。

## 2026-12-02 多分量预算启动优化

- 从已发布 0.10.0 的主分支 `d486d09d` 接续，分支 `codex/moonjls-budget-startup-20261202`。旧的本机交付检查点保留在 `codex/moonjls-overnight-closeout-20261202`。
- 预算结果的复用限定于同一次任务、同一分量和同一整数误差。小图三类扫描分别由 15 次预算子进程降到 5、4、3 次。六组文件和报告逐字节一致，附篡改、失败回滚、取消和不同任务隔离验收。首轮混合扫描的数秒级波动，以及后来统一到 WSL 存储的全部交替样本均保留。[本轮收据](../reports/multiplane-budget-20261202/README.md)
- 本轮原始运行保存在 `.evidence/moonjls-budget-20261202/`。运行 `python -m unittest discover -s examples/raster-stream -p test_exchange.py` 可核对预算复用边界。候选、CI、发布和公开消费身份由交付 PR 记录。

## 2026-12-01 离机开发

- 工作树 `moonjls-audit-20261201/moon_jpegls`，分支 `codex/moonjls-overnight-20261201`，基线 `21abb48212781b725f210668db27c4883ea5226c`，发布包 0.9.2。G0 已接收原 0.9.1 收据，三个后端和公开 ZIP 的 Native 验证均为 `passed`。没有重启原验收或重复发布。[0.9.1 收据](https://github.com/ZSY2221/moon_jpegls/pull/18) · [0.9.2 基线](https://github.com/ZSY2221/moon_jpegls/pull/19)
- G1 的 stdin/FIFO 显式暂存已通过本地小矩阵、CharLS、慢速链路、超时、取消和写失败测试。资源验收覆盖 6、24、72 MiB，三档峰值 RSS 为 2,996、2,772、3,008 KiB，暂存 RAM 载荷均为 131,072 B。G1 是本地候选，尚未合入或发布。[G1 原始收据及使用方法](../reports/overnight-20261201/G1.md)
- 阶段包默认目录为 `.evidence/moon-jls-night-reviews/`，G1 完整包为 `MoonJLS_Night_G1_ff5fcde1_Review.zip`。新任务日志在 `.evidence/moonjls-overnight-20261201/`。
- G2 的 Native 独立构建、六组小用例、SDK 两后端的同流与同参数样本对照、负例和 v1 定向恢复已通过。该独立消费者只从公开 0.9.2 依赖构建。留存旧依赖访问失败以及两项早期夹具的故障诊断。[G2 小矩阵与边界](../reports/overnight-20261201/G2.md)
- G2 小矩阵提交 `a593d0e8`，阶段包为 `MoonJLS_Night_G2-small_a593d0e8_Review.zip`。余量恢复后，三档资源验收与 CharLS 同流验收均通过。最大档合成输入 67,117,056 B，CharLS 逐样本匹配 33,558,528 个样本。原始日志为 `g2-large-01.json`。[大档收据](../reports/overnight-20261201/g2-large.json)
- G3 `eb9b43d5` 已完成本机 Chrome 1440 px 英文 Wasm GC 与 390 px 中文 JS、键盘、实际下载、取消即重启、注入写失败及仓库外消费者恢复。阶段包 `MoonJLS_Night_G3_eb9b43d5_Review.zip`。[G3 实测](../reports/overnight-20261201/G3.md)
- G4 `0e373dd3` 已通过真实 SIGKILL 的四个故障点、替换和原地修改冲突，以及相同参数重试。使用 12 MiB 规范重建夹具。断电恢复为 `not_run`。包为 `MoonJLS_Night_G4_0e373dd3_Review.zip`。[G4 实测](../reports/overnight-20261201/G4.md)
- G5 `fbc9d955` 已通过 4,608,059 B PGM 的真实 Chrome、注入且实际写盘的 writable、背压、完整性、取消和独立 Native 同哈希恢复。真实系统保存对话框为 `not_run`。阶段包 `MoonJLS_Night_G5_fbc9d955_Review.zip`。[G5 实测](../reports/overnight-20261201/G5.md)
- G6 比较了零 NEAR 的逐行字节快路径。固定码流和所有样本通过，匹配文件系统后的候选端到端更慢，保留现有实现、补丁和两轮完整收据。下一步冻结候选、推 PR，等待必要 CI，按注册表及 GitHub 实际状态只发布一次。无新 PR、CI 或包发布正在运行。[热点证据](../reports/overnight-20261201/G6.md)

```powershell
$stage=(Get-Content .evidence/moonjls-overnight-20261201/g2-consumer-stage.txt).Trim()
$cli=(Get-Content .evidence/planar-output-batch-20261201/public-0.9.2.json -Raw | ConvertFrom-Json).isolatedRoot + '/archive-cli/sources/_build/native/release/build/cmd/moonjls/moonjls.exe'
$tool='/mnt/d/Program Files/GPT_project/moon_jpegls/.tools'
wsl -d OpenAtom-Validation-2204-20261120 --exec "$tool/linux-python312/python/bin/python3.12" examples/raster-stream/measure_multiplane.py --directory "$stage/large-01" --consumer "$stage/_build/native/release/build/moonjls_raster_stream.exe" --cli $cli --deps "$tool/linux-oracle-pydeps"
```

## 0.9.2 Native 输出写入

`codex/moonjls-planar-output-batch-20261201` 从 `c844fd0311c1e444bc157a9bd57d901ed0f83003` 接续。实现提交 `1da7467fd86337cc11b0f153ecc7396bbc0e2290` 已通过 24 次 A/B、14 项冻结码流对照、4 KiB 管道和最终刷新故障回归。本地实验已退出，进度和初次失败记录在 `.evidence/planar-output-batch-20261201/`。源码、发布与公开验收身份见交付 PR。[结果和复跑命令](../reports/native-output-batch-20261201/README.md) · [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-planar-output-batch-20261201)

## 0.9.1 Native 预读历史

更新于 2026-12-01（Asia/Singapore）。`codex/moonjls-planar-read-ahead-20261201` 从 `e7805fcfa319099abead60913b94a559ec35a049` 接续。Native 预读提交 `b3496c3c9b8adbf0f504e53475b827576790bcad` 已通过定向功能与性能验收。独立 `pread` 探针、24 次 A/B 和 14 项冻结码流对照各有收据。本地定向实验已退出，结果记录在 `.evidence/planar-read-ahead-20261201/`。发布状态及冻结 SHA 由本轮 PR 记录。[0.9.1 结果和复跑命令](../reports/native-read-ahead-20261201/README.md) · [0.9.1 交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-planar-read-ahead-20261201)

## 0.9.0 续跑历史

0.9.0 的编解码、Native 和大栅格任务已有实际验收。其续跑分支补齐了工作台入口与内存说明，并建立交接记录。[工作台与交接 PR](https://github.com/ZSY2221/moon_jpegls/pull/17)

## 工作区和固定版本

- 专用工作树为 `moonjls-audit-20261201/moon_jpegls`，续跑分支为 `codex/moonjls-continuation-20261201`。从已合入的产品交付提交 `91e5e87d73ba8388510de574247125d49bc07eb1` 接续。其他工作树的未提交更改仍由各自的工作树保存。
- 工作台改动提交为 `7e6d55e73bbc06fbc34bcb0e5c0be93b3f76bb44`。本地定向检查已退出，Chrome 报告位于 `.evidence/continuation-20261201/chrome-local/browser-receipt.json`。续跑分支的最终 SHA 用 `git rev-parse HEAD` 查询。
- 已发布 `ZSY2221/moon_jpegls@0.9.0`。`tested_source_sha` 与 `package_source_sha` 均为 `942d3a93d65fb126d219d7658afa925f0af8e21a`。原产品 `delivery_sha` 为上列合并提交，三者 Git 树均为 `b9f45c156ac963eff324dbd1847b6db2a635c4bd`。[原产品 PR 与机器收据](https://github.com/ZSY2221/moon_jpegls/pull/16) · [原产品 main CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/46623012606)
- 本次 Pages 可有新的 `source.revision` 与 `buildId`，仍展示包版本 0.9.0。实际分支、合并 SHA、CI 和部署结果从续跑 PR 读取。原产品收据继续使用上述固定身份。[续跑 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-continuation-20261201) · [线上构建清单](https://zsy2221.github.io/moon_jpegls/web/build-info.json)

## 任务和实际证据

| 任务 | 状态 | 实际证据 |
| --- | --- | --- |
| 原始三个应用场景 | 已完成且有实际验收 | 源码、公开入口和实跑逐项对应。[需求矩阵](PROJECT_REQUIREMENTS.zh-CN.md) |
| 采样 DNL/RST 完整流 | 已完成且有实际验收 | `fd22f8d` 的独立模型经 E.2-7/8 校准。四条完整流共通过 36 次解码，覆盖 RST 回卷和末 MCU 补行。HP 1.00N 的直接 DNL 为 `reference_unsupported`，规范化整流为 `samples_mismatch`。[完整流](../reports/host-streaming-20261201/SAMPLED_RESTART.md) · [对照 A/B/C](../reports/081-evidence-closeout-20261201/sampled-restart-controls.json) |
| Native 常规 planar 文件定位行读 | 已完成且有实际验收 | `9aa26de`、`ec92207`。ILV=1/2，12 条匹配冻结 0.8.1，4 条 CharLS 同流通过。三档高度的 48 次 A/B 测量保留全部原始结果。stdin/FIFO 仍保留完整 planar 输入。[定向验收](../reports/host-streaming-20261201/native-positional.json) · [RSS](../reports/host-streaming-20261201/native-planar-height-rss.json) |
| Native 混合扫描配置 | 已完成且有实际验收 | `f7f7c08`。三后端各编码、解码 48/48。覆盖混合黄金流、宽值、非法参数、严格尾部和写入失败。[配置命令](API.md#native-mixed-scan-configuration) · [收据](../reports/host-streaming-20261201/native-scan-config.json) |
| 大栅格精确预算和独立恢复 | 已完成且有实际验收 | `8438941`。64 MiB 合成 U16LE 输入含 33,554,432 个样本。CharLS 与 Native 同流恢复哈希一致。全新公开 0.9.0 再次恢复相同哈希。[复跑指南](../examples/raster-stream/README.md) · [实测](../reports/host-streaming-20261201/raster-stream.json) |
| 0.8.1 C.4 公开收据 | 已完成且有实际验收 | `ba7498b` 从原 Actions artifact 恢复。三例及必要字段由轻量门禁验证。[历史收据](../reports/080-audit-20261201/dnl-c4-charls-normalized.json) |
| 工作台入口说明和此次 Pages 部署 | 已完成且有本地实际验收 | 本地 Chrome 1440/390 px 通过版本、链接、键盘展开、中英文、Lily 导出、取消重启、写出失败和 DNL 状态检查。远端 CI 与部署实际结果记录在续跑 PR。[工作台说明](../web/README.md) |

## 失败记录与仍适用的边界

- HP 对照 A 使用 9×4、DRI=1，在 RST0 后分量 1 `(3,2)` 首次从预期 33 变为 0。相同 9×4 输入去掉重启后 54/54 一致。9×5 无重启时，72 个有效样本一致，PGM 几何及补行仍有差异。固定 HP 二进制跳过 DRI，独立完整流已通过校准和回卷验证。[归因和复跑](../reports/081-evidence-closeout-20261201/README.md)
- 产品冻结前的 FIFO 探针曾在写端过早关闭时超时。门禁改为等待子进程消耗输入后再关闭写端并复跑通过。首次打包目录受 Git 忽略规则影响，产出 22 B 空归档。正式包从固定源码的独立目录生成并校验。公开安装前的一次 WSL HTTPS 断开经有限重试恢复。历史采样与发布收据保留。
- 大栅格工具验收已知高度、单分量、无符号整数、Pt=0 和无映射。浏览器物理预算继续使用 4 MiB 限额。不可定位 planar 输入的整图缓冲属于保留的实现边界。

## 恢复入口

本机详单在 `.evidence/host-streaming-20261201/`，其中 `progress.md` 是原产品的发布前快照。最终状态读 `release-0.9.0.json`、`public-0.9.0-02.json` 和原产品 PR。此次续跑的本机记录使用 `.evidence/continuation-20261201/`。进程、Actions 和部署状态以实时查询为准，发布结果通过注册表和归档哈希确认。

恢复后先核对现有工作树和任务。能看到已经启动的运行时，先取回该运行结果。完成的产品实验继续使用固定收据。

```sh
git status --short --branch
git worktree list --porcelain
git ls-remote origin refs/heads/main refs/heads/codex/moonjls-continuation-20261201
node scripts/verify_081_evidence.mjs
node scripts/verify_host_streaming_evidence.mjs
```

只复跑这次工作台改动时，使用已构建的 SDK 资产。先看可用内存和磁盘，保持重型任务并发为一。以下命令使用现有的 Chromium 和互不重复的收据目录。[浏览器环境与构建命令](../web/README.md)

```powershell
node web/build.mjs
```

```powershell
# 独立终端，用于本地预览。
python -m http.server 8000 --bind 127.0.0.1 --directory web/dist
```

```powershell
$env:MOONJLS_WEB_URL = 'http://127.0.0.1:8000/'
$env:MOONJLS_RASTER_RECEIPTS = '.evidence/continuation-20261201/chrome-local'
node web/smoke-raster.mjs
```

本次续跑沿用原产品的包版本和发布收据。工作台改动通过正常 PR、CI 和 Pages 交付。后续任务从实际需求启动。
