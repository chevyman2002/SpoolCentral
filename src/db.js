import './secrets.js';

export const DB_CLIENT = String(process.env.DB_CLIENT || 'mariadb').trim().toLowerCase() === 'sqlite'
  ? 'sqlite'
  : 'mariadb';

let pool;
if (DB_CLIENT === 'sqlite') {
  const { createSqlitePool } = await import('./db-sqlite.js');
  pool = createSqlitePool(process.env.SQLITE_PATH || './data/spoolcentral.db');
} else {
  const { default: mysql } = await import('mysql2/promise');
  pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'spoolcentral_db',
    waitForConnections: true,
    connectionLimit: 10,
    decimalNumbers: true
  });
}

export { pool };
