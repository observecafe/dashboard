import axios from 'axios'
import editorAPI from '@/api/editor'

const PROM_BASE = '/v1/prometheus/api/v1'

export interface InsightPromVectorSample {
  metric: Record<string, string>
  value: [number, string]
}

export interface InsightPromMatrixSeries {
  metric: Record<string, string>
  values: Array<[number, string]>
}

export interface InsightSqlResultRows {
  columns: string[]
  rows: unknown[][]
}

function extractTextPayload(res: unknown): string {
  if (typeof res === 'string') return res
  const data = (res as { data?: unknown })?.data
  return typeof data === 'string' ? data : ''
}

export async function queryInsightPromInstant(
  query: string,
  db: string,
  timeout = 6000
): Promise<InsightPromVectorSample[]> {
  const res: any = await axios.get(`${PROM_BASE}/query`, {
    suppressErrorToast: true,
    timeout,
    params: { query, db },
  })
  if (res?.status === 'error' || res?.data?.status === 'error') {
    throw new Error(res?.error || res?.data?.error || 'PromQL query error')
  }
  const result = res?.data?.result ?? res?.result
  return Array.isArray(result) ? result : []
}

export async function queryInsightPromRange(
  query: string,
  startSec: number,
  endSec: number,
  stepSec: number,
  db: string,
  timeout = 8000
): Promise<InsightPromMatrixSeries[]> {
  const res: any = await axios.get(`${PROM_BASE}/query_range`, {
    suppressErrorToast: true,
    timeout,
    params: {
      query,
      start: String(startSec),
      end: String(endSec),
      step: String(stepSec),
      db,
    },
  })
  const result = res?.data?.result ?? res?.result
  return Array.isArray(result) ? result : []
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

export async function runInsightSQL(
  sql: string,
  timeout = 5000
): Promise<{ ok: boolean; data: InsightSqlResultRows | null }> {
  try {
    const res = await editorAPI.runSQL(sql, undefined, { suppressErrorToast: true, timeout })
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
