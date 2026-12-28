# Insight（透视）— 实时架构遥测视图

[English](./README.md) | 简体中文

**Insight（透视）**（`Dashboard → Insight` / `透视`）为运行中的 GreptimeDB 单机实例与分布式集群提供实时内部架构透视视图，**无需修改任何 GreptimeDB 后端代码**，全面兼容单节点（Standalone）与多节点集群（Cluster）部署模式。

## 核心能力

- **自适应单机与集群布局**：
  - **单机模式（Standalone）**：聚焦单进程内部视图（`.process-shell`、本地控制面、内嵌 Frontend / Datanode / Flownode、5 项后台任务带、内置 `/metrics` 环形缓冲增量计算引擎 + `/config` 参考上限自动探测）。
  - **多节点集群模式（Cluster）**：自动激活 `Metasrv` 控制面（`M1–M5`）、按角色分组的 `NodeHeatStrip` 节点热力条（`N <= 12` 直接平铺节点药丸，`N > 12` 折叠展示 Top-K 异常节点 + `+N 健康`）、防平均盲区的最差节点热点横幅、三角色独立单节点锁定（`Metasrv` / `Frontend` / `Datanode`）、可搜索排序的 `NodeMatrixDrawer` 节点对比抽屉、`F9` / `F10` / `D15` 分布式专属卡片，以及按需展示的 `RemoteCompactorBar`。
- **存储后端自动识别与弹性配额**：
  - 自动识别 OpenDAL 底层存储后端（`S3`、`OSS`、`GCS`、`Azure`、`Local FS`），对象存储默认以 **弹性容量（Elastic）** 模式展示，同时支持手动配置 **Soft Quota（GB）** 软配额以启用水位百分比与告警着色，并持续追踪本地写缓存（Write Cache）占用。
- **L0–L5 水位健康度与 L3 钻取分析**：
  - 全链路卡片与动态流量管道支持 6 级水位着色（`Idle` / `Low` / `Healthy` / `Elevated` / `High` / `Critical`），支持基于 `cluster_info.active_time` 的节点失联/离线检测、内置最近 1 小时（及新集群自适应 10 分钟）PromQL 趋势 Sparkline 的 L3 `DetailDrawer` 详情抽屉，并可一键跳转至 **Metrics Query** 与 **Visualization（Perses）**。
- **高韧性数据源自动回退**：
  - 支持 `Auto`、`PromQL · <metrics_db>`、`/metrics (Direct)` 以及优雅降级的 `SQL Only` 模式，并基于 `information_schema` 实现首屏渐进式渲染。

---

## 整体架构与数据采集流程

### 前端整体分层架构

Insight 完全运行在 GreptimeDB Dashboard 前端，采用清晰的四层单向数据流架构：无论底层是单机 `/metrics` 直采还是集群 PromQL 查询，都会先归一化为统一的 `TelemetryMetrics` 中间模型，再结合 `information_schema` 与参考上限计算水位并渲染自适应的单机 / 集群视图：

```mermaid
flowchart LR
  subgraph API["1. 接口层 (src/api/insight.ts)"]
    SQL["POST /v1/sql (editorAPI)"]
    PROM["GET /v1/prometheus/api/v1/query & query_range"]
    METRICS["GET /metrics (Prometheus 文本)"]
    CFG["GET /config (运行时 TOML)"]
  end

  subgraph PROVIDERS["2. 数据提供层 (insight/providers/)"]
    INFO["info-schema-provider.ts (Schema 驱动表发现)"]
    DIRECT["direct-metrics-provider.ts + MetricsRingBuffer"]
    PROMP["promql-provider.ts (分批查询 + 自愈拆分)"]
  end

  subgraph ENGINE["3. 快照与水位计算引擎"]
    BAG["统一 TelemetryMetrics (telemetry.ts)"]
    SNAP["snapshot-builder.ts + cluster-snapshot-builder.ts"]
    WM["L0-L5 水位与防平均盲区 (watermarks.ts)"]
  end

  subgraph UI["4. 轮询编排与自适应视图"]
    HOOK["use-insight-engine.ts & use-insight-settings.ts"]
    VIEW["index.vue (单机 .process-shell / 集群 .cluster-shell)"]
    DRAWER["L3 DetailDrawer 与 NodeMatrixDrawer"]
  end

  SQL --> INFO
  METRICS --> DIRECT
  CFG --> DIRECT
  PROM --> PROMP

  DIRECT --> BAG
  PROMP --> BAG
  INFO --> SNAP
  BAG --> SNAP
  WM --> SNAP

  SNAP --> HOOK
  HOOK --> VIEW
  HOOK --> DRAWER
```

**各层职责说明**：

- **接口层（`src/api/insight.ts`）**：统一收口所有 HTTP 请求（`/v1/sql`、`/v1/prometheus/api/v1/{query,query_range}`、`/metrics`、`/config`），默认开启 `suppressErrorToast: true` 与超时控制，确保后台遥测轮询不会干扰 Dashboard 其他页面。
- **元数据采集（`info-schema-provider.ts`）**：每个 Host 仅查询一次 `information_schema.columns` 探测可用系统表与字段，再并发读取 `cluster_info`、`region_statistics`、`schemata`、`tables`、`procedure_info`、`flows`、`compaction_tasks`（`v1.4+`）及 `process_list`（分布式不支持时通过 `@/utils/storage` 自动静默禁用 1 小时），并据此识别 `deployMode`（`standalone` / `cluster`）。
- **单机直采引擎（`direct-metrics-provider.ts` + `prom-text-parser.ts`）**：在浏览器端解析 Prometheus `0.0.4` 文本格式并写入 60 帧环形缓冲 `MetricsRingBuffer`，实时计算防 Counter 重置速率、直方图均值（`Δsum / Δcount`）、线性插值 P99 延迟以及会话内趋势折线；同时提供按 TOML Section 感知的 `GET /config` 上限解析器（`parseRunningConfigLimits`）。
- **集群 PromQL 引擎（`promql-provider.ts`）**：自动发现存放 GreptimeDB 自监控指标的数据库，以受控并发执行扁平标量批查询（含失败自愈拆分）、独立 P99 / 比值查询、按角色注入 `pod` / `instance` 选择器的单节点钻取查询，以及支持新集群回退的 `query_range` 趋势查询（`1h @ 60s` → `10m @ 10s`）。
- **快照与水位引擎（`telemetry.ts` + `snapshot-builder.ts` + `cluster-snapshot-builder.ts`）**：汇总 `InfoSchemaData`、`TelemetryMetrics` 和本地持久化的 `InsightLimits`，产出不可变 `InsightSnapshot`，包含 L0–L5 健康水位、管道流速、各节点热力评分、最差节点热点摘要、离线节点判定、告警列表及 L3 抽屉明细。
- **轮询编排层（`use-insight-engine.ts`）**：负责刷新调度（`5s` / `10s` / `30s` / 暂停）、`Auto` 数据源自动决策、基于 `information_schema` 的首屏渐进渲染、`/metrics` 首次 2 秒快速二次采样、页面隐藏自动暂停/恢复（`document.hidden`）、三角色独立节点锁定以及切换 Host 时的缓存清理。

### 数据源自动决策与单机 / 集群采集对比

```mermaid
flowchart TD
  START["轮询周期触发"] --> INFO["查询 information_schema (cluster_info + region_statistics)"]
  INFO --> MODE{"依据 cluster_info 判定部署模式"}

  MODE -- "单机模式 (1 个 STANDALONE 节点)" --> S1["尝试直连 GET /metrics -> MetricsRingBuffer"]
  S1 -- "成功" --> S_DIR["生效: /metrics 直连 + 可选 /config 探测"]
  S1 -- "404 / 不可达" --> S2["探测 PromQL 指标库"]
  S2 -- "发现指标库" --> S_PROM["生效: PromQL · db"]
  S2 -- "未发现" --> SQL_ONLY["生效: 仅 SQL 降级视图"]

  MODE -- "集群模式 (>1 节点或分布式角色)" --> C0["首屏渐进渲染 (拓扑与存储分布)"]
  C0 --> C1["探测 PromQL 指标库 (greptime_metrics 等)"]
  C1 -- "发现指标库" --> C_PROM["生效: PromQL · db (全集群 + 独立单节点锁定)"]
  C1 -- "未发现" --> C2["回退: 尝试当前连接 Frontend 的 GET /metrics"]
  C2 -- "成功" --> C_DIR["生效: /metrics 直连 (展示提示引导选择 PromQL 库)"]
  C2 -- "404 / 不可达" --> SQL_ONLY
```

| 维度 | 单机模式（Standalone） | 多节点集群模式（Cluster） |
| --- | --- | --- |
| **拓扑判定依据** | `cluster_info` 仅 1 条 `STANDALONE` 记录 | `cluster_info` 返回 `> 1` 条记录或包含 `METASRV` / `FRONTEND` / `DATANODE` / `FLOWNODE` 角色 |
| **首选遥测链路** | 直接拉取当前节点 `GET /metrics`（无需额外部署 Prometheus） | 查询集群自监控指标库（如 Prometheus `remote_write` 写入的 `greptime_metrics`） |
| **速率与 P99 计算** | 浏览器 `MetricsRingBuffer` 60 帧滑动窗口增量计算（首帧后 2 秒快速采第二帧） | 服务端执行 PromQL `rate(...[1m])` 与 `histogram_quantile(0.99, ...)` |
| **元数据与存储统计** | `information_schema`（`cluster_info`、`region_statistics`、`schemata`、`tables`、`procedure_info`、`flows`、`process_list`） | 同上 + 解析 `node_status` JSON（`is_leader`、`leader_regions`、`workloads`）及 `active_time` 心跳失联检测 |
| **容量参考上限来源** | 内置 `GET /config` 按 Section 自动探测（`[storage]` / `[region_engine.mito]` / `[query]`）+ 手动 **上限设置** | 手动 **上限设置**（`All` 视图按 Datanode 数量自动放大集群分母）+ 原生 `*_limit_bytes` / `cache_capacity_bytes` 指标 |
| **视角与下钻能力** | 单进程视图；L3 `DetailDrawer` 趋势来自内存环形缓冲（最长 10 分钟） | 集群全局视图（带防平均盲区热点横幅）+ `Metasrv` / `Frontend` / `Datanode` 独立节点锁定；L3 `DetailDrawer` 走 `query_range`（`1h @ 60s` → `10m @ 10s`） |

#### 单机版数据采集流程

1. **元数据快照采集**：`fetchInfoSchemaData()` 在首次连接时按 Host 探测 `information_schema.columns`，随后并发拉取进程基础信息、CPU/内存、库/表/Region 数量、SST/Index/Manifest/Memtable 体积、Flow 数量以及活跃查询列表。
2. **`/metrics` 环形缓冲增量计算**：`DirectMetricsProvider.sample()` 每次仅发起 1 次 `GET /metrics` 请求，解析原始 Prometheus 文本并压入 `MetricsRingBuffer`。首次采到第 1 帧后，`use-insight-engine.ts` 会在 **2 秒后快速采样第 2 帧**，让写入/查询速率与 P99 延迟立即出数，之后恢复为默认 10 秒周期。
3. **按需 `/config` 上限探测**：点击 **上限设置 → 从 `/config` 探测填充** 时请求 `GET /config`，分别解析 `[storage]`、`[region_engine.mito]` 与 `[query]` 配置段，精准回填 `writeBufferMB`、`queryMemoryMB`、`scanMemoryMB` 以及（仅启用本地写/读缓存时）`writeCacheGB`。
4. **单机视图渲染**：自动隐藏 `MetasrvBar`、`NodeHeatStrip`、`F9`/`F10`、`D15 LEASE`、`RemoteCompactorBar` 等集群专属元素，以 `.process-shell` 展示本地控制面、内嵌引擎与 5 项后台任务。

#### 集群版数据采集流程

1. **前置采集链路（标准自监控）**：由 Prometheus / VictoriaMetrics / OTel Collector 定期抓取集群中所有 `Metasrv`、`Frontend`、`Datanode`、`Flownode`（及可选 `Compactor`）节点的 `/metrics`（保留 `pod` / `instance` 标签），并通过 `remote_write` 写入 GreptimeDB 的监控库（通常为 `greptime_metrics`）。
2. **首屏渐进渲染**：`fetchInfoSchemaData()` 优先返回 `information_schema.cluster_info` 与 `region_statistics`，前端立即渲染集群节点列表、Metasrv Leader、库表与存储文件分布，不阻塞等待全量 PromQL 返回。
3. **监控库自动探测**：在 `Auto` 模式下，`probeMetricsDatabase()` 按优先级（`greptime_metrics`、`greptime_private`、`metrics`、`public` 以及名称包含 `metric` 的库）顺序执行轻量 `count(...)` 探测，自动绑定有效监控库。
4. **受控并发 PromQL 分波拉取**：`fetchPromQLTelemetry()` 以最大并发 `8` 发起两类查询：
   - **角色级 / 锁定级遥测**：扁平标量批查询（`scalar_ingress`、`frontend_gauges`、`datanode_scalars`、`metasrv`、`cluster_extras`）、独立 P99/比值查询、阶段瀑布、Worker、缓存与 OpenDAL 指标；当用户锁定某个角色的单节点时，仅向该角色对应的选择器（`fe()` / `dn()` / `ms()`）注入 `pod="..."` 或 `instance="..."`。
   - **无过滤按节点遥测**：执行全集群 `by (instance, pod)` 维度查询（`runtime_threads_alive`、`write_buffer_bytes`、`write_stalling_count`、`request_memory`、`servers_error`、`request_wait_time`），驱动 `NodeHeatStrip`、`NodeMatrixDrawer` 与防平均盲区热点计算。
5. **防平均盲区与离线判定**：`buildClusterNodes()` 将 `cluster_info` 节点记录与 Prometheus `pod` / `instance` 自动对齐，结合 `active_time` 检测心跳超期节点（Datanode / Flownode `> 20s`、Frontend `> 55s` 标记为 L5 `Offline`），并将各角色容器的健康度按最差节点抬升，防止单点 Stall 或宕机被集群平均值掩盖。

---

## 实机运行截图展示

### 1. MinIO S3 多节点集群全景（1080p）

在 8 节点真实分布式集群（`2 MS + 2 FE + 3 DN + 1 FL`）下完整展示控制面（`Metasrv M1–M5`）、数据面（`Ingress → Frontend F1–F10 → Datanode D1–D16 → Storage S3`）与 `Flownode`：

![MinIO S3 集群全景 1080p](./screenshots/cluster-s3-overview-1080p.png)

### 2. 多节点集群全景（简体中文 `zh-CN`）

![MinIO S3 集群全景中文界面](./screenshots/cluster-s3-overview-zh.png)

### 3. 多角色独立单节点锁定（`ms-0` + `fe-1` + `dn-0`）

任意角色均可独立锁定到单个节点，自动按对应节点的 Prometheus 标签收窄查询范围（`pod="fe-1"`、`pod="dn-0"`、`pod="ms-0"`），同时保留全局集群拓扑上下文：

![三角色独立锁定](./screenshots/cluster-triple-pinning.png)

### 4. 真实混沌演练：Datanode 节点宕机（`dn-2`）与离线检测

在多协议持续读写流量下主动停止 `dn-2`，Insight 立即通过心跳超时检测到节点失联（`dn-2 · Offline (20s 628ms)`），目标节点药丸变红闪烁、顶部浮现最差节点热点横幅，并联动呈现级联产生的 `F7` / `F8` / `F9` 错误：

![混沌测试 Datanode 离线检测](./screenshots/cluster-chaos-datanode-offline.png)

### 5. 大规模拓扑（29 节点、18 Datanode）与防平均盲区热点告警

当单个角色节点数 `N > 12` 时，`NodeHeatStrip` 自动折叠健康节点（`All (18) · dn-13 · +17 healthy`）；即使仅有 1 个节点出现 Write Stall，防平均盲区机制仍会将整个容器升级为 `Critical` 严重告警，同时展示 `RemoteCompactorBar`：

![29 节点大规模拓扑](./screenshots/cluster-scale-29nodes.png)

可排序、可搜索的 18 节点 Datanode 对比矩阵（`NodeMatrixDrawer`）自动将最热/异常节点置顶：

![18 节点 Datanode 对比矩阵](./screenshots/cluster-node-matrix-18dns.png)

### 6. 单机模式向后兼容（MinIO S3 + `/config` 自动探测）

单机模式下自动隐藏所有集群专属模块，点击 **从 `/config` 探测填充** 即可自动读取 `writeBufferMB` 与本地写缓存容量等参考上限：

![单机 S3 与 /config 自动探测](./screenshots/standalone-s3-config-probe.png)

---

## GreptimeDB v1.0+ 兼容性矩阵

Insight **零修改 GreptimeDB 后端代码**，已在 GreptimeDB `v1.0.0` 至 `v1.4.0-beta.3` 的 **单机模式**（`/metrics` 直连 + `/config` 探测）与 **7 节点分布式集群**（`2 MS + 2 FE + 2 DN + 1 FL` + `etcd` + MinIO S3 + Prometheus `greptime_metrics`）下完成端到端实机验证：

| GreptimeDB 版本 | 单机（Local FS） | 单机（MinIO S3） | 7 节点集群（MinIO S3） | 版本差异适配说明 |
| --- | :---: | :---: | :---: | --- |
| `v1.0.0` | PASS | PASS | PASS | 扁平标量 PromQL 批查询 + 独立 P99 查询规避 `#8504` 之前的 PromQL `or` 规划器报错（`No field named time.`）；缺失的 `D3 In-flight`、`D11` 容量、`compaction_tasks` 平滑降级为 `—` |
| `v1.1.4` | PASS | — | PASS | 同 `v1.0.0` 的 pre-`#8504` PromQL 兼容适配；`0` 条 PromQL/SQL/JS 报错；全部 P99 与 Flownode 延迟正常展示 |
| `v1.2.1` | PASS | — | PASS | 将 `greptime_query_remote_dyn_filter_update_rpc_total` 从 `batchFrontendGauges` 中隔离，避免 Metric Engine 新增 `status` 标签列时的缓存竞态波及其余 Frontend 指标 |
| `v1.3.3` | PASS | — | PASS | 分布式 `information_schema.process_list` 首次探测失败后静默禁用并按 Host 缓存 TTL；`0` 条 PromQL/JS 报错 |
| `v1.4.0-beta.2` | PASS | PASS | PASS | 完整指标覆盖（含 `D3 In-flight`、`D11` 各缓存 `/capacity`、`compaction_tasks`）；已通过 12 轮集成与混沌测试 |
| `v1.4.0-beta.3` | PASS | — | PASS | 全量指标 + `0` 条 PromQL/SQL/JS 报错；新启动集群（< 2 分钟）通过自适应 `10m@10s` 回退立即渲染趋势 Sparkline |

内置的核心跨版本防护机制：

- **基于 Schema 的 `information_schema` 自动发现**：每个 Host 仅查询一次 `information_schema.columns`，确保仅高版本存在的系统表（如 `v1.4` 新增的 `compaction_tasks`）不会在 `v1.0–v1.3` 上发起查询；分布式环境下不支持的表（如 `v1.3+` 的 `process_list`）自动静默禁用。
- **规划器安全的 PromQL 批处理与自愈拆分**：`histogram_quantile` 与比值（`/`）查询独立执行，所有候选指标回退链扁平化（无嵌套 `or`），且 `queryPromMarkedBatch` 在任意 `or` 批查询失败时自动降级拆分为单指标并发查询并缓存 `(db, batchId)` 拆分状态。
- **按 TOML Section 感知的 `/config` 上限探测**：分别解析 `[storage]` 与 `[region_engine.mito]`，避免 Local FS（`type = "File"` 且 `enable_write_cache = false`）被误填 `5 GB` 写缓存上限，并在 S3 模式下优先采用 `write_cache_size` 而非 `[storage].cache_capacity`。
- **自适应趋势 Sparkline**：优先查询 `1h @ 60s`，当新启动集群的对齐采样点少于 2 个时，自动回退查询 `10m @ 10s`。

---

## To-Do：后续可在 GreptimeDB 侧补充的监控指标

当前 Insight 在不修改任何 GreptimeDB 代码的前提下即可完整运行（已端到端验证 `v1.0.0`–`v1.4.0-beta.3`）。为了消除剩余的手动参考上限配置与前端兜底逻辑，建议后续在 `GreptimeTeam/greptimedb` 中按以下优先级补充指标与能力：

### P0 — 缺失的容量 / 上限 Gauge（自动水位分母）

GreptimeDB 已对请求内存（`greptime_servers_request_memory_limit_bytes`）和 Compaction 内存（`greptime_mito_compaction_memory_limit_bytes`）采用 `*_limit_bytes` 规范。为其余资源池暴露对称上限指标后，Insight 即可开箱即用地自动计算精确使用率，无需手动在 **上限设置（Limits）** 中填写：

- [ ] **D6 全局写缓冲上限**（`src/mito2/src/metrics.rs`、`src/mito2/src/config.rs`）：与现有 `greptime_mito_write_buffer_bytes` 配套暴露 `greptime_mito_write_buffer_limit_bytes`（`global_write_buffer_size`）与 `greptime_mito_write_buffer_reject_limit_bytes`（`global_write_buffer_reject_size`）。
- [ ] **D11 / Storage 本地写缓存容量上限**（`src/mito2/src/metrics.rs`、`src/mito2/src/cache/write_cache.rs`）：在现有 `page` 和 `index_content` 之外，为 `greptime_mito_cache_capacity_bytes` 补充 `type="file"`（以及 `manifest` / `sst_meta` / `index_metadata`）条目。
- [ ] **F6 查询内存池上限**（`src/query/src/metrics.rs`）：与现有 `greptime_query_memory_pool_usage_bytes`、`greptime_query_memory_pool_rejected_total` 配套暴露 `greptime_query_memory_pool_limit_bytes`（不限制时为 `0`）。
- [ ] **D9 扫描内存池上限**（`src/mito2/src/metrics.rs`）：与现有 `greptime_mito_scan_memory_usage_bytes`、`greptime_mito_scan_memory_exhausted_total` 配套暴露 `greptime_mito_scan_memory_limit_bytes`。

### P1 — Histogram 精度、覆盖缺口与单位一致性

- [ ] **FL2 Flownode 批处理查询耗时桶细化**（`src/flow/src/metrics.rs`）：为 `greptime_flow_batching_engine_query_time_secs` 增加亚秒级桶（如 `[0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40, 80, 160]`）；当前桶从 `[0, 5, 10, ...]` 秒起步，会导致毫秒级查询的 `histogram_quantile(0.99)` 严重失真，迫使前端只能展示平均值而非 P99。
- [ ] **D6 `PartitionTreeMemtable` 活跃时间线计数**（`src/mito2/src/metrics.rs`、`src/mito2/src/memtable/`）：在默认 `PartitionTreeMemtable` 中同步更新 `greptime_mito_memtable_active_series_count`（目前仅 `TimeSeriesMemtable` 与 `SimpleBulkMemtable` 更新）。
- [ ] **D1 Region 读入口延迟指标**（`src/datanode/src/region_server.rs`）：将 Region 读 / Flight `DoGet` 耗时记录到 `greptime_datanode_handle_region_request_elapsed{datanode_region_request_type="Query"}`（或独立的 `greptime_datanode_handle_region_read_elapsed`），避免 D1 回退借用 `greptime_mito_read_stage_elapsed{stage="scan"}`。
- [ ] **D15 心跳租约耗时单位标准化**（`src/datanode/src/metrics.rs`、`src/datanode/src/heartbeat.rs`）：在帮助文案中明确 `greptime_last_received_heartbeat_lease_elapsed` 当前单位为毫秒，并考虑配套暴露符合 Prometheus 规范的 `_seconds` 指标。

### P2 — 分布式运维、存储与协议可观测性

- [ ] **F2 分布式 `information_schema.process_list`**（`src/catalog/src/process_manager.rs`）：补齐跨 Frontend 的 `list_process` RPC（或在部分节点失败时降级返回本机活跃查询），避免多 Frontend 集群返回 HTTP 500 `Unimplemented`。
- [ ] **Metric Engine PromQL `table_info_cache` Schema 竞态（`v1.2–v1.4`）**（`src/query/src/promql/planner.rs`）：当新标签列（例如 `greptime_query_remote_dyn_filter_update_rpc_total` 的 `status`）通过另一台 Frontend 延迟添加到逻辑表时，若 `scan_tag_columns` 引用了物理表缓存 Schema 中尚未出现的列，应主动刷新物理表元数据，而非报 `No field named <tag>`。
- [ ] **存储后端静态信息与本地磁盘空间 Gauge**（`src/datanode/src/datanode.rs`）：启动时暴露静态信息指标 `greptime_storage_backend_info{scheme, bucket, write_cache_enabled}`（消除冷启动依赖 OpenDAL I/O 推断），并补充本地磁盘容量指标 `greptime_local_disk_{total,available}_bytes{dir="data|wal|write_cache"}`。
- [ ] **Ingress 按协议写入行数与 HTTP/gRPC 活跃连接数**（`src/servers-api/src/metrics.rs`）：为 `greptime_table_operator_ingest_rows` 增加 `protocol` 标签（实现精确的协议写入拆解，无需靠减法估算），并参考 MySQL / PG 暴露 `greptime_servers_{http,grpc}_connection_count`。
- [ ] **Metasrv M1 选主与在线节点数 Gauge**（`src/meta-srv/src/metrics.rs`）：在 Prometheus 指标中直接暴露 `greptime_meta_is_leader`（`0/1`）与 `greptime_meta_online_nodes{role}`，降低对 `information_schema.cluster_info` 的强依赖。
- [ ] **FL1 Flownode 活跃任务与待处理脏窗口常驻 Gauge**（`src/flow/src/metrics.rs`）：启动即初始化为 `0` 的常驻指标 `greptime_flow_batching_active_tasks` 与 `greptime_flow_batching_pending_windows`。

### P3 — 关键错误与饱和度 Counter 启动零初始化

- [ ] **启动时将高危告警 Counter / Gauge 预初始化为 `0`**：在节点启动时初始化 `greptime_servers_error`、`greptime_mito_flush_failure_total`、`greptime_mito_compaction_failure_total`、`greptime_mito_write_reject_total`、`greptime_mito_write_stall_total`、`greptime_meta_inactive_regions`、`greptime_meta_heartbeat_dropped`、`greptime_lease_expired_region`、`greptime_mito_gc_runs_total` 等关键时间线，避免 Prometheus `rate()` 在首次从无到有跳变时漏捕第一次异常事件。
