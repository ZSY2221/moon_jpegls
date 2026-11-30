# C.4 独立表规范流

MoonJLS 支持无帧的 `SOI → 表段及杂项段 → EOI`。LSE2 定义表，LSE3 按完整表项续接，后出现的 LSE2 替换同 TID。APPn/COM 可读取并跳过，且会打断 LSE3 邻接。空封套是无操作。LSE1 保存当前流的原始字段，包括零值，供应用检查。字段在图像 SOI 重置，使用时的 `MAXVAL+1` 校验属于 C.3 的 SOS 绑定。[ITU-T T.87 §7(b)、Annex C](https://www.itu.int/rec/T-REC-T.87-199806-I/en) · [T.81 B.5](https://www.w3.org/Graphics/JPEG/itu-t81.pdf#page=51)

## 所有权与预算

`TableLoader` 在看见 EOI 并确认 EOF 后才交付 `TableContext`。加载前后的快照可并存，未替换表共享同一份内部数据。错误、截断、严格尾随拒绝和取消会释放暂存内容。SDK 的 `getTable` 返回独立字节数组。使用空表库可以清除应用持有的映射集合。旧快照占用由其持有者负责。

`max_metadata_bytes` 分别限制当前流的累计段字节数和候选表库的有效载荷。累计段字节数包含 LSE1、LSE2/3、APPn 和 COM 的标记及长度字段。表库替换不会抵扣已经消费的 wire 预算。载荷统计不含对象开销或同时存活的旧快照。编码在通过预算后收集一份完整的 C.4 输出。

## 复跑与参考

```sh
node sdk/build.mjs
node scripts/verify_table_streams.mjs --native-exe /path/to/moonjls
moonjls encode-tables mappings.jls --table 7,1,table.bin
moonjls inspect-tables mappings.jls 7
moonjls extract-table mappings.jls 7 recovered.bin 7
```

固定向量来自 T.87 C.2.4/C.4 和 T.81 B.5。Annex H.4.5 的 Wt=3 表项用在无帧流中。测试另覆盖 Wt=1 和 Wt=3 的 LSE3、替换、无效标记、预算、取消及晚到尾随。真实浏览器对 JS 和 Wasm GC 以 1 B 分块加载，并用空更新复用已完成的表快照。[逐条结果](../reports/m4-tables-20261130/table-streams.json)

固定 CharLS `36255a43` 能识别无图像的数据并提取表项与 LSE1。使用 `scripts/table_charls_probe.cpp` 和该版本的静态库构建探针，再将探针路径作为 `--charls-probe` 传给同一验收命令。本机交叉检查候选编码的五条正例。该参考拒绝空封套、仅含 LSE1 的封套和同 TID 重定义，并会接受部分非法分段。整表项对齐由独立标准向量核对。HP 1.00 对五条正例均要求 SOF55 并退出 10，记为 `reference_unsupported`。CI 使用固定向量，本机的实时 CharLS 结果单独留档。[固定 CharLS 源码](https://github.com/team-charls/charls/tree/36255a43fb95179d6466f61df2f604ae0b6a3d4d)

C.3 图像编解码可通过显式上下文复用已安装的表。[使用说明与验收](ABBREVIATED_IMAGE_RESULTS.md)
