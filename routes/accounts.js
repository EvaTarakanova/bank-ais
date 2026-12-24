'use strict';
/** Модуль 2. Счета: открытие, блокировка, закрытие. */
const crypto = require('crypto');
const express = require('express');
const { query } = require('../db');
const { ROLES, requireRole } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const ops = require('../services/operations');
const { HttpError, asyncHandler, parseId, likePattern } = require('../services/errors');

const router = express.Router();
const READ = requireRole(ROLES.OPERATOR, ROLES.CREDIT);
const WRITE = requireRole(ROLES.OPERATOR);

const STATUSES = ['Открыт', 'Заблокирован', 'Закрыт'];
const CURRENCY_CODES = { RUB: '810', USD: '840', EUR: '978' };

// учебная нумерация: 5 цифр балансового счёта + 3 цифры валюты + 0 + 0000 + 7 цифр номера
const BALANCE_PREFIX = { Дебетовый: '40817', Накопительный: '40817', Депозитный: '42301', Кредитный: '45506' };

const ACCOUNT_SELECT = `
  SELECT a.AccountID AS id, a.AccountNumber AS accountNumber, a.ClientID AS clientId,
         CONCAT(c.LastName, N' ', c.FirstName, N' ', ISNULL(c.MiddleName, N'')) AS clientName,
         a.AccountTypeID AS accountTypeId, t.Name AS typeName, b.Name AS bankName,
         a.Currency AS currency, a.Balance AS balance,
         a.OpenDate AS openDate, a.CloseDate AS closeDate, a.Status AS status
    FROM BankAccount a
    JOIN Client c      ON c.ClientID = a.ClientID
    JOIN AccountType t ON t.AccountTypeID = a.AccountTypeID
    JOIN Bank b        ON b.BankID = a.BankID`;

async function getBankId() {
  const r = await query('SELECT TOP 1 BankID FROM Bank ORDER BY BankID');
  if (!r.length) throw new HttpError(500, 'В базе нет банка. Выполните «npm run seed».');
  return r[0].BankID;
}

async function getAccount(id) {
  const r = await query(ACCOUNT_SELECT + ' WHERE a.AccountID = @id', { id });
  return r[0] || null;
}

function generateNumber(typeName, currency) {
  const prefix = BALANCE_PREFIX[typeName] || '40817';
  const serial = String(crypto.randomInt(0, 10000000)).padStart(7, '0');
  return prefix + CURRENCY_CODES[currency] + '0' + '0000' + serial;
}

/* ---------- маршруты ---------- */

// типы счетов, которые предлагает банк (для формы открытия счёта)
router.get('/types', READ, asyncHandler(async (req, res) => {
  const bankId = await getBankId();
  const types = await query(
    `SELECT t.AccountTypeID AS id, t.Name AS name, t.Description AS description
       FROM BankAccountType bt JOIN AccountType t ON t.AccountTypeID = bt.AccountTypeID
      WHERE bt.BankID = @bankId ORDER BY t.AccountTypeID`,
    { bankId }
  );
  res.json({ types, currencies: Object.keys(CURRENCY_CODES) });
}));

router.get('/', READ, asyncHandler(async (req, res) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '');
  const clientId = Number(req.query.clientId);
  const params = {};
  const where = [];

  if (Number.isInteger(clientId) && clientId > 0) {
    where.push('a.ClientID = @clientId');
    params.clientId = clientId;
  }
  if (STATUSES.includes(status)) {
    where.push('a.Status = @status');
    params.status = status;
  }
  // только счета, по которым доступны операции (дебетовые и накопительные)
  if (req.query.operable) where.push("t.Name IN (N'Дебетовый', N'Накопительный')");
  if (search) {
    params.like = likePattern(search);
    where.push(
      `(a.AccountNumber LIKE @like
        OR CONCAT(c.LastName, N' ', c.FirstName, N' ', ISNULL(c.MiddleName, N'')) LIKE @like)`
    );
  }

  const rows = await query(
    ACCOUNT_SELECT.replace('SELECT', 'SELECT TOP (200)') +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY a.AccountID DESC',
    params
  );
  res.json({ accounts: rows });
}));

// история операций по счёту
router.get('/:id/history', READ, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!(await getAccount(id))) throw new HttpError(404, 'Счёт не найден');
  res.json({ operations: await ops.getHistory(id, 50) });
}));

router.get('/:id', READ, asyncHandler(async (req, res) => {
  const account = await getAccount(parseId(req.params.id));
  if (!account) throw new HttpError(404, 'Счёт не найден');
  res.json({ account });
}));

// открытие счёта
router.post('/', WRITE, asyncHandler(async (req, res) => {
  const clientId = Number(req.body.clientId);
  const accountTypeId = Number(req.body.accountTypeId);
  const currency = String(req.body.currency || 'RUB');

  if (!Number.isInteger(clientId) || clientId <= 0) throw new HttpError(400, 'Выберите клиента');
  if (!Number.isInteger(accountTypeId) || accountTypeId <= 0) throw new HttpError(400, 'Выберите тип счёта');
  if (!CURRENCY_CODES[currency]) throw new HttpError(400, 'Допустимые валюты: RUB, USD, EUR');

  const clients = await query('SELECT Status FROM Client WHERE ClientID = @clientId', { clientId });
  if (!clients.length) throw new HttpError(404, 'Клиент не найден');
  if (clients[0].Status !== 'Активен') {
    throw new HttpError(409, 'Счёт можно открыть только активному клиенту');
  }

  // банк должен предлагать такой тип счёта
  const bankId = await getBankId();
  const types = await query(
    `SELECT t.Name AS name FROM BankAccountType bt
       JOIN AccountType t ON t.AccountTypeID = bt.AccountTypeID
      WHERE bt.BankID = @bankId AND bt.AccountTypeID = @accountTypeId`,
    { bankId, accountTypeId }
  );
  if (!types.length) throw new HttpError(400, 'Банк не предлагает такой тип счёта');

  // уникальный номер счёта
  let number = null;
  for (let i = 0; i < 10 && !number; i += 1) {
    const candidate = generateNumber(types[0].name, currency);
    const taken = await query('SELECT 1 AS x FROM BankAccount WHERE AccountNumber = @candidate', { candidate });
    if (!taken.length) number = candidate;
  }
  if (!number) throw new HttpError(500, 'Не удалось сформировать номер счёта, повторите попытку');

  const r = await query(
    `INSERT INTO BankAccount (AccountNumber, ClientID, BankID, AccountTypeID, Currency)
     OUTPUT INSERTED.AccountID AS id
     VALUES (@number, @clientId, @bankId, @accountTypeId, @currency)`,
    { number, clientId, bankId, accountTypeId, currency }
  );
  const id = r[0].id;
  await logAudit(req.session.user, 'BankAccount', id, 'Создание', null,
    { accountNumber: number, clientId, type: types[0].name, currency });
  res.status(201).json({ id, accountNumber: number });
}));

// блокировка, разблокировка, закрытие
router.post('/:id/status', WRITE, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const status = String(req.body.status || '');
  if (!STATUSES.includes(status)) throw new HttpError(400, 'Некорректный статус');

  const account = await getAccount(id);
  if (!account) throw new HttpError(404, 'Счёт не найден');
  if (account.status === 'Закрыт') throw new HttpError(409, 'Закрытый счёт изменить нельзя');
  if (account.status === status) throw new HttpError(409, 'Этот статус уже установлен');

  if (status === 'Закрыт') {
    if (Number(account.balance) !== 0) {
      throw new HttpError(409, 'Нельзя закрыть счёт с ненулевым остатком');
    }
    const cards = await query(
      `SELECT COUNT(*) AS n FROM BankCard WHERE AccountID = @id AND Status <> N'Закрыта'`, { id });
    if (cards[0].n > 0) throw new HttpError(409, 'Сначала закройте карты, привязанные к счёту');

    const products = await query(
      `SELECT (SELECT COUNT(*) FROM Credit  WHERE AccountID = @id AND Status IN (N'Действует', N'Просрочен'))
            + (SELECT COUNT(*) FROM Deposit WHERE AccountID = @id AND Status = N'Действует') AS n`,
      { id }
    );
    if (products[0].n > 0) throw new HttpError(409, 'По счёту есть действующий кредит или вклад');

    await query(
      'UPDATE BankAccount SET Status = @status, CloseDate = CAST(GETDATE() AS DATE) WHERE AccountID = @id',
      { status, id }
    );
  } else {
    await query('UPDATE BankAccount SET Status = @status WHERE AccountID = @id', { status, id });
  }

  await logAudit(req.session.user, 'BankAccount', id, 'Изменение',
    { status: account.status }, { status });
  res.json({ ok: true });
}));

module.exports = router;
