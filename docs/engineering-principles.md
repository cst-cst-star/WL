# 软件工程与 AI Agent 工程化思想全集

以下整合了 Software Engineering、Backend、LLM、Agent、LangGraph、RAG、Context Engineering、Memory、Tool Calling、MCP、结构化输出、并发、错误处理、测试及部署 等工程思想，并补充现代软件工程中成熟、有效的设计原则。

这些原则适用于 Python 后端、Java、AI 应用及一般软件系统。从 YK 迁移而来；只属于 YK 的 §14、§22 和第十六部分（§41、§42）已删除，其余编号保持不变。

核心目标：高内聚、低耦合、可扩展、可测试、可维护、可观测、可恢复、可复现。

## 一、软件设计的基本原则

### 1. 基本设计思想

- Separation of Concerns（关注点分离）：将不同职责拆分到不同模块。
- Single Responsibility Principle（单一职责原则）：一个模块只有一个主要变化原因。
- High Cohesion（高内聚）：将紧密相关的功能与数据集中。
- Low Coupling（低耦合）：减少模块之间的直接依赖。
- Encapsulation（封装）：隐藏内部实现，只暴露必要接口。
- Abstraction（抽象）：通过稳定概念组织不同实现。
- Information Hiding（信息隐藏）：不让外部依赖内部实现细节。
- Modularity（模块化）：将系统拆分为独立、可组合的功能单元。
- Composability（可组合性）：小模块通过统一接口构建复杂系统。
- Orthogonality（正交性）：尽量减少不同功能之间的相互影响。
- Explicit over Implicit（显式优于隐式）：行为、依赖、状态、错误尽量显式表达。
- Convention over Configuration（约定优于配置）：对常见行为提供合理默认约定。
- Separation of Policy and Mechanism（策略与机制分离）：将选择规则与执行手段分开。

### 2. SOLID 原则

- SRP：单一职责。
- OCP：对扩展开放，对修改封闭。
- LSP：子类型应能够替换其基类型。
- ISP：接口隔离，避免强迫模块依赖不需要的方法。
- DIP：依赖抽象而不是具体实现。

### 3. 控制复杂度

- KISS：保持设计简单。
- DRY：避免重复知识和规则。
- YAGNI：不提前实现尚未需要的功能。
- Rule of Three：出现稳定的重复模式后再考虑提取抽象。
- Avoid Premature Optimization：先正确、可测，再基于测量优化。
- Avoid Overengineering：不为了架构完整而引入不必要的复杂度。
- Incremental Development：逐步实现、逐步验证。
- Evolutionary Architecture：允许架构随着真实需求演进。
- Refactoring：持续改善内部结构，不改变外部行为。
- Technical Debt Management：有意识地记录和偿还技术债务。

## 二、模块化、架构与依赖管理

### 4. 系统分层

- Presentation Layer：API、CLI、UI。
- Application Layer：用例、任务协调、工作流编排。
- Domain Layer：核心领域模型和业务规则。
- Infrastructure Layer：数据库、LLM、文件系统及外部服务。
- Adapter Layer：外部格式转换及接口适配。

### 5. 架构模式

- Layered Architecture：分层架构。
- Hexagonal Architecture：端口与适配器。
- Clean Architecture：业务核心不依赖外部框架。
- Dependency Inversion：使高层策略不依赖底层实现。
- Ports and Adapters：使用端口定义能力，适配器提供实现。
- Repository Pattern：隔离持久化实现。
- Strategy Pattern：将可替换算法或执行策略封装。
- Factory Pattern：集中对象创建。
- Adapter Pattern：统一不兼容的接口。
- Facade Pattern：提供简洁的外部入口。
- Registry Pattern：通过注册机制发现功能。
- Dependency Injection：通过构造或配置注入依赖。
- Composition over Inheritance：优先组合而非继承。

### 6. 模块边界

- 明确模块输入、输出和副作用。
- 区分公共 API 与内部实现。
- 避免跨层直接调用内部细节。
- 避免循环依赖。
- 避免全局可变状态。
- 避免共享的隐式上下文。
- 核心业务逻辑尽量不依赖框架。
- 通过适配层隔离第三方 SDK。
- 通过统一接口隔离不同 LLM Provider。
- 通过接口替换真实服务、Mock 和测试实现。
- 将纯计算与外部 I/O 分离。
- 将数据模型与业务执行过程分离。

## 三、接口契约与结构化数据

这是最重要的部分之一。

### 7. Contract-First Design（契约优先设计）

- 先定义 Schema，再实现模块。
- 明确输入类型、输出类型和字段语义。
- 明确必填字段、可选字段及默认值。
- 明确 `None`、空列表、失败之间的区别。
- 明确每个模块的前置条件和后置条件。
- 统一字段命名、单位、枚举和标识符规范。
- 使用 Pydantic、dataclass、TypedDict 或 JSON Schema。
- 使用结构化对象而非无约束的字典传递核心数据。
- 对每次跨边界数据交换进行验证。
- 重要 Schema 进行版本管理。
- 通过兼容层处理 Schema 升级。
- 为接口设计契约测试（Contract Testing）。

### 8. 数据一致性

- Single Source of Truth：同一事实只保留一个权威来源。
- Canonical Data Model：定义系统内部的标准数据模型。
- Schema Validation：验证数据结构。
- Semantic Validation：验证字段之间的业务逻辑。
- Invariant：维护任何有效状态下都必须成立的不变量。
- Immutable Data：适合不可变的数据尽量保持不可变。
- Deterministic Transformation：相同输入产生相同转换结果。
- Stable Ordering：排序使用明确的索引和规则。
- Unique Identifier：实体使用稳定唯一标识符。
- Referential Integrity：跨对象引用必须有效。
- Data Lineage：保留数据来源及变换关系。
- Provenance：保留推断、结论对应的原始证据。

### 9. 标识符和引用

- 正式 ID 由确定性程序生成。
- 不依赖 LLM 自行生成全局唯一 ID。
- 中间阶段允许使用临时引用。
- 使用 Resolver 将临时引用映射为正式 ID。
- 区分 `block_ref` 与 `block_id`。
- 区分 `evidence_ref` 与 `evidence_id`。
- 使用明确的 `chunk_index` 保证排序稳定。
- 维护对象之间的引用完整性。
- 对不存在、重复及跨作用域引用实施校验。
- 对新增实体、修改操作和删除操作定义不同的引用规则。

## 四、状态管理与数据流

### 10. State Management

- 显式定义系统状态。
- 区分输入、处理中间状态及最终产物。
- 状态变化通过明确的操作完成。
- 定义合法状态转移。
- 避免多个模块无协调地修改同一状态。
- 区分可持久化状态和临时状态。
- 保留任务状态与错误状态。
- 为长任务提供 Checkpoint。
- 支持从已验证的阶段恢复。
- 对需要一致性的状态更新使用事务或等效机制。
- 保证状态更新的原子性边界。
- 对共享状态采用版本号或并发控制。
- 避免在 State 中反复复制大对象。
- 大文件和大型中间产物优先存储引用。
- 区分 State、Context、Memory、Cache。

### 11. 数据处理 Pipeline

- 将复杂流程拆分为可验证阶段。
- 每个阶段有稳定的输入和输出契约。
- 阶段间尽量通过标准对象传递数据。
- 将解析、清洗、分块、分析和聚合分开。
- 中间结果可保存、检查和重放。
- 阶段可以单独测试。
- 对纯数据转换优先使用纯函数。
- 原始数据与清洗后的数据分开保存。
- 设计局部重新执行机制。
- 用依赖关系决定任务顺序，而不是靠隐式调用顺序。

## 五、错误处理与系统可靠性

### 12. 失败建模

- Errors as First-Class Outcomes：将失败建模为显式执行结果。
- Fail Fast：对不可恢复的非法输入尽早失败。
- Fail Safely：失败时维持系统安全状态。
- Fault Isolation：限制故障传播范围。
- Graceful Degradation：部分组件故障时提供受控降级。
- Error Propagation：明确错误如何跨层传递。
- Error Classification：区分网络、数据、模型、逻辑和资源错误。
- Retryable / Non-Retryable：区分可重试与不可重试错误。
- Partial Success：明确部分成功是否允许。
- Recovery Strategy：为不同失败类型定义恢复路径。

### 13. 异常与重试

- Timeout：所有外部调用设置合理超时。
- Retry：仅对适合重试的失败执行重试。
- Exponential Backoff：指数退避。
- Jitter：随机抖动，降低重试同步冲击。
- Retry Budget：限制重试次数和累计成本。
- Circuit Breaker：故障频繁时短路调用。
- Bulkhead：对不同资源设置隔离边界。
- Fallback：明确降级实现。
- Idempotency：重试不能造成不受控重复副作用。
- Dead Letter Queue：隔离反复失败的异步消息。
- Compensation：无法使用事务时执行补偿操作。
- Failure Context：保留失败原因、输入和阶段信息。
- 不使用无条件 `except Exception: pass`。
- 不用空列表、空字符串或默认对象伪装失败。
- 不在未验证成功时提交状态。
- 重试应尽量仅重跑失败的最小工作单元。

## 六、并发、异步与性能工程

### 15. Concurrency

- I/O-bound 工作优先使用异步 I/O。
- CPU-bound 工作优先考虑进程池或合适的并行计算方式。
- 同步阻塞函数可通过线程池接入异步调度。
- 通过 `asyncio.gather` 等机制组织独立任务。
- 使用 Semaphore 限制并发度。
- 不让单个外部服务耗尽全局并发额度。
- 区分并发执行与并行计算。
- 对共享可变状态执行同步保护。
- 对结果采用显式排序。
- 设计取消、超时及任务清理机制。
- 避免不受控的任务递归生成。
- 独立任务之间尽量不要产生不必要的串行依赖。

### 16. Performance Engineering

- Batch Processing：批处理。
- Bounded Concurrency：有界并发。
- Rate Limiting：请求限流。
- Backpressure：背压。
- Queue-Based Processing：队列化处理。
- Streaming：流式处理。
- Lazy Loading：延迟加载。
- Caching：缓存。
- Deduplication：重复数据消除。
- Incremental Processing：增量处理。
- Resource Budgeting：管理 CPU、内存、Token 和调用次数。
- Profiling：通过测量寻找瓶颈。
- Load Testing：负载测试。
- Benchmarking：基准测试。
- Performance Regression Testing：性能回归测试。

## 七、LLM 应用工程化

### 17. LLM 调用层

- 将模型调用包装为独立 Client / Service。
- 集中配置模型名称、Provider、超时及重试。
- 为不同任务选择不同模型及参数。
- 隔离模型特定功能和接口限制。
- 统一模型输入输出格式。
- 显式管理 Token、延迟和调用成本。
- 记录模型版本及 Prompt 版本。
- 定义模型输出的成功条件。
- 将模型生成与程序验证分离。
- 不依赖模型隐式保证业务正确性。

### 18. Prompt Engineering 的工程化

- Prompt as a Protocol：Prompt 是模块调用契约的一部分。
- Prompt 模板化。
- Prompt 版本化。
- 输入变量显式定义。
- 输出 Schema 显式定义。
- 提供必要的规则与示例。
- 将 System、Task、Data Context 分离。
- 对不可信文本设置明确的数据边界。
- 防止 Prompt Injection。
- 不允许模型输出覆盖系统的安全与业务约束。
- 对修改后的 Prompt 进行回归评测。
- 分离生成 Prompt、评审 Prompt 和修复 Prompt。

### 19. Structured Output

- 优先使用模型接口支持的结构化输出机制。
- 使用 Pydantic 验证输出。
- 明确字段类型和约束。
- 验证结构正确性与语义正确性。
- 处理截断、不完整和非法输出。
- Schema 不兼容时使用受控适配方案。
- 不假定所有模型都支持相同 `response_format`。
- 不假定 Thinking Mode 支持相同 Tool Choice。
- 将输出解析失败与模型业务分析失败分开。
- 为常见格式错误设计专门修复路径。

## 八、Agent 架构与工作流设计

### 20. Agent 设计思想

- Workflow First, Agent Where Needed：可确定的步骤优先使用工作流。
- Agentic Control for Uncertainty：只有需要动态决策的部分才使用 Agent。
- Tool-Oriented Agent：能力以 Tool 暴露。
- State-Driven Execution：以显式状态驱动执行。
- Structured Planning：规划形成可验证的结构。
- Bounded Autonomy：限制 Agent 的自主操作范围。
- Separation of Planning and Execution：规划与执行分离。
- Verification Before Commitment：验证后再提交。
- Human-in-the-Loop：高风险操作设置人工审批。
- Agent as Orchestrator：Agent 负责调度，而非承担全部实现细节。

### 21. 多 Agent 系统

- Specialist Agent 单一职责。
- Supervisor 负责动态任务分配。
- Orchestrator 负责确定性流程控制。
- Agent 之间通过结构化对象通信。
- 并行执行无依赖的 Specialist。
- 使用 Aggregator 汇总中间结果。
- 使用 Critic 检查一致性、证据和质量。
- 使用 Revision 修复已识别的问题。
- 避免多个 Agent 重复分析相同信息。
- 避免 Agent 之间进行无限制自由对话。
- 限制自治循环及工具调用次数。
- 每个 Agent 具有明确的终止条件。
- 只有收益超过通信成本时才增加 Agent。
- 区分 Worker Agent 与普通 LLM Function。

## 九、Tool、MCP 与插件系统

### 23. Tool Engineering

- 使用统一的 Tool Interface。
- Tool 具有名称、描述、输入 Schema 和输出契约。
- Tool 只承担明确职责。
- Tool 的副作用必须可识别。
- Tool 实现与 Agent 决策解耦。
- 支持 Tool Registry。
- 支持 Tool Discovery。
- 对 Tool 参数进行验证。
- 对 Tool 返回值进行标准化。
- Tool 异常不应直接破坏整个 Agent 状态。
- 将 Tool 的权限范围限制为完成任务所需。
- 对工具调用进行审计和追踪。
- 工具调用支持 Timeout、Retry 和 Cancellation。
- Tool 设计必须考虑幂等性。

### 24. MCP 工程化

- 将 MCP Server 视为外部能力提供者。
- 将 MCP Client 与业务逻辑分离。
- 通过统一适配层集成不同 MCP。
- 使用 Schema 验证 MCP 参数。
- 验证远程服务和身份。
- 使用最小权限原则。
- 避免向不可信工具暴露敏感上下文。
- 对写操作及危险命令增加确认边界。
- 区分 Tool、Resource、Prompt 的职责。
- 对 MCP 超时及服务不可用提供明确错误。
- 记录外部工具调用及结果。
- 不因为模型要求调用某工具就绕过系统权限检查。

## 十、Context Engineering 与 Memory

### 25. Context Engineering

之前讨论的主要流程：

Gather

收集上下文

Select

筛选上下文

Compress

压缩上下文

Structure

结构化上下文

GSSC：Gather → Select → Structure → Compress

- Context 与长期 Memory 分离。
- Context 只包含当前任务需要的信息。
- 使用稳定的 `ContextPacket` Schema。
- 采用 JIT Retrieval（按需检索）。
- 采用 Progressive Disclosure（渐进式披露）。
- 依据相关性、新近性、优先级筛选内容。
- 设置 Token Budget。
- 避免将全部历史信息无差别塞入 Prompt。
- 将中间产物外部化存储。
- 使用结构化摘要压缩冗长上下文。
- 保留对任务决策必要的证据。
- 隔离子 Agent 的无关上下文。
- 对压缩造成的信息损失进行必要验证。

### 26. Memory Engineering

- Short-Term Memory：短期会话状态。
- Long-Term Memory：长期持久化记忆。
- Episodic Memory：任务或交互经历。
- Semantic Memory：事实性知识。
- Procedural Memory：程序性规则和操作经验。
- Memory 与 RAG 分离。
- Memory 与普通缓存分离。
- 记忆存储具有明确生命周期。
- 明确何时写入、更新、合并或过期。
- 对记忆内容进行去重。
- 保留来源、时间和有效性元数据。
- 对检索到的记忆进行优先级排序。
- 避免直接相信过期或冲突记忆。
- 任务结束后仅持久化有长期价值的信息。
- Memory 的写入、检索、压缩和维护由独立组件负责。

## 十一、RAG 与知识存储

### 27. RAG Pipeline

- Document Loading。
- Parsing & Normalization。
- Structure-Aware Chunking。
- Metadata Extraction。
- Embedding Generation。
- Indexing。
- Query Understanding。
- Query Rewriting / Expansion。
- Multi-Route Retrieval。
- Candidate Deduplication。
- Result Fusion。
- Reranking。
- Context Construction。
- Grounded Generation。
- Citation Verification。

### 28. 检索工程

- Indexing 与 Retrieval 分离。
- Retrieval 与 Reranking 分离。
- 原始数据与向量索引分离。
- 向量存储与元数据存储分离。
- 统一 Document ID、Chunk ID 和 Source ID。
- 检索同时考虑语义和关键词匹配。
- Hybrid Search。
- Metadata Filtering。
- Reciprocal Rank Fusion 等融合策略。
- Query Expansion / Multi-Query。
- 去除重复候选。
- 限制检索数量和上下文容量。
- 明确 Chunk 与原始文档的映射。
- 对检索失败和无可靠证据情况显式处理。
- 测量 Recall\@K、MRR、nDCG 等检索指标。

### 29. 存储分工

- Relational Database：实体、关系和事务性数据。
- Document Store：半结构化数据。
- Vector Database：语义相似性检索。
- Graph Database：显式知识关系和多跳查询。
- Object Storage：原始文件、大型对象。
- Cache：可重新计算的高频访问数据。
- Queue：异步任务和事件。

原则：根据真实查询需求选择存储，不为了技术栈完整而同时引入多种数据库。

## 十二、验证、测试与质量保障

### 30. 软件测试

- Unit Testing。
- Integration Testing。
- Contract Testing。
- End-to-End Testing。
- Regression Testing。
- Property-Based Testing。
- Fuzz Testing。
- Performance Testing。
- Load Testing。
- Security Testing。
- Fault Injection Testing。
- Recovery Testing。

### 31. LLM / Agent Evaluation

- Golden Dataset：标准测试集。
- Golden Trace：标准执行轨迹。
- Schema Validity：结构合法率。
- Task Completion Rate：任务完成率。
- Tool Success Rate：工具调用成功率。
- Evidence Grounding：证据支撑程度。
- Faithfulness：输出是否忠实于输入。
- Hallucination Detection：无依据生成检测。
- Consistency Evaluation：跨模块一致性。
- LLM-as-a-Judge：模型辅助质量评判。
- Human Evaluation：人工评测。
- Cost Evaluation：Token 及 API 成本。
- Latency Evaluation：执行延迟。
- Failure Analysis：失败归因。
- Trace Replay：执行轨迹回放。
- Version Comparison：模型和 Prompt 版本对比。

### 32. 质量门禁

- 输入契约通过后执行。
- LLM 输出解析通过后验证。
- 结构验证通过后执行引用检查。
- 引用检查通过后执行语义验证。
- 语义验证通过后允许状态提交。
- 汇总后执行跨模块一致性验证。
- 质量不满足要求时进行定向修复。
- 不让未通过验证的结果直接污染正式产物。

## 十三、可观测性与调试

### 33. Observability

- Structured Logging。
- Metrics。
- Distributed Tracing。
- Correlation ID。
- Request ID。
- Task ID。
- Span ID。
- Error Tracking。
- Latency Monitoring。
- Resource Monitoring。
- Cost Monitoring。
- Progress Reporting。

### 34. Agent Trace

记录：

- 输入与任务配置。
- 模型和 Prompt 版本。
- Agent 路由决策。
- 节点执行顺序。
- Tool 调用与返回结果。
- 中间状态变更。
- Schema 验证结果。
- Evidence 引用及来源。
- Critic 反馈。
- Revision 修改。
- Retry 次数及失败原因。
- 最终输出、耗时和成本。

### 35. 调试工程化

- 错误信息具体且可定位。
- 每个异常具有上下文。
- 支持以保存的输入复现失败。
- 支持按节点重放。
- 支持查看阶段性输出。
- 支持比较不同版本的执行结果。
- 日志禁止输出密钥和敏感凭证。
- 生产环境和开发环境使用不同日志等级。
- 关键告警基于用户影响和实际故障，而非所有异常。

## 十四、配置、部署与运维

### 36. Configuration Management

- 配置与代码分离。
- 环境变量管理部署差异。
- Secret 与普通配置分离。
- 配置启动时校验。
- 提供合理默认值。
- 不硬编码 API Key。
- 区分开发、测试和生产环境。
- 配置修改需要可追溯。
- 重要功能可使用 Feature Flag 灰度启用。

### 37. Deployment & DevOps

- Git 版本控制。
- 小粒度提交。
- Code Review。
- Branch Protection。
- CI 自动测试。
- CD 自动部署。
- Dependency Locking。
- Reproducible Builds。
- Docker 容器化。
- Health Check。
- Readiness / Liveness Check。
- Graceful Shutdown。
- 数据库迁移管理。
- Rolling / Canary Deployment。
- Rollback。
- Backup & Restore。
- 最小权限运行。
- 安全漏洞与依赖扫描。
- 自动化部署文档。

### 38. 安全工程

- Least Privilege。
- Defense in Depth。
- Zero Trust Boundaries。
- Input Validation。
- Authentication & Authorization。
- Secret Management。
- Encryption in Transit。
- Sensitive Data Redaction。
- Supply Chain Security。
- Sandbox Execution。
- Audit Logging。
- Prompt Injection Defense。
- Tool Permission Isolation。
- Human Approval for High-Risk Actions。

## 十五、项目管理与迭代方式

### 39. Development Workflow

- Requirement Analysis。
- Scope Definition。
- Acceptance Criteria。
- Architecture Decision Records（ADR）。
- Design Before Implementation。
- Small, Reviewable Changes。
- Definition of Done。
- Risk-Based Prioritization。
- Continuous Integration。
- Incremental Delivery。
- Postmortem & Retrospective。

### 40. 文档工程

- README：环境、安装和启动。
- Architecture Document：系统架构。
- API Contract：接口和数据契约。
- Data Model：核心数据结构。
- Workflow Diagram：执行过程。
- Error Catalog：错误分类。
- Runbook：故障排查和恢复。
- ADR：架构取舍及原因。
- Testing Guide：测试方法。
- Deployment Guide：部署和回滚。

## 十七、工程化思想的优先级

并不是所有原则都需要同时实施。可以根据项目规模，按照以下阶段逐步建设。

P0 — 必须具备

模块职责分离、Schema、接口契约、输入验证、错误处理、确定性 ID、引用完整性、基础单元测试、配置与密钥分离。

P1 — 核心工作流稳定后

LangGraph State、并发限制、超时与重试、Checkpoint、结构化日志、Critic / Revision、执行成本统计、回归测试。

P2 — 功能扩展与性能优化

RAG、ContextBuilder、缓存、增量处理、Prompt 版本管理、Agent Evaluation、Registry、插件化、部署自动化。

P3 — 有明确规模或业务需求时

动态 Supervisor、复杂长期 Memory、消息队列、分布式任务系统、Graph RAG、服务拆分、高可用部署、多租户隔离。

## 十八、最终凝练的 20 条核心工程思想

这是整个集合中最值得形成长期开发习惯的原则：

1. 先定义契约，再实现功能。
2. 模块职责单一，依赖方向清晰。
3. 数据、控制流、业务逻辑和外部依赖分离。
4. 显式状态优于隐式状态。
5. 确定性逻辑交给程序，非确定性语义任务交给 LLM。
6. 所有外部输入均需验证。
7. 所有重要中间结果使用结构化对象。
8. 标识符、引用与数据来源由系统统一管理。
9. 失败是正常执行状态的一部分，而不是可以忽略的异常。
10. 重试必须有条件、有边界，并考虑幂等性。
11. 并发必须受控，共享状态必须安全。
12. 每一步都应尽量可以独立运行、测试和重放。
13. 优先建立确定性 Workflow，再按需引入 Agent 自主决策。
14. 生成与验证分离，质量不达标不能直接提交。
15. Context、Memory、RAG 和 State 各自承担不同职责。
16. 让中间状态、执行轨迹、错误和成本可观测。
17. 使用可复现的测试与评测判断系统质量。
18. 按实际需求进行抽象，不追求不必要的通用化。
19. 先保证正确性和可靠性，再优化性能与扩展性。
20. 好的工程架构不是使用更多技术，而是以尽可能低的复杂度满足需求并控制变化成本。

对于 AI Agent 开发，最关键的一条主线是：

模块边界 → 数据契约 → 显式状态 → 确定性编排 → LLM 语义能力 → 验证与错误恢复 → 可观测性 → 自动化评测 → 渐进式扩展。

这套主线比一开始采用复杂的多 Agent、Supervisor、Memory 或 RAG 架构更重要。
