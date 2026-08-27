# 从这里开始

> 全部材料已就绪。这份文件告诉你每一步该做什么、要多久、产出什么。

---

## 你手上有什么

| 文件 | 是什么 | 状态 |
|---|---|---|
| `README.md` | 评测方案：指标口径、评测集设计、执行流程、归因框架 | 可直接用 |
| `labeling-guide.md` | 标注指南：五条判定规则、标注字段、难度判定、标注纪律 | **标注前必读** |
| `dataset.csv` | 评测集骨架：60 行，已预填 12 条真实链接 | **需你补链接与标注** |
| `judge-prompt.md` | Judge Prompt 全文 + 设计说明 + 三处需你确认的决策 | 可直接用 |
| `precheck.mjs` | 候选链接预检：能否抓取、正文字数够不够 | 未实测，先小批试 |
| `run-eval.mjs` | 跑批脚本：抓取 → 调 LLM → 写 predictions.csv | **未实测**，先 `--limit 2` |
| `score.mjs` | 打分脚本：两个指标 + 混淆矩阵 + Bad Case 清单 | **未实测** |
| `REPORT-template.md` | 报告模板，占位符待填 | 跑完填 |
| `resume-and-pitch.md` | 三条简历描述 + 五分钟讲稿 + 五个高频追问应答 | 数据出来后填 |
| `package.json` | 依赖与 npm 脚本（`precheck` / `eval` / `eval:smoke` / `score`） | 可直接用 |

**关于「未实测」——如实说明**

写这些脚本时我的执行环境出了故障（shell 持续返回 exit 127，连 `echo` 都不可用），所以**三个 `.mjs` 脚本我一行都没能实际运行过**。逻辑我逐行检查过，但首次运行一定会碰到小问题。

尝试运行的过程中我发现并修掉了一个真实缺陷，值得你知道：

> **ESM 的 `import` 不认 `NODE_PATH` 环境变量。** 这是 Node 的既定行为，不是配置问题。
> 最初三个脚本都用 `await import('@mozilla/readability')`，配合 `NODE_PATH=...` 运行时会静默失败（无任何报错输出，退出码非零）——非常难排查。
>
> 已改为用 `createRequire` 显式解析模块目录，并按「`KLIPP_MODULES` 环境变量 → 脚本同级 `node_modules` → 上级 → WorkBuddy 工作区」四级回退查找。同时加了 `package.json`，直接 `npm install` 最省事。

**首次运行务必先 `npm run eval:smoke`（只跑 2 条）验证链路，别一上来跑全量。** 遇到问题把报错发我。

---

## 执行步骤

### 第 0 步 · 装依赖（2 分钟）

```bash
cd /Users/sorennali/klipp/outputs/eval
npm install
```

目录里已有 `package.json`，装完就能用 `npm run` 系列命令，不用手写长路径。

**如果你已经在别处装过 readability 与 jsdom**，也可以不装，用环境变量指过去：

```bash
export KLIPP_MODULES=/Users/sorennali/.workbuddy/binaries/node/workspace/node_modules
```

### 第 1 步 · 补齐评测集链接（60-90 分钟）

`dataset.csv` 已预填 12 条，还需 48 条。

**怎么找**：从你自己的收藏夹、浏览器历史、微信收藏里翻。这比搜出来的更好——**是你真实会存的内容，评测结果才对你有意义**。

需要刻意凑的几类：

| 要凑什么 | 怎么找 |
|---|---|
| DUPLICATE 8 条 | 找和基线库既有结论说同一件事的文章。比如基线库有「解码受显存带宽约束」，就找另一篇也这么说的 |
| CONFLICT 12 条 | 找互相矛盾但都有依据的技术观点。这类最难凑，可以找同一话题的正反两方论述 |
| IGNORE 6 条 | 产品营销页、纯导航页、招聘广告、只报事件不解释的快讯 |
| hard 边界样本 | 你自己犹豫超过 30 秒的那些 |

**先预检再填**：

```bash
cd /Users/sorennali/klipp/outputs/eval
# 把候选链接每行一个存到 candidates.txt
npm run precheck -- --file candidates.txt

# 或者直接传几个链接
npm run precheck -- https://example.com/a https://example.com/b
```

抓不到的直接换掉，别浪费标注时间。

### 第 2 步 · 人工标注（3-4 小时，**只能你自己做**）

1. **先读完 `labeling-guide.md`**，特别是五条判定规则的顺序和两组易错边界
2. 打开 `klipp-app.html`，把四个知识库的基线内容看一遍——你必须清楚每个库里已经有什么
3. 填 `dataset.csv` 的四列：`expected_label` / `related_block` / `evidence` / `difficulty`
4. **不要看模型输出再标**，会被锚定
5. 标完复核一遍所有 CONFLICT 和 hard 样本
6. 隔一天抽 10 条重标，记下一致率——这是报告里唯一能支撑「标注可信」的证据

**这一步不能外包给模型。** 用模型标注等于用模型评自己，结果没有意义。

### 第 3 步 · 确认 Judge Prompt（15 分钟）

读 `judge-prompt.md` §5 的三处决策，确认或改掉：

1. 一篇文章只出一个判定（当前）还是允许多个
2. 首轮不给 few-shot 示例（当前）还是给
3. 既有知识全量给（当前）还是先检索

**我的建议是三处都保持当前设置。** 理由都在文档里，核心是首轮要把变量控制住。

### 第 4 步 · 跑批（30 分钟，含调试）

```bash
export AI_API_KEY=你的key
export AI_BASE_URL=https://api.deepseek.com/v1
export AI_MODEL=deepseek-chat

cd /Users/sorennali/klipp/outputs/eval
npm run eval:smoke        # 只跑 2 条，验证链路
```

正常再跑全量（60 条约 5-8 分钟，成本几毛钱）：

```bash
npm run eval
```

中断了用 `npm run eval:resume` 续跑。

### 第 5 步 · 算指标（1 分钟）

```bash
npm run score
```

产出 `metrics.json` 与 `metrics.md`。后者可以直接贴进报告。

### 第 6 步 · Bad Case 归因（1-2 小时，**只能你自己做**）

看 `metrics.md` 里的 Bad Case 清单，逐条归入 `README.md` §6 的六个归因桶。

**关键是算出每个桶的占比**，然后只针对最大的 1-2 个桶改进。

改一堆等于没改，也说不清是哪个改动起了作用——这是评测的基本纪律，也是面试时会被追问的点。

### 第 7 步 · 改进并复跑（30 分钟）

改 `run-eval.mjs` 里的 `SYSTEM_PROMPT`（**只改一处**），重跑，对比前后指标。

记得把首轮的 `predictions.csv` 和 `metrics.md` 先备份改名，否则会被覆盖。

### 第 8 步 · 写报告（1-2 小时）

用 `REPORT-template.md`，把 `【填：xxx】` 全部替换。

**§4.1 的三条典型 Bad Case 详析最值得花时间**——面试时讲的就是这个。要说清模型的推理链在哪一步偏了，不能只说「模型判错了」。

### 第 9 步 · 填简历与讲稿（30 分钟）

`resume-and-pitch.md` 里三条简历描述选一条主用，讲稿把占位符填上，对着计时器练两遍。

---

## 时间估算

| 步骤 | 时长 | 能否外包给 AI |
|---|---|---|
| 补齐评测集链接 | 60-90 分钟 | 不能（要用你真实会存的内容） |
| 人工标注 | 3-4 小时 | **绝对不能** |
| 确认 Judge Prompt | 15 分钟 | 不能（这是产品判断） |
| 跑批 + 算分 | 30 分钟 | 能（脚本已就绪） |
| Bad Case 归因 | 1-2 小时 | **不能**（需要产品判断） |
| 改进复跑 | 30 分钟 | 部分能 |
| 写报告 | 1-2 小时 | 能起草，结论要你定 |
| 填简历讲稿 | 30 分钟 | 能起草 |

**合计约 8-11 小时**，可以拆成两三个晚上。

---

## 一个提醒

这项工作的价值**不在准确率数字好不好看**。

如果跑出来准确率只有 65%，那也是一份好报告——只要你能说清「错在哪、为什么错、改什么、改完变化多少」。面试官见过太多「我做了个产品，AI 效果很好」，但极少见到有人能讲清自己产品里 AI 的失效模式。

反过来，如果你为了数字好看去调标注、去挑简单样本，那这份报告就一文不值，而且面试时一追问就穿。

**如实做、如实写。** 这也是你在智源那段经历真正值钱的地方——Goodcase 率 24.53% 是起点不是耻辱，归因驱动提到 50% 才是本事。
