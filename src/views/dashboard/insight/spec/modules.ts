export interface ModuleTrendSpec {
  /** Human-readable English label of the single KPI plotted in Live Trend */
  label: string
  /** Human-readable Chinese label of the single KPI plotted in Live Trend */
  labelZh: string
  /** Display unit for formatting ('%', 'ms', 'B', 'B/s', 'rows/s', 'req/s', ...) */
  unit: string
}

export interface ModuleSpec {
  id: string
  title: string
  titleZh: string
  crate: string
  desc: string
  descZh: string
  promql: string
  trendMetric?: ModuleTrendSpec
}

export const MODULE_SPECS: Record<string, ModuleSpec> = {
  host_resources: {
    id: 'host_resources',
    title: 'Process CPU & Overview',
    titleZh: '进程 CPU 与概览',
    crate: 'information_schema.cluster_info & src/common/runtime/src/metrics.rs',
    desc: 'Standalone process CPU utilization against quota, uptime, host identity, and high-level resource summary.',
    descZh: 'Standalone 单进程 CPU 利用率、核数配额、运行时间与基础资源概览。',
    promql: 'sum(rate(process_cpu_seconds_total[1m])) * 100',
    trendMetric: {
      label: 'Process CPU Usage',
      labelZh: '进程 CPU 使用率',
      unit: '%',
    },
  },
  process_memory: {
    id: 'process_memory',
    title: 'Process Memory',
    titleZh: '进程内存 (Cgroups / RSS / VSZ)',
    crate: 'greptime_cgroups_memory_usage_bytes & process_resident_memory_bytes',
    desc: 'Container cgroups total memory (RSS + OS Page Cache) compared against resident set size (RSS), virtual memory (VSZ), and memory limit.',
    descZh:
      '区分容器 Cgroups 总内存（含 OS Page Cache）、进程物理常驻内存（RSS）与虚拟内存（VSZ），辅助定位 OOM 归因。',
    promql: 'greptime_cgroups_memory_usage_bytes\nprocess_resident_memory_bytes',
    trendMetric: {
      label: 'Container / Total Memory',
      labelZh: '容器 / 进程总内存',
      unit: 'B',
    },
  },
  process_heap: {
    id: 'process_heap',
    title: 'Rust Heap (jemalloc)',
    titleZh: 'Rust 堆内存 (jemalloc)',
    crate: 'sys_jemalloc_*',
    desc: 'jemalloc allocator breakdown showing live allocated objects vs active, resident, mapped, retained pages, and allocator metadata.',
    descZh:
      '展示 jemalloc 实际存活堆对象（Allocated）与驻留页（Resident）、保留页（Retained）及元数据占比，区分真实堆增长与内存碎片。',
    promql: 'sys_jemalloc_allocated\nsys_jemalloc_resident',
    trendMetric: {
      label: 'jemalloc Allocated Heap',
      labelZh: 'jemalloc 实时存活堆内存',
      unit: 'B',
    },
  },
  process_fds: {
    id: 'process_fds',
    title: 'Open File Descriptors',
    titleZh: '进程文件描述符 (Open FDs)',
    crate: 'process_open_fds & process_max_fds',
    desc: 'Currently open sockets, WAL logs, and SST/index file descriptors against the process soft/hard ulimit.',
    descZh: '监控进程当前打开的网络连接、WAL 与 SST/索引文件句柄总数及占 ulimit 上限比例，预防 EMFILE 耗尽。',
    promql: 'process_open_fds / process_max_fds',
    trendMetric: {
      label: 'Open File Descriptors',
      labelZh: '已打开文件句柄数',
      unit: 'fds',
    },
  },
  ingress: {
    id: 'ingress',
    title: 'Ingress Write Throughput',
    titleZh: '写入接入吞吐 (Ingress)',
    crate: 'src/servers/src/ & src/operator/src/metrics.rs',
    desc: 'Aggregated write throughput across Prometheus Remote Write, OTLP, Logs/Loki/ES, InfluxDB, SQL, and gRPC.',
    descZh: '汇总 Prometheus Remote Write、OTLP、Logs/Loki/ES、InfluxDB、SQL 与 gRPC 的总写入吞吐。',
    promql: 'sum(rate(greptime_table_operator_ingest_rows[1m]))',
    trendMetric: {
      label: 'Total Write Rate',
      labelZh: '总写入速率',
      unit: 'rows/s',
    },
  },
  ingress_read: {
    id: 'ingress_read',
    title: 'Ingress Query & Latency',
    titleZh: '查询接入与延迟 (Ingress)',
    crate: 'src/servers/src/',
    desc: 'Aggregated read query QPS across HTTP SQL, PromQL, MySQL, PostgreSQL, and gRPC alongside end-to-end query P99 latency.',
    descZh: '汇总 HTTP SQL、PromQL、MySQL、PostgreSQL 与 gRPC 的总查询 QPS 及端到端查询 P99 延迟。',
    promql:
      'sum(rate(greptime_servers_http_sql_elapsed_count[1m])) + sum(rate(greptime_servers_http_prometheus_promql_elapsed_count[1m])) + sum(rate(greptime_servers_mysql_query_elapsed_count[1m])) + sum(rate(greptime_servers_postgres_query_elapsed_count[1m]))',
    trendMetric: {
      label: 'Total Query Rate',
      labelZh: '总查询速率',
      unit: 'req/s',
    },
  },
  ingress_error: {
    id: 'ingress_error',
    title: 'User Errors & Connections',
    titleZh: '用户侧错误与活跃连接',
    crate: 'src/servers/src/',
    desc: 'Client-facing error rate combining HTTP 4xx/5xx and wire protocol errors alongside active MySQL and PostgreSQL connections.',
    descZh: '统计 HTTP 4xx/5xx 与 MySQL/PG/gRPC 协议层的用户侧总错误率，以及当前活跃连接数。',
    promql:
      'sum(rate(greptime_servers_error[1m])) + sum(rate(greptime_servers_http_requests_elapsed_count{code=~"4..|5.."}[1m]))',
    trendMetric: {
      label: 'User Error Rate',
      labelZh: '用户侧错误率',
      unit: '/s',
    },
  },
  F1: {
    id: 'F1',
    title: 'Protocol Servers',
    titleZh: '协议层 (Servers)',
    crate: 'src/servers/src/ & src/servers-api/src/metrics.rs',
    desc: 'Wire protocol listeners for HTTP, gRPC, MySQL, PostgreSQL, Prometheus Remote Write, OTLP, InfluxDB, Loki, and Elasticsearch.',
    descZh:
      '承接 HTTP / gRPC / MySQL / PostgreSQL / PRW / OTLP / InfluxDB / Loki / ES 等多协议请求、连接与协议层错误。',
    promql:
      'sum by (protocol) (rate(greptime_servers_error[1m]))\nhistogram_quantile(0.99, sum by (le) (rate(greptime_servers_http_requests_elapsed_bucket{path!~"/health|/metrics"}[1m])))',
    trendMetric: {
      label: 'Total Protocol QPS (HTTP / gRPC / MySQL / PG)',
      labelZh: '多协议总请求 QPS',
      unit: 'req/s',
    },
  },
  F2: {
    id: 'F2',
    title: 'Admission & Sessions',
    titleZh: '准入与会话',
    crate: 'src/servers/src/http/memory_limit.rs & information_schema.process_list',
    desc: 'Tracks decoded request body memory utilization, admission rejections, authentication failures, and currently executing queries.',
    descZh:
      '监控前端请求解码内存池水位、超限拒绝率、认证失败数，以及 information_schema.process_list 中正在执行的查询。',
    promql:
      'greptime_servers_request_memory_in_use_bytes / greptime_servers_request_memory_limit_bytes\nrate(greptime_servers_request_memory_rejected_total[1m])',
    trendMetric: {
      label: 'Active Queries',
      labelZh: '活跃查询并发数',
      unit: 'queries',
    },
  },
  F3: {
    id: 'F3',
    title: 'PRW Write Batcher',
    titleZh: 'PRW 写缓冲 (Pending Rows Batcher)',
    crate: 'src/servers/src/batcher/',
    desc: 'Buffers Prometheus Remote Write and logical-table rows before flushing to storage. Non-zero dropped rows indicate data loss.',
    descZh: 'Prometheus Remote Write 与逻辑表的写入聚合缓冲层；出现 dropped_rows 代表丢数据风险，触发严重告警。',
    promql: 'greptime_prom_store_pending_rows\nrate(greptime_pending_rows_flush_dropped_rows[1m])',
    trendMetric: {
      label: 'PRW Samples Rate',
      labelZh: 'PRW 样本写入速率',
      unit: 'samples/s',
    },
  },
  F4: {
    id: 'F4',
    title: 'Pipeline ETL',
    titleZh: 'Pipeline 日志转换',
    crate: 'src/pipeline/src/',
    desc: 'Structured log ingestion pipeline throughput and compiled pipeline cache hit rate.',
    descZh: '日志入库结构化转换引擎，展示 Logs / Loki / ES 吞吐及 Pipeline 编译缓存命中率。',
    promql:
      'sum(rate(greptime_servers_http_logs_ingestion_counter[1m])) + sum(rate(greptime_servers_loki_logs_ingestion_counter[1m])) + sum(rate(greptime_servers_elasticsearch_logs_docs_count[1m]))',
    trendMetric: {
      label: 'Logs Ingest Rate (HTTP / Loki / ES)',
      labelZh: '日志总入库速率',
      unit: 'docs/s',
    },
  },
  F5: {
    id: 'F5',
    title: 'Table Operator',
    titleZh: 'Operator 写入编排',
    crate: 'src/operator/src/insert.rs',
    desc: 'Handles schema-on-write (auto create/alter table), bulk insert orchestration, deletions, and dirty-window notifications to Flownode.',
    descZh: '负责自动建表/加列、Bulk 批量写入、删除操作，以及向 Flownode 发送脏窗口镜像通知。',
    promql: 'sum(rate(greptime_table_operator_ingest_rows[1m]))',
    trendMetric: {
      label: 'Ingest Rows Rate',
      labelZh: 'Operator 写入行速率',
      unit: 'rows/s',
    },
  },
  F6: {
    id: 'F6',
    title: 'Query Engine',
    titleZh: '查询引擎 (DataFusion & PromQL)',
    crate: 'src/query/src/',
    desc: 'SQL/PromQL parsing, logical/physical optimization, DataFusion execution stage waterfall, and query memory pool usage.',
    descZh: '拆解 SQL/PromQL 从解析、逻辑优化、物理计划到执行的阶段耗时瀑布，并监控查询内存池与拒绝计数。',
    promql:
      'sum by (stage) (rate(greptime_query_stage_elapsed_sum[1m])) / sum by (stage) (rate(greptime_query_stage_elapsed_count[1m]))',
    trendMetric: {
      label: 'Query Avg Latency',
      labelZh: '查询阶段平均总耗时',
      unit: 'ms',
    },
  },
  F7: {
    id: 'F7',
    title: 'Scan Dispatch / MergeScan',
    titleZh: '扫描分发 / MergeScan',
    crate: 'src/query/src/dist_plan/',
    desc: 'Tracks region scan fan-out, MergeScan errors, pushdown fallback errors, and dynamic filter RPCs.',
    descZh: '跟踪跨 Region 扫描扇出数、MergeScan 错误、查询下推回退错误与动态过滤器分发。',
    promql: 'greptime_query_merge_scan_regions\nrate(greptime_query_merge_scan_errors_total[1m])',
    trendMetric: {
      label: 'MergeScan Region Fan-out',
      labelZh: 'MergeScan 平均扇出 Region 数',
      unit: 'regions',
    },
  },
  F8: {
    id: 'F8',
    title: 'Metadata & Frontend Caches',
    titleZh: '元数据与前端缓存',
    crate: 'src/catalog/src/ & src/common/frontend/src/metrics.rs',
    desc: 'Catalog KV read latency and hit rates for frontend-side metadata and pipeline caches.',
    descZh: '监控 Catalog KV 读取延迟与前端各类元数据、Pipeline、OTLP 辅助缓存命中率。',
    promql:
      'sum by (type) (rate(greptime_meta_cache_container_hit[1m])) / (sum by (type) (rate(greptime_meta_cache_container_hit[1m])) + sum by (type) (rate(greptime_meta_cache_container_miss[1m])))',
    trendMetric: {
      label: 'Meta Cache Hit Rate',
      labelZh: '元数据缓存命中率',
      unit: '%',
    },
  },
  D1: {
    id: 'D1',
    title: 'Region Server',
    titleZh: 'Region Server 请求入口',
    crate: 'src/datanode/src/region_server.rs',
    desc: 'Datanode region request dispatcher tracking put, bulk, query, and DDL throughput, latency, and failures.',
    descZh: 'Datanode Region 统一请求入口，按 put / bulk / query / ddl 统计吞吐、P99 延迟与失败率。',
    promql: 'sum by (datanode_region_request_type) (rate(greptime_datanode_handle_region_request_elapsed_count[1m]))',
    trendMetric: {
      label: 'Region Requests QPS (Put + Bulk + Query)',
      labelZh: 'Region 读写总请求 QPS',
      unit: 'ops/s',
    },
  },
  D2: {
    id: 'D2',
    title: 'Storage Engines',
    titleZh: '存储引擎层 (Mito / Metric / File)',
    crate: 'src/metric-engine/src/ & src/mito2/src/engine.rs',
    desc: 'Region distribution across Mito2 time-series engine and Metric Engine logical-to-physical region mapping.',
    descZh: '展示 Mito2 主时序引擎的 Region 规模及 Metric Engine 逻辑表到物理 Region 的映射状态。',
    promql: 'sum(greptime_mito_region_count)\ngreptime_metric_engine_logical_region_count',
    trendMetric: {
      label: 'Mito2 Internal Regions',
      labelZh: 'Mito2 Region 总数',
      unit: 'regions',
    },
  },
  D3: {
    id: 'D3',
    title: 'Region Workers',
    titleZh: 'Region Workers 调度网格',
    crate: 'src/mito2/src/worker.rs',
    desc: 'Per-worker event loop queue wait time (P99), in-flight write batches, and active write stalls across Mito workers.',
    descZh: 'Mito2 每 Worker 事件循环调度状态：每个格子代表一个 Worker，颜色映射队列等待 P99，⚠ 标识写入停顿。',
    promql: 'histogram_quantile(0.99, sum by (worker, le) (rate(greptime_mito_request_wait_time_bucket[1m])))',
    trendMetric: {
      label: 'Max Worker Wait P99',
      labelZh: 'Worker 最大排队等待 P99',
      unit: 'ms',
    },
  },
  D4: {
    id: 'D4',
    title: 'Mito Write Path',
    titleZh: '写入路径 (Write Path)',
    crate: 'src/mito2/src/worker/handle_write.rs',
    desc: 'Per-stage write latency breakdown (prepare_ctx → write_wal → write_memtable), write rows/s, stalls, and rejections.',
    descZh: '拆解写入在 prepare_ctx → write_wal → write_memtable 三阶段的耗时占比，以及写背压停顿与拒绝率。',
    promql:
      'sum by (stage) (rate(greptime_mito_write_stage_elapsed_sum[1m])) / sum by (stage) (rate(greptime_mito_write_stage_elapsed_count[1m]))',
    trendMetric: {
      label: 'Write Stage Avg Latency',
      labelZh: '写入路径平均耗时',
      unit: 'ms',
    },
  },
  D5: {
    id: 'D5',
    title: 'WAL / Log Store',
    titleZh: 'WAL 预写日志',
    crate: 'src/log-store/src/',
    desc: 'Automatically detects RaftEngine, Kafka, or Object-Store WAL and tracks write throughput and sync durability latency.',
    descZh: '自动适配 RaftEngine 本地盘 / Kafka / Object-Store WAL，监控日志写入吞吐与落盘同步延迟。',
    promql:
      'sum(rate(raft_engine_write_size_sum[1m]))\nhistogram_quantile(0.99, sum by (le) (rate(raft_engine_sync_log_duration_seconds_bucket[1m])))',
    trendMetric: {
      label: 'WAL Write Throughput',
      labelZh: 'WAL 写入带宽',
      unit: 'B/s',
    },
  },
  D6: {
    id: 'D6',
    title: 'Memtable & Write Buffer',
    titleZh: 'Memtable 与写缓冲',
    crate: 'src/mito2/src/memtable/ & src/mito2/src/flush.rs',
    desc: 'Global write buffer memory consumption, active time-series count, and field builders. Reaching the limit triggers flush or stall.',
    descZh:
      '监控全局 Write Buffer 内存占用、活跃时间线（series）与 field builder 数量；逼近上限将触发 Flush 或 Write Stall。',
    promql: 'greptime_mito_write_buffer_bytes\ngreptime_mito_memtable_active_series_count',
    trendMetric: {
      label: 'Write Buffer Memory',
      labelZh: '写缓冲内存占用',
      unit: 'B',
    },
  },
  D7: {
    id: 'D7',
    title: 'Flush Background',
    titleZh: 'Flush 刷盘任务',
    crate: 'src/mito2/src/flush.rs',
    desc: 'In-flight memtable-to-SST flush tasks, flushed byte throughput, flush latency, and failure counters.',
    descZh: '监控 Memtable 刷盘为 Parquet SST 的在途任务数、刷盘吞吐（MB/s）、耗时与失败率。',
    promql: 'greptime_mito_inflight_flush_count\nsum(rate(greptime_mito_flush_bytes_total[1m]))',
    trendMetric: {
      label: 'Flush Throughput',
      labelZh: 'Flush 刷盘吞吐',
      unit: 'B/s',
    },
  },
  D8: {
    id: 'D8',
    title: 'Compaction Background',
    titleZh: 'Compaction 合并任务',
    crate: 'src/mito2/src/compaction/',
    desc: 'TWCS compaction tasks, memory pool utilization against configured limit, input/output bytes, and failure counters.',
    descZh: '监控 TWCS 窗口合并任务数、内置 Compaction 内存池水位、读写改写带宽与失败率。',
    promql:
      'greptime_mito_compaction_memory_in_use_bytes / greptime_mito_compaction_memory_limit_bytes\ngreptime_mito_inflight_compaction_count',
    trendMetric: {
      label: 'Compaction I/O (In + Out)',
      labelZh: 'Compaction 读写吞吐',
      unit: 'B/s',
    },
  },
  D9: {
    id: 'D9',
    title: 'Scan & Row-Group Pruning',
    titleZh: '扫描路径与行组裁剪',
    crate: 'src/mito2/src/read/',
    desc: 'Scan execution stage waterfall, row-group pruning ratio across indexes, scan memory usage, and scan rejections.',
    descZh: '展示扫描各阶段瀑布耗时、多索引行组裁剪率、扫描内存占用与拒绝/耗尽计数。',
    promql:
      'sum by (stage) (rate(greptime_mito_read_stage_elapsed_sum[1m])) / sum by (stage) (rate(greptime_mito_read_stage_elapsed_count[1m]))',
    trendMetric: {
      label: 'Scan Avg Latency',
      labelZh: '扫描路径平均耗时',
      unit: 'ms',
    },
  },
  D10: {
    id: 'D10',
    title: 'Secondary Indexes',
    titleZh: '索引引擎 (Inverted / Bloom / Fulltext)',
    crate: 'src/mito2/src/sst/index/ & src/index/src/',
    desc: 'Index application latency by type, relative pruning contribution (MinMax / Inverted / Bloom / Fulltext), and index build throughput.',
    descZh: '按倒排、布隆、全文索引拆分应用 P99 耗时、行组裁剪贡献比例与索引构建吞吐。',
    promql: 'histogram_quantile(0.99, sum by (type, le) (rate(greptime_index_apply_elapsed_bucket[1m])))',
    trendMetric: {
      label: 'Max Index Apply P99',
      labelZh: '索引应用最大 P99',
      unit: 'ms',
    },
  },
  D11: {
    id: 'D11',
    title: 'Multi-Level Cache Matrix',
    titleZh: '多级缓存矩阵',
    crate: 'src/mito2/src/cache.rs',
    desc: 'Hit rates and memory/disk footprint across sst_meta, page, local write cache (file), index, vector, and manifest caches.',
    descZh: '监控 sst_meta、page、本地写缓存（file）、index、vector 等多级缓存的命中率与容量占用。',
    promql:
      'sum by (type) (rate(greptime_mito_cache_hit[1m])) / (sum by (type) (rate(greptime_mito_cache_hit[1m])) + sum by (type) (rate(greptime_mito_cache_miss[1m])))',
    trendMetric: {
      label: 'Core Cache Hit Rate',
      labelZh: '核心缓存综合命中率',
      unit: '%',
    },
  },
  D12: {
    id: 'D12',
    title: 'Manifest Operations',
    titleZh: 'Manifest 元数据操作',
    crate: 'src/mito2/src/manifest/',
    desc: 'Region manifest read/write/checkpoint latency and edit stages.',
    descZh: '监控 Region Manifest 读写与 Checkpoint 延迟。',
    promql: 'histogram_quantile(0.99, sum by (op, le) (rate(greptime_manifest_op_elapsed_bucket[1m])))',
    trendMetric: {
      label: 'Manifest Op P99',
      labelZh: 'Manifest 操作 P99',
      unit: 'ms',
    },
  },
  D13: {
    id: 'D13',
    title: 'Access Layer · OpenDAL',
    titleZh: '存储接入层 (OpenDAL)',
    crate: 'src/mito2/src/access_layer.rs',
    desc: 'Object store / filesystem I/O throughput, QPS by operation (read/write/list), and non-NotFound storage errors.',
    descZh: '底层对象存储与本地文件 I/O 访问层，监控 read / write / list 带宽与非 NotFound 错误。',
    promql:
      'sum by (operation) (rate(opendal_operation_bytes_sum[1m]))\nsum(rate(opendal_operation_errors_total{error!="NotFound"}[1m]))',
    trendMetric: {
      label: 'Storage I/O Bandwidth (Read + Write)',
      labelZh: '存储读写总带宽',
      unit: 'B/s',
    },
  },
  D14: {
    id: 'D14',
    title: 'GC & File Sweeper',
    titleZh: '垃圾回收 (GC / Sweep)',
    crate: 'src/mito2/src/gc.rs',
    desc: 'Orphaned and dropped SST/index file garbage collection runs, deleted files, and error counters.',
    descZh: '监控废弃 SST 与索引文件的后台 GC 运行次数、清理文件数与错误计数。',
    promql: 'sum(rate(greptime_mito_gc_runs_total[1m]))\nsum(rate(greptime_mito_gc_errors_total[1m]))',
    trendMetric: {
      label: 'GC Deleted Files Rate',
      labelZh: 'GC 清理文件速率',
      unit: 'files/s',
    },
  },
  D16: {
    id: 'D16',
    title: 'Runtime Thread Pools',
    titleZh: 'Tokio 运行时线程池',
    crate: 'src/common/runtime/src/metrics.rs',
    desc: 'Alive vs idle Tokio worker threads across runtime pools. Low idle ratio during latency spikes signals executor saturation.',
    descZh: '监控各 Tokio 线程池存活与空闲线程比例；延迟飙升时若空闲率过低说明执行器饱和。',
    promql: 'sum(greptime_runtime_threads_idle) / sum(greptime_runtime_threads_alive)',
    trendMetric: {
      label: 'Runtime Idle Ratio',
      labelZh: '线程池空闲率',
      unit: '%',
    },
  },
  storage: {
    id: 'storage',
    title: 'Storage Composition',
    titleZh: '存储文件分布 (Storage)',
    crate: 'information_schema.region_statistics',
    desc: 'Aggregated SST, Index, Manifest, and Memtable sizes and SST file counts across all regions.',
    descZh: '汇总全库所有 Region 的 Parquet SST、Index 索引、Manifest、Memtable 占用与文件数量。',
    promql:
      'SELECT SUM(disk_size), SUM(sst_size), SUM(index_size), SUM(manifest_size), SUM(sst_num) FROM information_schema.region_statistics',
    trendMetric: {
      label: 'Persisted Storage Used',
      labelZh: '持久化存储总量',
      unit: 'B',
    },
  },
  storage_wcache: {
    id: 'storage_wcache',
    title: 'Local Write Cache',
    titleZh: '本地写缓存 (Write Cache)',
    crate: 'src/mito2/src/cache/write_cache.rs',
    desc: 'Local NVMe/disk write-through cache footprint for object storage (S3/OSS/GCS) covering SST files, index artifacts, and manifests.',
    descZh: '对象存储（S3/OSS/GCS）场景下的本地盘写缓存占用与容量水位，缓存 SST、索引与 Manifest 文件。',
    promql: 'sum(greptime_mito_cache_bytes{type=~"file|index|manifest"})',
    trendMetric: {
      label: 'Local Write Cache Used',
      labelZh: '本地写缓存占用',
      unit: 'B',
    },
  },
  FL1: {
    id: 'FL1',
    title: 'Flownode Dirty Windows',
    titleZh: 'Flow 脏窗口接入',
    crate: 'src/flow/src/batching_mode/',
    desc: 'Dirty time-window markers buffered by BatchingEngine waiting for scheduled aggregation queries.',
    descZh: 'BatchingEngine 缓存的待计算脏时间窗口数量与接收速率。',
    promql: 'sum(greptime_flow_batching_engine_bulk_mark_time_window)',
    trendMetric: {
      label: 'Dirty Windows',
      labelZh: '待处理脏窗口数',
      unit: 'win',
    },
  },
  FL2: {
    id: 'FL2',
    title: 'Batching Query Engine',
    titleZh: 'Flow 批处理查询',
    crate: 'src/flow/src/batching_mode/',
    desc: 'Execution latency (P99) of scheduled batching SQL aggregation queries against Frontend.',
    descZh: 'Flownode 定时向 Frontend 发起连续聚合 SQL 的 P99 执行耗时。',
    promql:
      'sum(rate(greptime_flow_batching_engine_query_time_secs_sum[1m])) / sum(rate(greptime_flow_batching_engine_query_time_secs_count[1m]))',
    trendMetric: {
      label: 'Batch Query Avg Latency',
      labelZh: '批处理查询平均耗时',
      unit: 'ms',
    },
  },
  FL3: {
    id: 'FL3',
    title: 'Flow Throughput & Errors',
    titleZh: 'Flow 吞吐与错误',
    crate: 'src/flow/src/metrics.rs',
    desc: 'Rows processed into and emitted out of continuous aggregation flows and batching query errors.',
    descZh: '连续聚合任务的输入/输出行速率以及批处理查询错误率。',
    promql:
      'sum by (direction) (rate(greptime_flow_processed_rows[1m]))\nsum(rate(greptime_flow_batching_error_count[1m]))',
    trendMetric: {
      label: 'Flow Input Rows Rate',
      labelZh: 'Flow 输入行速率',
      unit: 'rows/s',
    },
  },
}
