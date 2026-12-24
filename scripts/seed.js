'use strict';
/**
 * Стартовые данные: банк, типы счетов банка, по одному сотруднику каждой роли
 * и демо-клиент.
 */
const bcrypt = require('bcryptjs');
const { query, getPool } = require('../db');

const DEMO_PASSWORD = 'bank123';

const EMPLOYEES = [
  { login: 'operator', last: 'Смирнова', first: 'Анна', middle: 'Сергеевна', role: 'Операционист' },
  { login: 'credit', last: 'Кузнецов', first: 'Дмитрий', middle: 'Олегович', role: 'Кредитный специалист' },
  { login: 'analyst', last: 'Орлова', first: 'Мария', middle: 'Игоревна', role: 'Аналитик' },
  { login: 'admin', last: 'Попов', first: 'Алексей', middle: 'Николаевич', role: 'Администратор системы' },
];

async function main() {
  const pool = await getPool();
  const hash = bcrypt.hashSync(DEMO_PASSWORD, 10);

  // 1. Банк
  const BIC = '044500001';
  let bank = await query('SELECT BankID FROM Bank WHERE BIC = @bic', { bic: BIC });
  if (!bank.length) {
    await query('INSERT INTO Bank (Name, BIC, Address) VALUES (@name, @bic, @address)', {
      name: 'Учебный банк',
      bic: BIC,
      address: 'Санкт-Петербург, ул. Большая Морская, 67',
    });
    bank = await query('SELECT BankID FROM Bank WHERE BIC = @bic', { bic: BIC });
    console.log('Создан банк «Учебный банк»');
  }
  const bankId = bank[0].BankID;

  // 2. Все типы счетов предлагаются этим банком
  await query(
    `INSERT INTO BankAccountType (BankID, AccountTypeID)
     SELECT @bankId, t.AccountTypeID FROM AccountType t
      WHERE NOT EXISTS (SELECT 1 FROM BankAccountType b
                         WHERE b.BankID = @bankId AND b.AccountTypeID = t.AccountTypeID)`,
    { bankId }
  );

  // 2а. Учебные курсы валют (нужны для переводов между счетами в разных валютах)
  for (const [currency, rate] of [['USD', 90.0], ['EUR', 98.0]]) {
    await query(
      `IF NOT EXISTS (SELECT 1 FROM ExchangeRate WHERE Currency = @currency)
         INSERT INTO ExchangeRate (Currency, RateToRub) VALUES (@currency, @rate)`,
      { currency, rate }
    );
  }

  // 3. Сотрудники
  for (const e of EMPLOYEES) {
    const exists = await query('SELECT 1 AS x FROM Employee WHERE Login = @login', { login: e.login });
    if (exists.length) continue;
    await query(
      `INSERT INTO Employee (LastName, FirstName, MiddleName, RoleID, Login, PasswordHash)
       VALUES (@last, @first, @middle,
               (SELECT RoleID FROM Role WHERE Name = @role), @login, @hash)`,
      { ...e, hash }
    );
    console.log(`Создан сотрудник: ${e.login} (${e.role})`);
  }

  // 4. Демо-клиент
  const cl = await query('SELECT 1 AS x FROM Client WHERE Login = @login', { login: 'client1' });
  if (!cl.length) {
    await query(
      `INSERT INTO Client (LastName, FirstName, MiddleName, BirthDate, Passport, Phone, Email, Login, PasswordHash)
       VALUES (N'Иванов', N'Иван', N'Иванович', '1995-05-15', N'4010 123456',
               N'+7 900 123-45-67', N'ivanov@example.com', N'client1', @hash)`,
      { hash }
    );
    console.log('Создан демо-клиент: client1');
  }

  console.log('\nГотово. Пароль всех демо-учётных записей:', DEMO_PASSWORD);
  console.log('Логины: operator, credit, analyst, admin (сотрудники), client1 (клиент)');
  await pool.close();
}

main().catch((err) => {
  console.error('Ошибка:', err.message);
  process.exit(1);
});
