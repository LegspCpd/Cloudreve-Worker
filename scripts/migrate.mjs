#!/usr/bin/env node
/**
 * 把 migrations/*.sql 按顺序应用到数据库（Neon HTTP 或任意 PostgreSQL）。
 *
 * 用法：
 *   node scripts/migrate.mjs
 *   DATABASE_URL="postgresql://..." node scripts/migrate.mjs
 *
 * 连接串读取顺序：环境变量 DATABASE_URL → POSTGRES_URL → 当前目录的 .dev.vars。
 *
 * 实现说明：Neon 的 HTTP 端点一次只接受一条语句，所以这里先把 SQL 文件
 * 拆成独立语句再逐条执行。切分用的是 src/lib/sql-split.mjs 的词法状态机
 * （识别 $$ dollar-quote / 引号 / 注释）—— 旧版朴素 split(';') 曾把 0010
 * 的 PL/pgSQL 函数体拦腰截断（2026-09-21 生产事故），别再改回去。
 * 新增含 dollar-quote 的迁移时无需改这里，跑 test:db-schema 回归即可。
 *
 * 已应用的迁移记在 `schema_migrations`（0023 建立，与运行时 provision
 * 共用同一张账本）：已记录的跳过，未记录的执行后写入一行。这样对存量库
 * 重复运行是安全的，也不会重放 0001 的 DROP/ADD CONSTRAINT 去加一次表锁。
 *
 * Neon 1.x: the returned function can only be used as a tagged template
 * (`sql\`...\``); conventional calls throw. Use `sql.query(text, params)` for
 * plain SQL strings (available since 1.x; the old 0.10.x note is obsolete).
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import postgres from 'postgres';
import { splitStatements } from '../src/lib/sql-split.mjs';
import {
  defaultPgSsl,
  explicitProvider,
  normalizeDbUrl,
  providerOfUrl,
} from '../src/lib/db-url.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

/** 读取 .dev.vars（本机）→ KEY=VALUE 映射；环境变量优先。 */
function loadDevVars() {
  const out = {};
  const devVars = join(root, '.dev.vars');
  if (!existsSync(devVars)) return out;
  for (const line of readFileSync(devVars, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function loadDatabaseUrl() {
  const dev = loadDevVars();
  return normalizeDbUrl(
    process.env.DATABASE_URL || process.env.POSTGRES_URL || dev.DATABASE_URL || dev.POSTGRES_URL || '',
  );
}

/** 与 Worker 同一套规则：显式 DB_PROVIDER > 连接串域名。 */
function loadProvider(url) {
  const dev = loadDevVars();
  return explicitProvider(process.env.DB_PROVIDER || dev.DB_PROVIDER) ?? providerOfUrl(url);
}

/** postgres.js options shared with the Worker adapter (see src/db/pgSql.ts). */
function pgOptions(url) {
  const ssl = defaultPgSsl(url);
  return {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 15,
    prepare: false,
    fetch_types: false,
    ...(ssl ? { ssl } : {}),
    onnotice: () => {},
  };
}

/**
 * 按驱动创建 `exec(text, params)` + `end()`：两边都是一次执行一条语句。
 * `end()` 必须调用：postgres.js 的 socket 会让 Node 进程挂到 idle_timeout。
 */
function makeExec(url, provider) {
  if (provider === 'neon') {
    const sql = neon(url);
    return {
      exec: (text, params = []) => sql.query(text, params),
      end: async () => {},
    };
  }
  const pg = postgres(url, pgOptions(url));
  return {
    exec: (text, params = []) => pg.unsafe(text, params),
    end: () => pg.end({ timeout: 5 }),
  };
}

async function main() {
  const databaseUrl = loadDatabaseUrl();
  if (!databaseUrl) {
    console.error(
      'ERROR: DATABASE_URL is not set.\n' +
        'Set it in the environment, or create edge/.dev.vars with:\n' +
        '  DATABASE_URL="postgresql://user:pass@ep-xxx.aws.neon.tech/cloudreve?sslmode=require"',
    );
    process.exit(1);
  }
  if (!/^postgres(?:ql)?:/i.test(databaseUrl)) {
    console.error(
      `ERROR: unsupported database URL scheme in "${databaseUrl.slice(0, 12)}…". ` +
        'Only postgresql:// (or postgres://) connection strings are supported; ' +
        'for Prisma Postgres use the pooled.db.prisma.io / db.prisma.io URL, not prisma+postgres://.',
    );
    process.exit(1);
  }

  const provider = loadProvider(databaseUrl);
  const { exec, end } = makeExec(databaseUrl, provider);
  console.log(`  驱动：${provider}`);
  try {
    // Ledger table is created by migration 0023 as well; creating it upfront
    // lets the CLI skip already-applied files on existing databases.
    await exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (' +
        'name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
    const appliedRows = await exec('SELECT name FROM schema_migrations');
    const applied = new Set(appliedRows.map((r) => String(r.name)));

    const migrationsDir = join(root, 'migrations');
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    if (files.length === 0) {
      throw new Error('No .sql files found in migrations/');
    }

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`\n>>> ${file} (already applied, skipped)`);
        continue;
      }
      const content = readFileSync(join(migrationsDir, file), 'utf8');
      const statements = splitStatements(content);
      console.log(`\n>>> ${file} (${statements.length} statements)`);

      let index = 0;
      for (const statement of statements) {
        index += 1;
        const preview = statement.replace(/\s+/g, ' ').slice(0, 70);
        try {
          await exec(statement);
          console.log(`    [${index}/${statements.length}] OK  ${preview}`);
        } catch (err) {
          console.error(`    [${index}/${statements.length}] FAIL ${preview}`);
          throw new Error(err instanceof Error ? err.message : String(err));
        }
      }
      await exec(
        'INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING',
        [file],
      );
    }
  } finally {
    await end().catch(() => {});
  }

  console.log('\nMigration completed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
