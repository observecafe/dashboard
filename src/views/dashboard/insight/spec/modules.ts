export interface ModuleSpec {
  id: string
  title: string
  titleZh: string
  crate: string
  desc: string
  descZh: string
  promql: string
  trendMetric?: {
    kind: 'counter_rate' | 'gauge'
    candidates: string[]
    unit: string
  }
}

export const MODULE_SPECS: Record<string, ModuleSpec> = {
  host_resources: {
    id: 'host_resources',
    title: 'Process Resources',
    titleZh: '进程资源 (CPU / 内存 / 线程)',
    crate: 'information_schema.cluster_info & src/common/runtime/src/metrics.rs',
    desc: 'Host and process resource consumption shared by embedded Frontend, Datanode, and Flownode in standalone mode.',
    descZh: 'Standalone 单进程内嵌 Frontend、Datanode 与 Flownode 共享的 CPU、内存与 Tokio 线程池水位。',
    promql: 'sum(rate(process_cpu_seconds_total[1m])) * 100',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_runtime_threads_idle', 'process_resident_memory_bytes'],
      unit: '',
    },
  },
  ingress: {
    id: 'ingress',
    title: 'Ingress Overview',
    titleZh: '接入总览 (Ingress)',
    crate: 'src/servers/src/ & src/operator/src/metrics.rs',
    desc: 'Aggregated write throughput, query QPS, protocol error rates, and active client connections across all supported protocols.',
    descZh:
      '汇总 Prometheus Remote Write、OTLP、Logs/Loki/ES、MySQL、PostgreSQL、gRPC、InfluxDB 的总写入、查询与错误率。',
    promql: 'sum(rate(greptime_table_operator_ingest_rows[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_table_operator_ingest_rows', 'greptime_mito_write_rows_total'],
      unit: 'rows/s',
    },
  },
  F1: {
    id: 'F1',
    title: 'F1 Protocol Servers',
    titleZh: 'F1 协议层 (Servers)',
    crate: 'src/servers/src/ & src/servers-api/src/metrics.rs',
    desc: 'Wire protocol listeners for HTTP, gRPC, MySQL, PostgreSQL, Prometheus Remote Write, OTLP, InfluxDB, Loki, and Elasticsearch.',
    descZh:
      '承接 HTTP / gRPC / MySQL / PostgreSQL / PRW / OTLP / InfluxDB / Loki / ES 等多协议请求、连接与协议层错误。',
    promql:
      'sum by (protocol) (rate(greptime_servers_error[1m]))\nhistogram_quantile(0.99, sum by (le) (rate(greptime_servers_http_requests_elapsed_bucket{path!~"/health|/metrics"}[1m])))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_servers_http_requests_elapsed_count', 'greptime_servers_grpc_requests_elapsed_count'],
      unit: 'req/s',
    },
  },
  F2: {
    id: 'F2',
    title: 'F2 Admission & Sessions',
    titleZh: 'F2 准入与会话',
    crate: 'src/servers/src/http/memory_limit.rs & information_schema.process_list',
    desc: 'Tracks decoded request body memory utilization, admission rejections, authentication failures, and currently executing queries.',
    descZh:
      '监控前端请求解码内存池水位、超限拒绝率、认证失败数，以及 information_schema.process_list 中正在执行的查询。',
    promql:
      'greptime_servers_request_memory_in_use_bytes / greptime_servers_request_memory_limit_bytes\nrate(greptime_servers_request_memory_rejected_total[1m])',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_servers_request_memory_in_use_bytes', 'greptime_process_list_count'],
      unit: 'B',
    },
  },
  F3: {
    id: 'F3',
    title: 'F3 PRW Write Batcher',
    titleZh: 'F3 PRW 写缓冲 (Pending Rows Batcher)',
    crate: 'src/servers/src/batcher/',
    desc: 'Buffers Prometheus Remote Write and logical-table rows before flushing to storage. Non-zero dropped rows indicate data loss.',
    descZh: 'Prometheus Remote Write 与逻辑表的写入聚合缓冲层；出现 dropped_rows 代表丢数据风险，触发严重告警。',
    promql: 'greptime_prom_store_pending_rows\nrate(greptime_pending_rows_flush_dropped_rows[1m])',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_prom_store_pending_rows', 'greptime_prom_store_pending_batches'],
      unit: 'rows',
    },
  },
  F4: {
    id: 'F4',
    title: 'F4 Pipeline ETL',
    titleZh: 'F4 Pipeline 日志转换',
    crate: 'src/pipeline/src/',
    desc: 'Structured log ingestion pipeline throughput and compiled pipeline cache hit rate.',
    descZh: '日志入库结构化转换引擎，展示 Logs / Loki / ES 吞吐及 Pipeline 编译缓存命中率。',
    promql:
      'sum(rate(greptime_servers_http_logs_ingestion_counter[1m])) + sum(rate(greptime_servers_loki_logs_ingestion_counter[1m])) + sum(rate(greptime_servers_elasticsearch_logs_docs_count[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: [
        'greptime_servers_http_logs_ingestion_counter',
        'greptime_servers_loki_logs_ingestion_counter',
        'greptime_servers_elasticsearch_logs_docs_count',
      ],
      unit: 'docs/s',
    },
  },
  F5: {
    id: 'F5',
    title: 'F5 Table Operator',
    titleZh: 'F5 Operator 写入编排',
    crate: 'src/operator/src/insert.rs',
    desc: 'Handles schema-on-write (auto create/alter table), bulk insert orchestration, deletions, and dirty-window notifications to Flownode.',
    descZh: '负责自动建表/加列、Bulk 批量写入、删除操作，以及向 Flownode 发送脏窗口镜像通知。',
    promql: 'sum(rate(greptime_table_operator_ingest_rows[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_table_operator_ingest_rows'],
      unit: 'rows/s',
    },
  },
  F6: {
    id: 'F6',
    title: 'F6 Query Engine',
    titleZh: 'F6 查询引擎 (DataFusion & PromQL)',
    crate: 'src/query/src/',
    desc: 'SQL/PromQL parsing, logical/physical optimization, DataFusion execution stage waterfall, and query memory pool usage.',
    descZh: '拆解 SQL/PromQL 从解析、逻辑优化、物理计划到执行的阶段耗时瀑布，并监控查询内存池与拒绝计数。',
    promql:
      'sum by (stage) (rate(greptime_query_stage_elapsed_sum[1m])) / sum by (stage) (rate(greptime_query_stage_elapsed_count[1m]))',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_query_memory_pool_usage_bytes'],
      unit: 'B',
    },
  },
  F7: {
    id: 'F7',
    title: 'F7 Scan Dispatch / MergeScan',
    titleZh: 'F7 扫描分发 / MergeScan',
    crate: 'src/query/src/dist_plan/',
    desc: 'Tracks region scan fan-out, MergeScan errors, pushdown fallback errors, and dynamic filter RPCs.',
    descZh: '跟踪跨 Region 扫描扇出数、MergeScan 错误、查询下推回退错误与动态过滤器分发。',
    promql: 'greptime_query_merge_scan_regions\nrate(greptime_query_merge_scan_errors_total[1m])',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_query_merge_scan_regions'],
      unit: 'regions',
    },
  },
  F8: {
    id: 'F8',
    title: 'F8 Metadata & Frontend Caches',
    titleZh: 'F8 元数据与前端缓存',
    crate: 'src/catalog/src/ & src/common/frontend/src/metrics.rs',
    desc: 'Catalog KV read latency and hit rates for frontend-side metadata and pipeline caches.',
    descZh: '监控 Catalog KV 读取延迟与前端各类元数据、Pipeline、OTLP 辅助缓存命中率。',
    promql:
      'sum by (type) (rate(greptime_meta_cache_container_hit[1m])) / (sum by (type) (rate(greptime_meta_cache_container_hit[1m])) + sum by (type) (rate(greptime_meta_cache_container_miss[1m])))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_catalog_kv_get', 'greptime_frontend_cache_hit'],
      unit: 'ops/s',
    },
  },
  D1: {
    id: 'D1',
    title: 'D1 Region Server',
    titleZh: 'D1 Region Server 请求入口',
    crate: 'src/datanode/src/region_server.rs',
    desc: 'Datanode region request dispatcher tracking put, bulk, query, and DDL throughput, latency, and failures.',
    descZh: 'Datanode Region 统一请求入口，按 put / bulk / query / ddl 统计吞吐、P99 延迟与失败率。',
    promql: 'sum by (datanode_region_request_type) (rate(greptime_datanode_handle_region_request_elapsed_count[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: [
        'greptime_datanode_handle_region_request_elapsed_count',
        'greptime_mito_handle_request_elapsed_count',
      ],
      unit: 'ops/s',
    },
  },
  D2: {
    id: 'D2',
    title: 'D2 Storage Engines',
    titleZh: 'D2 存储引擎层 (Mito / Metric / File)',
    crate: 'src/metric-engine/src/ & src/mito2/src/engine.rs',
    desc: 'Region distribution across Mito2 time-series engine and Metric Engine logical-to-physical region mapping.',
    descZh: '展示 Mito2 主时序引擎的 Region 规模及 Metric Engine 逻辑表到物理 Region 的映射状态。',
    promql: 'sum(greptime_mito_region_count)\ngreptime_metric_engine_logical_region_count',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_mito_region_count', 'greptime_metric_engine_logical_region_count'],
      unit: 'regions',
    },
  },
  D3: {
    id: 'D3',
    title: 'D3 Region Workers',
    titleZh: 'D3 Region Workers 调度网格',
    crate: 'src/mito2/src/worker.rs',
    desc: 'Per-worker event loop queue wait time (P99), in-flight write batches, and active write stalls across Mito workers.',
    descZh: 'Mito2 每 Worker 事件循环调度状态：每个格子代表一个 Worker，颜色映射队列等待 P99，⚠ 标识写入停顿。',
    promql: 'histogram_quantile(0.99, sum by (worker, le) (rate(greptime_mito_request_wait_time_bucket[1m])))',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_mito_write_inflight_batches', 'greptime_mito_write_stalling_count'],
      unit: 'batches',
    },
  },
  D4: {
    id: 'D4',
    title: 'D4 Mito Write Path',
    titleZh: 'D4 写入路径 (Write Path)',
    crate: 'src/mito2/src/worker/handle_write.rs',
    desc: 'Per-stage write latency breakdown (prepare_ctx → write_wal → write_memtable), write rows/s, stalls, and rejections.',
    descZh: '拆解写入在 prepare_ctx → write_wal → write_memtable 三阶段的耗时占比，以及写背压停顿与拒绝率。',
    promql:
      'sum by (stage) (rate(greptime_mito_write_stage_elapsed_sum[1m])) / sum by (stage) (rate(greptime_mito_write_stage_elapsed_count[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_mito_write_rows_total'],
      unit: 'rows/s',
    },
  },
  D5: {
    id: 'D5',
    title: 'D5 WAL / Log Store',
    titleZh: 'D5 WAL 预写日志',
    crate: 'src/log-store/src/',
    desc: 'Automatically detects RaftEngine, Kafka, or Object-Store WAL and tracks write throughput and sync durability latency.',
    descZh: '自动适配 RaftEngine 本地盘 / Kafka / Object-Store WAL，监控日志写入吞吐与落盘同步延迟。',
    promql:
      'sum(rate(raft_engine_write_size_sum[1m]))\nhistogram_quantile(0.99, sum by (le) (rate(raft_engine_sync_log_duration_seconds_bucket[1m])))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: [
        'raft_engine_write_size_sum',
        'greptime_logstore_kafka_client_bytes_total',
        'greptime_logstore_object_store_wal_object_bytes_sum',
      ],
      unit: 'B/s',
    },
  },
  D6: {
    id: 'D6',
    title: 'D6 Memtable & Write Buffer',
    titleZh: 'D6 Memtable 与写缓冲',
    crate: 'src/mito2/src/memtable/ & src/mito2/src/flush.rs',
    desc: 'Global write buffer memory consumption, active time-series count, and field builders. Reaching the limit triggers flush or stall.',
    descZh:
      '监控全局 Write Buffer 内存占用、活跃时间线（series）与 field builder 数量；逼近上限将触发 Flush 或 Write Stall。',
    promql: 'greptime_mito_write_buffer_bytes\ngreptime_mito_memtable_active_series_count',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_mito_write_buffer_bytes'],
      unit: 'B',
    },
  },
  D7: {
    id: 'D7',
    title: 'D7 Flush Background',
    titleZh: 'D7 Flush 刷盘任务',
    crate: 'src/mito2/src/flush.rs',
    desc: 'In-flight memtable-to-SST flush tasks, flushed byte throughput, flush latency, and failure counters.',
    descZh: '监控 Memtable 刷盘为 Parquet SST 的在途任务数、刷盘吞吐（MB/s）、耗时与失败率。',
    promql: 'greptime_mito_inflight_flush_count\nsum(rate(greptime_mito_flush_bytes_total[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_mito_flush_bytes_total'],
      unit: 'B/s',
    },
  },
  D8: {
    id: 'D8',
    title: 'D8 Compaction Background',
    titleZh: 'D8 Compaction 合并任务',
    crate: 'src/mito2/src/compaction/',
    desc: 'TWCS compaction tasks, memory pool utilization against configured limit, input/output bytes, and failure counters.',
    descZh: '监控 TWCS 窗口合并任务数、内置 Compaction 内存池水位、读写改写带宽与失败率。',
    promql:
      'greptime_mito_compaction_memory_in_use_bytes / greptime_mito_compaction_memory_limit_bytes\ngreptime_mito_inflight_compaction_count',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_mito_compaction_memory_in_use_bytes', 'greptime_mito_inflight_compaction_count'],
      unit: 'B',
    },
  },
  D9: {
    id: 'D9',
    title: 'D9 Scan & Row-Group Pruning',
    titleZh: 'D9 扫描路径与行组裁剪',
    crate: 'src/mito2/src/read/',
    desc: 'Scan execution stage waterfall, row-group pruning ratio across indexes, scan memory usage, and scan rejections.',
    descZh: '展示扫描各阶段瀑布耗时、多索引行组裁剪率、扫描内存占用与拒绝/耗尽计数。',
    promql:
      'sum by (stage) (rate(greptime_mito_read_stage_elapsed_sum[1m])) / sum by (stage) (rate(greptime_mito_read_stage_elapsed_count[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_mito_read_rows_total', 'greptime_mito_read_rows_return'],
      unit: 'rows/s',
    },
  },
  D10: {
    id: 'D10',
    title: 'D10 Secondary Indexes',
    titleZh: 'D10 索引引擎 (Inverted / Bloom / Fulltext)',
    crate: 'src/mito2/src/sst/index/ & src/index/src/',
    desc: 'Index application latency by type, relative pruning contribution (MinMax / Inverted / Bloom / Fulltext), and index build throughput.',
    descZh: '按倒排、布隆、全文索引拆分应用 P99 耗时、行组裁剪贡献比例与索引构建吞吐。',
    promql: 'histogram_quantile(0.99, sum by (type, le) (rate(greptime_index_apply_elapsed_bucket[1m])))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_index_create_rows_total'],
      unit: 'rows/s',
    },
  },
  D11: {
    id: 'D11',
    title: 'D11 Multi-Level Cache Matrix',
    titleZh: 'D11 多级缓存矩阵',
    crate: 'src/mito2/src/cache.rs',
    desc: 'Hit rates and memory/disk footprint across sst_meta, page, local write cache (file), index, vector, and manifest caches.',
    descZh: '监控 sst_meta、page、本地写缓存（file）、index、vector 等多级缓存的命中率与容量占用。',
    promql:
      'sum by (type) (rate(greptime_mito_cache_hit[1m])) / (sum by (type) (rate(greptime_mito_cache_hit[1m])) + sum by (type) (rate(greptime_mito_cache_miss[1m])))',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_mito_cache_bytes'],
      unit: 'B',
    },
  },
  D12: {
    id: 'D12',
    title: 'D12 Manifest Operations',
    titleZh: 'D12 Manifest 元数据操作',
    crate: 'src/mito2/src/manifest/',
    desc: 'Region manifest read/write/checkpoint latency and edit stages.',
    descZh: '监控 Region Manifest 读写与 Checkpoint 延迟。',
    promql: 'histogram_quantile(0.99, sum by (op, le) (rate(greptime_manifest_op_elapsed_bucket[1m])))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_manifest_op_elapsed_count'],
      unit: 'ops/s',
    },
  },
  D13: {
    id: 'D13',
    title: 'D13 Access Layer · OpenDAL',
    titleZh: 'D13 存储接入层 (OpenDAL)',
    crate: 'src/mito2/src/access_layer.rs',
    desc: 'Object store / filesystem I/O throughput, QPS by operation (read/write/list), and non-NotFound storage errors.',
    descZh: '底层对象存储与本地文件 I/O 访问层，监控 read / write / list 带宽与非 NotFound 错误。',
    promql:
      'sum by (operation) (rate(opendal_operation_bytes_sum[1m]))\nsum(rate(opendal_operation_errors_total{error!="NotFound"}[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['opendal_operation_bytes_sum', 'opendal_operation_duration_seconds_count'],
      unit: 'B/s',
    },
  },
  D14: {
    id: 'D14',
    title: 'D14 GC & File Sweeper',
    titleZh: 'D14 垃圾回收 (GC / Sweep)',
    crate: 'src/mito2/src/gc.rs',
    desc: 'Orphaned and dropped SST/index file garbage collection runs, deleted files, and error counters.',
    descZh: '监控废弃 SST 与索引文件的后台 GC 运行次数、清理文件数与错误计数。',
    promql: 'sum(rate(greptime_mito_gc_runs_total[1m]))\nsum(rate(greptime_mito_gc_errors_total[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_mito_gc_files_deleted_total', 'greptime_mito_gc_runs_total'],
      unit: 'files/s',
    },
  },
  D16: {
    id: 'D16',
    title: 'D16 Runtime Thread Pools',
    titleZh: 'D16 Tokio 运行时线程池',
    crate: 'src/common/runtime/src/metrics.rs',
    desc: 'Alive vs idle Tokio worker threads across runtime pools. Low idle ratio during latency spikes signals executor saturation.',
    descZh: '监控各 Tokio 线程池存活与空闲线程比例；延迟飙升时若空闲率过低说明执行器饱和。',
    promql: 'sum(greptime_runtime_threads_idle) / sum(greptime_runtime_threads_alive)',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_runtime_threads_idle'],
      unit: 'threads',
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
  },
  FL1: {
    id: 'FL1',
    title: 'FL1 Flownode Dirty Windows',
    titleZh: 'FL1 Flow 脏窗口接入',
    crate: 'src/flow/src/batching_mode/',
    desc: 'Dirty time-window markers buffered by BatchingEngine waiting for scheduled aggregation queries.',
    descZh: 'BatchingEngine 缓存的待计算脏时间窗口数量与接收速率。',
    promql: 'sum(greptime_flow_batching_engine_bulk_mark_time_window)',
    trendMetric: {
      kind: 'gauge',
      candidates: ['greptime_flow_batching_engine_bulk_mark_time_window'],
      unit: 'windows',
    },
  },
  FL2: {
    id: 'FL2',
    title: 'FL2 Batching Query Engine',
    titleZh: 'FL2 Flow 批处理查询',
    crate: 'src/flow/src/batching_mode/',
    desc: 'Execution latency (P99) of scheduled batching SQL aggregation queries against Frontend.',
    descZh: 'Flownode 定时向 Frontend 发起连续聚合 SQL 的 P99 执行耗时。',
    promql:
      'sum(rate(greptime_flow_batching_engine_query_time_secs_sum[1m])) / sum(rate(greptime_flow_batching_engine_query_time_secs_count[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_flow_batching_start_query_count'],
      unit: 'ops/s',
    },
  },
  FL3: {
    id: 'FL3',
    title: 'FL3 Flow Throughput & Errors',
    titleZh: 'FL3 Flow 吞吐与错误',
    crate: 'src/flow/src/metrics.rs',
    desc: 'Rows processed into and emitted out of continuous aggregation flows and batching query errors.',
    descZh: '连续聚合任务的输入/输出行速率以及批处理查询错误率。',
    promql:
      'sum by (direction) (rate(greptime_flow_processed_rows[1m]))\nsum(rate(greptime_flow_batching_error_count[1m]))',
    trendMetric: {
      kind: 'counter_rate',
      candidates: ['greptime_flow_processed_rows'],
      unit: 'rows/s',
    },
  },
  M1: {
    id: 'M1',
    title: 'M1 Metasrv Leader & Topology',
    titleZh: 'M1 Metasrv 选主与集群拓扑',
    crate: 'src/meta-srv/src/state.rs & src/meta-srv/src/discovery/',
    desc: 'Metasrv leader election state and live node roster across Frontend, Datanode, Metasrv, and Flownode.',
    descZh: '监控 Metasrv 选主状态以及 Frontend / Datanode / Metasrv / Flownode 各角色在线节点拓扑。',
    promql: 'greptime_meta_heartbeat_connection_num',
  },
  M2: {
    id: 'M2',
    title: 'M2 Heartbeats & Leases',
    titleZh: 'M2 心跳与租约通道',
    crate: 'src/meta-srv/src/handler/',
    desc: 'Heartbeat connections, arrival rate, dropped heartbeats, and handler execution P99 latency.',
    descZh: '监控 Metasrv 心跳连接数、接收速率、丢弃心跳数与 Handler 处理 P99 延迟。',
    promql: 'sum(rate(greptime_meta_heartbeat_recv[1m]))\nsum(rate(greptime_meta_heartbeat_dropped[1m]))',
  },
  M3: {
    id: 'M3',
    title: 'M3 Region Supervisor & Migration',
    titleZh: 'M3 Region 监管与迁移',
    crate: 'src/meta-srv/src/procedure/region_migration/',
    desc: 'Tracks inactive regions needing failover, region migration activity, and migration failures.',
    descZh: '监控失活 Region 数量、正在执行的 Region 迁移速率与迁移失败告警。',
    promql: 'greptime_meta_inactive_regions\nsum(rate(greptime_meta_region_migration_fail[1m]))',
  },
  M4: {
    id: 'M4',
    title: 'M4 Metadata KV Cache',
    titleZh: 'M4 元数据 KV 缓存',
    crate: 'src/meta-srv/src/metasrv.rs',
    desc: 'Metasrv in-memory KV cache hit rate and leader cache KV loading P99 latency.',
    descZh: '监控 Metasrv 内存 KV 缓存命中率及选主后 Leader Cache 加载耗时。',
    promql:
      'sum(rate(greptime_meta_kv_cache_hit[1m])) / (sum(rate(greptime_meta_kv_cache_hit[1m])) + sum(rate(greptime_meta_kv_cache_miss[1m])))',
  },
  M5: {
    id: 'M5',
    title: 'M5 Maintenance & Autopilot',
    titleZh: 'M5 维护调度与 Autopilot',
    crate: 'src/meta-srv/src/gc/ & src/meta-srv/src/procedure/',
    desc: 'Active distributed procedures, metadata-driven GC scheduler candidate/failed regions, and region balancer actions.',
    descZh: '监控分布式 DDL/迁移 Procedure、元数据驱动 GC 候选/失败 Region 以及 Autopilot Region Balancer 动作。',
    promql: 'greptime_metasrv_gc_candidate_regions\nsum(rate(greptime_metasrv_gc_failed_regions_total[1m]))',
  },
  F9: {
    id: 'F9',
    title: 'F9 Region gRPC Router',
    titleZh: 'F9 Region gRPC 路由',
    crate: 'src/client/src/metrics.rs',
    desc: 'Distributed Frontend-to-Datanode gRPC region request QPS and P99 latency grouped by request_type.',
    descZh: '分布式模式下 Frontend 路由至 Datanode 的 gRPC Region 请求 QPS（put / bulk / query）与 P99 延迟。',
    promql:
      'sum by (request_type) (rate(greptime_grpc_region_request_count[1m]))\nhistogram_quantile(0.99, sum by (le) (rate(greptime_grpc_region_request_bucket[1m])))',
  },
  F10: {
    id: 'F10',
    title: 'F10 Frontend Heartbeat',
    titleZh: 'F10 Frontend 心跳状态',
    crate: 'src/frontend/src/heartbeat.rs',
    desc: 'Frontend heartbeat loop with Metasrv for liveness reporting and metadata cache invalidation.',
    descZh: 'Frontend 与 Metasrv 之间的心跳发送与接收状态，负责保活与元数据缓存失效推送。',
    promql:
      'sum(rate(greptime_frontend_heartbeat_send_count[1m]))\nsum by (result) (rate(greptime_frontend_heartbeat_recv_count[1m]))',
  },
  D15: {
    id: 'D15',
    title: 'D15 Region Leases',
    titleZh: 'D15 Datanode 租约与心跳',
    crate: 'src/datanode/src/heartbeat.rs',
    desc: 'Datanode region lease renewals from Metasrv and expired region lease detection.',
    descZh: '监控 Datanode 从 Metasrv 续租的间隔耗时、Leader/Follower 租约数及过期 Region 检测。',
    promql: 'greptime_last_received_heartbeat_lease_elapsed\nsum(greptime_lease_expired_region)',
  },
  remote_compactor: {
    id: 'remote_compactor',
    title: 'Remote Compactor',
    titleZh: '远程 Compactor 池',
    crate: 'src/mito2/src/compaction/',
    desc: 'Offloaded remote compaction workers, running/queued jobs against slot capacity, and L0 input rewrite throughput.',
    descZh: '集群卸载式远程 Compaction 节点池，展示运行中/排队任务、槽位水位与 L0 压缩吞吐。',
    promql: 'sum(greptime_compactor_running_jobs) / sum(greptime_compactor_max_background_jobs)',
  },
}
