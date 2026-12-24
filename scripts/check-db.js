'use strict';
/** Проверка подключения к БД и наличия таблиц */
const { query, getPool, cfg } = require('../db');

async function main() {
  console.log(`Сервер: ${cfg.server}, база: ${cfg.database}, драйвер: ${cfg.driver}`);
  const pool = await getPool();

  const who = await query('SELECT SUSER_SNAME() AS userName, DB_NAME() AS dbName');
  console.log(`Подключено как ${who[0].userName}, база ${who[0].dbName}\n`);

  const tables = ['Bank', 'AccountType', 'BankAccountType', 'Role', 'Employee', 'Client',
                  'BankAccount', 'BankCard', 'BankOperation', 'Credit', 'Deposit'];
  for (const t of tables) {
    const r = await query(`SELECT COUNT(*) AS n FROM ${t}`);
    console.log(`${t.padEnd(16)} строк: ${r[0].n}`);
  }
  await pool.close();
}

main().catch((err) => {
  console.error('Ошибка:', err.message);
  process.exit(1);
});
