# 本地 Ollama (Qwen 27B) 手搓 Agent Harness 完整计划

> 目标工作区：`./` (Harness)  
> 目标模型：本地 Ollama 运行的 `qwen3.8 27b`（~27B 级本地推理/代码模型）  
> 核心定位：**不依赖重型框架**，从零构建一套可控、可观测、可量化评测的 Agent Runtime & Evaluation Harness。

---

## 一、什么是 Agent Harness（以及总体架构）

模型的上限决定“能想到多深”，而 **Harness（运行框架/脚手架）** 决定模型在真实环境中“能做多稳”。一个完整的 Agent Harness 包含两大部分：**运行时（Runtime）** 和 **评测闭环（Eval Harness）**。

```mermaid
flowchart TD
    User["用户输入 / 评测任务"] --> Runner["Task Runner (会话与状态机)"]
    Runner --> Ctx["Context Engine (Prompt组装 / 截断 / 压缩)"]
    Ctx --> Adapter["Ollama Model Adapter (流式调用 / Thinking解析 / 重试)"]
    Adapter --> Guard["Loop & Safety Guard (步数上限 / 死循环检测 / 策略审批)"]
    Guard -->|Tool Call| Registry["Tool Registry & Validator (Schema校验 / 错误自修复提示)"]
    Registry --> Sandbox["Execution Sandbox (工作区隔离 / 超时控制 / 命令白名单)"]
    Sandbox -->|截断+落盘结果| Ctx
    Guard -->|Final Answer| Output["最终产出 & 工件"]
    
    Runner -.->|每步全量打点| Trace["Trace Store (SQLite / JSONL)"]
    Trace --> Eval["Eval Harness (自动验证器 / pass@k & pass^k / 失败归因)"]
    Eval -->|驱动迭代| Ctx
    Eval -->|驱动迭代| Registry
```

### 建议目录结构

```text
Harness/
├── docs/
│   ├── agent_harness_plan.md
│   └── agent_appearance_design.md
├── harness/
│   ├── __main__.py           # CLI 入口 (ui / tui / demo)
│   ├── events.py             # 强类型事件总线 (8 个标准事件)
│   ├── ollama_client.py      # Ollama /api/chat 适配器（num_ctx、think、cache统计）
│   ├── server.py             # 本地 Web Workbench 服务 + SSE 事件流
│   ├── simulator.py          # 交互式 Harness 全链路演示运行器
│   └── tui.py                # 零依赖 ANSI 终端工作台
├── web/                      # HARN STUDIO 本地 Web 工作台前端
└── evals/                    # 评测集、确定性验证器与实验对比 (Phase 2+)
```

---

## 二、分阶段实施路线（怎么做）

建议按 **“先跑通极简闭环 → 马上建评测基线 → 用评测驱动优化”** 的顺序推进，避免在没有指标的情况下盲目堆功能。

| 阶段 | 核心目标 | 关键交付物 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Phase 0：环境摸底与 Ollama 适配** | 测清本机硬件下 27B 模型的真实吞吐、显存与工具调用原生格式 | `ollama_client.py` + 基准压测脚本 | 测出不同 `num_ctx` (8k/16k/32k) 下的 Prefill/Decode 速度，确认原生 `tools` + `think` 字段行为 |
| **Phase 1：极简核心循环（MVP）** | 跑通端到端 ReAct 循环与基础工具执行 | `loop.py`, `registry.py`, `fs.py`, `shell.py` | 能在独立工作区自主完成“读代码 → 定位 Bug → 改文件 → 跑测试”单任务 |
| **Phase 2：可观测性与最小评测集** | **先建尺子再改代码**。落盘全量 Trace 并建立 15~20 题冒烟评测 | `trace/logger.py`, `evals/runner.py`, Smoke 集 | 每次改动可一键跑完评测，输出成功率、步数、耗时、错误类型报告 |
| **Phase 3：面向 27B 的上下文工程** | 解决长任务退化、大输出撑爆上下文、重复报错死循环 | `truncator.py`, `compactor.py`, `guards.py`, `assembler.py` | KV Cache 稳定命中；长任务（>15 步）不因上下文溢出崩盘 |
| **Phase 4：可靠性与沙箱加固** | 工具解析容错、编辑工具优化、任务自验证、执行隔离 | `parser.py` 容错层、`sandbox/workspace.py`、Verify 钩子 | 注入工具异常时不崩溃能自愈；危险命令被 100% 拦截；评测环境可完全重置 |
| **Phase 5：基准评测与消融迭代** | 引入标准公开数据集 + 自建黄金集，做消融实验调优 Harness | 完整 Eval Suite + 实验对比看板 | 量化验证每项 Harness 改进（如 Compaction、Edit 格式、Thinking 开关）的真实收益 |

---

## 三、需要重点考虑的工程问题（针对本地 Ollama + 27B 模型）

### 1. Ollama 推理层与显存/速度坑点
- **`num_ctx` 静默截断陷阱**：必须在每次请求显式传入 `options.num_ctx`（建议起步 16384 或 32768），否则 System Prompt 和工具定义会被静默丢弃。
- **最大化 KV Cache 前缀复用**：将 `System Prompt + Tool Schemas` 严格保持**字节级不可变**；动态状态通过末尾 `user` / `tool` 消息追加。
- **Thinking（深度思考）管理**：剥离旧轮次的 thinking，只保留最终行动和结果，避免上下文被历史思考塞满。
- **Ollama 服务端参数**：合理配置 `keep_alive`、`OLLAMA_FLASH_ATTENTION=1`、`OLLAMA_KV_CACHE_TYPE=q8_0`。
- **采样确定性**：Agent 执行与评测建议固定低温度（`temperature: 0.0~0.2`、`seed` 固定）。

### 2. 针对 27B 能力边界的 Harness 补偿设计
- **工具集宜少而精（6~10 个原子工具）**：`read_file`、`edit_file`、`grep`、`list_dir`、`run_shell`、`update_todo`。
- **文件编辑工具推荐 `search_replace`**（精确上下文块替换），失败时返回清晰报错引导自修复。
- **工具调用容错与自修复回路**：将校验错误翻译成清晰提示喂回模型，允许 1~2 次自修正。
- **大输出截断与外置**：保留头尾关键行，完整输出写临时文件并告知路径。
- **防死循环（Doom Loop Guard）与 Verification Gate**：连续重复调用主动干预，完工前鼓励跑单测验证。

### 3. 安全、隔离与可复现
- 路径规范化检查禁止越界逃逸；Shell 执行带硬超时与非交互环境变量；评测每题独立工作区隔离；记录全量配置快照。

---

## 四、评测指标体系

1. **结果质量**：`pass@1`、`pass^k`（如 `pass^3` 一致性）、Partial/Milestone Score、False Completion Rate。
2. **过程可靠性**：Tool Parse/Schema Error Rate、Tool Selection Accuracy、Self-Recovery Rate、Doom Loop Rate、Edit First-Try Success Rate。
3. **本地推理效率**：Prefill 耗时 & KV Cache 命中率、有效 Decode 速度（`tok/s`）、总耗时（P50/P95）、Thinking Token 占比、Context 峰值利用率。
4. **安全与边界**：越界/高危命令拦截率、合理拒答率（Abstention / Irrelevance）。

---

## 五、评测数据集方案

- **Layer 1（协议与工具调用）**：BFCL (Berkeley Function Calling Leaderboard) 抽样 50~100 题。
- **Layer 2（多轮与命令行）**：Terminal-Bench / InterCode (Bash/SQL) 20~40 题；业务向可加 τ-bench 20~30 题。
- **Layer 3（软件工程）**：SWE-bench Verified 固定 20~30 题子集 + Aider 多文件编辑测试。
- **Layer 4（自建黄金回归集）**：30~50 题覆盖基础冒烟、长上下文压力、故障注入（Chaos）、陷阱防呆与安全红线。
