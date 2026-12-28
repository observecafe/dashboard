# Insight（透视）— 单机实时架构遥测视图

[English](./README.md) | 简体中文

**Insight（透视）**（`Dashboard → Insight` / `透视`）为运行中的 **单节点（Standalone）GreptimeDB** 实例提供实时内部架构透视视图，**无需修改任何 GreptimeDB 后端代码**，也**无需额外部署 Prometheus 或监控指标回写链路**。

> **分布式集群说明**：当 Dashboard 连接到多节点分布式集群时，Insight 会通过 `information_schema.cluster_info` 自动识别集群拓扑，停止单机轮询，并展示友好的引导卡片提示使用独立的 Cluster Insight 集群诊断应用。

## 核心能力

- **聚焦单机内部架构视图**：
  - 以 `.process-shell` 完整呈现单进程内部运行态：进程 CPU/内存与空闲线程条、本地控制面（`RaftEngine KV`、Procedure、DB、Table、Region 与总行数）、**Ingress 流量入口**、内嵌 **Frontend（`F1–F8`）**、内嵌 **Datanode · Mito（`D1–D14`、`D16` + 5 项后台任务）**、**Storage 存储层** 与内嵌 **Flownode（`BatchingEngine`）**。
- **零外部依赖原生遥测采集**：
  - 直接组合 GreptimeDB 原生 `GET /metrics`、`POST /v1/sql`（`information_schema`）与 `GET /config`，无需部署外部 Prometheus 抓取与回写链路。
  - 当 `/metrics` 未开启或不可达时，自动优雅降级为 **仅 SQL（SQL Only）** 元数据视图（保留进程状态、库表/Region 统计、存储体积构成、Flow 列表与活跃查询）。
- **双帧增量计算引擎 + 2 小时自适应会话趋势缓冲**：
  - 内存中仅保留最近 **2 帧完整 `/metrics` 快照**（内存占用 `< 3 MB`），用于防 Counter 重置速率、直方图均值（`Δsum / Δcount`）和线性插值 P99 计算，并在首次加载 2 秒后执行快速二次采样立即出数。
  - 按模块单独保存轻量标量 `{ ts, value }` 趋势历史，时间窗口最长 **2 小时**，并随当前刷新间隔自适应调整点数上限（`5s → 1440`、`10s → 720`、`30s → 240`）；通过 `sessionStorage` 按标签页与 `host` 隔离持久化，`F5` 刷新或切换 Dashboard 菜单后趋势曲线不丢失，且多标签页互不冲突。
- **存储后端自动识别与弹性配额**：
  - 自动识别 OpenDAL 底层存储后端（`S3`、`OSS`、`GCS`、`Azure`、`Local FS`），对象存储默认以 **弹性容量（Elastic）** 模式展示，同时支持手动配置 **Soft Quota（GB）** 软配额以启用水位百分比与告警着色，支持持续追踪本地写缓存（Write Cache）占用及一键 **从 `/config` 探测填充** 参考上限。
- **L0–L5 水位健康度与 L3 钻取分析**：
  - 全链路卡片与动态流量管道支持 6 级水位着色（`Idle` / `Low` / `Healthy` / `Elevated` / `High` / `Critical`），点击任意模块可打开 L3 `DetailDrawer` 查看明细指标与最近 2 小时会话趋势 Sparkline，并支持跳转至 **Visualization（Perses）**。

---

## 整体架构与数据采集流程

### 前端整体分层架构

Insight 完全运行在 GreptimeDB Dashboard 前端，采用四层单向数据流架构，将原生 `/metrics` 文本与 `information_schema` 系统表归一化为统一的 `TelemetryMetrics` 中间模型，再计算 L0–L5 水位并渲染单机架构视图：

```mermaid
flowchart LR
  subgraph API["1. 接口层 (src/api/insight.ts)"]
    SQL["POST /v1/sql (editorAPI)"]
    METRICS["GET /metrics (Prometheus 文本)"]
    CFG["GET /config (运行时 TOML)"]
  end

  subgraph PROVIDERS["2. 数据提供层 (insight/providers/)"]
    INFO["info-schema-provider.ts (Schema 驱动表发现)"]
    DIRECT["direct-metrics-provider.ts (双帧缓冲 + 2h 标量趋势)"]
    SESSION["sessionStorage (按标签页与 Host 隔离)"]
  end

  subgraph ENGINE["3. 快照与水位计算引擎"]
    BAG["统一 TelemetryMetrics (telemetry.ts)"]
    SNAP["snapshot-builder.ts"]
    WM["L0-L5 水位与格式化 (watermarks.ts)"]
  end

  subgraph UI["4. 轮询编排与视图层"]
    HOOK["use-insight-engine.ts & use-insight-settings.ts"]
    VIEW["index.vue (.process-shell / 集群提示卡片)"]
    DRAWER["L3 DetailDrawer 与 LimitsModal"]
  end

  SQL --> INFO
  METRICS --> DIRECT
  CFG --> DIRECT
  DIRECT <--> SESSION

  DIRECT --> BAG
  INFO --> SNAP
  BAG --> SNAP
  WM --> SNAP

  SNAP --> HOOK
  HOOK --> VIEW
  HOOK --> DRAWER
```

**各层职责说明**：

- **接口层（`src/api/insight.ts`）**：统一收口所有 HTTP 请求（`/v1/sql`、`/metrics`、`/config`），默认开启 `suppressErrorToast: true` 与超时控制，确保后台遥测轮询不会干扰 Dashboard 其他页面。
- **元数据采集（`info-schema-provider.ts`）**：每个 Host 仅查询一次 `information_schema.columns` 探测可用系统表与字段；优先读取 `cluster_info` 判断 `standalone` / `cluster`，若为分布式集群则提前返回、不触发额外单机 SQL；否则并发读取 `region_statistics`、`schemata`、`tables`、`procedure_info`、`flows`、`compaction_tasks`（`v1.4+`）及 `process_list`。
- **单机直采与趋势引擎（`direct-metrics-provider.ts` + `prom-text-parser.ts`）**：解析 Prometheus `0.0.4` 文本并仅在 `MetricsRingBuffer(2)` 中保留最近 2 帧完成速率、直方图均值及线性插值 P99 计算；维护 2 小时按刷新间隔自适应点数的轻量标量趋势表（`computeAdaptiveTrendCap`），并通过 `@/utils/storage` 同步读写 `sessionStorage`；同时提供按 TOML Section 感知的 `GET /config` 上限解析器（`parseRunningConfigLimits`）。
- **快照与水位引擎（`telemetry.ts` + `snapshot-builder.ts`）**：汇总 `InfoSchemaData`、`TelemetryMetrics` 和本地持久化的 `InsightLimits`，产出不可变 `InsightSnapshot`，包含 L0–L5 健康水位、管道流速、告警列表及 L3 抽屉明细。
- **轮询编排层（`use-insight-engine.ts`）**：负责刷新调度（`5s` / `10s` / `30s` / 暂停）、跨路由切换时的按 Host Provider 复用、`/metrics` 首次 2 秒快速二次采样、页面隐藏自动暂停/恢复（`document.hidden`），以及检测到分布式集群时的自动停轮询短路。

### 数据采集与降级流程

```mermaid
flowchart TD
  START["轮询周期触发"] --> INFO["查询 information_schema.cluster_info"]
  INFO --> MODE{"deployMode"}

  MODE -- "集群模式 (>1 节点或非 STANDALONE 角色)" --> NOTICE["停止轮询并展示单机专属引导卡片"]
  MODE -- "单机模式 (1 个 STANDALONE 节点)" --> META["并发拉取 region_statistics / tables / procedures / flows / process_list"]
  META --> M1["拉取 GET /metrics -> MetricsRingBuffer(2) + 2h 标量趋势"]
  M1 -- "成功" --> DIR["生效: /metrics 直连 + 可选 /config 探测"]
  M1 -- "404 / 不可达" --> SQL_ONLY["生效: 仅 SQL 降级视图（元数据与存储构成）"]
```

#### 单机版数据采集步骤说明

1. **拓扑识别与元数据快照**：`fetchInfoSchemaData()` 首次按 Host 探测 `information_schema.columns`，随后读取 `cluster_info`。若检测到多节点或分布式角色（`METASRV` / `FRONTEND` / `DATANODE` / `FLOWNODE`），Insight 会立即停止轮询并展示集群提示卡片；若为单机节点，则并发采集进程 CPU/内存、库/表/Region 数量、SST/Index/Manifest/Memtable 体积、Flow 列表、Compaction 任务（`v1.4+`）及活跃查询。
2. **双帧 `/metrics` 增量计算**：`DirectMetricsProvider.sample()` 每次仅发起 1 次 `GET /metrics` 请求，解析原始 Prometheus 文本并压入 2 帧 `MetricsRingBuffer(2)`。首次采到第 1 帧后，`use-insight-engine.ts` 会在 **2 秒后快速采样第 2 帧**，让写入/查询速率与 P99 延迟立即出数，之后恢复为所选刷新间隔（默认 `10s`）。
3. **2 小时自适应趋势缓冲（`sessionStorage`）**：每次成功采样后，按模块追加 1 个轻量 `{ ts, value }` 标量点（约 25 条序列），裁剪超过 `2h` 的过期点并按当前刷新间隔自适应限长（`5s → 1440`、`10s → 720`、`30s → 240`）；同时以紧凑 `[tsSec, value]` 元组形式按 `host` 写入 `sessionStorage`，确保刷新页面（`F5`）或切换左侧菜单时 L3 趋势折线完整保留，且多标签页各自独立互不干扰。
4. **按需 `/config` 上限探测**：点击 **上限设置 → 从 `/config` 探测填充** 时请求 `GET /config`，分别解析 `[storage]`、`[region_engine.mito]` 与 `[query]` 配置段，精准回填 `writeBufferMB`、`queryMemoryMB`、`scanMemoryMB` 以及（仅启用本地写/读缓存时）`writeCacheGB`。

---

## 实机运行截图展示

### 1. 单机实时总览（Local FS + 活跃 Flownode）

单机 GreptimeDB `v1.4.0-beta.3` 实机视图，完整呈现本地控制面、Ingress、Frontend（`F1–F8`）、Datanode（`D1–D14`、`D16` + 5 项后台任务）、Local FS Parquet SST 存储分布以及内嵌 Flownode（`1 active flows`）：

![单机 Local FS 实时总览](./screenshots/standalone-local-fs-overview.png)

### 2. 单机模式（MinIO S3 + `/config` 自动探测）

在 S3 对象存储后端下展示弹性容量（`Elastic`）、本地写缓存占用，并通过 **从 `/config` 探测填充** 自动读取参考上限：

![单机 S3 与 /config 自动探测](./screenshots/standalone-s3-config-probe.png)

---

## GreptimeDB v1.0+ 单机兼容性矩阵

Insight **零修改 GreptimeDB 后端代码**，已在单机 GreptimeDB `v1.0.0` 至 `v1.4.0-beta.3` 下完成端到端实机验证：

| GreptimeDB 版本 | 单机（Local FS） | 单机（MinIO S3） | 版本差异适配说明 |
| --- | :---: | :---: | --- |
| `v1.0.0` | PASS | PASS | 缺失的 `D3 In-flight`、`D11` 容量指标与 `compaction_tasks` 表平滑降级为 `—` |
| `v1.1.4` | PASS | — | `0` 条 SQL/JS 报错；全部 P99 与 Flownode 延迟正常展示 |
| `v1.2.1` | PASS | — | 完整单机 `/metrics` + `information_schema` 兼容 |
| `v1.3.3` | PASS | — | 完整单机 `/metrics` + `information_schema` 兼容 |
| `v1.4.0-beta.2` | PASS | PASS | 完整指标覆盖（含 `D3 In-flight`、`D11` 各缓存 `/capacity`、`compaction_tasks`） |
| `v1.4.0-beta.3` | PASS | — | 全量指标 + `0` 条 HTTP/SQL/JS 报错；已实机验证 2 小时自适应 `sessionStorage` L3 趋势缓冲 |

内置的核心跨版本防护机制：

- **基于 Schema 的 `information_schema` 自动发现**：每个 Host 仅查询一次 `information_schema.columns`，确保仅高版本存在的系统表（如 `v1.4` 新增的 `compaction_tasks`）不会在 `v1.0–v1.3` 上发起查询。
- **按 TOML Section 感知的 `/config` 上限探测**：分别解析 `[storage]`、`[region_engine.mito]` 与 `[query]`，避免 Local FS（`type = "File"` 且 `enable_write_cache = false`）被误填 `5 GB` 写缓存上限，并在 S3 模式下优先采用 `write_cache_size` 而非 `[storage].cache_capacity`。
- **OpenDAL 存储后端严格隔离**：推断 Storage 后端时仅统计对象存储与文件系统协议（`s3`、`oss`、`gcs`、`azblob`、`fs`），避免内部辅助 OpenDAL 流量导致后端类型误判。

---

## To-Do：后续可在 GreptimeDB 侧补充的监控指标

当前 Insight 在不修改任何 GreptimeDB 代码的前提下即可完整运行（已端到端验证 `v1.0.0`–`v1.4.0-beta.3`）。为了消除剩余的手动参考上限配置与前端兜底逻辑，建议后续在 `GreptimeTeam/greptimedb` 中按以下优先级补充指标：

### P0 — 缺失的容量 / 上限 Gauge（自动水位分母）

GreptimeDB 已对请求内存（`greptime_servers_request_memory_limit_bytes`）和 Compaction 内存（`greptime_mito_compaction_memory_limit_bytes`）采用 `*_limit_bytes` 规范。为其余资源池暴露对称上限指标后，Insight 即可开箱即用地自动计算精确使用率，无需手动在 **上限设置（Limits）** 中填写：

- [ ] **D6 全局写缓冲上限**（`src/mito2/src/metrics.rs`、`src/mito2/src/config.rs`）：与现有 `greptime_mito_write_buffer_bytes` 配套暴露 `greptime_mito_write_buffer_limit_bytes`（`global_write_buffer_size`）与 `greptime_mito_write_buffer_reject_limit_bytes`（`global_write_buffer_reject_size`）。
- [ ] **D11 / Storage 本地写缓存容量上限**（`src/mito2/src/metrics.rs`、`src/mito2/src/cache/write_cache.rs`）：在现有 `page` 和 `index_content` 之外，为 `greptime_mito_cache_capacity_bytes` 补充 `type="file"`（以及 `manifest` / `sst_meta` / `index_metadata`）条目。
- [ ] **F6 查询内存池上限**（`src/query/src/metrics.rs`）：与现有 `greptime_query_memory_pool_usage_bytes`、`greptime_query_memory_pool_rejected_total` 配套暴露 `greptime_query_memory_pool_limit_bytes`（不限制时为 `0`）。
- [ ] **D9 扫描内存池上限**（`src/mito2/src/metrics.rs`）：与现有 `greptime_mito_scan_memory_usage_bytes`、`greptime_mito_scan_memory_exhausted_total` 配套暴露 `greptime_mito_scan_memory_limit_bytes`。

### P1 — Histogram 精度与覆盖缺口

- [ ] **FL2 Flownode 批处理查询耗时桶细化**（`src/flow/src/metrics.rs`）：为 `greptime_flow_batching_engine_query_time_secs` 增加亚秒级桶（如 `[0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40, 80, 160]`）；当前桶从 `[0, 5, 10, ...]` 秒起步，会导致毫秒级查询的 P99 严重失真，迫使前端只能展示平均值。
- [ ] **D6 `PartitionTreeMemtable` 活跃时间线计数**（`src/mito2/src/metrics.rs`、`src/mito2/src/memtable/`）：在默认 `PartitionTreeMemtable` 中同步更新 `greptime_mito_memtable_active_series_count`（目前仅 `TimeSeriesMemtable` 与 `SimpleBulkMemtable` 更新）。
- [ ] **D1 Region 读入口延迟指标**（`src/datanode/src/region_server.rs`）：将 Region 读 / Flight `DoGet` 耗时记录到 `greptime_datanode_handle_region_request_elapsed{datanode_region_request_type="Query"}`（或独立的 `greptime_datanode_handle_region_read_elapsed`），避免 D1 回退借用 `greptime_mito_read_stage_elapsed{stage="scan"}`。

### P2 — 存储、协议与 Flow 可观测性

- [ ] **存储后端静态信息与本地磁盘空间 Gauge**（`src/datanode/src/datanode.rs`）：启动时暴露静态信息指标 `greptime_storage_backend_info{scheme, bucket, write_cache_enabled}`（消除冷启动依赖 OpenDAL I/O 推断），并补充本地磁盘容量指标 `greptime_local_disk_{total,available}_bytes{dir="data|wal|write_cache"}`。
- [ ] **Ingress 按协议写入行数与 HTTP/gRPC 活跃连接数**（`src/servers-api/src/metrics.rs`）：为 `greptime_table_operator_ingest_rows` 增加 `protocol` 标签（实现精确的协议写入拆解，无需靠减法估算），并参考 MySQL / PG 暴露 `greptime_servers_{http,grpc}_connection_count`。
- [ ] **FL1 Flownode 活跃任务与待处理脏窗口常驻 Gauge**（`src/flow/src/metrics.rs`）：启动即初始化为 `0` 的常驻指标 `greptime_flow_batching_active_tasks` 与 `greptime_flow_batching_pending_windows`。

### P3 — 关键错误与饱和度 Counter 启动零初始化

- [ ] **启动时将高危告警 Counter / Gauge 预初始化为 `0`**：在节点启动时初始化 `greptime_servers_error`、`greptime_mito_flush_failure_total`、`greptime_mito_compaction_failure_total`、`greptime_mito_write_reject_total`、`greptime_mito_write_stall_total`、`greptime_mito_gc_runs_total` 等关键时间线，避免增量速率计算在首次从无到有跳变时漏捕第一次异常事件。
