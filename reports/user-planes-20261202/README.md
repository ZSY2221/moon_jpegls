# 用户平面、MoonBit 扫描规划和独立恢复

0.11.0 工作台可选择 2–4 个同几何的 P5 PGM 或 U16 RAW 文件。PGM 使用头部的宽高和 MAXVAL。RAW 明示宽高、P、MAXVAL 和 LE/BE。所有分量使用相同精度和 MAXVAL，保持无符号、H=V=1、Pt=0、无映射及无特殊 NoData。浏览器检查实际文件长度和样本范围。裸文件的字节顺序错误有时仍会形成合法像素，须由用户正确声明。[工作台接口](../../web/README.md)

## 实际比较

Chrome 158 通过普通文件选择导入具备 CC0 来源的 Lily 144×111 三个平面。提取保留原始 16 位 counts。标定由试验声明。两个后端分别在 1440 px 英文和 390 px 中文运行，严格比较 47,952 个样本。修改第三分量的预算为零后，共享 NEAR 从 1 收紧为 0。选中独立及手动方案的 JLS、v2 sidecar 和各自重建摘要在两后端一致。[输入来源和哈希](lily-planes.json) · [Chrome 原始记录](chrome.json)

| 通过方案 | 各扫描 NEAR | 实测 JLS | 分量 11、4、19 最大整数误差 | 分量 11、4、19 最大物理误差 |
| --- | --- | ---: | --- | --- |
| 独立 | 2、3、0 | 48,953 B | 2、3、0 | 0.5、1.5、0 count |
| 共享 ILV=1 | 0 | 58,214 B | 0、0、0 | 0、0、0 count |
| 共享 ILV=2 | 0 | 58,444 B | 0、0、0 | 0、0、0 count |
| 手动 `11,4/2 \| 19/0` | 2、0 | 49,721 B | 2、2、0 | 0.5、1、0 count |

同次串行候选计时为 Wasm GC 608.4 ms 和 JS 914.4 ms，包含设置、实际编解码、全样本核验、输出关闭和散列。两次运行用了不同视口。报告另提供单候选时间、重叠的 Worker 时间和样本差计算时间。推荐先比 JLS 字节，并列时比较扫描数和规范计划 ID。未保留的已验证方案重新运行后才下载，并先核对之前的 JLS、sidecar 与重建摘要。[浏览器记录](chrome.json)

实际下载的独立和手动文件分别在两个后端用旧公开 0.10.1 包构建的仓库外 Native 消费者恢复。提供原图时逐分量核对 15,984 个样本，省略原图时记录 `originalComparison.status = not_run`，两种方式的规范重建摘要一致。CharLS 2.4.5 对独立码流逐样本匹配。相同哈希的两个共享码流也通过了同流比对。手动混合码流为 `reference_unsupported`。浏览器报告的独立参考字段保留 `not_run`。[独立下载恢复](restores.json) · [Native 预检与同流参考](lily-native-preflight.json)

Chrome 另验证了失效结果不提供下载、挂起编码 Worker 输入时暂停和取消、立即重启以及旧输入晚到。多分量入口使用实际文件上传和浏览器下载。系统保存对话框为 `not_run`。2/3/4 分量定向测试覆盖 PGM、RAW LE/BE、非连续 ID、重排、1/7/4096 样本块、合计限额、截断、尾随与读中取消。[输入测试](../../web/multiplane.test.mjs)

## 两分钟复现

从仓库根目录导出普通输入文件。解包或新建工作目录需使用尚不存在的目录名。

```sh
python scripts/verify_user_raster.py prepare lily-planes
```

在「多分量物理交换」依次导入三个 PGM，ID 填 11、4、19。三项 offset 都填 0，单位填 `count`。

| 分量 | scale | epsilon |
| --- | ---: | ---: |
| 11 | `-0.25` | `0.74999999999999` |
| 4 | `0.5` | `1.50` |
| 19 | `1.5` | `0` |

可先给 ID 19 填 `1.50`，查看共享 NEAR=1，再改为 0。输入手动分组 `11,4/2 | 19/0`，检查计划并运行比较。下载选中的 JLS、sidecar 和报告。展开归档信息，下载匹配的原图区并复制当前 Bash 或 PowerShell 恢复命令。[独立消费者构建](../../examples/raster-stream/README.md#multicomponent-exchange) · [评审操作](../../docs/REVIEWER_GUIDE.md)

```sh
node sdk/build.mjs
npm ci --prefix web --ignore-scripts
MOONJLS_USER_RASTER_RECEIPTS=.evidence/lily-comparison node web/smoke-user-raster.mjs
```

## 工程说明

**精确预算。** MoonBit 的 `Budget::new` 使用精确十进制。对 Lily 分量 11，`0.74999999999999 / 0.25` 尚未达到 3，NEAR 为 2。零比例会在规划前拒绝。运行 `moon test raster --target wasm-gc` 复核边界。物理预算限于无符号、Pt=0、无映射的交换。[预算源码](../../raster/budget.mbt)

**扫描限制。** `@raster.plan_raster_scans` 生成独立、共享、等预算分组及可选手动候选。共享扫描用组内最小限额并列出所有限制分量。分量重复、遗漏或 ILV2 选择顺序违反核心约束会被拒绝。运行 `node --test sdk/raster-planner.test.mjs` 复核 JS/Wasm GC 的同一计划。实测文件大小由 Worker 产生。[规划源码](../../raster/plan.mbt)

**有效文件。** 编码 Worker 等待 sink 消费和解码端安全接收。局部块继续复制，完整独占块在写入与散列后转移。取消、尾随或输出失败会阻止成功归档。运行 `node --test web/transport.test.mjs` 检查所有权和失败路径。[中继实测](../worker-relay-20261202/README.md) · [回归实现](../../web/transport.mjs)

工作台按所有源文件合计限额、规范 U16 输入限额和单候选 JLS 上限分别检查，均为 4 MiB。每轮还可能存活数份逻辑载荷，包括原 File 引用、U16 平面、输入块、当前候选规范重建、Worker 队列、至多一个先前归档及两份定尺寸预览。预览与全样本核验分开，浏览器 RSS 未因这些计数推定。大数据可在 Native 路径逐行恢复。[大文件复现](../../examples/raster-stream/README.md)

公开发布身份、CI 和冻结候选消费见 [交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-user-planes-20261202)。

截至 2026-12-02，项目初审已通过。项目最终验收回执和季度入池状态待负责人确认。十二月赛公开说明将初审、当期验收与季度评选分开，具体安排以官方通知为准。[官方说明](https://github.com/moonbitlang/Hackathon2026/blob/1fe5362aaf3d7016323034084bc669405af4f52c/src/App.tsx#L2365-L2401)
