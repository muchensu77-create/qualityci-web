# QualityCI 质量文件核对

汽车零部件厂改一处工艺，变更单、过程流程图、风险分析（PFMEA）、控制计划、作业指导书（SOP）、检验记录这 6 份文件要一起改。QualityCI 把 6 份文件并排核对，指出哪份文件第几行对不上；两位负责人同意修改方案后，按改好的内容再核对一遍。

7 条规则由代码判定。豆包做四件事：从格式不统一的文件里抽字段，把核对结果讲成一段话，把提问读成要改哪一格、改成多少，回答其他提问。问“改了能不能过”时，豆包只读问句，代码按读出来的改动重新核对，再写结论。


在线体验：https://wf7qmq3qmd.coze.site ，不用登录。直接看对照台：https://wf7qmq3qmd.coze.site/#demo-M001
扣子智能体：https://lite.trae.cn/store/agent/7721255891588399119?bot_id=true

![首屏：先自己找出漏改的那一份](docs/qci1.jpg)

![对照台：对不上的那一行红绳断开](docs/qci2.jpg)

## 技术栈

Node.js、原生 HTML/CSS/JavaScript、esbuild、PostgreSQL（没有时存本地文件）、exceljs。智能体搭在扣子上，大模型用豆包 2.1 turbo，只读文件，不判对错。

## 和第一版的区别

[第一版](https://github.com/muchensu77-create/qualityci) 是 2026 年 8 月公开的 Python 命令行程序，只读统一格式的案例。这一版在 12 月重做：能读各厂自由写法的文件，新做了网页和扣子智能体，检验记录对不上时先不放行。

## 运行

需要 Node.js 20 以上。

```bash
npm install && npm run build && npm start
```

打开 http://localhost:5000 。跑测试用 `npm test`。

默认端口 5000，依次读取 `DEPLOY_RUN_PORT`、`PORT`。`npm run build` 检查脚本和数据，并把页面合成一个 css 和两个 js（首屏单独一个），文件放在 `dist/`；页面源文件改过而没有重新构建时，服务直接用源文件。开发时用 `npm run dev`，改代码后自动重启。

## 页面地址

| 地址 | 打开什么 |
|---|---|
| `/` | 首屏：用焊渣案例走一遍查案。盖章和通知单是演示，不写进核对记录 |
| `/#upload` | 上传页，首屏的“跳过”和“查我的文件”也到这里 |
| `/#demo-M001` | 新建一次演示案例的核对 |
| `/#share-编号` | 智能体存过来的核对，每个人打开得到自己的一份 |
| `/#bench` | 规则评测 |

带 `#` 的地址直接打开，不下载首屏的影片和声音。首屏素材在 `public/media/v5/`，浏览器会一直存着；换了里面的文件，要把目录名改成下一个版本号，`public/index.html`、`public/css/intro.css`、`public/js/intro/media.js` 里的地址跟着改，漏了哪处 `npm test` 会报。首屏的字幕在 `public/js/intro/words.js`。

## 环境变量

| 名称 | 作用 |
|---|---|
| `PGDATABASE_URL` | PostgreSQL 连接串，启动时自动建表。在扣子上没有这一项时由 SDK 去取；都没有就把记录存在 `.data/` 下的文件里 |
| `COZE_API_TOKEN` | 豆包的访问令牌，扣子平台自动提供，也可能叫 `COZE_WORKLOAD_IDENTITY_API_KEY`。都没有时说明和问答用代码拼的文字，其他功能照常 |
| `QCI_MODEL` | 指定豆包模型，不填就从可用列表里选 |

## 目录

| 目录 | 内容 |
|---|---|
| `src/core/` | 解析、7 条规则、对照台数据、修改方案、报告。都是纯函数，不读写网络和磁盘，页面也直接引用 |
| `src/agent/` | 扣子智能体代码节点用的程序，规则和网页共用 `src/core/` |
| `src/server/` | 接口、两种存储、文件读取、豆包调用 |
| `public/` | 页面，首屏在 `js/intro/`、`css/intro.css`、`media/`；其余几页的颜色都在 `css/base.css` 开头，红绳、铅笔圈和桌面颗粒的图在 `desk/` |
| `agent/` | 智能体的人设、代码节点和知识库文件 |
| `data/` | M001、M018、K001 案例文件，20 条术语，30 组规则测试数据，20 份豆包读文件的评测题和结果（`npm run reading` 重跑），100 句提问和人标的读法（`npm run asks` 重跑） |
| `test/` | 测试 |

## 规则

| 编号 | 查什么 |
|---|---|
| R001 | 受影响工序在过程流程图、风险分析、控制计划里都有，组合有风险行和控制项 |
| R002 | 三份文件规格相同：控制计划、作业指导书、检验记录，逐项比目标值、上下限和单位 |
| R003 | 特殊特性在控制计划里有控制方法、频次、反应计划 |
| R004 | 文件修订日期不早于变更批准日期，或有写全的豁免 |
| R005 | 检验记录引用的是现行版本的作业指导书和控制计划 |
| R006 | 变更有验证证据，结果通过，写了报告位置 |
| R007 | 高风险变更有质量、工艺两位负责人对现行版本的批准 |

## 数据来源

M001 和规则测试数据为自编，背景参考美国国家公路交通安全管理局公开的召回 24V152：[缺陷报告](https://static.nhtsa.gov/odi/rcl/2024/RMISC-24V152-7847.pdf)、[维修说明](https://static.nhtsa.gov/odi/rcl/2024/RCRIT-24V152-2785.pdf)。规则沿用本人的开源项目 [QualityCI](https://github.com/muchensu77-create/qualityci)。数字字体 Barlow，中文字体是思源黑体和思源宋体（Noto Sans SC、Noto Serif SC）的子集，都按 SIL OFL 1.1 使用，许可证见 `public/fonts/OFL.txt`。
