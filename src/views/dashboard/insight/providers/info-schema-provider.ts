import { runInsightSQL } from '@/api/insight'
import { readJSON, writeJSON } from '@/utils/storage'
import type { DeployMode } from '../types'

export interface InfoSchemaData {
  deployMode: DeployMode
  nodeCount: number
  hostname: string
  addr: string
  version: string
  gitCommit: string
  uptime: string
  startTimeMs: number | null
  cpuUsedMillicores: number | null
  cpuTotalMillicores: number | null
  memUsedBytes: number | null
  memTotalBytes: number | null
  databases: number | null
  tables: number | null
  totalRegions: number | null
  leaderRegions: number | null
  followerRegions: number | null
  totalRows: number | null
  totalDiskBytes: number | null
  sstBytes: number | null
  sstNum: number | null
  indexBytes: number | null
  manifestBytes: number | null
  memtableBytes: number | null
  activeProcedures: number | null
  flowsCount: number | null
  compactionTasksCount: number | null
  runningQueries: Array<{ id: string; query: string; elapsedMs: number; client: string }>
}

interface TableSchemaCache {
  hostKey: string
  columnsByTable: Map<string, Set<string>>
  unsupportedTables: Set<string>
}

let schemaCache: TableSchemaCache | null = null

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function toStr(v: unknown): string {
  if (v === null || v === undefined) return ''
  return String(v)
}

/**
 * Safari/WebKit JavaScriptCore rejects space-separated SQL timestamps like
 * "2026-12-29 07:31:00" in older versions; normalize to ISO-8601 first.
 */
export function parseSqlTimestampMs(raw: unknown): number | null {
  const num = toNumber(raw)
  if (num !== null && num > 0) {
    return num < 1e12 ? Math.round(num * 1000) : Math.round(num)
  }
  if (typeof raw === 'string' && raw.trim()) {
    const normalized = raw.trim().replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T')
    const parsed = Date.parse(normalized)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

const UNSUPPORTED_TTL_MS = 60 * 60 * 1000

function unsupportedStorageKey(hostKey: string): string {
  return `greptimedb_insight_unsupported_tables:${hostKey}`
}

function loadUnsupportedTables(hostKey: string): Set<string> {
  const parsed = readJSON<{ ts?: number; tables?: string[] }>(unsupportedStorageKey(hostKey))
  if (!parsed?.ts || Date.now() - parsed.ts > UNSUPPORTED_TTL_MS) {
    return new Set<string>()
  }
  return Array.isArray(parsed.tables) ? new Set<string>(parsed.tables.map(String)) : new Set<string>()
}

function markTableUnsupported(cache: TableSchemaCache, table: string): void {
  cache.unsupportedTables.add(table)
  writeJSON(unsupportedStorageKey(cache.hostKey), {
    ts: Date.now(),
    tables: Array.from(cache.unsupportedTables),
  })
}

/**
 * Discover available tables & columns in `information_schema` once per host so
 * Insight stays compatible across GreptimeDB versions.
 */
async function ensureInfoSchemaCache(hostKey: string): Promise<TableSchemaCache> {
  if (schemaCache && schemaCache.hostKey === hostKey) {
    return schemaCache
  }

  const columnsByTable = new Map<string, Set<string>>()
  const discoverySql =
    `SELECT table_name, column_name FROM information_schema.columns ` +
    `WHERE table_schema = 'information_schema' ` +
    `AND table_name IN ('cluster_info','region_statistics','process_list','compaction_tasks','procedure_info','flows','build_info','schemata','tables')`

  let { data: res } = await runInsightSQL(discoverySql, 8000)
  if (!res || res.rows.length === 0) {
    const retry = await runInsightSQL(discoverySql, 8000)
    res = retry.data
  }

  if (res) {
    const tIdx = res.columns.indexOf('table_name')
    const cIdx = res.columns.indexOf('column_name')
    if (tIdx >= 0 && cIdx >= 0) {
      res.rows.forEach((row) => {
        const tbl = toStr(row[tIdx]).toLowerCase()
        const col = toStr(row[cIdx]).toLowerCase()
        if (!tbl || !col) return
        let set = columnsByTable.get(tbl)
        if (!set) {
          set = new Set<string>()
          columnsByTable.set(tbl, set)
        }
        set.add(col)
      })
    }
  }

  const resultCache: TableSchemaCache = {
    hostKey,
    columnsByTable,
    unsupportedTables: loadUnsupportedTables(hostKey),
  }
  if (columnsByTable.size > 0) {
    schemaCache = resultCache
  }
  return resultCache
}

export function resetInfoSchemaCache(): void {
  schemaCache = null
}

function hasCol(schema: Map<string, Set<string>>, table: string, col: string): boolean {
  return schema.get(table)?.has(col) ?? false
}

function hasTable(cache: TableSchemaCache, table: string): boolean {
  if (cache.unsupportedTables.has(table)) return false
  return (cache.columnsByTable.get(table)?.size ?? 0) > 0
}

export async function fetchInfoSchemaData(hostKey: string): Promise<InfoSchemaData> {
  const cache = await ensureInfoSchemaCache(hostKey)
  const schema = cache.columnsByTable

  const data: InfoSchemaData = {
    deployMode: 'standalone',
    nodeCount: 1,
    hostname: '',
    addr: '',
    version: '',
    gitCommit: '',
    uptime: '',
    startTimeMs: null,
    cpuUsedMillicores: null,
    cpuTotalMillicores: null,
    memUsedBytes: null,
    memTotalBytes: null,
    databases: null,
    tables: null,
    totalRegions: null,
    leaderRegions: null,
    followerRegions: null,
    totalRows: null,
    totalDiskBytes: null,
    sstBytes: null,
    sstNum: null,
    indexBytes: null,
    manifestBytes: null,
    memtableBytes: null,
    activeProcedures: null,
    flowsCount: null,
    compactionTasksCount: null,
    runningQueries: [],
  }

  // 1. Probe cluster_info first to detect standalone vs distributed cluster mode
  if (hasTable(cache, 'cluster_info')) {
    const want = [
      'peer_type',
      'peer_addr',
      'peer_hostname',
      'version',
      'git_commit',
      'start_time',
      'uptime',
      'cpu_usage_millicores',
      'total_cpu_millicores',
      'memory_usage_bytes',
      'total_memory_bytes',
    ].filter((c) => hasCol(schema, 'cluster_info', c))

    if (want.length > 0) {
      const { data: res } = await runInsightSQL(`SELECT ${want.join(', ')} FROM information_schema.cluster_info`)
      if (res && res.rows.length > 0) {
        const idx = (c: string) => res.columns.indexOf(c)
        const getVal = (row: unknown[], c: string) => {
          const i = idx(c)
          return i >= 0 ? row[i] : null
        }

        const peerTypeIdx = idx('peer_type')
        const isDistributed =
          res.rows.length > 1 ||
          (peerTypeIdx >= 0 && res.rows.some((r) => toStr(r[peerTypeIdx]).toUpperCase() !== 'STANDALONE'))

        data.nodeCount = res.rows.length
        data.deployMode = isDistributed ? 'cluster' : 'standalone'

        const primaryRow =
          (peerTypeIdx >= 0 && res.rows.find((r) => toStr(r[peerTypeIdx]).toUpperCase() === 'STANDALONE')) ||
          res.rows[0]

        data.hostname = toStr(getVal(primaryRow, 'peer_hostname'))
        data.addr = toStr(getVal(primaryRow, 'peer_addr'))
        data.version = toStr(getVal(primaryRow, 'version'))
        data.gitCommit = toStr(getVal(primaryRow, 'git_commit'))
        data.startTimeMs = parseSqlTimestampMs(getVal(primaryRow, 'start_time'))
        data.uptime = toStr(getVal(primaryRow, 'uptime'))
        data.cpuUsedMillicores = toNumber(getVal(primaryRow, 'cpu_usage_millicores'))
        data.cpuTotalMillicores = toNumber(getVal(primaryRow, 'total_cpu_millicores'))
        data.memUsedBytes = toNumber(getVal(primaryRow, 'memory_usage_bytes'))
        data.memTotalBytes = toNumber(getVal(primaryRow, 'total_memory_bytes'))

        // Distributed clusters are handled by the dedicated Cluster Insight app; skip standalone SQL queries
        if (isDistributed) {
          return data
        }
      }
    }
  } else if (hasTable(cache, 'build_info') && hasCol(schema, 'build_info', 'pkg_version')) {
    const buildCols = ['pkg_version', 'git_commit_short', 'git_commit'].filter((c) => hasCol(schema, 'build_info', c))
    const { data: res } = await runInsightSQL(
      `SELECT ${buildCols.join(', ')} FROM information_schema.build_info LIMIT 1`
    )
    const row = res?.rows?.[0]
    if (res && row) {
      const iVer = res.columns.indexOf('pkg_version')
      const iShort = res.columns.indexOf('git_commit_short')
      const iFull = res.columns.indexOf('git_commit')
      if (iVer >= 0 && row[iVer]) data.version = toStr(row[iVer])
      if (iShort >= 0 && row[iShort]) data.gitCommit = toStr(row[iShort])
      else if (iFull >= 0 && row[iFull]) data.gitCommit = toStr(row[iFull])
    }
  }

  const tasks: Array<Promise<void>> = []

  // 2. region_statistics (storage composition, rows, region counts)
  if (hasTable(cache, 'region_statistics')) {
    const exprs: string[] = ['COUNT(*) AS region_cnt']
    if (hasCol(schema, 'region_statistics', 'region_rows')) exprs.push('SUM(region_rows) AS total_rows')
    if (hasCol(schema, 'region_statistics', 'disk_size')) exprs.push('SUM(disk_size) AS disk_size')
    if (hasCol(schema, 'region_statistics', 'sst_size')) exprs.push('SUM(sst_size) AS sst_size')
    if (hasCol(schema, 'region_statistics', 'sst_num')) exprs.push('SUM(sst_num) AS sst_num')
    if (hasCol(schema, 'region_statistics', 'index_size')) exprs.push('SUM(index_size) AS index_size')
    if (hasCol(schema, 'region_statistics', 'manifest_size')) exprs.push('SUM(manifest_size) AS manifest_size')
    if (hasCol(schema, 'region_statistics', 'memtable_size')) exprs.push('SUM(memtable_size) AS memtable_size')
    if (hasCol(schema, 'region_statistics', 'region_role')) {
      exprs.push(`SUM(CASE WHEN UPPER(region_role) = 'LEADER' THEN 1 ELSE 0 END) AS leader_cnt`)
      exprs.push(`SUM(CASE WHEN UPPER(region_role) = 'FOLLOWER' THEN 1 ELSE 0 END) AS follower_cnt`)
    }

    tasks.push(
      runInsightSQL(`SELECT ${exprs.join(', ')} FROM information_schema.region_statistics`).then(({ data: res }) => {
        const row = res?.rows?.[0]
        if (!res || !row) return
        const getNum = (alias: string) => {
          const i = res.columns.indexOf(alias)
          return i >= 0 ? toNumber(row[i]) : null
        }
        data.totalRegions = getNum('region_cnt')
        data.totalRows = getNum('total_rows')
        data.totalDiskBytes = getNum('disk_size')
        data.sstBytes = getNum('sst_size')
        data.sstNum = getNum('sst_num')
        data.indexBytes = getNum('index_size')
        data.manifestBytes = getNum('manifest_size')
        data.memtableBytes = getNum('memtable_size')
        data.leaderRegions = getNum('leader_cnt')
        data.followerRegions = getNum('follower_cnt')
      })
    )
  }

  // 3. databases & tables count
  if (hasTable(cache, 'schemata')) {
    tasks.push(
      runInsightSQL(
        `SELECT COUNT(*) AS cnt FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','greptime_private','pg_catalog')`
      ).then(({ data: res }) => {
        if (res?.rows?.[0]) data.databases = toNumber(res.rows[0][0])
      })
    )
  }
  if (hasTable(cache, 'tables')) {
    tasks.push(
      runInsightSQL(
        `SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','pg_catalog')`
      ).then(({ data: res }) => {
        if (res?.rows?.[0]) data.tables = toNumber(res.rows[0][0])
      })
    )
  }

  // 4. process_list (active queries)
  if (hasTable(cache, 'process_list')) {
    const cols = ['id', 'query', 'elapsed_time', 'client'].filter((c) => hasCol(schema, 'process_list', c))
    if (cols.length > 0) {
      tasks.push(
        runInsightSQL(`SELECT ${cols.join(', ')} FROM information_schema.process_list LIMIT 20`).then(
          ({ ok, data: res, unsupported }) => {
            if (!ok) {
              if (unsupported) markTableUnsupported(cache, 'process_list')
              return
            }
            if (!res) return
            const iId = res.columns.indexOf('id')
            const iQ = res.columns.indexOf('query')
            const iElapsed = res.columns.indexOf('elapsed_time')
            const iClient = res.columns.indexOf('client')
            data.runningQueries = res.rows
              .map((r) => ({
                id: iId >= 0 ? toStr(r[iId]) : '',
                query: iQ >= 0 ? toStr(r[iQ]) : '',
                elapsedMs: iElapsed >= 0 ? toNumber(r[iElapsed]) ?? 0 : 0,
                client: iClient >= 0 ? toStr(r[iClient]) : '',
              }))
              .filter((q) => !q.query.toLowerCase().includes('information_schema.process_list'))
              .sort((a, b) => b.elapsedMs - a.elapsedMs)
          }
        )
      )
    }
  }

  // 5. procedure_info
  if (hasTable(cache, 'procedure_info') && hasCol(schema, 'procedure_info', 'status')) {
    tasks.push(
      runInsightSQL(
        `SELECT COUNT(*) FROM information_schema.procedure_info WHERE UPPER(status) IN ('RUNNING','RETRYING')`
      ).then(({ ok, data: res, unsupported }) => {
        if (!ok) {
          if (unsupported) markTableUnsupported(cache, 'procedure_info')
          return
        }
        if (res?.rows?.[0]) data.activeProcedures = toNumber(res.rows[0][0])
      })
    )
  }

  // 6. flows
  if (hasTable(cache, 'flows')) {
    tasks.push(
      runInsightSQL(`SELECT COUNT(*) FROM information_schema.flows`).then(({ ok, data: res, unsupported }) => {
        if (!ok) {
          if (unsupported) markTableUnsupported(cache, 'flows')
          return
        }
        if (res?.rows?.[0]) data.flowsCount = toNumber(res.rows[0][0])
      })
    )
  }

  // 7. compaction_tasks (newer GreptimeDB versions)
  if (hasTable(cache, 'compaction_tasks')) {
    tasks.push(
      runInsightSQL(`SELECT COUNT(*) FROM information_schema.compaction_tasks`).then(
        ({ ok, data: res, unsupported }) => {
          if (!ok) {
            if (unsupported) markTableUnsupported(cache, 'compaction_tasks')
            return
          }
          if (res?.rows?.[0]) data.compactionTasksCount = toNumber(res.rows[0][0])
        }
      )
    )
  }

  await Promise.allSettled(tasks)
  return data
}
