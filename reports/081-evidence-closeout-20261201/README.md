# MoonJLS 0.8.1 采样重启对照

本次归因为**参考实现限制**，范围是测试使用的 HP JPEG-LS 1.00N 可执行文件。三条对照流在 MoonJLS Native、JS 和 Wasm GC 上均逐样本匹配独立参考。原有两条采样重启整流的 HP 结果仍为 `samples_mismatch`。五段 HP 独立区间比对仍为通过，覆盖各区间的重建样本。[原始 0.8.1 收据](../080-audit-20261201/dnl-restart-sampling.json)

## 实际结果

三条流均使用 P=8、ILV=1、Pt=0、NEAR=1、RESET=4，两个分量的采样因子为 H×V 1×2 和 1×1。坐标从 0 起算，分量编号使用实际交给 HP 的 1、2。

| 对照 | HP 退出码 | HP 输出和首处差异 | MoonJLS 与独立参考 |
| --- | ---: | --- | --- |
| A：9×4，DRI=1，两个完整 MCU | 0 | PGM 声明为 9×4 和 9×2，载荷与声明相符。RST0 前全部一致，随后分量 1 的 (3,2) 从预期 33 变为 0。分量 2 的首处差异为 (3,1) 的 90→75。HP 报告丢弃非零位和扫描末尾 14 个额外字节。 | 三后端各 54/54 |
| B：9×4，无重启 | 0 | 两份 PGM 的尺寸和载荷相符，54/54 样本一致。 | 三后端各 54/54 |
| C：9×5，无重启 | 0 | 逐平面读取原始载荷时，72 个有效样本全部一致。分量 1 声明 9×5，实际写出 54 个样本，其中 9 个属末 MCU 补行。分量 2 声明 9×2，实际写出的 27 个样本对应 9×3。整份输出因此记为 `samples_mismatch`，有效样本检查单独记为 `passed`。 | 三后端各 72/72 |

A 保留原 DRI=1 的 DNL 向量中 `[51,88)` 字节，包含两个完整 MCU 的熵和中间的 RST0。SOF55 的 Y 由暂未知改为 4，在原 RST1 处结束并追加 EOI。独立 Python 模型重新解码两个保留区间，结果与固定预期相符。B 和 C 各从原始像素独立编码一条无重启整流。三组均按相同方式重编号 SOF55 和 SOS 的分量，并显式写入等价的 LSE1 默认 MAXVAL、T1、T2、T3。兼容头部修改前后的扫描字节逐字节一致。[机器收据](sampled-restart-controls.json)

## 归因依据

- **重启衔接。** T.87 B.4 为本配置规定每 MCU 先编码分量 1 的两行，再编码分量 2 的一行。D.3 在两个重启区间之间放置 RST0，D.4 规定每个区间按扫描起始状态初始化。A 正好包含两个完整 MCU，前两段熵来自未修改的固定输入。HP 在偶数高度的 A 中仍于 RST0 后分歧，同样尺寸和参数的 B 通过。固定 HP 程序的预 SOS 标记分发位于 `0x401608–0x40169e`。调用 `0x405860` 读取标记后，分发只处理 SOS 和 LSE，DRI 进入继续寻找标记的分支。该路径未读取重启间隔，因此这份 HP 程序的整流结果无法验证 A 的重启衔接。[ITU-T T.87](https://www.itu.int/rec/T-REC-T.87-199806-I/en)
- **奇数高度的输出。** T.87 §4.3.1 对分量高度采用向上取整，B.4 要求丢弃补齐最后 MCU 的附加行。C 在没有重启时仍复现 PGM 头和载荷不一致。HP 可执行文件在 `0x4019e4–0x4019f6` 对正数做乘法和截断整数除法，对应分量 2 头部的 2 行。原始载荷保留的 9 个补行样本可独立计数。[ITU-T T.87](https://www.itu.int/rec/T-REC-T.87-199806-I/en)
- **来源边界。** ITU 附件 `jlsrefV100.zip` 内含 README 和可执行文件。附件未提供与这份二进制对应的 C 源码。以上分支和算术根据实际运行的 `nlocod.exe` 反汇编核对。可执行文件的 SHA-256 为 `7cbc4c9506c9031a53b863793ad27c6bcb90f83c7fa257c53a90e83c5a6d5e86`。本实验只执行 A、B、C。[ITU 官方附件入口](https://www.itu.int/rec/T-REC-T.87-199806-I/en)

## 本机复跑

在可执行 Windows 版 HP 解码器的主机上，从仓库根目录运行。使用 `62e75284df727b7688f7bf7f6d0d25847673164d` 的产品源码和仓库锁定的 MoonBit 与 Node 版本。下面的 Native 编译命令采用本机 WSL。将两个 HP 路径换成本机的官方附件及解包文件。

```powershell
$distro = 'OpenAtom-Validation-2204-20261120'
$hp = 'C:/reference/nlocod.exe'
$hpArchive = 'C:/reference/jlsrefV100.zip'
$report = 'reports/081-evidence-closeout-20261201'

node sdk/build.mjs
wsl -d $distro --exec env CC=clang /root/.moon/bin/moon build cmd/moonjls --target native --release --target-dir .tools/hp-compare-native --deny-warn
python "$report/verify-sampled-restart-controls.py" --hp $hp --hp-archive $hpArchive --native .tools/hp-compare-native/native/release/build/cmd/moonjls/moonjls.exe --wsl $distro --output .evidence/sampled-restart-controls.json

$hpWsl = (wsl -d $distro --exec wslpath -a -u $hp).Trim()
wsl -d $distro --exec objdump -d -Mintel --start-address=0x401608 --stop-address=0x4016a4 $hpWsl
wsl -d $distro --exec objdump -d -Mintel --start-address=0x4019e4 --stop-address=0x4019f8 $hpWsl
```

收据保留输入样本、码流十六进制和散列、标记偏移、PGM 尺寸与载荷散列、首处样本差异及 HP 退出码和诊断。运行时间诊断会随复跑而变化。
