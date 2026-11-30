# MoonJLS Part 1 交付

2026-11-30。在同一冻结产品 `6f12a5704a92a202bcf8236e80066c3439cf72c7` 上完成 ITU-T T.87 / ISO/IEC 14495-1 Part 1 项目验收。产品支持范围、首扫描暂存上限和历史兼容扩展见范围文档。 [支持范围](../../docs/SCOPE.md) · [PR #11](https://github.com/ZSY2221/moon_jpegls/pull/11) · [产品 CI](https://github.com/ZSY2221/moon_jpegls/actions/runs/46438797139)

| 核验 | 结果 |
| --- | --- |
| 官方 Annex E | Native、JS、Wasm GC 共 36 次编码及 36 次解码。编码与官方码流逐字节一致，解码与本机 HP 1.00 重建逐样本一致。全部使用 Pt=0。 |
| 延后高度与扩展尺寸 | DNL 的 16、24、32 位字段和正高度重定义，LSE4 的 2、3、4 字节尺寸及实际 65,536 宽、高。独立 CharLS 直接验收适用流。 |
| 标记和跨功能 | 7 组固定码流，三后端，各 1、7、4096 字节分块，共 63 次检查。覆盖 DRI、DNL、LSE4、填充及 C.3 外部表组合。 |
| 回归 | 三后端核心各 66/66，完整 M2 388/388，完整 NEAR 640/640，Worker 协议 21/21，Node/Web 45/45，TypeScript、Native 和真实 Chrome 门禁通过。 |

Annex E 之外的能力由独立向量分别核验。CI 即时执行十条 CharLS 适用 Annex E 参考，并对 E.2-7/8 校验固定 HP 重建哈希。首轮门禁保留了一条过时错误分类，该反例的码流保持不变，修复后继续要求拒绝缺失 DNL/LSE4 的零高度码流。[早期失败记录](https://github.com/ZSY2221/moon_jpegls/actions/runs/46437733397) · [最终产品结果](acceptance.json) · [几何与标记结果](geometry-and-markers.json)

从仓库根目录可复跑几何及交叉向量。Native Windows 环境用项目约定的 WSL 工具链，脚本的 `--native-wsl` 选项由各运行器帮助列出。

```sh
moon build cmd/moonjls --target native --release --deny-warn
node sdk/build.mjs
npm install --prefix .tools/oracle-npm --ignore-scripts --save-exact @team-charls/charls-wasm@0.10.0
node scripts/verify_deferred_height.mjs --native-exe _build/native/release/build/cmd/moonjls/moonjls.exe
node scripts/verify_extended_dimensions.mjs --native-exe _build/native/release/build/cmd/moonjls/moonjls.exe
node scripts/verify_part1_interactions.mjs --native-exe _build/native/release/build/cmd/moonjls/moonjls.exe
```

官方向量获取、三后端测试和参考工具的完整流水线见 [Verification 工作流](../../.github/workflows/verification.yml)。

公开包为 `ZSY2221/moon_jpegls@0.7.0`。包源码与本报告冻结产品相同。独立安装在三个后端实际处理 65,536×1 的 LSE4 与 DNL 组合。 [公开元数据](https://mooncakes.io/api/v0/registry/modules/ZSY2221/moon_jpegls?version=0.7.0) · [包及在线消费收据](mooncakes-publication.json)
