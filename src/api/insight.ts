import axios from 'axios'
import editorAPI from '@/api/editor'

export interface InsightSqlResultRows {
  columns: string[]
  rows: unknown[][]
}

function extractTextPayload(res: unknown): string {
  if (typeof res === 'string') return res
  const data = (res as { data?: unknown })?.data
  return typeof data === 'string' ? data : ''
}

export async function fetchInsightDirectMetrics(timeout = 8000): Promise<string> {
  const res: unknown = await axios.get('/metrics', {
    suppressErrorToast: true,
    responseType: 'text',
    timeout,
  })
  return extractTextPayload(res)
}

export async function fetchInsightRunningConfig(timeout = 5000): Promise<string> {
  const res: unknown = await axios.get('/config', {
    suppressErrorToast: true,
    responseType: 'text',
    timeout,
  })
  return extractTextPayload(res)
}

const TRANSIENT_ERROR_PATTERN =
  /status code 5\d\d|http 5\d\d|500|502|503|504|bad gateway|service unavailable|internal error|timeout|timed out|econnaborted|econnrefused|econnreset|network error|request error|failed to ask leader|unavailable|channel closed|broken pipe|upstream error|metasrv/i

const UNSUPPORTED_SQL_PATTERN =
  /table .*not found|doesn'?t exist|unknown table|unsupported|not supported|unimplemented|no field named|column .*not found/i

export function extractInsightErrorMessage(err: unknown): string {
  if (!err) return ''
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message || ''
  const obj = err as { error?: unknown; message?: unknown; response?: { status?: number; data?: { error?: unknown } } }
  const parts: string[] = []
  if (obj.response?.status) parts.push(`HTTP ${obj.response.status}`)
  if (typeof obj.response?.data?.error === 'string') parts.push(obj.response.data.error)
  if (typeof obj.error === 'string') parts.push(obj.error)
  if (typeof obj.message === 'string') parts.push(obj.message)
  return parts.join(' ').trim()
}

export function isUnsupportedSqlError(err: unknown): boolean {
  const msg = extractInsightErrorMessage(err)
  if (!msg || TRANSIENT_ERROR_PATTERN.test(msg)) return false
  return UNSUPPORTED_SQL_PATTERN.test(msg)
}

export async function runInsightSQL(
  sql: string,
  timeout = 5000
): Promise<{ ok: boolean; data: InsightSqlResultRows | null; unsupported?: boolean }> {
  try {
    const res = await editorAPI.runSQL(sql, undefined, { suppressErrorToast: true, timeout })
    const records = res?.output?.[0]?.records
    if (!records?.schema?.column_schemas || !Array.isArray(records.rows)) {
      return { ok: true, data: null }
    }
    const columns = records.schema.column_schemas.map((c: { name: string }) => c.name.toLowerCase())
    return { ok: true, data: { columns, rows: records.rows } }
  } catch (err) {
    return { ok: false, data: null, unsupported: isUnsupportedSqlError(err) }
  }
}
