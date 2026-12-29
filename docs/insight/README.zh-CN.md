# Insight（透视）— 单机实时架构遥测视图

[English](./README.md) | 简体中文

**Insight（透视）**（`Dashboard → Insight` / `透视`）为运行中的 **单节点（Standalone）GreptimeDB** 实例提供实时内部架构透视视图，**无需修改任何 GreptimeDB 后端代码**，也**无需额外部署 Prometheus 或监控指标回写链路**。

> **分布式集群说明**：当 Dashboard 连接到多节点分布式集群时，Insight 会通过 `information_schema.cluster_info` 自动识别集群拓扑，停止单机轮询，并展示友好的引导卡片提示使用独立的 Cluster Insight 集群诊断应用。

---

## 核心能力

- **单进程架构全景与深度资源监控**：
  - **进程资源状态栏（`PROCESS`）**：实时展示 `Process CPU`（含核数配额）、`Memory`（`Cgroups` / `RSS` / `VSZ`）、`Heap (jemalloc)`（Allocated、Resident 与碎片率）、`Open FDs`（打开句柄 / `ulimit` 上限）及 `Idle Threads`（OS 线程数与各 Tokio 线程池明细）。每个资源组件均配备独立 L3 详情抽屉、专属 Live Trend 指标、顶部告警聚合（`>= L3`）与 `Locate:` 一键定位闪烁。
  - **全链路内部拓扑**：直观呈现本地控制面（`RaftEngine KV`、Procedure、DB、Table、Region 与总行数）、**Ingress 流量入口**（读写吞吐、按协议拆解、错误率、MySQL/PG 活跃连接）、内嵌 **Frontend**（协议接入、准入与会话、带底色区分的写入通道与读取通道、元数据缓存）、内嵌 **Datanode · Mito**（Region Server、引擎分布、`W0–W7` Worker 队列、写入链路、Raft WAL、写缓冲、扫描、索引、缓存矩阵、5 项后台任务胶囊、OpenDAL 存储访问层）、**Storage 存储层**（数据构成与本地写缓存）及内嵌 **Flownode（`BatchingEngine`）**。
  - **快捷上下文跳转**：顶部状态栏支持点击版本号直达对应 GitHub Release Tag 页面，并支持直接点击 `/metrics (Direct)` 跳转查看原始指标。
- **零外部依赖原生遥测与优雅降级**：
  - 直接组合 GreptimeDB 原生 `GET /metrics`、`POST /v1/sql`（`information_schema`）与 `GET /config`，无需部署外部 Prometheus 或监控回写链路。
  - 当 `/metrics` 未开启、返回 `502`/`404` 或进程短暂不可达时，自动优雅降级为 **仅 SQL（SQL Only）** 元数据视图，并在 `/metrics` 恢复后免刷新自动切回 `/metrics (Direct)`。
- **双帧增量计算引擎 + 2 小时自适应趋势缓冲 + F5 平滑续接**：
  - 内存中仅保留最近 **2 帧完整 `/metrics` 快照**（`< 3 MB`），完成防 Counter 重置速率、直方图均值（`Δsum / Δcount`）和线性插值 P99 计算，并在冷启动 2 秒后执行快速二次采样立即出数。
  - 同步持久化 60 秒滑动窗口基线锚点（内置 `1 MB` 体积保护阈值）与最长 **2 小时** 的按模块轻量标量 `{ ts, value }` 趋势历史，随刷新间隔自适应调整点数上限（`5s → 1440`、`10s → 720`、`30s → 240`）；按标签页与 `host` 隔离存储在 `sessionStorage` 中，`F5` 刷新不会出现零速率骤降，多标签页互不干扰。
- **存储后端自动识别、本地写缓存与弹性软配额**：
  - 严格基于存储协议推断 OpenDAL 底层后端（`S3`、`OSS`、`GCS`、`Azure`、`Local FS`）。
  - Local FS 下 `Local Write Cache` 明确展示为 **`Off · Disabled (Local FS)`**；对象存储下实时显示缓存水位（`<1%`..`100%`）与自动探测容量。
  - 对象存储默认以 **弹性容量（Elastic）** 模式展示，同时支持配置 **Soft Quota（GB）** 软配额以启用水位告警；首次连接及同主机重启（进程 `startTimeMs` 或 `opendalScheme` 变化）时自动重探 `GET /config` 刷新参考上限。
- **L0–L5 水位健康度、`Locate:` 定位与 36 个 L3 抽屉全覆盖**：
  - 与 GreptimeDB Dashboard 浅色主题一致的 6 级水位色阶（`Idle` / `Low` / `Healthy` / `Elevated` / `High` / `Critical`），覆盖所有卡片、后台任务胶囊、`PROCESS` 资源条与动态流量管道。
  - 顶部告警计数（`Critical` / `Warning`）与 `Locate:` 按钮可自动滚动并高亮闪烁当前最高严重级别的异常模块或进程资源。
  - **全部 36 个可点击卡片、胶囊与资源组件**均配备独立 L3 `DetailDrawer`，展示精准的模块专属 Live Trend 核心指标折线与明细表，并支持跳转至 **Visualization（Perses）**。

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
    DIRECT["direct-metrics-provider.ts (双帧缓冲 + 60s 锚点 + 2h 趋势)"]
    SESSION["sessionStorage (按标签页与 Host 隔离)"]
  end

  subgraph ENGINE["3. 快照与水位计算引擎"]
    BAG["统一 TelemetryMetrics (telemetry.ts)"]
    SNAP["snapshot-builder.ts"]
    WM["L0-L5 水位与格式化 (watermarks.ts)"]
  end

  subgraph UI["4. 轮询编排与视图层"]
    HOOK["use-insight-engine.ts & use-insight-settings.ts"]
    VIEW["index.vue (PROCESS / 拓扑视图 / 集群引导卡)"]
    DRAWER["36 个 L3 DetailDrawer 与 LimitsModal"]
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

- **接口层（`src/api/insight.ts`）**：统一收口所有 HTTP 请求（`/v1/sql`、`/metrics`、`/config`），默认开启 `suppressErrorToast: true` 与超时控制，确保后台轮询不会干扰 Dashboard 其他页面。
- **元数据采集（`info-schema-provider.ts`）**：每个 Host 仅查询一次 `information_schema.columns` 探测可用系统表与字段（后端版本切换时自动失效重探）；优先读取 `cluster_info` 判断 `standalone` / `cluster`，检测到分布式集群即提前返回；否则并发读取 `region_statistics`、`schemata`、`tables`、`procedure_info`、`flows`、`compaction_tasks`（`v1.4+`）及 `process_list`。
- **单机直采与趋势引擎（`direct-metrics-provider.ts` + `prom-text-parser.ts`）**：解析 Prometheus `0.0.4` 文本并仅在 `MetricsRingBuffer(2)` 中保留最近 2 帧完成速率、直方图均值及线性插值 P99 计算；提取全部 36 个抽屉的专属核心趋势标量（`extractTelemetryTrendValues`）并维护 2 小时自适应 `sessionStorage` 趋势缓冲（`computeAdaptiveTrendCap`）与 60s 基线锚点（内置 `1 MB` 防超限保护）；同时提供按 TOML Section 感知的 `/config` 上限解析器（`parseRunningConfigLimits`）与防陈旧探测键（`buildConfigProbeKey`）。
- **快照与水位引擎（`telemetry.ts` + `snapshot-builder.ts`）**：汇总 `InfoSchemaData`、`TelemetryMetrics` 和生效中的 `InsightLimits`，产出不可变 `InsightSnapshot`，驱动 L0–L5 水位、告警优先级排序、`Locate:` 定位目标、管道动画及 36 个 L3 抽屉明细。
- **轮询编排层（`use-insight-engine.ts`）**：负责刷新调度（`5s` / `10s` / `30s` / 暂停）、跨路由切换的按 Host Provider 复用、首次 2 秒快速二次采样、同主机重启/切换存储后端自动重探 `/config`、页面隐藏自动暂停/恢复（`document.hidden`），以及检测到分布式集群时的停轮询短路。

### 数据采集与降级流程

```mermaid
flowchart TD
  START["轮询周期触发"] --> INFO["查询 information_schema.cluster_info"]
  INFO --> MODE{"deployMode"}

  MODE -- "集群模式 (>1 节点或非 STANDALONE 角色)" --> NOTICE["停止轮询并展示单机专属引导卡片"]
  MODE -- "单机模式 (1 个 STANDALONE 节点)" --> META["并发拉取 region_statistics / tables / procedures / flows / process_list"]
  META --> M1["拉取 GET /metrics -> MetricsRingBuffer(2) + 60s 锚点 + 2h 趋势"]
  M1 -- "成功" --> DIR["生效: /metrics 直连 + 启动/变更自动探测 /config"]
  M1 -- "404 / 502 / 不可达" --> SQL_ONLY["生效: 仅 SQL 降级视图（元数据与存储构成）"]
```

#### 单机版数据采集步骤说明

1. **拓扑识别与元数据快照**：`fetchInfoSchemaData()` 首次按 Host 探测 `information_schema.columns`（若检测到后端版本变化会自动重置缓存重探），随后读取 `cluster_info`。若检测到多节点或分布式角色，Insight 立即停止轮询并展示集群提示卡片；若为单机节点，则并发采集进程资源、库/表/Region 数量、存储构成、Flow、Compaction 任务（`v1.4+`）及活跃查询。
2. **双帧 `/metrics` 增量计算**：`DirectMetricsProvider.sample()` 每次仅发起 1 次 `GET /metrics` 请求并压入 `MetricsRingBuffer(2)`。无基线锚点冷启动时，`use-insight-engine.ts` 会在 **2 秒后快速采样第 2 帧** 让吞吐速率与 P99 延迟立即出数，之后按配置间隔持续刷新（默认 `10s`）。
3. **2 小时自适应趋势与 F5 平滑续接（`sessionStorage`）**：每次采样为所有 36 个抽屉追加 1 个轻量 `{ ts, value }` 点，裁剪超 2 小时历史并按刷新间隔限长（`5s → 1440`、`10s → 720`、`30s → 240`）；同时写入紧凑 60s 基线锚点（`/metrics` 超过 `1 MB` 时自动跳过写入），确保 `F5` 刷新后不出现零速率跌落且多标签页互相隔离。
4. **自动与按需 `/config` 上限探测**：首次连接、同主机进程重启或切换存储后端时（由 `buildConfigProbeKey` 感知 `startTimeMs` 与 `opendalScheme`），自动探测 `GET /config` 解析 `[storage]`、`[region_engine.mito]` 与 `[query]` 段回填参考上限；亦可在 **上限设置（Limits）** 弹窗中手动调整或配置对象存储软配额 `Soft Quota (GB)`。

---

## 实机运行截图展示

### 1. 单机实时总览（MinIO S3 + 全协议稳态负载）

单机 GreptimeDB `v1.4.0-beta.3` + MinIO S3 实机视图，完整展示全部 6 类协议写入（`Prom RW`、`OTLP`、`Logs / Loki / ES`、`SQL / Influx / gRPC`、`MySQL`、`PG`）、内嵌 `Flownode`、Metric 逻辑/物理 Region、`Inverted`/`Bloom` 索引延迟、缓存矩阵、`Elastic` S3 存储与 `Local Write Cache`：

![单机 MinIO S3 实时总览](./screenshots/standalone-s3-overview.png)

### 2. 单机实时总览（Local FS + 活跃 Flownode）

Local FS 存储下 `Local Write Cache` 清晰标识为 `Off · Disabled (Local FS)`，同时展示活跃 `Flownode` 连续聚合（脏窗口、批查询耗时、输入/输出吞吐）与 `Parquet SST` L0/L1 分层统计：

![单机 Local FS 实时总览](./screenshots/standalone-local-fs-overview.png)

### 3. L3 详情抽屉与 2 小时实时趋势折线

点击任意一个模块卡片、后台任务胶囊或顶部 `PROCESS` 资源项，即可打开专属 L3 `DetailDrawer` 查看精细指标明细与该模块对应的核心 Live Trend 趋势曲线：

![L3 详情抽屉与实时趋势折线](./screenshots/standalone-l3-drawer.png)

### 4. 多重并发故障诊断视图（`4 Critical · 2 Warning` + `Locate:` 定位闪烁）

在 6 路并发故障注入下（S3 `503 SlowDown`、`Open FDs > 80%`、Flow Sink 缺失、MySQL 协议报错、`Soft Quota 100%`），各链路精准升级为 L3–L5 水位着色，点击顶部 `Locate:` 自动定位并闪烁高亮最高优先级异常模块：

![多重并发故障与 Locate 定位](./screenshots/standalone-fault-multi-alert.png)

### 5. 简体中文界面总览（`透视`）

完整中/英/日三语国际化支持（`en-US`、`zh-CN`、`ja-JP`），以下为 MinIO S3 环境下的简体中文实时视图：

![简体中文透视实时总览](./screenshots/standalone-zh-cn-overview.png)

---

## GreptimeDB v1.0+ 兼容性矩阵与自动化验证

Insight **零修改 GreptimeDB 后端代码**，已通过 **78 轮全自动 Playwright + Docker 集成测试**（**24 轮基线回归 `R01–R24`** + **54 轮极端混沌与故障注入 `E01–E54`**，**78 / 78 全部通过**）以及 **120 套 Vitest 单元测试（1,010 项测试全部通过）**：

| GreptimeDB 版本 | 单机（Local FS） | 单机（MinIO S3） | 核心验证点与版本差异适配说明 |
| --- | :---: | :---: | --- |
| `v1.0.0` | PASS | PASS | 缺失的 `D3 In-flight`、`D11` 容量指标与 `compaction_tasks` 表平滑降级为 `—`；复杂 JOIN 与 S3 验证通过 |
| `v1.1.4` | PASS | PASS | 全部 P99、Flownode 与 S3 `503`/高延迟混沌场景 `0` SQL/JS 报错 |
| `v1.2.1` | PASS | PASS | 完整单机 `/metrics` + `information_schema` + 复杂 JOIN 回归通过 |
| `v1.3.3` | PASS | PASS | 双 Critical（S3 `503` + 软配额 `>95%`）及免刷新热切换 `v1.4 S3 → v1.3.3 FS` 验证通过 |
| `v1.4.0-beta.2` | PASS | PASS | 全量指标覆盖（含 `D3 In-flight`、`D11` 各缓存 `/capacity`、`compaction_tasks`） |
| `v1.4.0-beta.3` | PASS | PASS | 36/36 L3 抽屉全扫、6 路并发故障风暴、S3 代理混沌（抖动/夯住/503/500/403/507/TCP 断连/限速）、OOM-Kill `137`、`EMFILE` 与 116s 耐久测试全通过 |

内置的核心跨版本与稳定性防护：

- **Schema 驱动的 `information_schema` 发现与热切换重置**：按 Host 仅探测一次系统表列清单，后端版本变化时自动清空缓存重探。
- **Section 感知与重启感知的 `/config` 探测**：分别解析 `[storage]`、`[region_engine.mito]`、`[query]`，并在进程 `startTimeMs` 或 `opendalScheme` 变化时自动重探，确保同主机重启修改配置后不留陈旧上限。
- **精准的 `Metadata & Caches` 命中率**：剔除虚拟 `information_schema` 与 schema 查找缓存的噪音未命中，并对冷启动低流量阶段做防误报保护。
- **完整的 OpenDAL 异常覆盖**：同时纳入操作级错误与 HTTP 连接 / `5xx` 错误计数，确保 S3 断网、超时、限流与权限拒绝第一时间升级为 Critical。
- **进程级资源告警与极限抗压**：`Process CPU`、`Memory`、`Open FDs`、`Idle Threads` 全面接入顶部告警与 `Locate:` 高亮定位，在真实容器 `OOM-Kill (Exit 137)` 与 `100% EMFILE` 场景下前端零崩溃并支持重启后自动恢复。

---

## To-Do：后续可在 GreptimeDB 侧补充的监控指标

当前 Insight 在不修改任何 GreptimeDB 代码的前提下即可完整运行（已端到端验证 `v1.0.0`–`v1.4.0-beta.3`）。为了消除剩余的 `/config` 探测与前端兜底逻辑，建议后续在 `GreptimeTeam/greptimedb` 中按以下优先级补充指标：

### P0 — 缺失的容量 / 上限 Gauge（自动水位分母）

GreptimeDB 已对请求内存（`greptime_servers_request_memory_limit_bytes`）和 Compaction 内存（`greptime_mito_compaction_memory_limit_bytes`）采用 `*_limit_bytes` 规范。为其余资源池暴露对称上限指标后，Insight 即可开箱即用地自动计算精确使用率，无需依赖 `/config` 探测或手动配置 **上限设置（Limits）**：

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
