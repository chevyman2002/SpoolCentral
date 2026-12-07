import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const UTC_TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function formatUtcTimestamp(date = new Date()) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function compareSqlValues(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : (sa > sb ? 1 : 0);
}

function registerCustomFunctions(db) {
  db.function('NOW', () => formatUtcTimestamp(new Date()));
  db.function('DATABASE', () => 'main');
  db.function('IF', (cond, a, b) => (cond ? a : b));

  db.function('LEAST', { varargs: true }, (...args) => {
    const vals = args.filter(v => v !== null && v !== undefined);
    if (!vals.length) return null;
    return vals.reduce((best, cur) => (compareSqlValues(cur, best) < 0 ? cur : best));
  });

  db.function('GREATEST', { varargs: true }, (...args) => {
    const vals = args.filter(v => v !== null && v !== undefined);
    if (!vals.length) return null;
    return vals.reduce((best, cur) => (compareSqlValues(cur, best) > 0 ? cur : best));
  });

  db.function('CONCAT', { varargs: true }, (...args) => {
    if (args.some(a => a === null || a === undefined)) return null;
    return args.map(String).join('');
  });

  // SQLite evaluates `expr REGEXP pattern` as `regexp(pattern, expr)`
  db.function('regexp', (pattern, text) => {
    if (pattern === null || pattern === undefined || text === null || text === undefined) return 0;
    try {
      return new RegExp(String(pattern)).test(String(text)) ? 1 : 0;
    } catch {
      return 0;
    }
  });

  db.function('DATE_FORMAT', (val, fmt) => {
    if (val === null || val === undefined || fmt === null || fmt === undefined) return null;
    const s = String(val).trim();
    const d = UTC_TS_RE.test(s) ? new Date(s.replace(' ', 'T') + 'Z') : new Date(s);
    if (Number.isNaN(d.getTime())) return null;
    const pad = n => String(n).padStart(2, '0');
    return String(fmt)
      .replace(/%Y/g, String(d.getUTCFullYear()))
      .replace(/%m/g, pad(d.getUTCMonth() + 1))
      .replace(/%d/g, pad(d.getUTCDate()))
      .replace(/%H/g, pad(d.getUTCHours()))
      .replace(/%i/g, pad(d.getUTCMinutes()))
      .replace(/%s/g, pad(d.getUTCSeconds()));
  });
}

function normalizeParam(val) {
  if (val === undefined || val === null) return null;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : formatUtcTimestamp(val);
  }
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'bigint') return Number(val);
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) return val;
  if (typeof val === 'object') return JSON.stringify(val);
  return val;
}

function hydrateRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' && UTC_TS_RE.test(v)) {
      out[k] = new Date(v.replace(' ', 'T') + 'Z');
    } else if (typeof v === 'bigint') {
      out[k] = Number(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function wrapSqliteError(err) {
  if (!err) return err;
  const msg = String(err.message || '');
  const isDup = err.errcode === 2067 || err.errcode === 1555
    || /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(msg);
  if (isDup) {
    try {
      err.code = 'ER_DUP_ENTRY';
      err.errno = 1062;
      err.sqlMessage = msg;
      return err;
    } catch {
      const wrapped = new Error(msg);
      wrapped.code = 'ER_DUP_ENTRY';
      wrapped.errno = 1062;
      wrapped.sqlMessage = msg;
      wrapped.cause = err;
      return wrapped;
    }
  }
  return err;
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function splitTopLevelCommas(str) {
  const parts = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && str[i + 1] === "'") { i++; continue; }
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      if (inDouble && str[i + 1] === '"') { i++; continue; }
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(str.slice(start, i));
        start = i + 1;
      }
    }
  }
  parts.push(str.slice(start));
  return parts;
}

function findMatchingParen(str, openIdx) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && str[i + 1] === "'") { i++; continue; }
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      if (inDouble && str[i + 1] === '"') { i++; continue; }
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return -1;
}

function cleanColumnDdl(ddl) {
  return ddl
    .replace(/\b(?:BIGINT|INT|INTEGER)\s+(?:UNSIGNED\s+)?AUTO_INCREMENT\s+PRIMARY\s+KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
    .replace(/\bENUM\s*\([^)]*\)/gi, 'TEXT')
    .replace(/\bCOLLATE\s+[A-Za-z0-9_]+\b/gi, '')
    .replace(/\bON\s+UPDATE\s+CURRENT_TIMESTAMP(?:\(\d*\))?\b/gi, '')
    .replace(/\bUNSIGNED\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function translateCreateTable(sql) {
  const headerMatch = sql.match(/^\s*CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?`?([A-Za-z0-9_]+)`?\s*\(/i);
  if (!headerMatch) return { mainSql: sql, extraStatements: [] };

  const ifNotExists = headerMatch[1] ? 'IF NOT EXISTS ' : '';
  const tableName = headerMatch[2];
  const openIdx = sql.indexOf('(', headerMatch.index);
  const closeIdx = findMatchingParen(sql, openIdx);
  if (closeIdx === -1) return { mainSql: sql, extraStatements: [] };

  const body = sql.slice(openIdx + 1, closeIdx);
  const clauses = splitTopLevelCommas(body);
  const kept = [];
  const extraStatements = [];

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;

    // Standalone inline INDEX / KEY (not PRIMARY KEY, UNIQUE KEY, or FOREIGN KEY)
    const idxMatch = clause.match(/^(?:INDEX|KEY)\s+`?([A-Za-z0-9_]+)`?\s*\((.+)\)$/is);
    if (idxMatch) {
      const idxName = idxMatch[1];
      const cols = idxMatch[2].trim();
      extraStatements.push(`CREATE INDEX IF NOT EXISTS ${quoteIdent(idxName)} ON ${quoteIdent(tableName)} (${cols})`);
      continue;
    }

    // Inline UNIQUE KEY name (cols) -> UNIQUE (cols)
    const uqMatch = clause.match(/^UNIQUE\s+(?:KEY|INDEX)\s+`?[A-Za-z0-9_]+`?\s*\((.+)\)$/is);
    if (uqMatch) {
      kept.push(`UNIQUE (${uqMatch[1].trim()})`);
      continue;
    }

    kept.push(cleanColumnDdl(clause));
  }

  const mainSql = `CREATE TABLE ${ifNotExists}${quoteIdent(tableName)} (\n  ${kept.join(',\n  ')}\n)`;
  return { mainSql, extraStatements };
}

function translateAlterTable(sql) {
  const m = sql.match(/^\s*ALTER\s+TABLE\s+`?([A-Za-z0-9_]+)`?\s+([\s\S]+?)\s*;?\s*$/i);
  if (!m) return { mainSql: sql, extraStatements: [] };

  const table = m[1];
  const rest = m[2].trim();

  if (/^MODIFY\b/i.test(rest)) return { noop: true };
  if (/^ADD\s+CONSTRAINT\b/i.test(rest)) return { noop: true };

  const addUq = rest.match(/^ADD\s+UNIQUE\s+(?:KEY|INDEX)\s+`?([A-Za-z0-9_]+)`?\s*\(([\s\S]+)\)$/i);
  if (addUq) {
    return {
      mainSql: `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdent(addUq[1])} ON ${quoteIdent(table)} (${addUq[2].trim()})`,
      extraStatements: []
    };
  }

  const addIdx = rest.match(/^ADD\s+(?:INDEX|KEY)\s+`?([A-Za-z0-9_]+)`?\s*\(([\s\S]+)\)$/i);
  if (addIdx) {
    return {
      mainSql: `CREATE INDEX IF NOT EXISTS ${quoteIdent(addIdx[1])} ON ${quoteIdent(table)} (${addIdx[2].trim()})`,
      extraStatements: []
    };
  }

  const dropIdx = rest.match(/^DROP\s+(?:INDEX|KEY)\s+`?([A-Za-z0-9_]+)`?$/i);
  if (dropIdx) {
    return {
      mainSql: `DROP INDEX IF EXISTS ${quoteIdent(dropIdx[1])}`,
      extraStatements: []
    };
  }

  const addCol = rest.match(/^ADD\s+(?:COLUMN\s+)?`?([A-Za-z0-9_]+)`?\s+([\s\S]+)$/i);
  if (addCol) {
    const col = addCol[1];
    let ddl = cleanColumnDdl(addCol[2]);
    const extraStatements = [];
    if (/\bUNIQUE\b/i.test(ddl)) {
      ddl = ddl.replace(/\bUNIQUE\b/gi, '').replace(/\s+/g, ' ').trim();
      extraStatements.push(
        `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdent(`uq_${table}_${col}`)} ON ${quoteIdent(table)} (${quoteIdent(col)})`
      );
    }
    return {
      mainSql: `ALTER TABLE ${quoteIdent(table)} ADD COLUMN ${quoteIdent(col)} ${ddl}`,
      extraStatements
    };
  }

  return { mainSql: sql, extraStatements: [] };
}

const INTERVAL_UNIT_MAP = {
  DAY: 'days',
  DAYS: 'days',
  HOUR: 'hours',
  HOURS: 'hours',
  MINUTE: 'minutes',
  MINUTES: 'minutes',
  SECOND: 'seconds',
  SECONDS: 'seconds',
  MONTH: 'months',
  MONTHS: 'months',
  YEAR: 'years',
  YEARS: 'years'
};

function translateDateArith(sql) {
  let out = sql;
  const fnRe = /\b(DATE_SUB|DATE_ADD)\s*\(/i;
  let guard = 0;
  while (guard++ < 32) {
    const match = fnRe.exec(out);
    if (!match) break;
    const fnName = match[1].toUpperCase();
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findMatchingParen(out, openIdx);
    if (closeIdx === -1) break;

    const inner = out.slice(openIdx + 1, closeIdx);
    const args = splitTopLevelCommas(inner);
    if (args.length !== 2) break;

    const dateExpr = args[0].trim();
    const intervalSpec = args[1].trim();
    const intMatch = intervalSpec.match(/^INTERVAL\s+(\?|\d+(?:\.\d+)?)\s+([A-Za-z]+)$/i);
    if (!intMatch) break;

    const rawVal = intMatch[1];
    const unit = INTERVAL_UNIT_MAP[intMatch[2].toUpperCase()];
    if (!unit) break;

    const sign = fnName === 'DATE_SUB' ? '-' : '+';
    const modifier = rawVal === '?'
      ? `'${sign}' || CAST(? AS TEXT) || ' ${unit}'`
      : `'${sign}${rawVal} ${unit}'`;

    const replacement = `datetime(${dateExpr}, ${modifier})`;
    out = out.slice(0, match.index) + replacement + out.slice(closeIdx + 1);
  }
  return out;
}

function findKeywordOutsideQuotes(sql, regex) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && sql[i + 1] === "'") { i++; continue; }
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      if (inDouble && sql[i + 1] === '"') { i++; continue; }
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      regex.lastIndex = i;
      const m = regex.exec(sql);
      if (m && m.index === i) return m;
    }
  }
  return null;
}

function resolveConflictColumns(db, tableName, insertCols) {
  const lowerInsertSet = new Set(insertCols.map(c => c.toLowerCase()));
  const tableInfo = db.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`).all();
  const pkCols = tableInfo
    .filter(c => Number(c.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map(c => c.name);

  // 1. Prefer PRIMARY KEY when all PK columns are present in the INSERT column list
  if (pkCols.length > 0 && pkCols.every(c => lowerInsertSet.has(c.toLowerCase()))) {
    return pkCols;
  }

  // 2. Otherwise inspect UNIQUE indexes and pick one whose columns are all in the INSERT list
  const idxList = db.prepare(`PRAGMA index_list(${quoteIdent(tableName)})`).all();
  let firstUniqueCols = null;
  for (const idx of idxList) {
    if (!idx.unique) continue;
    const cols = db.prepare(`PRAGMA index_info(${quoteIdent(idx.name)})`)
      .all()
      .sort((a, b) => Number(a.seqno) - Number(b.seqno))
      .map(c => c.name)
      .filter(Boolean);
    if (!cols.length) continue;
    if (!firstUniqueCols) firstUniqueCols = cols;
    if (cols.every(c => lowerInsertSet.has(c.toLowerCase()))) {
      return cols;
    }
  }

  // 3. Fallback to PK, then first unique index
  if (pkCols.length > 0) return pkCols;
  if (firstUniqueCols) return firstUniqueCols;
  return [];
}

function translateOnDuplicateKeyUpdate(db, sql) {
  const odkuMatch = findKeywordOutsideQuotes(sql, /\bON\s+DUPLICATE\s+KEY\s+UPDATE\b/iy);
  if (!odkuMatch) return sql;

  const insertPart = sql.slice(0, odkuMatch.index).trimEnd();
  const updatePart = sql.slice(odkuMatch.index + odkuMatch[0].length).trimStart();

  const insMatch = insertPart.match(/^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+`?([A-Za-z0-9_]+)`?\s*(?:\(([^)]+)\))?/i);
  if (!insMatch) return sql;

  const tableName = insMatch[1];
  const insertCols = insMatch[2]
    ? insMatch[2].split(',').map(c => c.trim().replace(/^`|`$/g, '').replace(/^"|"$/g, '')).filter(Boolean)
    : [];

  const conflictCols = resolveConflictColumns(db, tableName, insertCols);
  if (!conflictCols.length) return sql;

  const translatedUpdate = updatePart.replace(/\bVALUES\s*\(\s*`?([A-Za-z0-9_]+)`?\s*\)/gi, 'excluded.$1');
  return `${insertPart} ON CONFLICT (${conflictCols.map(quoteIdent).join(', ')}) DO UPDATE SET ${translatedUpdate}`;
}

function extractInformationSchemaCriteria(sql, params) {
  const criteria = {};
  let paramIdx = 0;
  let inSingle = false;

  // Map every `?` character position to its parameter index
  const qIndexAt = new Map();
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") { i++; continue; }
      inSingle = !inSingle;
    } else if (!inSingle && ch === '?') {
      qIndexAt.set(i, paramIdx++);
    }
  }

  const eqRe = /\b(table_name|column_name|index_name|constraint_name|non_unique)\s*=\s*(\?|'([^']*)'|(\d+))/gi;
  let m;
  while ((m = eqRe.exec(sql)) !== null) {
    const key = m[1].toLowerCase();
    const rawVal = m[2];
    if (rawVal === '?') {
      const qPos = m.index + m[0].lastIndexOf('?');
      const pIdx = qIndexAt.get(qPos);
      criteria[key] = pIdx !== undefined ? params[pIdx] : undefined;
    } else if (m[3] !== undefined) {
      criteria[key] = m[3];
    } else if (m[4] !== undefined) {
      criteria[key] = Number(m[4]);
    }
  }

  return criteria;
}

function tableExistsInSqlite(db, tableName) {
  if (!tableName) return false;
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND LOWER(name) = LOWER(?) LIMIT 1")
    .get(String(tableName));
  return row ? row.name : null;
}

function handleInformationSchema(db, sql, params) {
  const m = sql.match(/\bFROM\s+information_schema\.(columns|tables|statistics|table_constraints)\b/i);
  if (!m) return null;

  const target = m[1].toLowerCase();
  const criteria = extractInformationSchemaCriteria(sql, params);

  if (target === 'table_constraints') {
    // Foreign keys are declared inline in CREATE TABLE; skip MariaDB-only ALTER TABLE ADD CONSTRAINT
    return [[{ 1: 1 }], []];
  }

  if (target === 'tables') {
    const actualName = tableExistsInSqlite(db, criteria.table_name);
    return actualName ? [[{ 1: 1 }], []] : [[], []];
  }

  if (target === 'columns') {
    const actualName = tableExistsInSqlite(db, criteria.table_name);
    if (!actualName) return [[], []];
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(actualName)})`).all();
    const filtered = criteria.column_name
      ? cols.filter(c => String(c.name).toLowerCase() === String(criteria.column_name).toLowerCase())
      : cols;
    if (!filtered.length) return [[], []];

    const wantsMetadata = /\b(column_type|is_nullable|column_default)\b/i.test(sql);
    if (!wantsMetadata) {
      return [filtered.map(() => ({ 1: 1 })), []];
    }
    return [
      filtered.map(c => ({
        column_type: c.type || '',
        is_nullable: c.notnull ? 'NO' : 'YES',
        column_default: c.dflt_value !== null && c.dflt_value !== undefined
          ? String(c.dflt_value).replace(/^'(.*)'$/, '$1')
          : null
      })),
      []
    ];
  }

  if (target === 'statistics') {
    const actualName = tableExistsInSqlite(db, criteria.table_name);
    if (!actualName) return [[], []];

    const excludePrimary = /index_name\s*(?:<>|!=)\s*'PRIMARY'/i.test(sql);
    const onlyUnique = criteria.non_unique === 0 || /\bnon_unique\s*=\s*0\b/i.test(sql);
    const idxList = db.prepare(`PRAGMA index_list(${quoteIdent(actualName)})`).all();
    const matched = [];
    const seenNames = new Set();

    for (const idx of idxList) {
      if (excludePrimary && idx.origin === 'pk') continue;
      if (onlyUnique && !idx.unique) continue;
      if (criteria.index_name && String(idx.name).toLowerCase() !== String(criteria.index_name).toLowerCase()) {
        continue;
      }
      if (criteria.column_name) {
        const idxCols = db.prepare(`PRAGMA index_info(${quoteIdent(idx.name)})`).all();
        const hasCol = idxCols.some(c => c.name && String(c.name).toLowerCase() === String(criteria.column_name).toLowerCase());
        if (!hasCol) continue;
      }
      if (!seenNames.has(idx.name)) {
        seenNames.add(idx.name);
        matched.push({ index_name: idx.name });
      }
    }

    // INTEGER PRIMARY KEY does not appear in PRAGMA index_list; check table_info when looking for unique column
    if (criteria.column_name && !excludePrimary && onlyUnique && !criteria.index_name) {
      const cols = db.prepare(`PRAGMA table_info(${quoteIdent(actualName)})`).all();
      const pkCols = cols.filter(c => Number(c.pk) > 0);
      if (pkCols.length === 1 && String(pkCols[0].name).toLowerCase() === String(criteria.column_name).toLowerCase()) {
        if (!seenNames.has('PRIMARY')) {
          seenNames.add('PRIMARY');
          matched.push({ index_name: 'PRIMARY' });
        }
      }
    }

    if (!matched.length) return [[], []];
    const wantsIndexName = /\bSELECT\s+(?:DISTINCT\s+)?index_name\b/i.test(sql);
    return [wantsIndexName ? matched : [{ 1: 1 }], []];
  }

  return null;
}

function translateDmlSql(db, rawSql) {
  let sql = rawSql.trim();
  // Strip trailing FOR UPDATE / FOR SHARE
  sql = sql.replace(/\s+FOR\s+(?:UPDATE|SHARE)(?:\s+(?:NOWAIT|SKIP\s+LOCKED))?\s*;?\s*$/i, '');
  // INSERT IGNORE INTO -> INSERT OR IGNORE INTO
  sql = sql.replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');
  // DATE_SUB / DATE_ADD -> SQLite datetime(...)
  sql = translateDateArith(sql);
  // CAST(x AS UNSIGNED|SIGNED) -> CAST(x AS INTEGER)
  sql = sql.replace(/\bAS\s+(?:UNSIGNED|SIGNED)(?:\s+INTEGER)?\b/gi, 'AS INTEGER');
  // SUBSTRING(...) -> SUBSTR(...)
  sql = sql.replace(/\bSUBSTRING\s*\(/gi, 'SUBSTR(');
  // ON DUPLICATE KEY UPDATE -> ON CONFLICT (...) DO UPDATE SET ...
  if (/\bON\s+DUPLICATE\s+KEY\s+UPDATE\b/i.test(sql)) {
    sql = translateOnDuplicateKeyUpdate(db, sql);
  }
  return sql;
}

function isReadQuery(sql) {
  const cleaned = sql
    .replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '')
    .trimStart();
  return /^(?:SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(cleaned);
}

export function createSqlitePool(dbPath = './data/spoolcentral.db') {
  const rawPath = String(dbPath || './data/spoolcentral.db').trim() || './data/spoolcentral.db';
  const isMemory = rawPath === ':memory:' || rawPath.startsWith('file:');
  const resolvedPath = isMemory ? rawPath : path.resolve(rawPath);

  if (!isMemory) {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  registerCustomFunctions(db);

  let closed = false;
  let connLocked = false;
  const connWaiters = [];

  function acquireConnLock() {
    if (!connLocked) {
      connLocked = true;
      return Promise.resolve();
    }
    return new Promise(resolve => connWaiters.push(resolve));
  }

  function releaseConnLock() {
    if (connWaiters.length > 0) {
      const next = connWaiters.shift();
      next();
    } else {
      connLocked = false;
    }
  }

  function runQuerySync(sql, params = []) {
    if (closed) throw new Error('SQLite pool has been closed');
    const rawSql = String(sql || '').trim();
    const paramArr = Array.isArray(params) ? params : (params == null ? [] : [params]);

    // 1. information_schema emulation
    if (/\binformation_schema\./i.test(rawSql)) {
      const infoRes = handleInformationSchema(db, rawSql, paramArr);
      if (infoRes !== null) return infoRes;
    }

    // 2. DDL statements: CREATE TABLE / ALTER TABLE
    if (/^\s*CREATE\s+TABLE\b/i.test(rawSql)) {
      const { mainSql, extraStatements } = translateCreateTable(rawSql);
      try {
        db.exec(mainSql);
        for (const extra of extraStatements) db.exec(extra);
        return [{ affectedRows: 0, insertId: 0, changedRows: 0 }, undefined];
      } catch (err) {
        throw wrapSqliteError(err);
      }
    }

    if (/^\s*ALTER\s+TABLE\b/i.test(rawSql)) {
      const translated = translateAlterTable(rawSql);
      if (translated.noop) {
        return [{ affectedRows: 0, insertId: 0, changedRows: 0 }, undefined];
      }
      try {
        db.exec(translated.mainSql);
        for (const extra of translated.extraStatements || []) db.exec(extra);
        return [{ affectedRows: 0, insertId: 0, changedRows: 0 }, undefined];
      } catch (err) {
        throw wrapSqliteError(err);
      }
    }

    // 3. Standard DML / SELECT / DROP / etc.
    const translatedSql = translateDmlSql(db, rawSql);
    const normalizedParams = paramArr.map(normalizeParam);

    try {
      const stmt = db.prepare(translatedSql);
      if (isReadQuery(translatedSql)) {
        const rows = stmt.all(...normalizedParams).map(hydrateRow);
        return [rows, []];
      }
      const res = stmt.run(...normalizedParams);
      const changes = Number(res?.changes || 0);
      const insertId = Number(res?.lastInsertRowid || 0);
      return [{ affectedRows: changes, insertId, changedRows: changes }, undefined];
    } catch (err) {
      throw wrapSqliteError(err);
    }
  }

  async function query(sql, params = []) {
    return runQuerySync(sql, params);
  }

  async function execute(sql, params = []) {
    return runQuerySync(sql, params);
  }

  async function getConnection() {
    await acquireConnLock();
    let released = false;
    let txDepth = 0;

    return {
      async query(sql, params = []) {
        if (released) throw new Error('Connection already released');
        return runQuerySync(sql, params);
      },
      async execute(sql, params = []) {
        if (released) throw new Error('Connection already released');
        return runQuerySync(sql, params);
      },
      async beginTransaction() {
        if (released) throw new Error('Connection already released');
        if (txDepth === 0) {
          db.exec('BEGIN IMMEDIATE');
        } else {
          db.exec(`SAVEPOINT sp_tx_${txDepth}`);
        }
        txDepth++;
      },
      async commit() {
        if (released) throw new Error('Connection already released');
        if (txDepth <= 0) return;
        txDepth--;
        if (txDepth === 0) {
          db.exec('COMMIT');
        } else {
          db.exec(`RELEASE SAVEPOINT sp_tx_${txDepth}`);
        }
      },
      async rollback() {
        if (released) return;
        if (txDepth <= 0) return;
        txDepth--;
        try {
          if (txDepth === 0) {
            db.exec('ROLLBACK');
          } else {
            db.exec(`ROLLBACK TO SAVEPOINT sp_tx_${txDepth}`);
            db.exec(`RELEASE SAVEPOINT sp_tx_${txDepth}`);
          }
        } catch {
          txDepth = 0;
        }
      },
      release() {
        if (released) return;
        if (txDepth > 0) {
          try { db.exec('ROLLBACK'); } catch { /* ignore */ }
          txDepth = 0;
        }
        released = true;
        releaseConnLock();
      }
    };
  }

  async function end() {
    if (!closed) {
      closed = true;
      db.close();
    }
  }

  return {
    query,
    execute,
    getConnection,
    end,
    dbClient: 'sqlite',
    dbPath: resolvedPath
  };
}
