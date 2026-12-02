# MoonJLS M3-B 接力交接

## 2026-12-02 · 0.10.0 工程交接

Native 的 stdin/FIFO 显式暂存、三档 RAM 实测、多分量 v2 独立交换、真实工作台下载、SIGKILL 续跑和单分量浏览器出文件分别有定向收据。采样 DNL/RST 和 0.8.1 C.4 修复继续使用历史固定证据。原始记录、失败实验和具体续跑位置见验收索引。[现行证据](../reports/overnight-20261201/README.md) · [续跑记录](CODEX_CONTINUATION.md)

## 2026-12-01 · 0.9.0 历史工程交接

从 PR #15 的 main 接续。Native 常规 planar 文件的 ILV=1/2 已改为定位行读取，`encode-scans` 覆盖 ILV=2 及 ILV=0 混合扫描。大栅格工具在独立 Native 工程通过 64 MiB 实测。完整采样 DNL/RST 由 Annex E 校准的独立参考核对，HP 的旧整流差异保留。当前可定位输入、顺序输入与 DNL 解码缓存分别计量。[技术说明书](PROJECT_OVERVIEW.zh-CN.md) · [需求对照](PROJECT_REQUIREMENTS.zh-CN.md) · [构建、测试与发布](../reports/host-streaming-20261201/README.md)

从本轮接续时，先看产品固定身份、工作台更新、已完成任务及准确复跑入口。[续跑记录](CODEX_CONTINUATION.md)

## 2026-12-01 · 0.8.1 历史交付与核验

0.8.1 合入恢复文件失败收尾、SDK 扫描前置校验和实际标记诊断。PR 和 main 验证通过，Pages 已部署。DNL 缓存实流边界、C.4 与真实 Worker 的 ACK 取消及 Native 大图重排已补上定向证据。发布包经仓库外三后端在线安装。公开 Pages 的 Lily 文件也通过独立 Native 恢复。[PR #14](https://github.com/ZSY2221/moon_jpegls/pull/14) · [0.8.1 公开验收](../reports/080-audit-20261201/README.md)

## 2026-12-01 · 0.8.0 交付与核验

以下为 0.8.0 交付时的历史记录。段落中的待办按当时状态保留。

0.7.0 的 Part 1 项目验收、PR #11、三后端公开消费和上线状态已核对。追加的第一轮跨功能审计仍为 ROUND_1_PARTIAL。标记错误位置修复在本机隔离分支保全，尚未纳入以下候选。待继续的证据包括 DNL 缓存边界与外部快照在背压、取消组合下的隔离。原 0.7.0 收据保留。[Part 1 记录](../reports/part1-20261130/) · [发布历史](MOONCAKES_RELEASE.md)

0.7.1 在 PR #12 接收 Native 大图交错重排优化。512×4096×3 主配置宿主转换缓冲由 48 MiB 降至约 24 MiB，冻结门槛、拒绝的首方案、八组正式配对及原始样本均可复核。0.7.1 独立在线消费及 Pages 资产比对通过。[基准](BENCHMARK.md) · [PR #12](https://github.com/ZSY2221/moon_jpegls/pull/12) · [交付绑定](../reports/round2-20261201/delivery.json)

0.8.0 受测及打包源码为 93632e505cecc88c9e19d74918bade73203a0339。PR #13 的后续证据提交不改变核心、Native、SDK、Worker、Web 运行代码、依赖或构建参数。包通过公共注册表全新消费。实际工作台下载经仓库外恢复和另行执行的 CharLS 同流比对。合并提交与对应 Pages 以 PR 和部署记录核对。[PR #13](https://github.com/ZSY2221/moon_jpegls/pull/13) · [文件恢复与截图](../reports/raster-exchange-20261201/README.md) · [版本绑定](../reports/raster-exchange-20261201/version-bindings.json)

## M3-B 历史交接

2026-11-26（Asia/Singapore）。M3-B 的行交错、样本交错、H/V 采样和边缘 MCU 已在固定候选通过官方 Annex E Table E.2 的 **12/12** 三后端双向验收。 [逐项结果](CONFORMANCE_RESULTS.md) · [能力清单](../tests/conformance/manifest.json)

## 工作树与固定候选

- 工作目录为 D:\Program Files\GPT_project\moon_jpegls-antigravity，工作分支为 antigravity/t87-m3b-20261125。采样开始时本地和远端工作分支均为 6648e2382dc63ceba15b9382b81d76c2caece1ae，工作树干净。初始状态、过程输出和失败收据保存在 .evidence/codex-m3b-sampling/。
- 受测产品源码为 1b2d959015d15717b972c5a8bac35178b418d2d6，Git tree 为 62dbd8f829e0d6512d606fef269e44a12bcefd59。后续交接提交更新采样证据和能力清单。清单由 Web 构建复制，更新后已另核对打包版本。以 git rev-parse HEAD、git status 和远端查询获得当前分支状态。 [产品提交](https://github.com/ZSY2221/moon_jpegls/commit/1b2d959015d15717b972c5a8bac35178b418d2d6) · [工作分支 Actions](https://github.com/ZSY2221/moon_jpegls/actions?query=branch%3Aantigravity%2Ft87-m3b-20261125)
- 上一阶段保全了已有独立 ILV=1 提交 b76a02fb520861d002b17cb017e34d806b7fea5d，并在 25fadceb8de039a76e749ff368993a30926176aa 完成 ILV=2。E.2-2/3/5/6 在两个参考、三个后端都通过。接手前的二进制兼容检查点、完整 bundle、补丁和 SHA-256 在 .evidence/codex-m3b-takeover/。原工作目录 D:\Program Files\GPT_project\moon_jpegls 的较早核心改动和私有草稿仍在该目录。 [交错阶段原始结果](../reports/t87-m3b-20261126/annex-e-hp.json) · [交错阶段回归](../reports/t87-m3b-20261126/regressions.json)

## 官方采样向量与独立参考

| 用例 | NEAR | JS 编码 / 解码 | Wasm GC 编码 / 解码 | Native 编码 / 解码 | 每后端候选流 |
| --- | --- | --- | --- | --- | --- |
| E.2-7 T8SSE0.JLS | 0 | passed / passed | passed / passed | passed / passed | 51,781 B，与官方逐字节一致 |
| E.2-8 T8SSE3.JLS | 3 | passed / passed | passed / passed | passed / passed | 32,231 B，与官方逐字节一致 |

两条官方流的 SOF55 为 256×256、P=8。SOS 按 ID 1、2、3，ILV=1、Pt=0，映射选择器全零。H×V 分别为 2×4、2×1、1×2，真实分量分别为 256×256、256×64、128×128。64 个 MCU 每组按照 1、1、1、1、2、3、3 的整行顺序，共交付 448 行、98,304 样本。官方样例的高度可整除 Vmax，额外部分 MCU 由独立字面量和定向回归覆盖。 [T.87 §4.3.1、Annex B.2/B.4、C.2、Annex E](https://www.itu.int/rec/T-REC-T.87-199806-I/en)

HP 1.00 独立解出全部 12 条官方流和 36 份候选流。NEAR=0 样本等于原图，NEAR>0 与 HP 对官方流的重建完全相等，并满足与原图的误差界。E.2-8 相对原图最大误差是 3。同一码流的 MoonJLS 和 HP 重建逐样本一致。CharLS Wasm 0.10.0 对其它 10 条独立验证通过，对 E.2-7/8 返回 errorCode 7，列为 reference_unsupported。该能力探针退出码 1，候选流未再交给该参考。 [HP 全部 12 条](../reports/t87-m3b-20261126/annex-e-final-hp.json) · [CharLS 适用 10 条](../reports/t87-m3b-20261126/annex-e-final-charls.json) · [CharLS 采样能力](../reports/t87-m3b-20261126/annex-e-final-charls-sampling.json)

## 核心、宿主与边界

- [core/parameters.mbt](../core/parameters.mbt) 用受限整数计算分量几何，并按真实样本数判定资源上限。产品按本轮约定对两个轴都向上取整。T.87 §4.3.1 的原版横向公式未印出取整符号，HP 1.00 探针在部分非整比横向组合采用向下截断。官方 E.2-7/8 的比例都是整数，奇数尺寸测试单列。 [T.87](https://www.itu.int/rec/T-REC-T.87-199806-I/en)
- [core/model.mbt](../core/model.mbt) 的 next_line_or_finish 使补充行参与重建预测、共享上下文和分量 RUNindex，交付前移除。编码器使用上一条已重建行的样本补足末组，无额外整幅缓存。FF00 与 EBBC 两条手工熵字面量分别覆盖零补充行与非零补充行。HP 可读这两条宽度整齐的向量，但会把补行写入输出并产生不匹配的短分量 PGM 头。原始 HP 边界探针位于 .evidence/codex-m3b-sampling/hp-edge/。
- [Native CLI](../cmd/moonjls/main.mbt) 的 encode-pgms 接受 --sampling 2x4,2x1,1x2，decode-pgms 按真实分量尺寸输出，普通 PPM 拒绝不同尺寸的分量。Native raw-le 依交付顺序写真实行。[SDK](../sdk/index.mjs) 保留按声明分量顺序的连续 planar 输出，Worker 逐行和批次携带 width、height、stride、分量及扫描位置。切换分量等待旧批 ACK 时，也核算当前源行与旧批次同时持有的峰值。
- [现有工作台](../web/README.md) 的样本读数和报告按真实分量坐标。预览只在显示环节缩放，采样下载是按声明分量顺序的 U16LE 平面数据，报告含尺寸和偏移。E.2-7/8 的浏览器 smoke 验证导出与独立 HP 重建的哈希一致。本机浏览器的文件写入替身另验证 E.2-8 的定位写入。系统级文件选择器的人工流程仍未实测。

## 固定候选的复跑门禁

- 三后端核心各 26/26，--deny-warn 通过。SDK、Web 构建和 TypeScript 严格检查通过。Worker 协议 21/21，Node 26/26。真实 JS 和 Wasm GC Worker 样例验证了 71 个有效样本、EOI 前交付、等待 ACK 时取消和立即重启。旧 112 B 峰值仍符合其固定用例，新采样跨分量协议用例峰值是 38 B。
- M2/M3-A 黄金与 M3-B 新核心字面量和 Native 采样黄金均通过。完整 M2 共 388 正例、18 标记变体、7 非法编码、6 Native PGM。640 NEAR 矩阵在同一源码的 JS、Wasm GC、Native 上复跑通过。
- Native 行交付、多扫描交付、尾部与晚到尾随均通过。5×5 采样向量按 1 B 写入，在暂扣 EOI 时已交付 11 个有效行、47 个有效样本。补充行数为 5。
- 真实 Chrome 158 全套工作台 smoke 通过。E.2-7（JS）和 E.2-8（Wasm GC）分别导出 98,304 样本，另核验浏览器下载的 NASA LOLA 固定图像。固定 NEAR=3 LOLA 码流的 1,036,800 样本在三后端与 CharLS 同一码流重建完全一致，相对原始数据最大误差为 3。三个后端重新编码均与固定的 999,459 B 码流逐字节一致。 [回归原始数据索引和产物 SHA-256](../reports/t87-m3b-20261126/sampling-release-regressions.json) · [NASA 固定样例记录](../reports/t87-m3b-20261126/lola-fixed-sampling-candidate.json) · [数据出处](../tests/fixtures/LUNAR_DATA.md)

## 本机复跑

实际 WSL 名称为 OpenAtom-Validation-2204-20261120（Ubuntu 22.04.5 LTS、GCC 11.4.0）。Windows 与 WSL 使用 Moon 0.1.20261119 / moonc v0.10.22+124d61d05，Node 24.20.0。官方附件解包到 .tools/annex-e 与 .tools/annex-e-hp，版本和逐文件 SHA-256 写入 Annex E 收据。CharLS 包为 @team-charls/charls-wasm@0.10.0，安装在 .tools/oracle-npm。

~~~powershell
git status --short --branch
git rev-parse HEAD
$d = 'OpenAtom-Validation-2204-20261120'
$target = '.tools/wsl-build-codex-sampling'
$native = "$target/native/release/build/cmd/moonjls/moonjls.exe"
$out = '.evidence/codex-m3b-sampling'
moon check --target all --deny-warn
moon test core --target js --deny-warn
moon test core --target wasm-gc --deny-warn
wsl -d $d --exec /root/.moon/bin/moon test core --target native --target-dir $target --deny-warn
wsl -d $d --exec /root/.moon/bin/moon build cmd/moonjls --target native --release --target-dir $target --deny-warn
node sdk/build.mjs
node web/build.mjs
$types = (Get-ChildItem sdk -Filter '*.d.mts').FullName
npx.cmd --yes --package typescript@7.0.2 tsc --noEmit --strict --module nodenext --target es2022 --lib es2022,dom @types
node --experimental-vm-modules --test scripts/test_worker_protocol.mjs
node --test scripts/test_worker_codec.mjs scripts/test_verification_report.mjs web/pgm.test.mjs web/preview.test.mjs
node scripts/verify_m2_golden.mjs --native-exe $native --native-wsl $d
node scripts/verify_m3a_golden.mjs --native-exe $native --native-wsl $d --with-oracle
wsl -d $d --exec python3 REVIEW_EVIDENCE/native_row_delivery_regression.py $native
wsl -d $d --exec python3 REVIEW_EVIDENCE/native_multiscan_delivery_regression.py $native
wsl -d $d --exec python3 REVIEW_EVIDENCE/native_tail_matrix.py $native
wsl -d $d --exec python3 REVIEW_EVIDENCE/native_sampling_delivery_regression.py $native
node scripts/validate_annex_e.mjs --fixtures .tools/annex-e --native-exe $native --native-wsl $d --hp-reference .tools/annex-e-hp
node scripts/validate_annex_e.mjs --fixtures .tools/annex-e --native-exe $native --native-wsl $d --cases 1,2,3,4,5,6,9,10,11,12
node scripts/validate_annex_e.mjs --fixtures .tools/annex-e --native-exe $native --native-wsl $d --cases 7,8
python scripts/test_m2.py --hp-archive '../moon_jpegls/.tools/itu-reference/jlsrefV100.zip' --native-binary $native --native-wsl $d --directory "$out/m2-388"
& '../moon_jpegls/.tools/oracle-venv/Scripts/python.exe' scripts/validate.py --near-matrix --native-exe $native --native-wsl $d --directory "$out/near-640"
~~~

E.2-7/8 的 CharLS 采样能力探针预期退出码 1。浏览器复跑可在本机用 python -m http.server 8000 --bind 127.0.0.1 --directory web/dist 提供构建，另开 PowerShell。

~~~powershell
$env:MOONJLS_WEB_URL = 'http://127.0.0.1:8000'
$env:MOONJLS_CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$env:MOONJLS_ANNEX_FIXTURES = (Resolve-Path '.tools/annex-e').Path
$env:MOONJLS_LOLA = (Resolve-Path '../moon_jpegls/.evidence/real/lola.pgm').Path
node web/smoke.mjs
~~~

固定 LOLA 历史流另用以下命令检查。报告绑定 PGM、JLS、三个产物和独立重建哈希。

~~~powershell
node "$out/verify_lunar_fixed.mjs" --project . --pgm '../moon_jpegls/.evidence/real/lola.pgm' --jls '../moon_jpegls/.evidence/lunar-budget-20261125/js-near3-9ca2f131-a782-4f31-9e5b-7da07274be5e/lola.jls' --native-exe $native --native-wsl $d --encode
~~~

本地 .evidence/codex-m3b-sampling/ 还有浏览器截图、命令原始退出码、HP 局限性样例、完整 388/640 原始数据、旧候选不支持采样的记录。公开 JSON 将临时路径的用户目录前缀替换为占位符。

## 下一阶段公开交付入口

从受测源码与已推送分支核对实际工作台、最新 CI 和能力清单，再执行提示词 3 的页面呈现、正常 PR 和公开交付。Annex E 全部使用 Pt=0。完整 T.87 Part 1 还有非零点变换、映射表和简略格式、重启、DNL、扩展尺寸等阶段。 [标准计划](T87_CONFORMANCE_PLAN.md) · [路线](ROADMAP.md)

## GitHub

产品提交 1b2d959015d15717b972c5a8bac35178b418d2d6 已正常推送。远端 main 查询为 3ebd55f09ebdb5b661ea2bd08fcab764e4f51d7c。产品和交接提交各自的运行绑定各自的 head SHA。 [产品提交 Verification](https://github.com/ZSY2221/moon_jpegls/actions/runs/45777394539) · [工作分支 Actions](https://github.com/ZSY2221/moon_jpegls/actions?query=branch%3Aantigravity%2Ft87-m3b-20261125)

## 公开交付（2026-11-26）

- 本轮仍在 `D:\Program Files\GPT_project\moon_jpegls-antigravity` 的 `antigravity/t87-m3b-20261125` 工作分支，开始时洁净 HEAD `6e9552c5fece553137868ce39d97c5ea6726c891`。原目录未参与写入。冻结干净产品源码 `8c5882f292327393d36763450c886359bd6aa224`，Git tree `9cd1048e8a20aef76f793ebcf0693340e744a122`。后续证据提交记录实测并更新 Web 构建读取的能力清单。核心、SDK、CLI、Web 代码与构建配置绑定产品提交，待合入 HEAD 与 main 各有自己的精确 SHA CI。 [产品提交](https://github.com/ZSY2221/moon_jpegls/commit/8c5882f292327393d36763450c886359bd6aa224) · [PR #2 和最新分支](https://github.com/ZSY2221/moon_jpegls/pull/2) · [main](https://github.com/ZSY2221/moon_jpegls/tree/main)
- 固定候选本机重新运行三后端核心（各 26/26、deny-warn）、Native 行交付/多扫描/尾部/采样黄金、M2 与 M3-A 黄金、SDK/TS、Worker 21/21 和 Node 26/26。全部 12 项 HP 完整双向通过，36 份候选流均与官方逐字节一致。CharLS Wasm 10 项双向通过，E.2-7/8 的能力探针退出 1 且逐项是 `reference_unsupported`。388 组完整 M2 与固定 LOLA 独立三后端矩阵仍为采样候选实跑，本轮另用 Chrome 和 CharLS 核对 LOLA 下载的 1,036,800 个样本。[本机门禁](../reports/t87-m3b-20261126/public-delivery/local-gates.json) · [本机 HP](../reports/t87-m3b-20261126/public-delivery/annex-e-hp.json) · [本机 CharLS](../reports/t87-m3b-20261126/public-delivery/annex-e-charls.json) · [采样参考能力](../reports/t87-m3b-20261126/public-delivery/annex-e-charls-sampling.json)
- CI 在验证步骤实际获取固定 ITU 附件并核验各输入哈希，三后端实际编解码 E.2-1–12。CharLS 即时核对其中 10 条。E.2-7/8 比对官方码流和来自采样候选已保留的 HP 重建哈希。全部检查通过的 main 构建经 Actions 发布 Pages。main 检查和部署的绑定 SHA 见当前 run 记录。 [PR 检查](https://github.com/ZSY2221/moon_jpegls/pull/2/checks) · [main Actions](https://github.com/ZSY2221/moon_jpegls/actions/workflows/verification.yml?query=branch%3Amain) · [部署记录](https://github.com/ZSY2221/moon_jpegls/deployments) · [工作台](https://zsy2221.github.io/moon_jpegls/web/) · [在线构建标识](https://zsy2221.github.io/moon_jpegls/web/build-info.json)
- Chrome 158 实跑 8/16 位显微图像的 ILV=0/1/2，六次全量比对各 47,952 个整数样本和每分量误差，检查实际下载码流、报告及 16 位整数读数。末组补行样例交付 195 行和 24,048 个样本。真实工作台加载资产哈希、样本、运行命令、窄屏截图存入同一目录。页面在本次执行中显示逐样本比较，兼容视图使用固定候选的独立参考证据。 [浏览器结果](../reports/t87-m3b-20261126/public-delivery/workbench-chrome.json) · [显微图像](../reports/t87-m3b-20261126/public-delivery/microscopy-16-ilv2.png) · [边缘 MCU](../reports/t87-m3b-20261126/public-delivery/microscopy-sampled-structure.png) · [窄屏中文](../reports/t87-m3b-20261126/public-delivery/microscopy-16-narrow-zh.png)
- Mooncakes `0.1.0` 已在固定候选洁净打包，仓库外三后端离线消费通过。匿名元数据两次 404、在线安装退出 255，线上发布待该包的正式授权。 [候选包与注册表](MOONCAKES_RELEASE.md)
- 复审事实清单附源码和标准路线，负责人依据飞书表单独立撰写并提交申报。下一工程入口是独立 Pt 专项，继承本次品控证据，新增专属独立向量。 [事实清单](../submission/2026-11/FACTS_FOR_APPLICANT.md) · [路线](ROADMAP.md)

本轮本机复跑沿用上节命令，Native 目标目录换为 `.tools/wsl-build-codex-public`。官方下载及参考附件可同时获取。

~~~powershell
python scripts/fetch_annex_e.py --fixtures .tools/annex-e-ci --hp-reference .tools/annex-e-hp
$native = '.tools/wsl-build-codex-public/native/release/build/cmd/moonjls/moonjls.exe'
$d = 'OpenAtom-Validation-2204-20261120'
node scripts/validate_annex_e.mjs --fixtures .tools/annex-e-ci --native-exe $native --native-wsl $d --hp-reference .tools/annex-e-hp
node scripts/validate_annex_e.mjs --fixtures .tools/annex-e-ci --native-exe $native --native-wsl $d --cases 1,2,3,4,5,6,9,10,11,12
~~~

浏览器证据的 `MOONJLS_ANNEX_FIXTURES` 指向 `.tools/annex-e-ci`，`MOONJLS_LOLA` 指向核验过的 PGM，按上节运行 `node web/smoke.mjs`。设置 `MOONJLS_SMOKE_RECEIPT` 和 `MOONJLS_PRESENTATION_SCREENSHOTS` 输出资产哈希和截图。不含公开发布资料的原始运行收据与 ZIP 保存于本地 `.evidence/codex-m3b-public-delivery/`。

## 独立 Pt 专项（2026-11-26）

- 以已公开的 `main` `4129b5d06fed659bcb4226529943e4564fe6e044` 创建 `codex/t87-pt-20261126`，复用 `D:\Program Files\GPT_project\moon_jpegls-antigravity` 的洁净工作树。最终受测产品 `d5a9ab436ab7362f7601a64469fdf940db46ec5b`，tree `1aa460d177b86e3149ab050e04d6831935475e63`。后续提交更新证据和工作台能力清单。[独立分支](https://github.com/ZSY2221/moon_jpegls/tree/codex/t87-pt-20261126) · [branch Actions](https://github.com/ZSY2221/moon_jpegls/actions/workflows/verification.yml?query=branch%3Acodex%2Ft87-pt-20261126)
- 已实现原始样本右移后编码、编码域共享状态、精确 Int32 逆变换、Native/SDK/Worker 流式转发和双误差域报告。12 条 Pt 向量三后端两方向通过。范围外的宽宿主输出明确拒绝，广泛 H/V 组合及宽输出仍标记 `partially_supported`。Annex E 12/12 是全 Pt=0 的旧能力回归。[Pt 专项记录](POINT_TRANSFORM_RESULTS.md) · [独立实跑](../reports/t87-pt-20261126/point-transform.json)
- 首轮 Chrome 对 Pt 标签的失败已修复，保留失败 CI。恢复入口为 `node scripts/verify_point_transform.mjs --native-exe $native --native-wsl $d --ffmpeg ffmpeg`，完整参数和本机工具见 Pt 专项记录。

### Pt 采样和宽输出续验（2026-11-26）

- 同一工作树从洁净证据提交 `f749d4ea019c12d68b0a90cc86a09b3529bba914` 接续。宽输出实现为 `b8cc521b8d74280f9e6c9fb78da5b1b57dcc761b`。冻结受测产品 `7835c6147b869f3f4db565c1a2b726f48d088a6a`，tree `3fbc637e982252a972e34ad2ff5dfdabf323a0d1`。门禁修订 `cb21fbfaa3f3547d0ba2c0a515f2bf1c762dfdd0` 仅更改 M2 黄金运行器，使提前关闭 stdin 的真实非零退出继续进入原断言。
- 独立 Python 参考与官方 E.2-7/8 码流及 HP 重建校准后，验证 16 条采样、交错和混合扫描向量。JS/Wasm GC 分别通过 48 次编码与 48 次解码，Native 通过 45 次编码与 48 次解码。Native CLI 混合 ILV 补充向量执行解码方向。三后端各再通过 24 次替代补行解码。[逐条参考与候选记录](../reports/t87-pt-20261126/sampled-point-transform.json)
- Native 的 `raw32-le`/`raw32-be`、SDK/Worker 的 `sampleFormat: 'u32'` 和浏览器宽平面下载已实测。非零 Pt 采样的有效交付为 11 行、47 样本，消费 5 补行，重建整数为 65540。FFmpeg、HP 与 CharLS 的非零 Pt 参考范围见专项文档。[Pt 验收与复跑](POINT_TRANSFORM_RESULTS.md) · [Native 和浏览器证据](../reports/t87-pt-20261126/wide-release-regressions.json)
- 全部 12 条官方 Pt=0 回归由本机 HP 实跑，复跑 12 条独立 Pt 向量、三后端核心、M2、Native 流式、Worker/SDK/TS 和 Chrome。证据提交更新 Web 的能力清单绑定，分支合并门禁和发布分别以实际 Actions SHA 核对。[PR #3](https://github.com/ZSY2221/moon_jpegls/pull/3) · [检查](https://github.com/ZSY2221/moon_jpegls/pull/3/checks) · [发布](https://github.com/ZSY2221/moon_jpegls/deployments)

## 内嵌映射解码增量（2026-11-26）

- 从 Pt 已合入的 `caf99016798e1e4aa23f12426df2266278401825` 在同一洁净工作树创建 `codex/t87-embedded-mapping-20261126`。产品为 `3ffdf629b9ebe3ef48d5f31d66632e28111c99b3`，Chrome 测试脚本修订为 `6f8a2ee72baaee866f6692cc498e0ab36808e811`。旧申报目录中的修改保留。
- `HeaderParser::start_mapping` 续接 LSE2/3，`HeaderParser::scan_segment` 按当前 MAXVAL 及选择器校验。解码器只在有效行交付时取映射字节。Native、SDK、Worker 和工作台传播选择器，报告保留编码域 NEAR。分项范围为交换格式中内嵌 Wt=1 的解码，能力清单保留 `partially_supported`。
- 三后端各通过 8 条主向量和 2 条采样定向向量。13 类边界输入的结果、HP 的官方 12 条、Chrome 和 388 组 M2 收据已绑定候选。恢复入口为 `node scripts/verify_mapping_tables.mjs --native-exe $native --native-wsl $d`。[条款与复跑](EMBEDDED_MAPPING_RESULTS.md) · [候选收据](../reports/t87-m4-mapping-20261126/embedded-mapping.json)
- 后续映射范围是为多字节表项定义不透明字节 API，随后验证映射表编码、C.4 表规范流和 C.3 外部表简略图像。先沿用当前的标记解析、表分段与 SOS 绑定。交付 SHA 及真实检查见 [PR #4](https://github.com/ZSY2221/moon_jpegls/pull/4) · [验证工作流](https://github.com/ZSY2221/moon_jpegls/actions/workflows/verification.yml)。

## 十一月复审前交付（2026-11-26）

- 核对六个 Git 工作树，活动分支从公开的 `58c10b0fdbb0e23dec301dba06bfa943359cd3de` 开始。当前编码与解码核心已公开。原目录保留早期性能实验和本地材料，未纳入候选，二进制 Git 补丁及草稿在本机忽略目录内保全。
- 新增已核验的构建和源码入口，修正浏览器 16 位平面、SDK CLI 原始输出及直接保存文件名的报告字段。Gray16 示例对 65,540 显式返回 `UnsupportedFeature`，公开核心仍交付精确整数。
- 受测产品和包来源均为 `e32c9161b4679656aa1aba7f01374150a1a9951a`。正式 Mooncakes `0.1.0` 的匿名查询、归档、全新在线安装与 Native、JS、Wasm GC 消费通过。本轮证据提交更新材料和独立复跑器。交付提交及 Pages 对应由实际 PR 合并与部署核对。[PR #5](https://github.com/ZSY2221/moon_jpegls/pull/5) · [发布对应表](MOONCAKES_RELEASE.md) · [复审事实清单](../submission/2026-11/FACTS_FOR_APPLICANT.md)


## 2026-11-30 标记预算和 Wt=1 编码

从 `44ac59e1d4db4431ba358a071692b904b9b2e99e` 建立独立分支 `codex/m4-wt1-resource-20261130`。原工作树历史改动保留。资源修复 `f710ea6` 将 LSE1 和 DRI=0 纳入既有累计预算，SDK 在 `d4124cb` 复用行间不变的标记快照。核心与包源码为 `38693dc65a6d5f29c402073d43d4600ab8d8034c`。[标记探针](../reports/m4-wt1-20261130/marker-budget.json)

内嵌 Wt=1 的默认表、续表、选择器和跨扫描重定义已双向验收，Mooncakes `0.2.0` 从公共注册表全新安装通过。独立参考分开记录标准向量、CharLS 适用索引解码与 HP 自定义 MAXVAL 固定证据。Annex E 仍为 Pt=0 的 12/12。[映射结果](EMBEDDED_MAPPING_RESULTS.md) · [回归](../reports/m4-wt1-20261130/regressions.json) · [PR #6](https://github.com/ZSY2221/moon_jpegls/pull/6) · [版本对应](MOONCAKES_RELEASE.md)

下一项是多字节映射表项的编码字节与重建交付契约，包含条目对齐与 LSE3 边界。其起点为 `MappingDefinition`、`HeaderParser::start_mapping` 和 `scripts/verify_mapping_tables.mjs`。


## 2026-11-30 不透明多字节内嵌表

本分项基于 `21532a09e0762b71d267618441d85be6a9cc2b2d`，工作分支为 `codex/m4-opaque-mapping-20261130`。受测核心、SDK、Native、Worker 和包源码为 `7b4e592d92ac3848469fee55dcc519d58a60931a`。包 `0.3.0` 已发布，并通过三后端全新在线消费。[PR #7](https://github.com/ZSY2221/moon_jpegls/pull/7) · [复跑与版本对应](../reports/m4-opaque-20261130/)

`MappingTableSpec` 和 `ScanMappingTables` 向编码器提供完整表项。解码器在 SOS 固定各分量表宽，以 `opaque_row()` 交付表内顺序字节，并保留 `index_row()` 的重建索引。Native 使用 `mapped-bytes`，SDK 需显式设置 `allowOpaqueMapping`，Worker 使用 `opaqueRow` 和原有 ACK。编码和解码均按整表项构建 LSE3。Annex E 12 条继续以 Pt=0 通过，Annex H.4.5 另验证多字节表。

下一分项先做 C.4 表规范流，再接 C.3 简略图像。以 `HeaderParser::start_mapping` 和每次 SOS 的表绑定为起点，先确定表上下文的所有权、替换和累计预算，再验证候选和两个独立解码器的隔离。


## 2026-11-30 C.4 独立表规范流

本分项基于 `5bc525100186918ac3e2d8ab5ef3d2fb33027ae5`，分支为 `codex/m4-table-streams-20261130`。受测产品和 Mooncakes 0.4.0 由 `e9d516f2df378cd0780df2027ab1d8058eefd211` 构建。公开版本已完成三后端全新在线消费。[PR #8](https://github.com/ZSY2221/moon_jpegls/pull/8) · [分项证据](../reports/m4-tables-20261130/)

`core/table_stream.mbt` 导出 `TableLoader`、`TableContext`、`encode_tables` 和 `load_tables`。加载器通过 `HeaderParser` 的独立表流模式分块读取。确认 EOI 和 EOF 后形成不可变快照。失败与取消会丢弃暂存内容。Native 提供检查、提取和编码，SDK 提供流式加载。LSE1 只记录当前流的原始字段，表库大小和累计段预算分别核对。[API 与参考限制](TABLE_STREAM_RESULTS.md)

下一分项是 C.3 简略图像。沿用 `TableContext` 的只读快照，在 SOS 按当前有效 MAXVAL 和选择器绑定外部表。分别验证外部表省略编码、缺表与冲突、已安装表隔离和候选独立解码。图像 SOI 继续重置预置参数。

## 2026-11-30 C.3 简略图像

本分项工作树为 `D:/Program Files/GPT_project/moon_jpegls-wt1`，工作分支 `codex/m4-abbreviated-image-20261130`。受测产品与 Mooncakes `0.5.0` 打包源码为 `4692684c37f0c300ef083f5b6b73470677a4ce40`。三后端全新在线消费通过。交付 main 为 `5ba5bee329e0eb1a0308d30bd43b0f19fb5120b0`。Chrome 加载同一构建并运行两种浏览器后端的 C.3 SDK 与 Worker。[PR #9](https://github.com/ZSY2221/moon_jpegls/pull/9) · [PR CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/46426969352) · [main 验证与部署](https://github.com/ZSY2221/moon_jpegls/actions/runs/46428137543) · [浏览器收据](../reports/m4-c3-20261130/pages.json)

编码器按 SOS 校验外部表，写入表选择器和显式的内嵌表段。解码器在每次 SOS 检查当前表条数与 MAXVAL，图像内 LSE2 可以替换该 ID，调用方快照保持独立。Native 使用 `--table-stream FILE`，SDK 使用 `tableContext`，Worker 使用 `tableStream` 字节。核心测试各 40/40。固定 C.3 七例三后端双向通过，HP 官方 Annex E 全 12 条双向通过。[用法及复跑](ABBREVIATED_IMAGE_RESULTS.md)

下一项 DRI/RST 从 `Scan::next_line_or_finish` 的 MCU 边界和熵结束状态接续，分别核对 ILV=0、ILV=1、ILV=2 的预测与上下文复位、DRI 数值长度、RST 循环和位填充。

## 2026-11-30 DRI/RST

受测产品与 0.6.0 包源码为 `161bb83f4ff2f18d223b101da538fc89dbb4b459`，交付 main 为 `185e621e9ccc49f374ffd6085bb2e9fb32816e6a`。DRI 保留 16/24/32 位无符号值，RST 在 MCU 边界重置熵、预测和上下文。三后端固定向量、Annex E 和公共包全新安装通过。Chrome 在公开构建验证两种 Worker 后端的重启行及终态队列。[PR #10](https://github.com/ZSY2221/moon_jpegls/pull/10) · [PR CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/46432184705) · [main 验证与部署](https://github.com/ZSY2221/moon_jpegls/actions/runs/46434003721) · [重启验收](RESTART_INTERVAL_RESULTS.md)

接续 DNL、LSE4 和 Annex C 标记填充。先确认暂未知高度的首扫描与 RST 共同作用，再核对实际解出的扩展宽高以及合法尺寸超过资源上限的错误。

## 2026-11-30 DNL、LSE4、标记语法与 M5

工作树 `D:/Program Files/GPT_project/moon_jpegls-wt1`，工作分支 `codex/m4-frame-controls-20261130`。受测产品和 Mooncakes 0.7.0 包源码为 `6f12a5704a92a202bcf8236e80066c3439cf72c7`。原历史工作树保持原状。新候选三后端核心各 66/66，Annex E 12/12、M2 388/388、NEAR 640/640、几何与跨功能向量及公共包全新消费通过。[PR #11](https://github.com/ZSY2221/moon_jpegls/pull/11) · [产品 CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/46438797139) · [逐项记录](../reports/part1-20261130/)

`core/deferred_height.mbt` 暂存并重放首扫描码流，`HeaderParser::extended_dimensions_segment` 和 `BitWriter::lse4` 负责扩展几何。首扫描延后高度与重启、外部映射和合法 FF 填充交叉通过。已知高度默认仍逐行，正高度重定义可显式启用。以后从范围与 M5 验收查明应用上限和兼容扩展。[范围](SCOPE.md) · [可复跑验收](CONFORMANCE_RESULTS.md)
