'use strict';
/**
 * Подключение к MS SQL Server (Windows-аутентификация через ODBC).
 * Пул соединений создаётся при первом обращении и затем переиспользуется.
 */
require('dotenv').config();

const cfg = {
  server: process.env.DB_SERVER || 'localhost',
  database: process.env.DB_NAME || 'BankDataBase',
  driver: process.env.DB_DRIVER || 'ODBC Driver 17 for SQL Server',
};

let sql = null;
let poolPromise = null;

function loadSql() {
  if (!sql) {
    try {
      sql = require('mssql/msnodesqlv8');
    } catch (err) {
      const e = new Error(
        'Не удалось загрузить драйвер msnodesqlv8. Выполните «npm install» (см. README).'
      );
      e.dbUnavailable = true;
      throw e;
    }
  }
  return sql;
}

function connectionString() {
  return (
    `Driver={${cfg.driver}};Server=${cfg.server};Database=${cfg.database};` +
    'Trusted_Connection=yes;TrustServerCertificate=yes;'
  );
}

/** Возвращает общий пул соединений. */
function getPool() {
  if (!poolPromise) {
    const mssql = loadSql();
    const pool = new mssql.ConnectionPool({ connectionString: connectionString() });
    poolPromise = pool.connect().catch((err) => {
      poolPromise = null; // при следующем запросе попробуем подключиться снова
      const e = new Error(`Нет подключения к базе данных: ${err.message}`);
      e.dbUnavailable = true;
      throw e;
    });
  }
  return poolPromise;
}

/**
 * Выполняет SQL-запрос с именованными параметрами и возвращает массив строк.
 *   await query('SELECT * FROM Client WHERE ClientID = @id', { id: 5 });
 */
async function query(text, params = {}) {
  const pool = await getPool();
  const request = pool.request();
  for (const [name, value] of Object.entries(params)) {
    request.input(name, value);
  }
  const result = await request.query(text);
  return result.recordset || [];
}

/**
 * Выполняет несколько запросов в одной SQL-транзакции: если внутри возникает
 * ошибка, все изменения отменяются (ROLLBACK), иначе фиксируются (COMMIT).
 *   await withTransaction(async (q) => {
 *     await q('UPDATE ...', { ... });
 *     await q('INSERT ...', { ... });
 *   });
 */
async function withTransaction(work) {
  const mssql = loadSql();
  const pool = await getPool();
  const tx = new mssql.Transaction(pool);
  await tx.begin();

  const q = async (text, params = {}) => {
    const request = new mssql.Request(tx);
    for (const [name, value] of Object.entries(params)) {
      request.input(name, value);
    }
    const result = await request.query(text);
    return result.recordset || [];
  };

  try {
    const out = await work(q);
    await tx.commit();
    return out;
  } catch (err) {
    try {
      await tx.rollback();
    } catch (_) {
      /* транзакция уже отменена сервером */
    }
    throw err;
  }
}

module.exports = {
  query,
  withTransaction,
  getPool,
  get sql() {
    return loadSql();
  },
  cfg,
};
