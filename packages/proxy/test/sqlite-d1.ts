/** Minimal in-memory Cloudflare D1 shim backed by Node's built-in node:sqlite. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

const MIGRATION_SQL = readFileSync(join(import.meta.dirname, '../migrations/0001_init.sql'), 'utf8')

function normalizeParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') {
    return value
  }
  if (value instanceof Uint8Array) return value
  return String(value)
}

class SqliteD1Statement {
  readonly db: DatabaseSync
  readonly sql: string
  readonly params: SQLInputValue[]

  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.db = db
    this.sql = sql
    this.params = params
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1Statement(
      this.db,
      this.sql,
      values.map(normalizeParam),
    ) as unknown as D1PreparedStatement
  }

  private execAll<T = Record<string, unknown>>(): D1Result<T> {
    const stmt = this.db.prepare(this.sql)
    const rows = stmt.all(...this.params) as T[]
    return {
      results: rows,
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: rows.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      },
    }
  }

  private execRun<T = Record<string, unknown>>(): D1Result<T> {
    const stmt = this.db.prepare(this.sql)
    const info = stmt.run(...this.params)
    const changes = Number(info.changes ?? 0)
    return {
      results: [] as T[],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: changes,
        last_row_id: Number(info.lastInsertRowid ?? 0),
        changed_db: changes > 0,
        changes,
      },
    }
  }

  first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql)
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined
    if (!row) return Promise.resolve(null)
    if (colName) return Promise.resolve((row[colName] as T | undefined) ?? null)
    return Promise.resolve(row as T)
  }

  all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const trimmed = this.sql.trimStart().toUpperCase()
    if (
      trimmed.startsWith('SELECT') ||
      trimmed.startsWith('WITH') ||
      trimmed.startsWith('PRAGMA')
    ) {
      return Promise.resolve(this.execAll<T>())
    }
    if (/\bRETURNING\b/i.test(this.sql)) {
      return Promise.resolve(this.execAll<T>())
    }
    return Promise.resolve(this.execRun<T>())
  }

  run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.all<T>()
  }

  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const stmt = this.db.prepare(this.sql)
    const rows = stmt.all(...this.params) as Record<string, unknown>[]
    if (rows.length === 0) return Promise.resolve([])
    const cols = Object.keys(rows[0]!)
    const values = rows.map((row) => cols.map((col) => row[col])) as T[]
    if (options?.columnNames) return Promise.resolve([cols as unknown as T, ...values])
    return Promise.resolve(values)
  }
}

export interface TestDb {
  raw: DatabaseSync
  d1: D1Database
}

export function createTestDb(): TestDb {
  const raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON;')
  raw.exec(MIGRATION_SQL)

  const d1 = {
    prepare(query: string) {
      return new SqliteD1Statement(raw, query) as unknown as D1PreparedStatement
    },
    exec(query: string): Promise<D1ExecResult> {
      raw.exec(query)
      return Promise.resolve({ count: 1, duration: 0 })
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      raw.exec('BEGIN IMMEDIATE')
      try {
        const out: D1Result<T>[] = []
        for (const stmt of statements) {
          out.push(await stmt.all<T>())
        }
        raw.exec('COMMIT')
        return out
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    },
    withSession() {
      return d1
    },
    dump(): Promise<ArrayBuffer> {
      return Promise.resolve(new ArrayBuffer(0))
    },
  } as unknown as D1Database

  return { raw, d1 }
}
