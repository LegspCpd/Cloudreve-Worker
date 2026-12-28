// Always use a dedicated database on loopback. Never read a production URL.
import postgres from 'postgres';
import { randomUUID } from 'node:crypto';

export async function withLocalDatabase(check) {
  const options = {
    host: '127.0.0.1', port: Number(process.env.PGPORT || 5432),
    username: 'postgres', max: 8, connect_timeout: 3, onnotice: () => {},
  };
  const name = 'cre_test_' + randomUUID().replaceAll('-', '');
  const admin = postgres({ ...options, database: 'postgres' });
  try {
    try {
      await admin`SELECT 1`;
    } catch (error) {
      if (process.env.REQUIRE_PG === '1') throw error;
      console.log('skip: local PostgreSQL is unavailable');
      return;
    }
    // Only enter cleanup after successful creation. Never drop a pre-existing DB.
    await admin`CREATE DATABASE ${admin(name)}`;
    const db = postgres({ ...options, database: name });
    try {
      await check(db);
    } finally {
      await db.end({ timeout: 5 });
      await admin`DROP DATABASE ${admin(name)}`;
    }
  } finally {
    await admin.end();
  }
}
