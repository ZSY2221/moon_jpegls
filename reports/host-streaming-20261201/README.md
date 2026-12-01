# MoonJLS 0.9.0 验收索引

本版增加常规 planar 文件定位行读、Native 混合扫描配置和独立大栅格交换。采样 DNL/RST 的完整流得到独立参考验证。此前 0.8.1 的实际发布、Lily 下载和恢复、桌面与窄屏验证继续使用各自的固定收据。[项目技术说明书](../../docs/PROJECT_OVERVIEW.zh-CN.md) · [原要求逐项对照](../../docs/PROJECT_REQUIREMENTS.zh-CN.md) · [0.8.1 历史收据](../080-audit-20261201/README.md)

| 项目 | 本轮结果 | 机器收据 |
| --- | --- | --- |
| 采样 DNL/RST 整流 | 官方 E.2-7/8 双向校准。四个完整流在三后端及三个块大小下逐样本一致。覆盖 RST 序号回卷、状态复位、最后 MCU 补行以及两条拒绝流。 | [推导与复跑](SAMPLED_RESTART.md) · [完整流](sampled-restart-full.json) |
| Native 定位读取 | ILV=1/2 各六条，含 8/12/16 位、两种端序、NEAR 0/1/3、非默认 ID、Pt、RST、DNL。12 条与冻结 0.8.1 和当前顺序路径逐字节相同。CharLS 2.4.5 直接核对四个有适用参考的无损流。检查输入尺寸、输入修改、禁止覆盖、FIFO 和中途写失败。 | [定向结果](native-positional.json) |
| 固定宽度内存 | 宽 512、3 分量、U16、65,536 B 分块，测试高度为 1,024、4,096、8,192。按交替顺序记录全部 48 次，码流哈希不变。新路径按行的宿主转换载荷为 3,072 B（ILV=1）和 7,168 B（ILV=2）。 | [原始样本、运行时间与 RSS](native-planar-height-rss.json) |
| 混合扫描配置 | 三后端各编码和解码 48/48，各通过替代补行 24/24。Native 9×7 的 ILV=2 后接 ILV=0 在 1/7/4096 B 下均与独立参考的 176 B 码流相同。宽值保留 65,540。另测 DNL、两次 RST、LSE2 和外部 C.4、15 个配置或输入错误及中途写失败。 | [配置和命令](../../docs/API.md#native-mixed-scan-configuration) · [Native 配置](native-scan-config.json) |
| 独立大栅格交换 | 固定宽度三档 2/8/64 MiB。最大档是 4,096×8,192 的确定性 U16LE 合成数据，33,554,432 个有效样本，JLS 为 24,010,657 B。CharLS 直接重建哈希与 Native 恢复一致。NEAR=2，最大整数误差 2，最大物理误差 `0.5 count`。 | [程序和复跑](../../examples/raster-stream/README.md) · [三档、恢复和失败回归](raster-stream.json) |

## 内存和参考边界

可定位常规文件的宿主转换载荷只随行宽、分量数和样本存储宽度变化。最高档测试中旧路径峰值 RSS 约 50.4 MiB，新路径约 2.4 MiB。中位编码时间为旧路径的 1.8–1.9 倍。stdin 和 FIFO 沿用保留完整 planar 输入的顺序路径。DNL 解码首扫描的 32 MiB 缓存另计。

独立栅格路径使用有上限的磁盘暂存。固定宽度下实际观察到 Python 高水位为 18,756–19,004 KiB，Native 消费者为 2,672–2,744 KiB。按 10 ms 采样 Linux `/proc`，并确认子进程已进入实际可执行文件。CharLS 完整缓冲解码另行执行。省略原图时，恢复报告记录 `originalComparison.status = not_run`。

HP 1.00N 的采样重启整流结果仍为 `samples_mismatch`。A 保留 RST，首次分歧为分量 1 `(3,2)` 的 `33→0`。B 无 RST 时 54/54 匹配。C 无 RST 时 72 个有效样本匹配，奇数高度的 PGM 几何与载荷不符。固定 HP 二进制的标记分派跳过 DRI。原 DNL 流直接验证仍是 `reference_unsupported`。本版新增的独立完整流结果及适用范围单列。[HP A/B/C 和最小反例](../081-evidence-closeout-20261201/README.md) · [独立整流结果](sampled-restart-full.json)

## 公开交付与复跑

交付 PR 更新产品的 `tested_source_sha`、`package_source_sha`、GitHub `delivery_sha`、归档哈希、`verification-<tested SHA>` Actions artifact、Pages 和仓库外全新安装结果。上表是本地实际测量，历史 HP 归档和本次即时参考分别标明。历史截断 C.4 收据已在 PR #15 从原 0.8.1 artifact 恢复，并继续检查预期三个用例。[0.9.0 交付 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-host-streaming-20261201) · [Mooncakes](../../docs/MOONCAKES_RELEASE.md) · [0.8.1 收据](../080-audit-20261201/dnl-c4-charls-normalized.json)

在仓库根目录运行收据门禁，其余复跑命令见表中对应链接。Native 子进程实跑需要已构建 CLI，第三方样本比较需要锁定的参考工具。

```sh
node scripts/verify_081_evidence.mjs
node scripts/verify_host_streaming_evidence.mjs
```
