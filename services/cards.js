'use strict';
/**
 * Банковские карты: заявки, выпуск, блокировка, лимиты.
 *
 * Правила:
 *  - дебетовая карта привязывается к дебетовому или накопительному счёту, кредитная — к кредитному;
 *  - заявки на дебетовые карты рассматривает операционист, на кредитные — кредитный специалист;
 *  - лимиты (суточный и месячный) клиент задаёт сам, но только в границах банка (CardLimitBound);
 *  - заблокировать карту может клиент, разблокировать и закрыть — только сотрудник.
 */
const crypto = require('crypto');
const { query, withTransaction } = require('../db');
const { ROLES } = require('../middleware/auth');
const { HttpError } = require('./errors');
const { notify } = require('./notify');
const { logAudit } = require('./audit');

const ACCOUNT_TYPES_FOR = {
  'Дебетовая': ['Дебетовый', 'Накопительный'],
  'Кредитная': ['Кредитный'],
};
const CARD_TYPES = Object.keys(ACCOUNT_TYPES_FOR);
const ROLE_CARD_TYPE = { [ROLES.OPERATOR]: 'Дебетовая', [ROLES.CREDIT]: 'Кредитная' };
const CARD_STATUSES = ['Активна', 'Заблокирована', 'Закрыта'];

/* ---------- вспомогательные ---------- */

const rub = (n) => new Intl.NumberFormat('ru-RU').format(Number(n)) + ' ₽';

function luhnDigit(base) {
  let sum = 0;
  for (let i = 0; i < base.length; i += 1) {
    let d = Number(base[base.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

/** 16-значный номер с контрольной цифрой по алгоритму Луна. */
function generateCardNumber() {
  const body = '220070' + String(crypto.randomInt(0, 1000000000)).padStart(9, '0');
  return body + luhnDigit(body);
}

/** Срок действия: 4 года, последний день месяца (формат ГГГГ-ММ-ДД). */
function expiryDate() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear() + 4, now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}

/** В ответах API полный номер карты не отдаём — только маску. */
function present(row) {
  const { cardNumber, ...rest } = row;
  const n = String(cardNumber).trim();
  return { ...rest, maskedNumber: `${n.slice(0, 4)} ${n.slice(4, 6)}•• •••• ${n.slice(12)}`, last4: n.slice(12) };
}

function parseId(value, message) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, message);
  return id;
}

function parseLimit(value, label) {
  const n = typeof value === 'string' ? Number(value.replace(/\s/g, '').replace(',', '.')) : Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, `${label}: укажите сумму больше нуля`);
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) throw new HttpError(400, `${label}: не более двух знаков после запятой`);
  return Math.round(n * 100) / 100;
}

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

async function getBounds(run, cardType) {
  const r = await run(
    `SELECT MinDaily AS minDaily, MaxDaily AS maxDaily, MinMonthly AS minMonthly, MaxMonthly AS maxMonthly
       FROM CardLimitBound WHERE CardType = @cardType`,
    { cardType }
  );
  if (!r.length) throw new HttpError(409, 'Для этого типа карт не заданы границы лимитов');
  return {
    minDaily: Number(r[0].minDaily), maxDaily: Number(r[0].maxDaily),
    minMonthly: Number(r[0].minMonthly), maxMonthly: Number(r[0].maxMonthly),
  };
}

/** Лимиты должны лежать в границах банка, месячный — не меньше суточного. */
function assertLimits(daily, monthly, b) {
  if (daily < b.minDaily || daily > b.maxDaily) {
    throw new HttpError(400, `Суточный лимит: от ${rub(b.minDaily)} до ${rub(b.maxDaily)}`);
  }
  if (monthly < b.minMonthly || monthly > b.maxMonthly) {
    throw new HttpError(400, `Месячный лимит: от ${rub(b.minMonthly)} до ${rub(b.maxMonthly)}`);
  }
  if (monthly < daily) throw new HttpError(400, 'Месячный лимит не может быть меньше суточного');
}

function roleCardType(employee) {
  const type = ROLE_CARD_TYPE[employee.role];
  if (!type) throw new HttpError(403, 'Недостаточно прав для работы с заявками на карты');
  return type;
}

/* ---------- выборки ---------- */

const CARD_SELECT = `
  SELECT bc.CardID AS id, bc.CardNumber AS cardNumber, bc.CardType AS cardType,
         bc.ExpiryDate AS expiryDate, bc.Status AS status,
         bc.AccountID AS accountId, a.AccountNumber AS accountNumber, a.Currency AS currency,
         a.ClientID AS clientId, CONCAT(c.LastName, N' ', c.FirstName) AS clientName,
         t.Name AS tariffName, t.AnnualFee AS annualFee, t.TransferCommissionPct AS commissionPct,
         cl.DailyLimit AS dailyLimit, cl.MonthlyLimit AS monthlyLimit
    FROM BankCard bc
    JOIN BankAccount a ON a.AccountID = bc.AccountID
    JOIN Client c      ON c.ClientID = a.ClientID
    LEFT JOIN CardTariff t ON t.TariffID = bc.TariffID
    LEFT JOIN CardLimit cl ON cl.CardID = bc.CardID`;

const APP_SELECT = `
  SELECT ap.ApplicationID AS id, ap.ClientID AS clientId,
         CONCAT(c.LastName, N' ', c.FirstName, N' ', ISNULL(c.MiddleName, N'')) AS clientName,
         ap.AccountID AS accountId, a.AccountNumber AS accountNumber, a.Currency AS currency,
         ap.CardType AS cardType, ap.TariffID AS tariffId, t.Name AS tariffName,
         ap.DailyLimit AS dailyLimit, ap.MonthlyLimit AS monthlyLimit,
         ap.Status AS status, ap.RejectReason AS rejectReason, ap.IssuedCardID AS issuedCardId,
         ap.CreatedAt AS createdAt, ap.DecidedAt AS decidedAt
    FROM CardApplication ap
    JOIN Client c      ON c.ClientID = ap.ClientID
    JOIN BankAccount a ON a.AccountID = ap.AccountID
    LEFT JOIN CardTariff t ON t.TariffID = ap.TariffID`;

/** Тарифы и границы лимитов для формы заявки. */
async function getCardOptions() {
  const tariffs = await query(
    `SELECT TariffID AS id, Name AS name, CardType AS cardType, AnnualFee AS annualFee,
            TransferCommissionPct AS commissionPct
       FROM CardTariff WHERE IsActive = 1 ORDER BY CardType, TariffID`
  );
  const bounds = await query(
    `SELECT CardType AS cardType, MinDaily AS minDaily, MaxDaily AS maxDaily,
            MinMonthly AS minMonthly, MaxMonthly AS maxMonthly FROM CardLimitBound`
  );
  return { tariffs, bounds };
}

/* ---------- заявки (клиент) ---------- */

async function submitApplication(client, body) {
  const accountId = parseId(body.accountId, 'Выберите счёт');
  const tariffId = parseId(body.tariffId, 'Выберите тариф');

  const tariffs = await query('SELECT CardType AS cardType, IsActive AS isActive FROM CardTariff WHERE TariffID = @tariffId', { tariffId });
  if (!tariffs.length || !tariffs[0].isActive) throw new HttpError(400, 'Выбранный тариф недоступен');
  const cardType = tariffs[0].cardType;

  const accounts = await query(
    `SELECT a.Status AS status, t.Name AS typeName, c.Status AS clientStatus
       FROM BankAccount a
       JOIN AccountType t ON t.AccountTypeID = a.AccountTypeID
       JOIN Client c ON c.ClientID = a.ClientID
      WHERE a.AccountID = @accountId AND a.ClientID = @clientId`,
    { accountId, clientId: client.id }
  );
  const acc = accounts[0];
  if (!acc) throw new HttpError(404, 'Счёт не найден');
  if (acc.status !== 'Открыт') throw new HttpError(409, 'Счёт не открыт');
  if (acc.clientStatus !== 'Активен') throw new HttpError(409, 'Клиент заблокирован или находится в архиве');
  if (!ACCOUNT_TYPES_FOR[cardType].includes(acc.typeName)) {
    throw new HttpError(409, cardType === 'Дебетовая'
      ? 'Дебетовую карту можно привязать только к дебетовому или накопительному счёту'
      : 'Кредитную карту можно привязать только к кредитному счёту');
  }

  // лимиты необязательны: если не указаны, при выпуске ставятся максимальные границы банка
  let daily = null;
  let monthly = null;
  const hasDaily = !isBlank(body.dailyLimit);
  const hasMonthly = !isBlank(body.monthlyLimit);
  if (hasDaily !== hasMonthly) throw new HttpError(400, 'Укажите оба лимита или оставьте оба поля пустыми');
  if (hasDaily) {
    daily = parseLimit(body.dailyLimit, 'Суточный лимит');
    monthly = parseLimit(body.monthlyLimit, 'Месячный лимит');
    assertLimits(daily, monthly, await getBounds(query, cardType));
  }

  const pending = await query(
    `SELECT 1 AS x FROM CardApplication
      WHERE AccountID = @accountId AND CardType = @cardType AND Status IN (N'Подана', N'На рассмотрении')`,
    { accountId, cardType }
  );
  if (pending.length) throw new HttpError(409, 'По этому счёту уже есть заявка на карту такого типа на рассмотрении');

  const r = await query(
    `INSERT INTO CardApplication (ClientID, AccountID, CardType, TariffID, DailyLimit, MonthlyLimit)
     OUTPUT INSERTED.ApplicationID AS id
     VALUES (@clientId, @accountId, @cardType, @tariffId,
             CAST(@daily AS DECIMAL(18,2)), CAST(@monthly AS DECIMAL(18,2)))`,
    { clientId: client.id, accountId, cardType, tariffId, daily, monthly }
  );
  const id = r[0].id;
  await logAudit(client, 'CardApplication', id, 'Создание', null, { accountId, cardType, tariffId, daily, monthly });
  await notify(query, client.id, 'Статус заявки', `Заявка №${id} на карту принята и ожидает рассмотрения.`);
  return { id };
}

const listClientApplications = (clientId) =>
  query(APP_SELECT + ' WHERE ap.ClientID = @clientId ORDER BY ap.ApplicationID DESC', { clientId });

/* ---------- заявки (сотрудник) ---------- */

async function listApplications(employee, status) {
  const cardType = roleCardType(employee);
  const params = { cardType };
  let where = 'WHERE ap.CardType = @cardType';
  if (['Подана', 'На рассмотрении', 'Одобрена', 'Отклонена'].includes(status)) {
    where += ' AND ap.Status = @status';
    params.status = status;
  }
  return query(
    APP_SELECT.replace('SELECT', 'SELECT TOP (200)') + ' ' + where + ' ORDER BY ap.ApplicationID DESC',
    params
  );
}

/** Берёт заявку в работу: «Подана» → «На рассмотрении». */
async function takeApplication(id, employee) {
  const cardType = roleCardType(employee);
  const r = await query(
    `UPDATE CardApplication SET Status = N'На рассмотрении', EmployeeID = @employeeId
     OUTPUT INSERTED.ApplicationID AS id
      WHERE ApplicationID = @id AND Status = N'Подана' AND CardType = @cardType`,
    { id, employeeId: employee.id, cardType }
  );
  if (r.length) return { ok: true };

  const ap = await query('SELECT CardType AS cardType, Status AS status FROM CardApplication WHERE ApplicationID = @id', { id });
  if (!ap.length) throw new HttpError(404, 'Заявка не найдена');
  if (ap[0].cardType !== cardType) throw new HttpError(403, 'Заявки этого типа рассматривает другой сотрудник');
  throw new HttpError(409, 'Заявка уже взята в работу или рассмотрена');
}

/** Читает заявку с блокировкой и проверяет, что её может решать этот сотрудник. */
async function lockApplication(q, id, employee) {
  const cardType = roleCardType(employee);
  const r = await q(
    `SELECT ApplicationID AS id, ClientID AS clientId, AccountID AS accountId, CardType AS cardType,
            TariffID AS tariffId, DailyLimit AS dailyLimit, MonthlyLimit AS monthlyLimit, Status AS status
       FROM CardApplication WITH (UPDLOCK, ROWLOCK) WHERE ApplicationID = @id`,
    { id }
  );
  const ap = r[0];
  if (!ap) throw new HttpError(404, 'Заявка не найдена');
  if (ap.cardType !== cardType) throw new HttpError(403, 'Заявки этого типа рассматривает другой сотрудник');
  if (!['Подана', 'На рассмотрении'].includes(ap.status)) throw new HttpError(409, 'Заявка уже рассмотрена');
  return ap;
}

/** Одобрение: выпускается карта, создаются лимиты, клиенту уходит уведомление. */
async function approveApplication(id, employee) {
  return withTransaction(async (q) => {
    const ap = await lockApplication(q, id, employee);

    const accounts = await q(
      `SELECT a.Status AS status, t.Name AS typeName, c.Status AS clientStatus
         FROM BankAccount a
         JOIN AccountType t ON t.AccountTypeID = a.AccountTypeID
         JOIN Client c ON c.ClientID = a.ClientID
        WHERE a.AccountID = @accountId`,
      { accountId: ap.accountId }
    );
    const acc = accounts[0];
    if (!acc || acc.status !== 'Открыт' || acc.clientStatus !== 'Активен') {
      throw new HttpError(409, 'Счёт или клиент недоступны — заявку можно только отклонить');
    }
    if (!ACCOUNT_TYPES_FOR[ap.cardType].includes(acc.typeName)) {
      throw new HttpError(409, 'Тип счёта не подходит для этой карты — заявку можно только отклонить');
    }
    const tariff = await q('SELECT IsActive AS isActive FROM CardTariff WHERE TariffID = @tariffId', { tariffId: ap.tariffId });
    if (!tariff.length || !tariff[0].isActive) throw new HttpError(409, 'Тариф больше не действует — заявку можно только отклонить');

    const b = await getBounds(q, ap.cardType);
    const daily = ap.dailyLimit == null ? b.maxDaily : Number(ap.dailyLimit);
    const monthly = ap.monthlyLimit == null ? b.maxMonthly : Number(ap.monthlyLimit);

    let number = null;
    for (let i = 0; i < 10 && !number; i += 1) {
      const candidate = generateCardNumber();
      const taken = await q('SELECT 1 AS x FROM BankCard WHERE CardNumber = @candidate', { candidate });
      if (!taken.length) number = candidate;
    }
    if (!number) throw new HttpError(500, 'Не удалось сформировать номер карты, повторите попытку');

    const card = await q(
      `INSERT INTO BankCard (CardNumber, AccountID, TariffID, CardType, ExpiryDate)
       OUTPUT INSERTED.CardID AS id
       VALUES (@number, @accountId, @tariffId, @cardType, @expiry)`,
      { number, accountId: ap.accountId, tariffId: ap.tariffId, cardType: ap.cardType, expiry: expiryDate() }
    );
    const cardId = card[0].id;
    await q(
      `INSERT INTO CardLimit (CardID, DailyLimit, MonthlyLimit)
       VALUES (@cardId, CAST(@daily AS DECIMAL(18,2)), CAST(@monthly AS DECIMAL(18,2)))`,
      { cardId, daily, monthly }
    );
    await q(
      `UPDATE CardApplication
          SET Status = N'Одобрена', EmployeeID = @employeeId, DecidedAt = SYSDATETIME(), IssuedCardID = @cardId
        WHERE ApplicationID = @id`,
      { id, employeeId: employee.id, cardId }
    );

    const last4 = number.slice(12);
    await notify(q, ap.clientId, 'Статус заявки', `Заявка №${id} одобрена. Выпущена карта …${last4}.`);
    await logAudit(employee, 'BankCard', cardId, 'Создание', null,
      { applicationId: id, accountId: ap.accountId, cardType: ap.cardType, dailyLimit: daily, monthlyLimit: monthly }, q);
    return { cardId, last4 };
  });
}

/** Отказ: причина обязательна. */
async function rejectApplication(id, employee, reasonInput) {
  const reason = String(reasonInput || '').trim();
  if (!reason) throw new HttpError(400, 'Укажите причину отказа');
  if (reason.length > 250) throw new HttpError(400, 'Причина отказа: не более 250 символов');

  return withTransaction(async (q) => {
    const ap = await lockApplication(q, id, employee);
    await q(
      `UPDATE CardApplication
          SET Status = N'Отклонена', RejectReason = @reason, EmployeeID = @employeeId, DecidedAt = SYSDATETIME()
        WHERE ApplicationID = @id`,
      { id, reason, employeeId: employee.id }
    );
    await notify(q, ap.clientId, 'Статус заявки', `Заявка №${id} на карту отклонена. Причина: ${reason}`);
    return { ok: true };
  });
}

/* ---------- карты ---------- */

async function listClientCards(clientId) {
  const rows = await query(
    CARD_SELECT + ` WHERE a.ClientID = @clientId
      ORDER BY CASE WHEN bc.Status = N'Закрыта' THEN 1 ELSE 0 END, bc.CardID`,
    { clientId }
  );
  return rows.map(present);
}

async function listCards({ search, status }) {
  const params = {};
  const where = [];
  if (CARD_STATUSES.includes(status)) { where.push('bc.Status = @status'); params.status = status; }
  if (search) {
    params.like = '%' + String(search).replace(/[%_[]/g, (m) => '[' + m + ']') + '%';
    where.push(`(bc.CardNumber LIKE @like OR a.AccountNumber LIKE @like OR CONCAT(c.LastName, N' ', c.FirstName) LIKE @like)`);
  }
  const rows = await query(
    CARD_SELECT.replace('SELECT', 'SELECT TOP (200)') +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY bc.CardID DESC',
    params
  );
  return rows.map(present);
}

async function getCard(id) {
  const r = await query(CARD_SELECT + ' WHERE bc.CardID = @id', { id });
  return r[0] ? present(r[0]) : null;
}

/** Блокировка и разблокировка. Закрытая карта не меняется. */
async function setCardStatus(actor, id, status) {
  if (!CARD_STATUSES.includes(status)) throw new HttpError(400, 'Некорректный статус');
  const card = await query(
    `SELECT a.ClientID AS clientId, bc.Status AS status, bc.ExpiryDate AS expiryDate, bc.CardNumber AS cardNumber
       FROM BankCard bc JOIN BankAccount a ON a.AccountID = bc.AccountID WHERE bc.CardID = @id`,
    { id }
  );
  const c = card[0];
  // клиент видит только свои карты, чужие не раскрываем
  if (!c || (actor.kind === 'client' && c.clientId !== actor.id)) throw new HttpError(404, 'Карта не найдена');
  if (c.status === 'Закрыта') throw new HttpError(409, 'Закрытую карту изменить нельзя');
  if (c.status === status) throw new HttpError(409, 'Этот статус уже установлен');
  if (actor.kind === 'client' && status !== 'Заблокирована') {
    throw new HttpError(403, 'Разблокировать или закрыть карту может только сотрудник банка');
  }
  if (status === 'Активна' && new Date(c.expiryDate).getTime() + 86400000 <= Date.now()) {
    throw new HttpError(409, 'Срок действия карты истёк');
  }

  await query('UPDATE BankCard SET Status = @status WHERE CardID = @id', { status, id });
  await logAudit(actor, 'BankCard', id, 'Изменение', { status: c.status }, { status });
  const last4 = String(c.cardNumber).trim().slice(12);
  const text = { Активна: 'разблокирована', Заблокирована: 'заблокирована', Закрыта: 'закрыта' }[status];
  await notify(query, c.clientId, 'Операция', `Карта …${last4} ${text}.`);
  return { ok: true };
}

/** Клиент меняет лимиты своей карты в границах банка. */
async function setLimits(client, id, body) {
  const card = await query(
    `SELECT bc.CardType AS cardType, bc.Status AS status, a.ClientID AS clientId
       FROM BankCard bc JOIN BankAccount a ON a.AccountID = bc.AccountID WHERE bc.CardID = @id`,
    { id }
  );
  const c = card[0];
  if (!c || c.clientId !== client.id) throw new HttpError(404, 'Карта не найдена');
  if (c.status === 'Закрыта') throw new HttpError(409, 'Лимиты закрытой карты изменить нельзя');

  const daily = parseLimit(body.dailyLimit, 'Суточный лимит');
  const monthly = parseLimit(body.monthlyLimit, 'Месячный лимит');
  assertLimits(daily, monthly, await getBounds(query, c.cardType));

  const old = await query('SELECT DailyLimit AS dailyLimit, MonthlyLimit AS monthlyLimit FROM CardLimit WHERE CardID = @id', { id });
  if (old.length) {
    await query(
      `UPDATE CardLimit SET DailyLimit = CAST(@daily AS DECIMAL(18,2)), MonthlyLimit = CAST(@monthly AS DECIMAL(18,2)),
              UpdatedAt = SYSDATETIME() WHERE CardID = @id`,
      { id, daily, monthly }
    );
  } else {
    await query(
      `INSERT INTO CardLimit (CardID, DailyLimit, MonthlyLimit)
       VALUES (@id, CAST(@daily AS DECIMAL(18,2)), CAST(@monthly AS DECIMAL(18,2)))`,
      { id, daily, monthly }
    );
  }
  await logAudit(client, 'CardLimit', id, 'Изменение',
    old.length ? { dailyLimit: Number(old[0].dailyLimit), monthlyLimit: Number(old[0].monthlyLimit) } : null,
    { dailyLimit: daily, monthlyLimit: monthly });
  return { ok: true };
}

module.exports = {
  getCardOptions, submitApplication, listClientApplications,
  listApplications, takeApplication, approveApplication, rejectApplication,
  listClientCards, listCards, getCard, setCardStatus, setLimits,
};
