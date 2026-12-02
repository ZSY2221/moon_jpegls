# MoonJLS 0.10.0 验收与交付

本轮从公开 0.9.2 main `21abb48212781b725f210668db27c4883ea5226c` 接续。0.9.1 的仓库外三后端安装、公开 ZIP 构建和 Native 消费沿用原收据。历史采样 DNL/RST 和 C.4 收据继续保持原边界与源码身份。[0.9.1 原收据](https://github.com/ZSY2221/moon_jpegls/pull/18) · [0.9.2 基线](https://github.com/ZSY2221/moon_jpegls/pull/19)

| 验收项 | 实际结果 | 入口 |
| --- | --- | --- |
| 显式管道暂存 | stdin 和 FIFO 与正规文件码流一致。72 MiB 最大档，暂存 RAM 载荷 128 KiB。慢速输入/输出、超时、错误和取消已核对。 | [G1](G1.md) |
| 多分量精确交换 | `[2,3,0]` 分组规则在 Native、JS 和 Wasm GC 样本矩阵通过。三分量 67,117,056 B 与独立 CharLS 同流核对 33,558,528 样本。 | [G2](G2.md) |
| 多分量工作台 | 英文 1440 px 和中文 390 px 真实 Chrome，12,960 样本、文件下载和仓库外恢复。 | [G3](G3.md) |
| 进程终止恢复 | 真实 SIGKILL 四个故障点，替换与修改冲突，12 MiB 规范重建。断电 `not_run`。 | [G4](G4.md) |
| 浏览器流式文件交换 | 4,608,059 B PGM，2,304,000 个样本。注入 writable 写真实文件，独立 Native 哈希一致。系统保存对话框 `not_run`。 | [G5](G5.md) |
| 单热点试验 | 24 次交替样本保留。候选恢复相同摘要，匹配文件系统后耗时更长，未纳入产品。 | [G6](G6.md) |

受测源码、包源码、合并提交、CI、Pages 资产和新鲜在线消费的身份以交付 PR 发布记录为准。运行 `node scripts/verify_overnight_evidence.mjs` 核对本页链接的关键机器验收和 SHA-256 字段。[公开 PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-overnight-20261201) · [Mooncakes 状态](../../docs/MOONCAKES_RELEASE.md) · [技术说明书](../../docs/PROJECT_OVERVIEW.zh-CN.md)
