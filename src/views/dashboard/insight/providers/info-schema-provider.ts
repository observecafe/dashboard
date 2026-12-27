import editorAPI from '@/api/editor'
import type { DeployMode, NodeRole } from '../types'

export interface RawClusterNode {
  peerId: number | null
  role: NodeRole
  addr: string
  hostname: string
  version: string
  gitCommit: string
  uptime: string
  activeTime: string
  cpuUsedMillicores: number | null
  cpuTotalMillicores: number | null
  memUsedBytes: number | null
  memTotalBytes: number | null
  isLeader: boolean
  leaderRegions: number | null
  followerRegions: number | null
  workloads: string[]
}

export interface InfoSchemaData {
  deployMode: DeployMode
  nodeCount: number
  nodes: RawClusterNode[]
  hostname: string
  addr: string
  version: string
  gitCommit: string
  uptime: string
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

interface SqlResultRows {
  columns: string[]
  rows: unknown[][]
}

async function runSafeSql(sql: string, timeoutMs = 5000): Promise<{ ok: boolean; data: SqlResultRows | null }> {
  try {
    const res = await editorAPI.runSQL(sql, undefined, { suppressErrorToast: true, timeout: timeoutMs })
    const records = res?.output?.[0]?.records
    if (!records?.schema?.column_schemas || !Array.isArray(records.rows)) {
      return { ok: true, data: null }
    }
    const columns = records.schema.column_schemas.map((c: { name: string }) => c.name.toLowerCase())
    return { ok: true, data: { columns, rows: records.rows } }
  } catch {
    return { ok: false, data: null }
  }
}

const UNSUPPORTED_TTL_MS = 60 * 60 * 1000

function unsupportedStorageKey(hostKey: string): string {
  return `greptimedb_insight_unsupported_tables:${hostKey}`
}

function loadUnsupportedTables(hostKey: string): Set<string> {
  try {
    const raw = window.localStorage?.getItem(unsupportedStorageKey(hostKey))
    if (!raw) return new Set<string>()
    const parsed = JSON.parse(raw) as { ts?: number; tables?: string[] }
    if (!parsed?.ts || Date.now() - parsed.ts > UNSUPPORTED_TTL_MS) {
      return new Set<string>()
    }
    return Array.isArray(parsed.tables) ? new Set<string>(parsed.tables.map(String)) : new Set<string>()
  } catch {
    return new Set<string>()
  }
}

function markTableUnsupported(cache: TableSchemaCache, table: string): void {
  cache.unsupportedTables.add(table)
  try {
    window.localStorage?.setItem(
      unsupportedStorageKey(cache.hostKey),
      JSON.stringify({ ts: Date.now(), tables: Array.from(cache.unsupportedTables) })
    )
  } catch {
    // ignore storage errors
  }
}

/**
 * Discover available tables & columns in `information_schema` once per host so
 * Insight stays compatible across older and newer GreptimeDB versions.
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

  let { data: res } = await runSafeSql(discoverySql, 8000)
  if (!res || res.rows.length === 0) {
    // Single immediate retry in case the frontend just failed over from a dead metasrv peer
    const retry = await runSafeSql(discoverySql, 8000)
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
  // Never poison the session cache when initial schema discovery transiently fails/times out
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
    nodes: [],
    hostname: '',
    addr: '',
    version: '',
    gitCommit: '',
    uptime: '',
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

  const tasks: Array<Promise<void>> = []

  // 1. cluster_info
  if (hasTable(cache, 'cluster_info')) {
    const want = [
      'peer_id',
      'peer_type',
      'peer_addr',
      'peer_hostname',
      'version',
      'git_commit',
      'uptime',
      'active_time',
      'node_status',
      'cpu_usage_millicores',
      'total_cpu_millicores',
      'memory_usage_bytes',
      'total_memory_bytes',
    ].filter((c) => hasCol(schema, 'cluster_info', c))

    if (want.length > 0) {
      tasks.push(
        runSafeSql(`SELECT ${want.join(', ')} FROM information_schema.cluster_info`).then(({ data: res }) => {
          if (!res || res.rows.length === 0) return
          const idx = (c: string) => res.columns.indexOf(c)
          const peerTypeIdx = idx('peer_type')
          const getVal = (row: unknown[], c: string) => {
            const i = idx(c)
            return i >= 0 ? row[i] : null
          }

          const parseNodeRole = (raw: string): NodeRole => {
            const up = raw.toUpperCase()
            if (up === 'FRONTEND' || up === 'DATANODE' || up === 'METASRV' || up === 'FLOWNODE') return up
            return 'STANDALONE'
          }

          const parsedNodes: RawClusterNode[] = res.rows.map((r) => {
            const role = parseNodeRole(peerTypeIdx >= 0 ? toStr(r[peerTypeIdx]) : 'STANDALONE')
            let isLeader = false
            let leaderRegions: number | null = null
            let followerRegions: number | null = null
            let workloads: string[] = []
            const statusStr = toStr(getVal(r, 'node_status'))
            if (statusStr) {
              try {
                const parsed = JSON.parse(statusStr)
                if (typeof parsed?.is_leader === 'boolean') isLeader = parsed.is_leader
                if (typeof parsed?.leader_regions === 'number') leaderRegions = parsed.leader_regions
                if (typeof parsed?.follower_regions === 'number') followerRegions = parsed.follower_regions
                if (Array.isArray(parsed?.workloads)) {
                  workloads = parsed.workloads.map((w: unknown) => String(w))
                }
              } catch {
                // Non-JSON status format in older versions — ignore cleanly
              }
            }
            return {
              peerId: toNumber(getVal(r, 'peer_id')),
              role,
              addr: toStr(getVal(r, 'peer_addr')),
              hostname: toStr(getVal(r, 'peer_hostname')),
              version: toStr(getVal(r, 'version')),
              gitCommit: toStr(getVal(r, 'git_commit')),
              uptime: toStr(getVal(r, 'uptime')),
              activeTime: toStr(getVal(r, 'active_time')),
              cpuUsedMillicores: toNumber(getVal(r, 'cpu_usage_millicores')),
              cpuTotalMillicores: toNumber(getVal(r, 'total_cpu_millicores')),
              memUsedBytes: toNumber(getVal(r, 'memory_usage_bytes')),
              memTotalBytes: toNumber(getVal(r, 'total_memory_bytes')),
              isLeader,
              leaderRegions,
              followerRegions,
              workloads,
            }
          })

          data.nodes = parsedNodes
          data.nodeCount = parsedNodes.length
          const isDistributed = parsedNodes.length > 1 || parsedNodes.some((n) => n.role !== 'STANDALONE')
          data.deployMode = isDistributed ? 'cluster' : 'standalone'

          // Prefer STANDALONE or first FRONTEND row for display identity
          const primaryNode =
            parsedNodes.find((n) => n.role === 'STANDALONE') ||
            parsedNodes.find((n) => n.role === 'FRONTEND') ||
            parsedNodes[0]

          data.hostname = primaryNode.hostname
          data.addr = primaryNode.addr
          data.version = primaryNode.version
          data.gitCommit = primaryNode.gitCommit
          data.uptime = primaryNode.uptime

          // Sum CPU and Memory across returned rows (1 row in standalone)
          let cpuUsed = 0
          let cpuTotal = 0
          let hasCpu = false
          let memUsed = 0
          let memTotal = 0
          let hasMem = false
          parsedNodes.forEach((n) => {
            if (n.cpuUsedMillicores !== null && n.cpuTotalMillicores && n.cpuTotalMillicores > 0) {
              cpuUsed += n.cpuUsedMillicores
              cpuTotal += n.cpuTotalMillicores
              hasCpu = true
            }
            if (n.memUsedBytes !== null && n.memTotalBytes && n.memTotalBytes > 0) {
              memUsed += n.memUsedBytes
              memTotal += n.memTotalBytes
              hasMem = true
            }
          })
          if (hasCpu) {
            data.cpuUsedMillicores = cpuUsed
            data.cpuTotalMillicores = cpuTotal
          }
          if (hasMem) {
            data.memUsedBytes = memUsed
            data.memTotalBytes = memTotal
          }
        })
      )
    }
  } else if (hasTable(cache, 'build_info') && hasCol(schema, 'build_info', 'pkg_version')) {
    tasks.push(
      runSafeSql(`SELECT pkg_version FROM information_schema.build_info LIMIT 1`).then(({ data: res }) => {
        if (res?.rows?.[0]?.[0]) data.version = toStr(res.rows[0][0])
      })
    )
  }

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
      runSafeSql(`SELECT ${exprs.join(', ')} FROM information_schema.region_statistics`).then(({ data: res }) => {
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
      runSafeSql(
        `SELECT COUNT(*) AS cnt FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','greptime_private','pg_catalog')`
      ).then(({ data: res }) => {
        if (res?.rows?.[0]) data.databases = toNumber(res.rows[0][0])
      })
    )
  }
  if (hasTable(cache, 'tables')) {
    tasks.push(
      runSafeSql(
        `SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','pg_catalog')`
      ).then(({ data: res }) => {
        if (res?.rows?.[0]) data.tables = toNumber(res.rows[0][0])
      })
    )
  }

  // 4. process_list (active queries; auto-disabled if unsupported on distributed topologies)
  if (hasTable(cache, 'process_list')) {
    const cols = ['id', 'query', 'elapsed_time', 'client'].filter((c) => hasCol(schema, 'process_list', c))
    if (cols.length > 0) {
      tasks.push(
        runSafeSql(`SELECT ${cols.join(', ')} FROM information_schema.process_list LIMIT 20`).then(
          ({ ok, data: res }) => {
            if (!ok) {
              markTableUnsupported(cache, 'process_list')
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
      runSafeSql(
        `SELECT COUNT(*) FROM information_schema.procedure_info WHERE UPPER(status) IN ('RUNNING','RETRYING')`
      ).then(({ ok, data: res }) => {
        if (!ok) {
          markTableUnsupported(cache, 'procedure_info')
          return
        }
        if (res?.rows?.[0]) data.activeProcedures = toNumber(res.rows[0][0])
      })
    )
  }

  // 6. flows
  if (hasTable(cache, 'flows')) {
    tasks.push(
      runSafeSql(`SELECT COUNT(*) FROM information_schema.flows`).then(({ ok, data: res }) => {
        if (!ok) {
          markTableUnsupported(cache, 'flows')
          return
        }
        if (res?.rows?.[0]) data.flowsCount = toNumber(res.rows[0][0])
      })
    )
  }

  // 7. compaction_tasks (newer GreptimeDB versions)
  if (hasTable(cache, 'compaction_tasks')) {
    tasks.push(
      runSafeSql(`SELECT COUNT(*) FROM information_schema.compaction_tasks`).then(({ ok, data: res }) => {
        if (!ok) {
          markTableUnsupported(cache, 'compaction_tasks')
          return
        }
        if (res?.rows?.[0]) data.compactionTasksCount = toNumber(res.rows[0][0])
      })
    )
  }

  await Promise.allSettled(tasks)
  return data
}
