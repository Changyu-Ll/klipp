# Klipp 设计令牌规范 v1.0

> 设计系统专家：彩格调（Cai）
> 上游依据：`Klipp-Design-Brief_v1.0.md`（需求摘要，唯一需求输入）+ `Klipp-MVP-PRD_v0.1.md`
> 配套文件：`klipp-design-tokens.css`（234 个令牌，可直接复制进原型）
> 视觉学派：**Tech Utility（左栏）× Editorial Monocle（右栏）** 双学派并置
> 品牌上下文：全新品牌、零既有资产 → 从零构建，无需执行品牌提取协议

---

## 零、给原型构建师的三条使用契约

1. **只用语义别名层，不用原子色阶。**
   组件代码中出现 `--c-warm-400` / `--c-green-500` 一类原子变量即违规。原子层（CSS §1）只服务于别名层（CSS §2）的内部映射。这样做的收益是：将来若要调整「静默态到底多灰」，只改一处原子值，全站所有静默语义同步生效，不会漏改。

2. **左栏元素只用 `--type-l-*`，右栏元素只用 `--type-r-*`。禁止交叉。**
   这是「双学派并置」唯一的技术保障。需求摘要陷阱 3 明确指出：双调性最常见的失败方式不是设计错了，而是**施工时把一套 type scale 用到全站**。令牌命名刻意用 `l` / `r` 前缀做物理隔离，就是为了让串用在代码审查中一眼可见。

3. **任何颜色 / 字号 / 行高 / 间距 / 圆角 / 时长禁止裸值。**
   找不到对应令牌时回到 CSS 文件新增并附理由，不要就地写死。完整禁止清单见本文档第七节。

---

## 一、色彩令牌

### 1.1 为什么是「四色封顶」

四个色相各自绑定一个**不可混淆的语义类别**，而非四个装饰色：

| 色相 | 语义 | 心理动作 |
|---|---|---|
| 暖灰中性 | 基底与信息载体 | 无（背景） |
| 墨绿 | 知识净增益 | 「顺手看到，不必处理」 |
| 琥珀·赭石 | 需要人的裁定 | 「必须回来处理」 |
| 砖红 | 系统层面故障 | 「系统坏了，与知识无关」 |

引入第五色相的唯一后果是**语义稀释**：一旦有第五种颜色，用户就必须开始猜「这个颜色是什么意思」，而四色时颜色本身即是含义。需求摘要 §4.2 的色相隔离要求，本质上是要求颜色成为一套可学习的编码系统，而不是视觉点缀。

### 1.2 中性暖灰阶 · 11 阶

色相锚定 40–50°（暖），饱和度随明度递减 —— 高明度端若保持饱和会发黄（像旧纸），低明度端若保持饱和会发绿（像军装）。

| 令牌 | 值 | 用途 | 对 canvas 对比度 |
|---|---|---|---|
| `--c-warm-25` | `#FDFDFC` | 抽屉/浮层最亮面 | — |
| `--c-warm-50` | `#FFFFFF` | 卡片与面板底（主用） | — |
| `--c-warm-75` | `#FCFCFB` | 面板底备选 | — |
| `--c-warm-100` | `#FAFAF9` | **全局画布底**（全站最大面积色） | 基准 |
| `--c-warm-150` | `#F4F3F0` | 表头 / hover 底 / 折叠区底 | — |
| `--c-warm-200` | `#EAE8E4` | **装饰性描边与分割线（主用）** | 1.17 |
| `--c-warm-300` | `#DCD9D3` | 稍强描边 / 进度条轨道 / 禁用描边 | 1.35 |
| `--c-warm-400` | `#C9C5BD` | 图标静默态 / 骨架条 | 1.65 |
| `--c-warm-500` | `#8C887F` | **静默文本（L0 日志专用）** | **3.38** |
| `--c-warm-600` | `#6F6B63` | 元信息文本 | 5.08 ✓ AA |
| `--c-warm-700` | `#4A4740` | 次级正文 / 左栏摘要 | 9.03 ✓ AAA |
| `--c-warm-800` | `#33302B` | 右栏正文主色 | 12.58 ✓ AAA |
| `--c-warm-900` | `#1C1A17` | 标题 / 最高对比文本 | 16.62 ✓ AAA |

> #### ⚠ 对上游的一处修订（需 team-lead 确认）
> 需求摘要 §4 与任务书均把静默态定为 `#9A968E` 级。我实测该值对 `#FAFAF9` 仅 **2.82:1**，低于 WCAG AA 正文所需的 4.5:1，也低于大字号/UI 所需的 3:1 —— 它连最宽松的门槛都不过。
>
> 但需求摘要 §4 同时明确要求 IGNORE 条目「必须附一句 AI 理由」，理由说明 §138 的原话是「静默不等于不可审计」。**一个读不清的审计说明等于没有审计。**
>
> 因此我把静默态提到 `#8C887F`（**3.38:1**）。这是一个精确的折中：
> - 仍是全阶中**唯一低于 AA 的文本色**，「最低对比度呈现」的语义完全保留；
> - 与相邻的元信息色 `#6F6B63`（5.08:1）仍有明确可感的重量差；
> - 越过了 3:1 这条「可辨识」的物理底线。
>
> 我没有改变设计意图（静默仍是最弱的），只是把它从「不可读」拉回「刻意弱但可读」。若 team-lead 坚持原值，请注意 L0 日志将无法通过任何无障碍审查 —— 而这套原型是秋招作品集，无障碍缺陷是面试官会当场指出的那类问题。

### 1.3 描边分两类，用途不可互换

这是本套令牌中最容易被下游忽略、却直接影响合规的一处区分：

| 令牌 | 值 | 适用 | 依据 |
|---|---|---|---|
| `--color-border-subtle` | `#EAE8E4` | **装饰性分层**：卡片边、栏间分割线、区块细线 | WCAG 1.4.11 不适用于纯装饰边界，允许低对比 |
| `--color-border-strong` | `#DCD9D3` | 引文左边、进度轨道、禁用态 | 同上 |
| `--color-border-interactive` | `#8C887F` | **交互控件边界**：输入框、次级按钮、可选项 | WCAG 1.4.11 要求 UI 组件边界 ≥3:1 → 3.38 ✓ |

若下游把输入框和卡片用同一个描边令牌，输入框边界会低到 1.17:1 —— 视觉上「看不出这里能点」，且直接违反非文本对比度标准。**输入框、按钮、可点选项一律用 `--color-border-interactive`。**

### 1.4 墨绿阶 · 8 阶 —— 知识净增益

选墨绿而非常见的 emerald / teal：饱和度压到低区间、色相偏 155–160°（偏蓝绿而非草绿），在暖灰底上读作「墨水色」而非「成功绿」。

**这一点是语义关键**：ADD 不是「操作成功」，是「知识变多了」。系统绿（`#22C55E` 一类）携带强烈的「✓ 完成」暗示，会把「知识增益」误导成「任务打勾」，而 Klipp 的价值主张恰恰是「不只是多一张卡片」。

| 令牌 | 值 | 用途 | 关键对比度 |
|---|---|---|---|
| `--c-green-50` | `#F1F6F2` | 新增块浅底 / ADD 行高亮底 | 深绿字 12.14 ✓ |
| `--c-green-100` | `#DCE8DF` | 浅底加强 / 选中态 | — |
| `--c-green-200` | `#B8CFC0` | 装饰描边 | — |
| `--c-green-300` | `#7FA98D` | ENRICH 连线 / 2px 增强标记 | — |
| `--c-green-400` | `#2E7A57` | **ENRICH chip 描边**（交互级） | 4.98 ✓ >3 |
| `--c-green-500` | `#1F5C41` | **主色**：ADD 实心 / 主按钮 | 白字 7.88 ✓ AAA |
| `--c-green-600` | `#184A34` | hover / active | 白字 10.16 ✓ |
| `--c-green-700` | `#123626` | 绿浅底上的深色文字 | 12.14 ✓ AAA |

### 1.5 琥珀·赭石阶 · 7 阶 —— 需人裁定

色相锚在 30–35°（赭石，偏红棕），**刻意远离** 45°+ 的警告黄与 15° 的危险红。

对应需求摘要陷阱 2：黄色读作「注意」，红色读作「出错」，赭石读作「有待商议」。冲突是产品最有价值的输出，不是 bug。

| 令牌 | 值 | 用途 | 关键对比度 |
|---|---|---|---|
| `--c-amber-50` | `#FBF4EC` | 修订块浅底 / CONFLICT 展开区底 | 深字 9.47 ✓ |
| `--c-amber-100` | `#F5E4D0` | 浅底加强 | — |
| `--c-amber-200` | `#E8C39A` | 装饰描边 | — |
| `--c-amber-300` | `#D18B3C` | 修订块 2px 标记 / 弱描边 | — |
| `--c-amber-500` | `#B4530A` | **主色**：CONFLICT 实心 / 未读角标 | 白字 5.02 ✓ AA |
| `--c-amber-600` | `#973F06` | hover / active | 白字 6.93 ✓ |
| `--c-amber-700` | `#6E3208` | 琥珀浅底上的文字 | 9.47 ✓ AAA |

任务书给定的 `#B4530A` 实测白字 5.02:1，刚好越过 AA（4.5）。**该值可用但无余量** —— 下游若把 CONFLICT chip 字号降到 10.5px 以下或字重降到 500 以下，感知对比会进一步下滑。故 `.chip` 已锁定 `font-weight: 600`，请勿调低。

### 1.6 砖红阶 · 5 阶 —— 系统故障

与琥珀严格色相隔离（≈15° vs ≈32°），明度更低、饱和更闷，**不使用任何正红**。

| 令牌 | 值 | 用途 | 关键对比度 |
|---|---|---|---|
| `--c-red-50` | `#FBF1F0` | 失败区浅底 | 深字 9.03 ✓ |
| `--c-red-100` | `#F3D9D6` | 浅底加强 | — |
| `--c-red-300` | `#DFA39D` | 弱描边 | — |
| `--c-red-500` | `#A8332B` | 主色 | 白字 6.62 ✓ AA |
| `--c-red-700` | `#7A241E` | 红浅底上的文字 | 9.58 ✓ AAA |

设计判断：**砖红的视觉重量刻意低于琥珀**（更闷、更暗）。故障是产品短板，不该比冲突更抢眼 —— 这与常规设计系统「错误色最强」的直觉相反，但符合需求摘要「可见度与是否需要人的判断成正比」的核心原则。故障用户只需重试，冲突用户必须思考。

### 1.7 语义状态三件套（下游直接照抄）

| 状态 | 底色 | 描边 | 文字 | 视觉重量 |
|---|---|---|---|---|
| **ADD** | `--color-state-add-solid` 实心墨绿 | 同底色 | `--color-state-add-fg` 白 | 100% |
| **ENRICH** | `--color-state-enrich-bg` **透明** | `--color-state-enrich-border` 墨绿 | `--color-state-enrich-fg` 墨绿 | ≈60% |
| **CONFLICT** | `--color-state-conflict-solid` 实心琥珀 | 同底色 | `--color-state-conflict-fg` 白 | 100%＋角标＋默认展开 |
| **DUPLICATE / IGNORE** | 无 chip | 无 | `--color-state-silent-fg` | L0 静默 |
| **处理中** | 透明 | `--color-state-pending-border` 中性 | `--color-state-pending-fg` | 无色相 |

> **ENRICH 的 60% 重量是怎么实现的**：靠「去掉实心底」，**不是**靠调低 opacity。
> 如果用 `opacity: 0.6` 实现，墨绿文字对底的对比度会同步衰减到约 4.0:1，跌破 AA。
> 去掉实心底后，文字仍是全强度的 `#1F5C41`（对白底 7.88:1 AAA），而**感知重量**因为失去了大面积色块而自然下降到约 60%。这是「视觉减重但不减可读性」的正确做法。

> **处理中态刻意无色相**：「解析中」「AI 处理中」是过程而非结果，不应占用四色配额。若给它一个色相，四色立刻变五色，且用户会问「这个颜色代表什么语义」—— 而答案是「什么都不代表，只是在转」。

---

## 二、排版令牌（本文档最关键部分）

### 2.1 三个字体家族（左 1 + 右 1 + 等宽 1）

| 令牌 | 角色 | 栈 |
|---|---|---|
| `--font-family-utility` | 左栏 · 几何无衬线 | Inter → 系统 UI → 思源黑 / 苹方 / 微软雅黑 |
| `--font-family-editorial` | 右栏 · 衬线读感 | Source Serif 4 → Newsreader / Literata / Charter → Georgia → 思源宋 / Noto Serif SC / 宋体 |
| `--font-family-mono` | 系统之声 · 等宽 | IBM Plex Mono → JetBrains Mono → ui-monospace |

**关于等宽是否算「第三家族越界」**：不算，这是刻意设计。等宽字承担的语义是「机器给出的事实」—— 状态标签、置信度百分比、条目计数、来源角标。这个语义与「左工具 / 右文档」的调性轴**正交**，所以它可以同时出现在两栏而不破坏双调性。反过来说，正是因为等宽只用于机器事实，它出现在右栏时不会污染文档感，而是像脚注编号一样自然。

中文衬线回退栈刻意把 `Source Han Serif` / `Noto Serif SC` 放在西文衬线之后：中英混排时英文优先命中 Source Serif（西文衬线质量更高），中文回落到思源宋，两者笔画对比度接近，混排不会出现「英文纤细中文粗壮」的断层。

### 2.2 左栏尺度 · Tech Utility（为「扫」设计）

| 令牌 | 值 | 说明 |
|---|---|---|
| `--type-l-title-size / weight / lh` | 14px / 600 / 1.4 | 卡片标题，`ls: -0.006em` 密排提锐度 |
| `--type-l-summary-size / weight / lh` | 13px / 400 / **1.45** | ← 左栏基准 |
| `--type-l-meta-size` | 11px | 站点名、时间戳 |
| `--type-l-status-size / ls` | 10.5px / **+0.04em** | 等宽 + `uppercase` |
| `--type-l-numeric-size` | 11px | 等宽 + `tabular-nums` |

`tabular-nums` 不是细节洁癖：今日计数与知识库条目数会在 L1 动效中跳动，比例数字会导致宽度抖动，进而带动整行重排 —— 这会让 400ms 连线动画看起来「抖」。

### 2.3 右栏尺度 · Editorial Monocle（为「读」设计）

| 级别 | 令牌 | 字号 / 字重 / 行高 | 上方留白 |
|---|---|---|---|
| L0 页面标题 | `--type-r-h1-*` | 26px / 600 / 1.3 | 0 |
| **L1 区块标题** | `--type-r-h2-*` | 20px / 600 / 1.35 | **36px** ＋ 1px 细线 |
| **L2 知识块标题** | `--type-r-h3-*` | 17px / 650 / 1.5 | **24px** |
| **L3 正文** | `--type-r-body-*` | **16px / 400 / 1.76** | 段距 16px |
| 引文 | `--type-r-quote-*` | 15px / 1.72 | 左 2px 细边 ＋ 16px 缩进 |
| 元信息 | `--type-r-meta-size` | 12.5px | — |

**三级层级如何做到「不靠色块」**（需求摘要 §3.2 硬性要求）：

注意 L2（17px）与 L3（16px）只差 **1px** —— 字号几乎不承担区分作用。真正拉开层级的是另两个变量：
- **字重**：650 vs 400，这是全套令牌中最大的字重跨度；
- **上方留白**：24px vs 0（段落间仅 16px），标题上方的空白比段间距大 50%。

这是编辑排版的正统做法：**层级由「空白的分配」表达，而非「字号的堆叠」**。如果靠字号做三级（如 22/19/16），右栏会读作「网页 H2/H3」而非「刊物章节」，Editorial 质感立刻退化。L1 区块标题额外加一条 1px 细线，是因为它需要承担「锚点导航目标」的功能（S6 六段结构），细线提供了可点击区域的视觉锚。

### 2.4 行宽控制 —— 文档感的第一变量

| 令牌 | 值 | 中文字/行 | 用途 |
|---|---|---|---|
| `--measure-panel` | 520px | ≈32.5 | 右栏面板正文（区间 30–38 ✓） |
| `--measure-fullpage` | 600px | ≈37.5 | S6 全页（区间 34–40 ✓） |
| `--measure-quote` | 480px | ≈30 | 引文略窄，强化「嵌入物」感 |
| 1280 档降级 | 480px | ≈30 | 仍在 30–38 下界内 ✓ |

行宽必须由 `max-width` 强制，**不能依赖栏宽自然形成**。右栏 40% 在 1440 下约 576px，减去 32px×2 内边距后是 512px —— 看似刚好，但一旦下游调整内边距或加滚动条，行宽就会漂出区间。`max-width` 是唯一可靠的保障。

### 2.5 ★ 硬性验收自检：缩到 25% / 高斯模糊后仍可分辨左右 ★

这条判据的物理本质是：**缩小与模糊会摧毁字形细节，但保留「行的疏密节律」和「块的边缘密度」**。所以我在设计令牌时，把差异同时压在三个「模糊不变量」上：

| # | 变量 | 左栏 | 右栏 | 差值 | 模糊后是否存活 |
|---|---|---|---|---|---|
| 1 | **行盒高度**（字号×行高） | 13 × 1.45 = **18.9px** | 16 × 1.76 = **28.2px** | **比值 1.49** | ✓ 这是最强信号 |
| 2 | 字体家族 | 无衬线（笔画等粗） | 衬线（笔画粗细对比） | 灰度密度不同 | ✓ 模糊后表现为「右侧更斑驳」 |
| 3 | 内边距 | 16px | 32px | 2× | ✓ 边缘留白带宽度差一倍 |
| 4 | 垂直节奏 | 卡片 1px 分割线连续（0 间隙） | 区块 24–32px 留白 | — | ✓ 左侧模糊成均匀条纹，右侧模糊成离散块 |

**为什么 1.49 这个比值是充分的**：缩到 25% 时，左栏行盒约 4.7px、右栏约 7.05px。人眼在 4–8px 尺度上仍能可靠分辨约 1.4 倍以上的周期差异（这也是为什么斑马线和栅栏在远处仍可区分）。1.49 有约 6% 余量。

**如果下游必须妥协，保护优先级是**：① 行高差（1.45 vs 1.76）→ ② 内边距差（16 vs 32）→ ③ 字体家族 → ④ 字号差。
行高差排第一是因为它直接决定行盒节律，是模糊后唯一无损存活的变量。**字号差反而排最后** —— 缩到 25% 后 13px 与 16px 的绝对差只有 0.75px，单独不可辨，它的价值几乎全部体现在与行高相乘得到的行盒高度里。

另一半判据是「仍能读出右栏有一处琥珀色需要处理」：`#B4530A` 对 `#FAFAF9` 是 4.81:1，是全套令牌中**唯一的暖色相高对比块**。模糊后它会成为一片明确的橙褐色斑 —— 而墨绿在模糊后接近深灰，砖红面积极小。这保证了琥珀在缩略图上是唯一抢眼的色相。

---

## 三、间距与尺寸令牌

### 3.1 主刻度只用 7 档

`4 / 8 / 12 / 16 / 24 / 32 / 48`（`--space-1` 至 `--space-12`）

禁止 5px / 7px / 13px 一类中间值。刻度受限带来的是**对齐的自动涌现** —— 任意两个元素的间距都是 4 的倍数，视觉网格无需刻意维护就会自然成立。

### 3.2 布局骨架

| 令牌 | 值 | 依据 |
|---|---|---|
| `--layout-col-left` | 60% | 58–62% 取中 |
| `--layout-col-right` | 40% | 38–42% 取中 |
| `--layout-col-right-min` | **420px** | ★硬下限，低于此改抽屉★ |
| `--layout-divider-w` | 1px | ★左右栏之间唯一分隔，不用间隙＋双容器★ |
| `--layout-pad-left` | 16px | 紧凑 |
| `--layout-pad-right` | 32px | 放松（2× 左栏，构成模糊后的密度差） |

栏结构用 `grid-template-columns: 60% 1px minmax(420px, 40%)` 实现（见 CSS `.klipp-shell`）。分割线是**一个独立的 1px 网格轨道**，不是某个容器的 border —— 这样它能贯穿整个视口高度，读作「一个工作台被分成两区」，而非「两个盒子并排」。

### 3.3 顶部输入区

| 令牌 | 值 |
|---|---|
| `--size-inputbar-h` | 56px（52–60 取中，单行，不可再高） |
| `--size-inputbar-width` | `var(--layout-col-left)` ★仅跨左栏★ |
| 描边 | `--color-border-interactive` 1px |
| 聚焦 | 描边转墨绿 ＋ `--ring-focus`（2px 极轻外发光，非投影） |
| 投影 | `--shadow-none` |

### 3.4 左栏卡片

| 令牌 | 值 | 说明 |
|---|---|---|
| `--size-card-h` | 104px | 96–112 取中 |
| `--size-card-h-busy` | 128px | 处理中 / 失败态上限 |
| `--size-card-gap` | **0px** | ★推荐 1px 分割线连续列表★ |
| `--size-card-gap-alt` | 8px | 备选分离式 |
| `--size-favicon` | 18px | 16–20 取中 |

推荐连续列表（gap 0 + `border-block-end`）的理由：8 张卡片若各带 8px 间距，会消耗 64px 垂直空间 —— 在 1440×900 视口扣除 56px 输入区后，这 64px 恰好是「第 8 张卡片能否完整可见」的临界量。连续列表把这部分空间还给内容，同时 1px 分割线的连续感更符合「流」的心智（卡片是一条流水，不是一组独立对象）。

### 3.5 圆角 —— 硬上限 8px，主用 5px

| 令牌 | 值 |
|---|---|
| `--radius-card` | **5px** ★避开 Cubox 的 12–16px★ |
| `--radius-chip` | 3px |
| `--radius-input` / `--radius-btn` / `--radius-panel` | 6 / 5 / 6px |
| `--radius-badge` | 999px（**唯一允许的全圆**：未读数字角标） |
| `--radius-max` | 8px（任何元素不得超过） |

未读角标是唯一全圆元素，这不是例外而是强化：**全站只有一种形状是圆的，圆形因此成为「有任务待处理」的形状编码**。这给了 CONFLICT 除色相之外的第二重区分通道 —— 即使在灰度打印或色盲条件下，圆形角标依然可辨。

---

## 四、组件令牌要点

CSS §8 已给出完整可用实现，此处只说明设计判断。

### 4.1 标签 chip 三类如何在「不引入第五色相」的前提下区分

这是本套令牌里最受约束的一处：Topic / Form / Use 三类必须可区分，但四色配额已全部绑定语义状态，不能再给标签分配色相。

解法是**用容器形态做三级递减**，全部保持暖灰中性：

| 类 | 形态 | 视觉重量 |
|---|---|---|
| `.tag--topic` | 实心暖灰底、无描边 | 最强 |
| `.tag--form` | 透明底 ＋ 1px 描边 | 中 |
| `.tag--use` | **无容器**，等宽小型大写 ＋ 前置 1px 竖线 | 最弱 |

这个顺序对应语义权重：Topic 是内容本身（用户最常扫），Form 是内容类型（次要），Use 是用途标记（检索时才用）。`.tag--use` 改用等宽字体，顺带借用了「机器事实」的语义 —— 用途标签确实更像索引键而非内容描述。

### 4.2 卡片 5 种状态：差异只走三条通道

**左侧 2px 标记条 / 底色 / 高度**。刻意不改圆角、不加投影、不改描边宽度。

| 状态 | 标记条 | 底色 | 高度 |
|---|---|---|---|
| 全部完成 | 无 | panel | 104px |
| 解析中 | 中性灰 | panel | 128px |
| AI 处理中 | 中性灰 | panel | 128px |
| 待分类确认 | 琥珀实心 | 琥珀浅底 | 104px |
| 解析失败 | 砖红实心 | 砖红浅底 | 128px |

左侧标记条是「状态」的统一位置 —— 8 张卡片纵向排列时，所有标记条在同一 x 坐标上形成一列，用户扫这一列就能读出整个流的健康度，不必逐卡阅读。这比在卡片内散布状态标签的扫描效率高一个量级。

### 4.3 按钮四级 · 危险级的两态设计

`--danger` 默认是**描边态**而非实心 —— 因为「重试」是失败卡片上的高频操作，实心砖红按钮出现 4–5 个会让整屏读作「到处都是错误」。只在真正破坏性的确认（如「恢复此版本」的二次确认）才加 `.is-confirm` 转实心。

`--quiet` 无容器纯文字，专用于「暂不决定」一类弱化出口 —— 需求摘要 S3 要求该出口存在但不鼓励，无容器是表达「可用但不推荐」的最轻手段。

### 4.4 置信度：文字百分比 ＋ 2px 进度条

`--size-confbar-h: 2px` / `--size-confbar-w: 64px`，轨道直角（2px 高度上圆角无意义）。

填充色随置信度切换语义色：`≥0.75` 墨绿 / 默认中性 / `<0.55` 琥珀（对应 PRD 7.5 的路由阈值）。

★禁用星级、表情、彩色渐变★ —— 星级暗示「评分」（主观品质），而置信度是模型的概率输出（客观不确定性），语义完全不同。

---

## 五、动效令牌

### 5.1 ★ L1 连线（唯一必须做到位的动效）★

**行为契约**（需求摘要 §4.1 约束 2）：一次性、不重播、不阻塞输入、播完不留痕。连粘 3 条时允许并行或后者取消前者，**绝不排队串行**。

| 参数 | 令牌 | 值 | 理由 |
|---|---|---|---|
| 描线时长 | `--l1-draw-duration` | **400ms** | 判据值。<300ms 看不清路径，>500ms 开始感到等待 |
| 缓动 | `--l1-draw-ease` | `cubic-bezier(0.22, 0.61, 0.36, 1)` | **前段快、末段缓停** |
| 驻留 | `--l1-hold-duration` | 60ms | 让眼睛锁定终点 |
| 淡出 | `--l1-fade-duration` | 140ms | — |
| 淡出缓动 | `--l1-fade-ease` | `cubic-bezier(0.4, 0, 1, 1)` | ease-in，退得干脆 |
| **生命周期总长** | `--l1-total` | **600ms** | 400 + 60 + 140 |

**为什么不用 `ease-in-out`**：两端都慢会读作「犹豫」——线条起步迟疑、收尾拖沓。而 ADD 的语义是「已经确定地入库了」。前段快（起步果断）＋ 末段缓停（抵达时减速落位）读作**「一笔递送到位」**，这与「顺手看到，不必处理」的心理动作一致。

**线条样式**：

| 参数 | 值 | 理由 |
|---|---|---|
| `--l1-stroke-w` | 1.25px | 比 1px 描边略重（是动效不是结构），但不到 2px（不抢内容） |
| `--l1-stroke-color` | `#1F5C41` 墨绿主色 | — |
| `--l1-stroke-opacity` | **0.55** | 静态定格图按此值出图（需求摘要要求 60% 级） |
| `--l1-stroke-dash` | **none 实线** | ★虚线会读作「未完成 / 预览」，与「已入库」语义相反★ |
| `--l1-stroke-linecap` | round | 端点柔和，避免斜切感 |
| ENRICH 变体 | 1px / `#7FA98D` / 0.40 | 更细更淡，或不触发 |

**曲线几何**：三次贝塞尔，控制点水平外推，`--l1-curve-tension: 0.42`（控制点 x 偏移 = 水平距 × 0.42），形成扁平 S 弯。
不要画直线（读作流程图连接器），也不要大弧（读作装饰性丝带）。

**实现建议**（描线）：SVG `<path>` ＋ `stroke-dasharray` / `stroke-dashoffset` 技巧。JS 在插入时注入实际弧长：
```js
el.style.setProperty('--l1-len', path.getTotalLength());
```
令牌已给 `var(--l1-len, 600)` 兜底，缺失时仍能正常描线而非全显。

**不阻塞输入的技术保障**：连线层 `.l1-layer` 是绝对定位的 SVG 覆盖层，`pointer-events: none`，`z-index: var(--z-line)` 在内容之上、浮层之下。它与输入框在**不同的合成层**，动画只跑 `stroke-dashoffset` 与 `opacity`，不触发 layout / paint 回流，因此不会与输入框的按键处理竞争主线程。

**并行而非串行的实现**：每条连线是一个独立 DOM 节点，动画结束后自行移除（`animation-fill-mode: forwards` ＋ `animationend` 清理）。因为不共享状态，3 条并行是天然行为，**不需要队列** —— 队列反而是要额外写代码才会出现的错误实现。

### 5.2 计数器微光

| 参数 | 值 |
|---|---|
| `--l1-counter-duration` | 320ms |
| `--l1-counter-scale` | 1.08 |
| `--l1-counter-flash-fg` | 墨绿主色 |
| `--l1-counter-glow` | `0 0 6px rgb(31 92 65 / 0.28)` |

关键帧在 38% 处到达峰值（`scale 1.08` ＋ 转墨绿 ＋ 微光），然后回落到常态。

**实现要求：只动 `transform` / `color` / `text-shadow`，不触发 layout。**
配合 `font-variant-numeric: tabular-nums`（`.klipp-num`）—— 数字从 23 跳到 24 时宽度不变，否则整行会重排，微光会看起来「抖」。

时长 320ms 略短于连线 400ms，且应在连线抵达时（约 400ms 处）触发，形成**「线到 → 数字跳」的因果时序**。若同时开始，因果关系读不出来。

### 5.3 其余动效一律保守

| 令牌 | 值 |
|---|---|
| `--motion-hover` | 130ms（区间 120–150 取中） |
| `--motion-press` | 80ms |
| `--motion-collapse` | 200ms（L2 条目折叠/展开） |
| `--motion-drawer` | 240ms |

### 5.4 无障碍降级

`prefers-reduced-motion: reduce` 下 L1 退化为「计数器直接变值」，连线不绘制。
**语义不丢失** —— 因为 L1 承载的信息（哪个知识库变了、变成多少）在静态状态中同样可读（右栏「本次变更」条目 ＋ 计数器数值）。动效是强化而非唯一载体，这是需求摘要 §4 把 ADD 同时放在 L1 和 L2 的原因。

---

## 六、深度与响应式

### 6.1 深度：全站靠 1px 描边分层

`--shadow-none: none` 是默认值。**唯一合法的 shadow 使用场景是 ≤1024 折叠时的右栏抽屉**（`--shadow-overlay`）—— 抽屉需要脱离文档平面，这是投影不可替代的唯一职能。

除此之外任何位置出现 `box-shadow` 即违规。

`--ring-focus: 0 0 0 2px rgb(31 92 65 / 0.16)` 是聚焦环而非投影：无偏移、无模糊、纯扩散，视觉上是「描边加粗了一圈」而非「浮起来了」。

### 6.2 响应式（仅桌面两档）

| 断点 | 处理 |
|---|---|
| ≥1440 | 基准。右栏内边距 32px，行宽 520px |
| 1280–1439 | 右栏内边距降至 24px，行宽降至 480px（≈30 字/行，仍在区间下界 ✓） |
| ≤1024 | 右栏低于 420px 硬下限 → 折叠为单栏 ＋ 右侧抽屉（`--shadow-overlay`），输入区转 100% 宽 |

1280 档只压内边距不压字号 —— 一旦字号下降，与左栏的字号差收窄，双调性判据会失效。**行宽和内边距是可压缩的，排版尺度不是。**

---

## 七、★ 下游禁止事项清单 ★

违反任一项即返工。

### 7.1 禁止硬编码（必须走令牌）

| 类别 | 禁止 | 必须用 |
|---|---|---|
| 颜色 | 任何 `#hex` / `rgb()` / 颜色关键字 | `--color-*` 语义别名 |
| 原子色 | 组件中出现 `--c-warm-*` / `--c-green-*` / `--c-amber-*` / `--c-red-*` | `--color-*` 语义别名 |
| 字号 | 任何 `px` 字号字面量 | `--type-l-*` / `--type-r-*` |
| 行高 | 任何行高字面量 | `--type-*-lh` |
| 字体 | 任何 `font-family` 字面量 | 三个 `--font-family-*` |
| 间距 | 任何 `padding` / `margin` / `gap` 字面量 | `--space-*` / `--rhythm-*` / `--size-*` |
| 圆角 | 任何 `border-radius` 字面量 | `--radius-*` |
| 描边宽 | 任何 `border-width` 字面量 | `--border-*` |
| 时长/缓动 | 任何 `ms` / `cubic-bezier()` 字面量 | `--motion-*` / `--ease-*` / `--l1-*` |
| 层级 | 任何 `z-index` 数字 | `--z-*` |
| 行宽 | 任何 `max-width` 文本行宽字面量 | `--measure-*` |

### 7.2 禁止的视觉做法

- ❌ **AI 紫（violet / indigo）与 SaaS 蓝（blue-500/600）作主强色** —— 令牌中不存在这两个色相，不得自行新增
- ❌ **渐变背景、玻璃拟态 / 毛玻璃、彩色渐变 CTA**
  唯一例外：`.skeleton::after` 的骨架扫光 `linear-gradient`，这是加载指示而非装饰背景
- ❌ **圆角 > 8px**（`--radius-max`）。唯一例外：`--radius-badge` 未读数字角标
- ❌ **大面积投影**。唯一例外：≤1024 抽屉的 `--shadow-overlay`
- ❌ **emoji 作功能图标**（`⚠️` / `✅` / `🔴` 一律禁止），几何图形替代
- ❌ **第 4 个字体家族**
- ❌ **正红用于 CONFLICT**（冲突不是错误）；砖红仅限系统故障
- ❌ **直接套用 Material / Ant / shadcn 默认皮肤外观**
- ❌ **星级 / 表情表示置信度** —— 只用文字百分比 ＋ 2px 进度条
- ❌ **左右栏排版尺度交叉混用**（`--type-l-*` 与 `--type-r-*`）
- ❌ **右栏正文不加 `max-width`** —— 行宽必须由 `--measure-*` 强制
- ❌ **`opacity` 实现 ENRICH 减重** —— 会跌破对比度，必须用「去实心底」
- ❌ **L1 连线用虚线**（读作未完成）、**排队串行播放**、**重播**、**播完留痕**
- ❌ **输入框 / 按钮用 `--color-border-subtle`** —— 交互控件必须用 `--color-border-interactive`（3:1 合规）
- ❌ **左右栏之间用间隙 ＋ 双容器** —— 必须是 1px 网格轨道分割线
- ❌ **`--color-fg-silent` 用于 L0 日志之外的任何位置** —— 它是全阶唯一低于 AA 的文本色

### 7.3 三条必须主动自检的判据

1. **缩到 25% / 高斯模糊后仍能分辨左右两种材质** —— 保护优先级：行高差 > 内边距差 > 字体家族 > 字号差
2. **缩略图上琥珀色是唯一抢眼色相** —— 若墨绿或砖红面积过大会破坏此判据
3. **8 张卡片入库后右栏仍有 ≥60% 垂直空间给知识库内容本身**（而非变更流水）—— L2 条目强制默认折叠成一行，「本次变更」最多常驻 3 条

---

## 八、令牌清单速查（下游可用变量全集）

### 背景
`--color-bg-canvas` `--color-bg-panel` `--color-bg-panel-alt` `--color-bg-overlay` `--color-bg-subtle` `--color-bg-scrim`

### 描边
`--color-border-subtle` `--color-border-strong` `--color-border-interactive` `--color-border-focus` `--color-divider-column`

### 前景
`--color-fg-primary` `--color-fg-body` `--color-fg-secondary` `--color-fg-muted` `--color-fg-silent` `--color-fg-onsolid` `--color-fg-disabled` `--color-icon-default` `--color-icon-silent`

### 语义状态
`--color-state-add-solid` `--color-state-add-solid-hover` `--color-state-add-fg` `--color-state-add-bleed`
`--color-state-enrich-bg` `--color-state-enrich-border` `--color-state-enrich-fg` `--color-state-enrich-marker`
`--color-state-conflict-solid` `--color-state-conflict-solid-hover` `--color-state-conflict-fg` `--color-state-conflict-bleed` `--color-state-conflict-border` `--color-state-conflict-text`
`--color-badge-unread-bg` `--color-badge-unread-fg`
`--color-state-error-solid` `--color-state-error-fg` `--color-state-error-bleed` `--color-state-error-border` `--color-state-error-text`
`--color-state-silent-fg` `--color-state-silent-border`
`--color-state-pending-fg` `--color-state-pending-border` `--color-state-pending-track`
`--color-skeleton-base` `--color-skeleton-sheen`

### 字体家族
`--font-family-utility` `--font-family-editorial` `--font-family-mono` `--font-feature-numeric`

### 左栏排版
`--type-l-title-size/weight/lh/ls` `--type-l-summary-size/weight/lh/ls` `--type-l-meta-size/weight/lh/ls` `--type-l-status-size/weight/lh/ls/transform` `--type-l-numeric-size/weight/ls`

### 右栏排版
`--type-r-h1-size/weight/lh/ls/mt` `--type-r-h2-size/weight/lh/ls/mt/mb` `--type-r-h3-size/weight/lh/ls/mt/mb` `--type-r-body-size/weight/lh/ls/mb` `--type-r-body-sm-size/lh` `--type-r-quote-size/weight/lh/indent` `--type-r-meta-size/weight/lh` `--type-r-label-size/weight/ls/transform`

### 行宽
`--measure-panel` `--measure-fullpage` `--measure-quote`

### 间距与布局
`--space-1/2/3/4/6/8/12`
`--layout-col-left` `--layout-col-right` `--layout-col-right-min` `--layout-divider-w` `--layout-pad-left` `--layout-pad-right`
`--size-inputbar-h/width/pad-x`
`--size-card-h` `--size-card-h-busy` `--size-card-pad-y/pad-x` `--size-card-gap` `--size-card-gap-alt` `--size-favicon`
`--rhythm-block` `--rhythm-section` `--rhythm-changelog-row`

### 圆角与描边
`--radius-card/chip/input/btn/panel/badge/max` `--border-hairline` `--border-marker` `--border-focus`

### 控件尺寸
`--size-btn-h-md/h-sm` `--size-btn-pad-x-md/pad-x-sm` `--size-chip-h` `--size-chip-pad-x` `--size-badge` `--size-confbar-h/w` `--size-icon-sm/md`

### 深度与层级
`--shadow-none` `--shadow-overlay` `--ring-focus` `--z-base/sticky/line/scrim/overlay/badge`

### 动效
`--motion-hover` `--motion-press` `--motion-collapse` `--motion-drawer` `--ease-standard` `--ease-out` `--ease-in-out`
`--l1-draw-duration` `--l1-draw-ease` `--l1-hold-duration` `--l1-fade-duration` `--l1-fade-ease` `--l1-total`
`--l1-stroke-w/color/opacity/dash/linecap` `--l1-stroke-w-enrich` `--l1-stroke-color-enrich` `--l1-stroke-opacity-enrich` `--l1-curve-tension`
`--l1-counter-duration/ease/scale/flash-fg/glow`

### 预置类（可直接套用）
`.klipp-shell` `.klipp-divider` `.klipp-col-utility` `.klipp-col-editorial` `.klipp-num` `.klipp-label`
`.u-title` `.u-meta` `.u-status` `.e-h1` `.e-h2` `.e-h3` `.e-body` `.e-quote` `.e-meta`
`.chip` ＋ `--add/--enrich/--conflict/--error/--silent/--pending`
`.tag` ＋ `--topic/--form/--use` `.tag__origin`
`.card` ＋ `--done/--parsing/--ai/--unclassified/--failed` `.card__actions` `.field--kept` `.field--lost`
`.btn` ＋ `--primary/--secondary/--quiet/--danger/--sm` `.input`
`.conf` `.conf__pct` `.conf__track` `.conf__fill` `.conf--high` `.conf--low`
`.cite` `.cite--para` `.badge-unread`
`.block--added` `.block--revised` `.block--enriched` `.diff-del` `.diff-ins`
`.skeleton` `.skeleton--title` `.skeleton--summary`
`.l1-layer` `.l1-path` `.l1-path--enrich` `.l1-path--freeze` `.kb-counter.is-bumped`

---

## 九、待 team-lead 确认的一处偏离

| 项 | 上游给定 | 我的取值 | 原因 |
|---|---|---|---|
| 静默态 `--color-fg-silent` | `#9A968E` 级 | **`#8C887F`** | 原值对 canvas 仅 2.82:1，连 3:1 的可辨识底线都不过。IGNORE 条目按需求摘要必须附 AI 理由且「静默不等于不可审计」—— 读不清的审计说明等于没有审计。新值 3.38:1，仍是全阶唯一低于 AA 的文本色，「最低对比度呈现」语义完整保留。详见 §1.2。 |

其余所有值均在上游给定区间内，`#B4530A` / `#A8332B` / `#FAFAF9` / `#EAE8E4` 原样采用。

> 注：`#EAE8E4` 作为**装饰性**描边保留原值（1.17:1，WCAG 1.4.11 不适用于纯装饰边界）；但交互控件描边另立 `--color-border-interactive`，详见 §1.3 —— 这不是偏离，是对原值的用途拆分。

---
*本令牌文档是原型施工的唯一视觉依据。执行中若需偏离，请回到对应条目提出修订，不要静默变更。*
