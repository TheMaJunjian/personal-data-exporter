# 公论格式适配器

知乎采集核心产出带原站证据和历史版本的归档；本适配器另将它转换为公论 `gonglun-view-3`（`formatVersion: 5`）阅览文件。转换不会发布消息、创建经济记录或把知乎动态变成公论赞同。

适配器提供读取旧档案和生成运行模型的能力；对用户输出的 `gonglun.json` 统一再经 `src/gonglun-compact.mjs` 精简，只保存消息部件及必要的来源身份，不附带整份来源档案、旧整理日志或与部件相同的 `content`。继续采集使用导出目录里的检查点，不依赖阅览文件携带旧档案。

此目录是导出器与[公论](https://github.com/TheMaJunjian/public-opinion)的明确边界：

- `view-adapter.snapshot.mjs`：固定、自包含的 ESM 源快照。它由公论 TypeScript 模型编译生成，不依赖浏览器、原仓库目录或其他运行时包。
- `manifest.json`：快照 SHA-256、接口与输出版本；显式更新后另记录实际构建输入的相对路径和指纹。
- `../../lib/gonglun-view-adapter.mjs`：从快照重建的运行文件。

首次迁移快照来自公论开发工作区已经测试的运行文件，不能冒称来自某个已发布提交，因此 `sourceRevision` 为 `null`。固定快照自身就是本仓库可重复构建的输入；这不是包含全部原始 TypeScript 的公论源码发行包。

在 `platforms/zhihu` 目录执行：

```sh
npm ci
npm run build:adapter
npm test
```

默认构建检查快照指纹，在没有目录或包解析能力的环境中加载其接口，并验证空归档的原生格式往返，然后重建 `lib`。它不查找相邻的公论项目，不下载源码，不进行网络采集；发布 ZIP 也包含此目录，可以在独立解压目录重建。

更新适配器需要明确提供完整公论源码根目录，且该目录已经安装其开发依赖（包括 esbuild）：

```sh
npm run build:adapter -- --gonglun-source /path/to/public-opinion
```

这会重新编译、验证并更新快照、指纹清单和运行文件。提交前须审查这三处变化，并运行导出器测试及公论侧的格式、关系、更正和原生阅览测试。不手改编译快照来修业务逻辑。

文件 QA 默认也能独立运行：

```sh
node scripts/qa-view-file.mjs /path/to/gonglun.json
node scripts/qa-view-file.mjs /path/to/checkpoint.json --from-checkpoint
```

它核对文件结构、原文保留、来源分类、关系目标和序列化往返；没有公论源码时，报告会将原生画布投影、容器生效和交互控件规模列在 `notRun` 中。需要这些深入检查时追加 `--gonglun-source /path/to/public-opinion`。所有 QA 都只读指定文件，不请求知乎、不修改原资料。
