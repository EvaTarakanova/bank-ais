'use strict';
/**
 * Банковские операции: пополнение, снятие, платёж, перевод.
 *
 * Каждая операция выполняется в одной SQL-транзакции:
 *  - счета блокируются на время операции (UPDLOCK), поэтому два одновременных
 *    списания не могут «уйти в минус»;
 *  - при переводе счета блокируются в порядке возрастания номера, чтобы две
 *    встречные операции не вызвали взаимную блокировку (deadlock);
 *  - баланс, запись операции и уведомление сохраняются вместе или не сохраняются совсем.
 */
const crypto = require('crypto');
const { query, withTransaction } = require('../db');
const { HttpError } = require('./errors');
const { notify } = require('./notify');

// операции доступны по этим типам счетов; кредитные и депозитные счета
// обслуживаются в разделах «Кредиты» и «Вклады»
const OPERABLE_TYPES = ['Дебетовый', 'Накопительный'];
const MAX_AMOUNT = 1000000000;

/* ---------- вспомогательные функции ---------- */

const cents = (v) => Math.round(Number(v) * 100);
const fromCents = (c) => c / 100;
const money = (v, cur) => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: cur }).format(v);
const maskNumber = (n) => '…' + String(n).trim().slice(-4);

function parseAmount(value) {
  const n = typeof value === 'string' ? Number(value.replace(/\s/g, '').replace(',', '.')) : Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, 'Укажите сумму больше нуля');
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) {
    throw new HttpError(400, 'Сумма: не более двух знаков после запятой');
  }
  if (n > MAX_AMOUNT) throw new HttpError(400, 'Сумма слишком велика');
  return Math.round(n * 100) / 100;
}

function parseText(value, max, label, required = false) {
  const s = value == null ? '' : String(value).trim();
  if (required && !s) throw new HttpError(400, `Укажите: ${label}`);
  if (s.length > max) throw new HttpError(400, `${label}: не более ${max} символов`);
  return s || null;
}

function parseAccountId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Выберите счёт');
  return id;
}

/** Блокирует строку счёта до конца транзакции и возвращает её данные. */
async function lockAccount(q, id) {
  const r = await q(
    `SELECT a.AccountID AS id, a.ClientID AS clientId, a.AccountNumber AS accountNumber,
            a.Currency AS currency, a.Balance AS balance, a.Status AS status,
            t.Name AS typeName, c.Status AS clientStatus
       FROM BankAccount a WITH (UPDLOCK, ROWLOCK)
       JOIN AccountType t ON t.AccountTypeID = a.AccountTypeID
       JOIN Client c      ON c.ClientID = a.ClientID
      WHERE a.AccountID = @id`,
    { id }
  );
  return r[0] || null;
}

/** Проверки счёта-источника (с которого выполняется операция). */
function assertSource(acc, actor) {
  // чужие счета клиенту не раскрываем
  if (!acc || (actor.kind === 'client' && acc.clientId !== actor.id)) {
    throw new HttpError(404, 'Счёт не найден');
  }
  if (acc.status !== 'Открыт') throw new HttpError(409, 'Счёт не открыт: он заблокирован или закрыт');
  if (acc.clientStatus !== 'Активен') throw new HttpError(409, 'Клиент заблокирован или находится в архиве');
  if (!OPERABLE_TYPES.includes(acc.typeName)) {
    throw new HttpError(409, 'По счетам этого типа операции недоступны (кредиты и вклады — в своих разделах)');
  }
}

function assertStaff(actor) {
  if (actor.kind !== 'employee') throw new HttpError(403, 'Операция доступна только сотрудникам банка');
}

/**
 * Отказ по бизнес-правилу. Транзакция откатывается, а в историю записывается
 * отклонённая операция с причиной (и, если нужно, уведомление клиенту).
 */
function rejection(message, reason, extra = {}) {
  const e = new HttpError(409, message);
  e.rejection = { reason, ...extra };
  return e;
}

const insufficientFunds = (cardId = null) =>
  rejection('Недостаточно средств на счёте', 'Недостаточно средств', { cardId });

/** Выполняет операцию в транзакции; при отказе по причине бизнес-правила фиксирует отклонённую операцию. */
async function runOperation({ accountId, cardId = null, type, amount, description }, work) {
  try {
    return await withTransaction(work);
  } catch (err) {
    if (err.rejection) {
      const r = err.rejection;
      // транзакция уже отменена — отказ записываем отдельно, чтобы он остался в истории
      await query(
        `INSERT INTO BankOperation (AccountID, CardID, OperationType, Amount, Status, RejectReason, Description)
         VALUES (@accountId, @cardId, @type, CAST(@amount AS DECIMAL(18,2)), N'Отклонена', @reason, @description)`,
        { accountId, cardId, type, amount, reason: r.reason, description }
      ).catch(() => {});
      if (r.notifyClientId) {
        await notify(query, r.notifyClientId, 'Превышение лимита', r.notifyMessage).catch(() => {});
      }
    }
    throw err;
  }
}

async function insertOperation(q, { accountId, cardId = null, type, amount, description }) {
  const r = await q(
    `INSERT INTO BankOperation (AccountID, CardID, OperationType, Amount, Description)
     VALUES (@accountId, @cardId, @type, CAST(@amount AS DECIMAL(18,2)), @description);

     SELECT CAST(SCOPE_IDENTITY() AS INT) AS id;`,
    { accountId, cardId, type, amount, description }
  );

  return r[0].id;
}

/* ---------- карты ---------- */

function parseCardId(value) {
  if (value === undefined || value === null || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректная карта');
  return id;
}

/**
 * Читает карту и блокирует её строку до конца транзакции: операции по одной карте
 * выполняются по очереди, поэтому лимиты нельзя обойти двумя одновременными платежами.
 */
async function loadCard(q, cardId, accountId) {
  const r = await q(
    `SELECT bc.CardID AS id, bc.AccountID AS accountId, bc.CardNumber AS cardNumber,
            bc.Status AS status, bc.ExpiryDate AS expiryDate,
            ISNULL(t.TransferCommissionPct, 0) AS commissionPct,
            cl.DailyLimit AS dailyLimit, cl.MonthlyLimit AS monthlyLimit
       FROM BankCard bc WITH (UPDLOCK, ROWLOCK)
       LEFT JOIN CardTariff t ON t.TariffID = bc.TariffID
       LEFT JOIN CardLimit cl ON cl.CardID = bc.CardID
      WHERE bc.CardID = @cardId`,
    { cardId }
  );
  const card = r[0];
  if (!card || card.accountId !== accountId) throw new HttpError(404, 'Карта не найдена');
  if (card.status !== 'Активна') throw new HttpError(409, 'Карта заблокирована или закрыта');
  if (new Date(card.expiryDate).getTime() + 86400000 <= Date.now()) throw new HttpError(409, 'Срок действия карты истёк');
  return card;
}

/** Проверка суточного и месячного лимитов карты: учитываются проведённые снятия, переводы и платежи. */
async function checkLimits(q, card, amount, clientId, currency) {
  const r = await q(
    `SELECT ISNULL(SUM(CASE WHEN CAST(OperationDate AS DATE) = CAST(SYSDATETIME() AS DATE) THEN Amount END), 0) AS daySum,
            ISNULL(SUM(Amount), 0) AS monthSum
       FROM BankOperation
      WHERE CardID = @cardId AND Status = N'Проведена'
        AND OperationType IN (N'Снятие', N'Перевод', N'Платёж')
        AND OperationDate >= DATEFROMPARTS(YEAR(SYSDATETIME()), MONTH(SYSDATETIME()), 1)`,
    { cardId: card.id }
  );
  const day = cents(r[0].daySum);
  const month = cents(r[0].monthSum);
  const last4 = String(card.cardNumber).trim().slice(12);

  const over = (kind, limit) =>
    rejection(`Превышен ${kind} лимит по карте`, `Превышен ${kind} лимит`, {
      cardId: card.id,
      notifyClientId: clientId,
      notifyMessage: `Операция на ${money(amount, currency)} по карте …${last4} отклонена: превышен ${kind} лимит ${money(limit, currency)}.`,
    });

  if (card.dailyLimit != null && day + cents(amount) > cents(card.dailyLimit)) throw over('суточный', card.dailyLimit);
  if (card.monthlyLimit != null && month + cents(amount) > cents(card.monthlyLimit)) throw over('месячный', card.monthlyLimit);
}

const changeBalance = (q, id, delta) =>
  q('UPDATE BankAccount SET Balance = Balance + CAST(@delta AS DECIMAL(18,2)) WHERE AccountID = @id', { id, delta });

async function rateToRub(q, currency) {
  if (currency === 'RUB') return 1;
  const r = await q(
    `SELECT TOP 1 RateToRub AS rate FROM ExchangeRate
      WHERE Currency = @currency AND RateDate <= CAST(GETDATE() AS DATE)
      ORDER BY RateDate DESC`,
    { currency }
  );
  if (!r.length) throw new HttpError(409, `Нет курса валюты ${currency}`);
  return Number(r[0].rate);
}

/* ---------- операции ---------- */

/** Пополнение счёта (касса, сотрудник). */
async function cashIn(input, actor) {
  assertStaff(actor);
  const accountId = parseAccountId(input.accountId);
  const amount = parseAmount(input.amount);
  const description = parseText(input.description, 250, 'Комментарий');

  return runOperation({ accountId, type: 'Пополнение', amount, description }, async (q) => {
    const acc = await lockAccount(q, accountId);
    assertSource(acc, actor);
    await changeBalance(q, accountId, amount);
    const operationId = await insertOperation(q, { accountId, type: 'Пополнение', amount, description });
    const balance = fromCents(cents(acc.balance) + cents(amount));
    await notify(q, acc.clientId, 'Операция',
      `Пополнение счёта ${maskNumber(acc.accountNumber)} на ${money(amount, acc.currency)}. Остаток: ${money(balance, acc.currency)}.`);
    return { operationId, balance, currency: acc.currency };
  });
}

/** Снятие наличных (касса, сотрудник). */
async function cashOut(input, actor) {
  assertStaff(actor);
  const accountId = parseAccountId(input.accountId);
  const amount = parseAmount(input.amount);
  const description = parseText(input.description, 250, 'Комментарий');

  return runOperation({ accountId, type: 'Снятие', amount, description }, async (q) => {
    const acc = await lockAccount(q, accountId);
    assertSource(acc, actor);
    if (cents(acc.balance) < cents(amount)) throw insufficientFunds();
    await changeBalance(q, accountId, -amount);
    const operationId = await insertOperation(q, { accountId, type: 'Снятие', amount, description });
    const balance = fromCents(cents(acc.balance) - cents(amount));
    await notify(q, acc.clientId, 'Операция',
      `Снятие ${money(amount, acc.currency)} со счёта ${maskNumber(acc.accountNumber)}. Остаток: ${money(balance, acc.currency)}.`);
    return { operationId, balance, currency: acc.currency };
  });
}

/** Платёж (оплата услуг). Выполняет клиент или сотрудник от имени клиента. */
async function payment(input, actor) {
  const accountId = parseAccountId(input.accountId);
  const amount = parseAmount(input.amount);
  const payee = parseText(input.payee, 150, 'Получатель платежа', true);
  const purpose = parseText(input.purpose, 250, 'Назначение платежа');
  const description = purpose || payee;
  const cardId = parseCardId(input.cardId);

  return runOperation({ accountId, cardId, type: 'Платёж', amount, description }, async (q) => {
    // порядок блокировок всегда один: сначала карта, потом счета
    const card = cardId ? await loadCard(q, cardId, accountId) : null;
    const acc = await lockAccount(q, accountId);
    assertSource(acc, actor);
    if (card) await checkLimits(q, card, amount, acc.clientId, acc.currency);
    if (cents(acc.balance) < cents(amount)) throw insufficientFunds(cardId);
    await changeBalance(q, accountId, -amount);
    const operationId = await insertOperation(q, { accountId, cardId, type: 'Платёж', amount, description });
    await q('INSERT INTO Payment (OperationID, Payee, Purpose) VALUES (@operationId, @payee, @purpose)',
      { operationId, payee, purpose });
    const balance = fromCents(cents(acc.balance) - cents(amount));
    await notify(q, acc.clientId, 'Операция',
      `Платёж «${payee}» на ${money(amount, acc.currency)} со счёта ${maskNumber(acc.accountNumber)}. Остаток: ${money(balance, acc.currency)}.`);
    return { operationId, balance, currency: acc.currency };
  });
}

/**
 * Перевод. Получатель — счёт нашего банка (определяется по номеру счёта)
 * либо внешние реквизиты (БИК, номер счёта, имя получателя).
 * Если валюты счетов разные, сумма пересчитывается по курсу через рубль.
 */
async function transfer(input, actor) {
  const accountId = parseAccountId(input.accountId);
  const amount = parseAmount(input.amount);
  const description = parseText(input.description, 250, 'Комментарий');
  const number = String(input.targetAccountNumber || '').replace(/\s/g, '');
  if (!/^\d{20}$/.test(number)) throw new HttpError(400, 'Номер счёта получателя: 20 цифр');

  // внутренний или внешний перевод — определяем по номеру счёта
  const found = await query('SELECT AccountID AS id FROM BankAccount WHERE AccountNumber = @number', { number });
  const targetId = found.length ? found[0].id : null;
  let external = null;

  if (!targetId) {
    const bic = String(input.targetBic || '').trim();
    if (!/^\d{9}$/.test(bic)) {
      throw new HttpError(400, 'Такого счёта нет в нашем банке. Для перевода в другой банк укажите БИК (9 цифр) и получателя');
    }
    const name = parseText(input.recipientName, 150, 'Получатель', true);
    const own = await query('SELECT 1 AS x FROM Bank WHERE BIC = @bic', { bic });
    if (own.length) throw new HttpError(404, 'Счёт получателя не найден');
    external = { bic, name };
  }
  if (targetId === accountId) throw new HttpError(400, 'Нельзя переводить деньги на тот же счёт');
  const cardId = parseCardId(input.cardId);

  return runOperation({ accountId, cardId, type: 'Перевод', amount, description }, async (q) => {
    // порядок блокировок всегда один: сначала карта, потом счета
    const card = cardId ? await loadCard(q, cardId, accountId) : null;

    // счета блокируем по возрастанию номера — защита от взаимной блокировки
    const ids = [accountId, targetId].filter(Boolean).sort((a, b) => a - b);
    const locked = {};
    for (const id of ids) locked[id] = await lockAccount(q, id);

    const src = locked[accountId];
    assertSource(src, actor);
    if (card) await checkLimits(q, card, amount, src.clientId, src.currency);

    let tgt = null;
    let rate = null;
    let credited = amount;
    if (targetId) {
      tgt = locked[targetId];
      if (!tgt || tgt.status !== 'Открыт' || tgt.clientStatus !== 'Активен') {
        throw new HttpError(409, 'Счёт получателя недоступен для зачисления');
      }
      if (!OPERABLE_TYPES.includes(tgt.typeName)) {
        throw new HttpError(409, 'На счёт такого типа переводить нельзя');
      }
      if (tgt.currency !== src.currency) {
        const cross = (await rateToRub(q, src.currency)) / (await rateToRub(q, tgt.currency));
        rate = Math.round(cross * 1e6) / 1e6; // курс для отображения и хранения
        credited = Math.round(amount * cross * 100) / 100; // сумму считаем по точному курсу
        if (credited <= 0) throw new HttpError(400, 'Сумма слишком мала для пересчёта в валюту получателя');
      }
    }

    // комиссия берётся по тарифу карты; между своими счетами и без карты комиссии нет
    const ownTransfer = tgt && tgt.clientId === src.clientId;
    const commission = card && !ownTransfer ? Math.round(amount * Number(card.commissionPct)) / 100 : 0;
    const total = fromCents(cents(amount) + cents(commission));
    if (cents(src.balance) < cents(total)) throw insufficientFunds(cardId);

    await changeBalance(q, accountId, -total);
    if (tgt) await changeBalance(q, targetId, credited);

    const operationId = await insertOperation(q, { accountId, cardId, type: 'Перевод', amount, description });
    const paymentSystemTxId = external ? 'PS-' + crypto.randomBytes(6).toString('hex').toUpperCase() : null;
    await q(
      `INSERT INTO Transfer (OperationID, TargetAccountID, TargetBankBIC, TargetAccountNumber, RecipientName,
                             Commission, ExchangeRate, PaymentSystemTxID)
       VALUES (@operationId, @targetId, @bic, @number, @name,
               CAST(@commission AS DECIMAL(18,2)), @rate, @txId)`,
      {
        operationId,
        targetId,
        bic: external ? external.bic : null,
        number: external ? number : null,
        name: external ? external.name : null,
        commission,
        rate,
        txId: paymentSystemTxId,
      }
    );

    const balance = fromCents(cents(src.balance) - cents(total));
    await notify(q, src.clientId, 'Операция',
      `Перевод ${money(amount, src.currency)} со счёта ${maskNumber(src.accountNumber)}` +
      (commission ? `, комиссия ${money(commission, src.currency)}` : '') +
      `. Остаток: ${money(balance, src.currency)}.`);
    if (tgt && tgt.clientId !== src.clientId) {
      await notify(q, tgt.clientId, 'Операция',
        `Поступление ${money(credited, tgt.currency)} на счёт ${maskNumber(tgt.accountNumber)}.`);
    }

    return {
      operationId,
      balance,
      currency: src.currency,
      credited: tgt ? credited : null,
      creditedCurrency: tgt ? tgt.currency : null,
      commission,
      rate,
      paymentSystemTxId,
      external: Boolean(external),
    };
  });
}

/* ---------- история ---------- */

/** Операции по счёту: собственные и входящие переводы от других счетов. */
async function getHistory(accountId, limit = 100) {
  return query(
    `SELECT TOP (${Number(limit) || 100}) * FROM (
       SELECT o.OperationID AS id, o.OperationType AS opType,
              CASE WHEN o.OperationType IN (N'Пополнение', N'Выдача кредита', N'Закрытие вклада') THEN 1 ELSE -1 END AS direction,
              o.Amount AS amount, a.Currency AS currency, o.OperationDate AS opDate, o.Status AS status,
              o.RejectReason AS rejectReason, o.Description AS description,
              CASE WHEN tr.OperationID IS NOT NULL
                        THEN COALESCE(tr.RecipientName, CONCAT(tc.LastName, N' ', tc.FirstName))
                   WHEN pm.OperationID IS NOT NULL THEN pm.Payee END AS counterparty,
              RIGHT(RTRIM(bc.CardNumber), 4) AS cardLast4
         FROM BankOperation o
         JOIN BankAccount a ON a.AccountID = o.AccountID
         LEFT JOIN BankCard bc ON bc.CardID = o.CardID
         LEFT JOIN Transfer tr ON tr.OperationID = o.OperationID
         LEFT JOIN BankAccount ta ON ta.AccountID = tr.TargetAccountID
         LEFT JOIN Client tc ON tc.ClientID = ta.ClientID
         LEFT JOIN Payment pm ON pm.OperationID = o.OperationID
        WHERE o.AccountID = @accountId
       UNION ALL
       SELECT o.OperationID, N'Входящий перевод', 1,
              ROUND(o.Amount * ISNULL(tr.ExchangeRate, 1), 2), a.Currency, o.OperationDate, o.Status,
              NULL, o.Description, CONCAT(sc.LastName, N' ', sc.FirstName), NULL
         FROM Transfer tr
         JOIN BankOperation o ON o.OperationID = tr.OperationID
         JOIN BankAccount a   ON a.AccountID = tr.TargetAccountID
         JOIN BankAccount sa  ON sa.AccountID = o.AccountID
         JOIN Client sc       ON sc.ClientID = sa.ClientID
        WHERE tr.TargetAccountID = @accountId AND o.AccountID <> @accountId AND o.Status = N'Проведена'
     ) h
     ORDER BY h.opDate DESC, h.id DESC`,
    { accountId }
  );
}

module.exports = { OPERABLE_TYPES, cashIn, cashOut, payment, transfer, getHistory };
