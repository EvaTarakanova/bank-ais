'use strict';
const crypto = require('crypto');
const { query, withTransaction } = require('../db');
const { HttpError } = require('./errors');
const { logAudit } = require('./audit');
const { notify } = require('./notify');

// Учебные предложения. В исходной схеме нет отдельных таблиц продуктов.
const CREDIT_PRODUCTS = [
  { code: 'standard', name: 'Потребительский', min: 10000, max: 3000000, minTerm: 6, maxTerm: 60, rate: 18.9 },
  { code: 'purpose', name: 'Целевой', min: 50000, max: 5000000, minTerm: 6, maxTerm: 84, rate: 15.9 },
];
const DEPOSIT_PRODUCTS = [
  { code: '3m', name: 'Краткосрочный', termMonths: 3, rate: 8.0, earlyRate: 0 },
  { code: '6m', name: 'Накопительный', termMonths: 6, rate: 10.0, earlyRate: 0 },
  { code: '12m', name: 'Доходный', termMonths: 12, rate: 12.0, earlyRate: 0 },
];
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v, label) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, `${label}: укажите положительное число`);
  return round2(n);
};
function accountNumber() { return '4' + Array.from({ length: 19 }, () => crypto.randomInt(0, 10)).join(''); }
async function newAccount(q, { clientId, bankId, typeId, balance = 0 }) {
  let number;
  for (let i = 0; i < 10; i++) {
    number = accountNumber();
    const exists = await q('SELECT 1 AS x FROM BankAccount WHERE AccountNumber=@number', { number });
    if (!exists.length) break;
    number = null;
  }
  if (!number) throw new HttpError(500, 'Не удалось сформировать номер счёта');
  const rows = await q(
    `INSERT INTO BankAccount (AccountNumber, ClientID, BankID, AccountTypeID, Currency, Balance)
     OUTPUT INSERTED.AccountID AS id
     VALUES (@number,@clientId,@bankId,@typeId,'RUB',@balance)`,
    { number, clientId, bankId, typeId, balance }
  );
  return { id: rows[0].id, number };
}
async function accountTypes(q) {
  const rows = await q(`SELECT AccountTypeID AS id, Name AS name FROM AccountType WHERE Name IN (N'Дебетовый',N'Кредитный',N'Депозитный',N'Накопительный')`);
  return Object.fromEntries(rows.map(x => [x.name, x.id]));
}
async function getOwnedAccount(q, accountId, clientId, allowedTypes = ['Дебетовый','Накопительный']) {
  const rows = await q(
    `SELECT a.AccountID AS id,a.ClientID AS clientId,a.Balance AS balance,a.Currency AS currency,
            a.Status AS status,t.Name AS typeName,a.BankID AS bankId
       FROM BankAccount a JOIN AccountType t ON t.AccountTypeID=a.AccountTypeID
      WHERE a.AccountID=@accountId AND a.ClientID=@clientId`, { accountId, clientId }
  );
  const a = rows[0];
  if (!a) throw new HttpError(404, 'Счёт не найден');
  if (a.status !== 'Открыт') throw new HttpError(400, 'Счёт не открыт');
  if (!allowedTypes.includes(a.typeName)) throw new HttpError(400, 'Для этой операции выберите дебетовый или накопительный счёт');
  return a;
}

async function getOptions() {
  return { creditProducts: CREDIT_PRODUCTS, depositProducts: DEPOSIT_PRODUCTS };
}

async function submitCreditApplication(user, body) {
  const product = CREDIT_PRODUCTS.find(p => p.code === String(body.productCode));
  if (!product) throw new HttpError(400, 'Выберите кредитный продукт');
  const amount = num(body.amount, 'Сумма кредита');
  const termMonths = Number(body.termMonths);
  const monthlyIncome = Number(body.monthlyIncome);
  const payoutAccountId = Number(body.payoutAccountId);
  if (amount < product.min || amount > product.max) throw new HttpError(400, `Сумма должна быть от ${product.min.toLocaleString('ru-RU')} до ${product.max.toLocaleString('ru-RU')} ₽`);
  if (!Number.isInteger(termMonths) || termMonths < product.minTerm || termMonths > product.maxTerm) throw new HttpError(400, `Срок должен быть от ${product.minTerm} до ${product.maxTerm} месяцев`);
  if (!Number.isFinite(monthlyIncome) || monthlyIncome < 0) throw new HttpError(400, 'Укажите корректный ежемесячный доход');
  if (body.bkiConsent !== true && body.bkiConsent !== 'true' && body.bkiConsent !== 1) throw new HttpError(400, 'Необходимо согласие на проверку кредитной истории');
  const created = await withTransaction(async q => {
    const payout = await getOwnedAccount(q, payoutAccountId, user.id);
    const rows = await q(
      `INSERT INTO CreditApplication (ClientID,Amount,TermMonths,Purpose,MonthlyIncome,BkiConsent,PayoutAccountID,RequestedRate)
       OUTPUT INSERTED.ApplicationID AS id VALUES (@clientId,@amount,@term,@purpose,@income,1,@payout,@rate)`,
      { clientId: user.id, amount, term: termMonths, purpose: String(body.purpose || '').trim().slice(0,250) || null, income: round2(monthlyIncome), payout: payout.id, rate: product.rate }
    );
    await notify(q, user.id, 'Статус заявки', `Кредитная заявка №${rows[0].id} принята и ожидает рассмотрения.`);
    await logAudit(user, 'CreditApplication', rows[0].id, 'Создание', null, { amount, termMonths, product: product.name }, q);
    return { id: rows[0].id, status: 'Подана', product: product.name };
  });
  return created;
}

async function listClientCreditApplications(clientId) {
  return query(
    `SELECT ca.ApplicationID AS id,ca.Amount AS amount,ca.TermMonths AS termMonths,ca.Purpose AS purpose,
            ca.MonthlyIncome AS monthlyIncome,ca.ScoringScore AS scoringScore,ca.Status AS status,
            ca.RejectReason AS rejectReason,ca.CreatedAt AS createdAt,ca.DecidedAt AS decidedAt,
            ca.EmployeeID AS employeeId,ca.PayoutAccountID AS payoutAccountId,ca.RequestedRate AS requestedRate
       FROM CreditApplication ca WHERE ca.ClientID=@clientId ORDER BY ca.CreatedAt DESC`, { clientId }
  );
}
async function listStaffCreditApplications(status = '') {
  return query(
    `SELECT ca.ApplicationID AS id,ca.ClientID AS clientId,
            CONCAT(c.LastName,N' ',c.FirstName,N' ',ISNULL(c.MiddleName,N'')) AS clientName,
            c.Phone AS phone,ca.Amount AS amount,ca.TermMonths AS termMonths,ca.Purpose AS purpose,
            ca.MonthlyIncome AS monthlyIncome,ca.BkiConsent AS bkiConsent,ca.Status AS status,
            ca.RejectReason AS rejectReason,ca.CreatedAt AS createdAt,ca.DecidedAt AS decidedAt,
            ca.EmployeeID AS employeeId,ca.PayoutAccountID AS payoutAccountId,ca.RequestedRate AS requestedRate,a.AccountNumber AS payoutAccountNumber
       FROM CreditApplication ca JOIN Client c ON c.ClientID=ca.ClientID
       LEFT JOIN BankAccount a ON a.AccountID=ca.PayoutAccountID
      WHERE (@status=N'' OR ca.Status=@status) ORDER BY ca.CreatedAt`, { status }
  );
}
async function takeCreditApplication(id, user) {
  return withTransaction(async q => {
    const rows = await q('SELECT * FROM CreditApplication WITH (UPDLOCK,ROWLOCK) WHERE ApplicationID=@id', { id });
    const app = rows[0];
    if (!app) throw new HttpError(404, 'Заявка не найдена');
    if (!['Подана','На рассмотрении'].includes(app.Status)) throw new HttpError(409, 'Заявка уже рассмотрена');
    await q(`UPDATE CreditApplication SET Status=N'На рассмотрении',EmployeeID=@employeeId WHERE ApplicationID=@id`, { id, employeeId: user.id });
    await logAudit(user, 'CreditApplication', id, 'Изменение', { status: app.Status }, { status: 'На рассмотрении' }, q);
    return { status: 'На рассмотрении' };
  });
}
async function rejectCreditApplication(id, user, reason) {
  reason = String(reason || '').trim();
  if (!reason) throw new HttpError(400, 'Укажите причину отказа');
  return withTransaction(async q => {
    const rows = await q('SELECT * FROM CreditApplication WITH (UPDLOCK,ROWLOCK) WHERE ApplicationID=@id', { id });
    const app = rows[0];
    if (!app) throw new HttpError(404, 'Заявка не найдена');
    if (!['Подана','На рассмотрении'].includes(app.Status)) throw new HttpError(409, 'Заявка уже рассмотрена');
    await q(
      `EXEC dbo.sp_RejectCreditApplication
        @ApplicationID=@id,
        @EmployeeID=@employeeId,
        @RejectReason=@reason`,
      {
        id,
        employeeId: user.id,
        reason: reason.slice(0, 250)
      }
    );
    await notify(q, app.ClientID, 'Статус заявки', `Кредитная заявка №${id} отклонена. Причина: ${reason.slice(0,350)}`);
    await logAudit(user, 'CreditApplication', id, 'Изменение', { status: app.Status }, { status: 'Отклонена', reason }, q);
    return { status: 'Отклонена' };
  });
}
async function approveCreditApplication(id, user) {
  return withTransaction(async q => {
    const rows = await q('SELECT * FROM CreditApplication WITH (UPDLOCK,ROWLOCK) WHERE ApplicationID=@id', { id });
    const app = rows[0];
    if (!app) throw new HttpError(404, 'Заявка не найдена');
    if (!['Подана','На рассмотрении'].includes(app.Status)) throw new HttpError(409, 'Заявка уже рассмотрена');
    if (!app.PayoutAccountID) throw new HttpError(400, 'В заявке не указан счёт для зачисления кредита');
    const payout = await getOwnedAccount(q, app.PayoutAccountID, app.ClientID);
    const payoutLock = await q('SELECT Status AS status FROM BankAccount WITH (UPDLOCK,ROWLOCK) WHERE AccountID=@id', { id: payout.id });
    if (!payoutLock.length || payoutLock[0].status !== 'Открыт') throw new HttpError(400, 'Счёт для зачисления кредита больше не открыт');
    const types = await accountTypes(q);
    if (!types['Кредитный']) throw new HttpError(500, 'В справочнике отсутствует тип счёта «Кредитный»');
    const bankId = payout.bankId;
    const creditAcc = await newAccount(q, { clientId: app.ClientID, bankId, typeId: types['Кредитный'], balance: app.Amount });
    const start = new Date();
    const end = new Date(start); end.setMonth(end.getMonth() + app.TermMonths);
    const productRate = Number(app.RequestedRate || 18.9);
    const creditRows = await q(
      `INSERT INTO Credit (AccountID,ApplicationID,Principal,InterestRate,StartDate,EndDate,Status)
       OUTPUT INSERTED.CreditID AS id VALUES (@accountId,@appId,@principal,@rate,CAST(GETDATE() AS DATE),@end,N'Действует')`,
      { accountId: creditAcc.id, appId: id, principal: app.Amount, rate: productRate, end: end.toISOString().slice(0,10) }
    );
    await q('UPDATE BankAccount SET Balance=Balance+@amount WHERE AccountID=@accountId', { amount: app.Amount, accountId: payout.id });
    await q(`INSERT INTO BankOperation (AccountID,OperationType,Amount,Status,Description)
             VALUES (@accountId,N'Выдача кредита',@amount,N'Проведена',@description)`,
      { accountId: payout.id, amount: app.Amount, description: `Выдача кредита №${creditRows[0].id}` });
    await q(`UPDATE CreditApplication SET Status=N'Одобрена',EmployeeID=@employeeId,DecidedAt=SYSDATETIME() WHERE ApplicationID=@id`, { id, employeeId: user.id });
    await notify(q, app.ClientID, 'Статус заявки', `Кредитная заявка №${id} одобрена. Кредит №${creditRows[0].id} оформлен, средства зачислены на выбранный счёт.`);
    await logAudit(user, 'Credit', creditRows[0].id, 'Создание', null, { principal: app.Amount, rate: productRate, accountId: creditAcc.id }, q);
    await logAudit(user, 'CreditApplication', id, 'Изменение', { status: app.Status }, { status: 'Одобрена', creditId: creditRows[0].id }, q);
    return { creditId: creditRows[0].id, status: 'Одобрена', rate: productRate };
  });
}
async function listClientCredits(clientId) {
  return query(
    `SELECT cr.CreditID AS id,cr.Principal AS principal,cr.InterestRate AS interestRate,cr.StartDate AS startDate,
            cr.EndDate AS endDate,cr.Status AS status,a.Balance AS outstanding,a.AccountNumber AS accountNumber
       FROM Credit cr JOIN BankAccount a ON a.AccountID=cr.AccountID
      WHERE a.ClientID=@clientId ORDER BY cr.StartDate DESC`, { clientId }
  );
}
async function listStaffCredits() {
  return query(
    `SELECT cr.CreditID AS id,cr.Principal AS principal,cr.InterestRate AS interestRate,cr.StartDate AS startDate,
            cr.EndDate AS endDate,cr.Status AS status,a.Balance AS outstanding,a.AccountNumber AS accountNumber,
            CONCAT(c.LastName,N' ',c.FirstName,N' ',ISNULL(c.MiddleName,N'')) AS clientName
       FROM Credit cr JOIN BankAccount a ON a.AccountID=cr.AccountID JOIN Client c ON c.ClientID=a.ClientID
      ORDER BY cr.StartDate DESC`
  );
}
async function repayCredit(user, creditId, body) {
  const amount = num(body.amount, 'Сумма погашения');
  const sourceId = Number(body.sourceAccountId);
  if (!Number.isInteger(sourceId) || sourceId <= 0) throw new HttpError(400, 'Выберите счёт списания');
  return withTransaction(async q => {
    const rows = await q(
      `SELECT cr.CreditID AS id,cr.Status AS status,cr.AccountID AS creditAccountId,ca.ClientID AS clientId,
              ca.Balance AS outstanding,ca.BankID AS bankId
         FROM Credit cr WITH (UPDLOCK,ROWLOCK) JOIN BankAccount ca WITH (UPDLOCK,ROWLOCK) ON ca.AccountID=cr.AccountID
        WHERE cr.CreditID=@id AND ca.ClientID=@clientId`, { id: creditId, clientId: user.id }
    );
    const cr = rows[0];
    if (!cr) throw new HttpError(404, 'Кредит не найден');
    if (cr.status !== 'Действует' && cr.status !== 'Просрочен') throw new HttpError(400, 'Кредит уже погашен');
    const source = await getOwnedAccount(q, sourceId, user.id);
    const locked = await q('SELECT Balance AS balance,Status AS status FROM BankAccount WITH (UPDLOCK,ROWLOCK) WHERE AccountID=@id', { id: source.id });
    const balance = Number(locked[0].balance);
    if (locked[0].status !== 'Открыт') throw new HttpError(400, 'Счёт списания больше не открыт');
    if (balance < amount) throw new HttpError(400, 'Недостаточно средств на счёте списания');
    if (amount > Number(cr.outstanding)) throw new HttpError(400, 'Сумма превышает остаток задолженности');
    await q('UPDATE BankAccount SET Balance=Balance-@amount WHERE AccountID=@id', { amount, id: source.id });
    await q('UPDATE BankAccount SET Balance=Balance-@amount WHERE AccountID=@id', { amount, id: cr.creditAccountId });
    await q(`INSERT INTO BankOperation (AccountID,OperationType,Amount,Status,Description)
             VALUES (@accountId,N'Погашение кредита',@amount,N'Проведена',@description)`,
      { accountId: source.id, amount, description: `Погашение кредита №${creditId}` });
    const left = round2(Number(cr.outstanding) - amount);
    if (left <= 0) await q(`UPDATE Credit SET Status=N'Погашен' WHERE CreditID=@id`, { id: creditId });
    await notify(q, user.id, 'Операция', `Погашение кредита №${creditId}: ${amount.toFixed(2)} ₽. Остаток: ${Math.max(0,left).toFixed(2)} ₽.`);
    await logAudit(user, 'Credit', creditId, 'Изменение', { outstanding: cr.outstanding, status: cr.status }, { outstanding: Math.max(0,left), status: left <= 0 ? 'Погашен' : cr.status }, q);
    return { paid: amount, outstanding: Math.max(0,left), status: left <= 0 ? 'Погашен' : cr.status };
  });
}

async function listClientDeposits(clientId) {
  return query(
    `SELECT d.DepositID AS id,d.Amount AS amount,d.InterestRate AS interestRate,d.StartDate AS startDate,
            d.EndDate AS endDate,d.Status AS status,a.Balance AS balance,a.AccountNumber AS accountNumber
       FROM Deposit d JOIN BankAccount a ON a.AccountID=d.AccountID
      WHERE a.ClientID=@clientId ORDER BY d.StartDate DESC`, { clientId }
  );
}
async function listStaffDeposits() {
  return query(
    `SELECT d.DepositID AS id,d.Amount AS amount,d.InterestRate AS interestRate,d.StartDate AS startDate,
            d.EndDate AS endDate,d.Status AS status,a.Balance AS balance,a.AccountNumber AS accountNumber,
            CONCAT(c.LastName,N' ',c.FirstName,N' ',ISNULL(c.MiddleName,N'')) AS clientName
       FROM Deposit d JOIN BankAccount a ON a.AccountID=d.AccountID JOIN Client c ON c.ClientID=a.ClientID
      ORDER BY d.StartDate DESC`
  );
}
async function openDeposit(user, body) {
  const product = DEPOSIT_PRODUCTS.find(p => p.code === String(body.productCode));
  if (!product) throw new HttpError(400, 'Выберите вкладный продукт');
  const amount = num(body.amount, 'Сумма вклада');
  const sourceId = Number(body.sourceAccountId);
  if (!Number.isInteger(sourceId) || sourceId <= 0) throw new HttpError(400, 'Выберите счёт списания');
  if (amount < 1000) throw new HttpError(400, 'Минимальная сумма вклада — 1 000 ₽');
  return withTransaction(async q => {
    const source = await getOwnedAccount(q, sourceId, user.id);
    const locked = await q('SELECT Balance AS balance,Status AS status FROM BankAccount WITH (UPDLOCK,ROWLOCK) WHERE AccountID=@id', { id: source.id });
    if (locked[0].status !== 'Открыт') throw new HttpError(400, 'Счёт списания больше не открыт');
    if (Number(locked[0].balance) < amount) throw new HttpError(400, 'Недостаточно средств на выбранном счёте');
    const types = await accountTypes(q);
    if (!types['Депозитный']) throw new HttpError(500, 'В справочнике отсутствует тип счёта «Депозитный»');
    const depAcc = await newAccount(q, { clientId: user.id, bankId: source.bankId, typeId: types['Депозитный'], balance: amount });
    const start = new Date(); const end = new Date(start); end.setMonth(end.getMonth() + product.termMonths);
    const rows = await q(
      `INSERT INTO Deposit (AccountID,Amount,InterestRate,StartDate,EndDate,Status)
       OUTPUT INSERTED.DepositID AS id VALUES (@accountId,@amount,@rate,CAST(GETDATE() AS DATE),@end,N'Действует')`,
      { accountId: depAcc.id, amount, rate: product.rate, end: end.toISOString().slice(0,10) }
    );
    await q('UPDATE BankAccount SET Balance=Balance-@amount WHERE AccountID=@id', { amount, id: source.id });
    await q(`INSERT INTO BankOperation (AccountID,OperationType,Amount,Status,Description)
             VALUES (@accountId,N'Открытие вклада',@amount,N'Проведена',@description)`,
      { accountId: source.id, amount, description: `Открытие вклада №${rows[0].id}` });
    await notify(q, user.id, 'Операция', `Вклад №${rows[0].id} открыт на ${product.termMonths} мес. под ${product.rate}% годовых.`);
    await logAudit(user, 'Deposit', rows[0].id, 'Создание', null, { amount, rate: product.rate, termMonths: product.termMonths }, q);
    return { id: rows[0].id, accountNumber: depAcc.number, rate: product.rate, endDate: end.toISOString().slice(0,10) };
  });
}
async function closeDeposit(user, depositId, body) {
  const payoutId = Number(body.payoutAccountId);
  if (!Number.isInteger(payoutId) || payoutId <= 0) throw new HttpError(400, 'Выберите счёт для возврата средств');
  return withTransaction(async q => {
    const rows = await q(
      `SELECT d.*,a.ClientID AS clientId,a.Balance AS balance,a.AccountID AS depositAccountId
         FROM Deposit d WITH (UPDLOCK,ROWLOCK) JOIN BankAccount a WITH (UPDLOCK,ROWLOCK) ON a.AccountID=d.AccountID
        WHERE d.DepositID=@id AND a.ClientID=@clientId`, { id: depositId, clientId: user.id }
    );
    const dep = rows[0];
    if (!dep) throw new HttpError(404, 'Вклад не найден');
    if (dep.Status !== 'Действует') throw new HttpError(400, 'Вклад уже закрыт');
    const payout = await getOwnedAccount(q, payoutId, user.id);
    const payoutLock = await q('SELECT Status AS status FROM BankAccount WITH (UPDLOCK,ROWLOCK) WHERE AccountID=@id', { id: payout.id });
    if (!payoutLock.length || payoutLock[0].status !== 'Открыт') throw new HttpError(400, 'Счёт для возврата средств больше не открыт');
    const today = new Date();
    const endDate = new Date(dep.EndDate);
    const matured = today >= endDate;
    // Проценты рассчитываются единовременно при закрытии. При досрочном закрытии ставка 0%.
    // В исходной таблице нет срока в месяцах — используем фактическое число дней.
    const startDate = new Date(dep.StartDate);
    const days = Math.max(0, Math.round((endDate - startDate) / 86400000));
    const actualInterest = matured ? round2(Number(dep.Amount) * Number(dep.InterestRate) / 100 * days / 365) : 0;
    const total = round2(Number(dep.Amount) + actualInterest);
    const locked = await q('SELECT Balance AS balance,Status AS status FROM BankAccount WITH (UPDLOCK,ROWLOCK) WHERE AccountID=@id', { id: dep.depositAccountId });
    const depBalance = Number(locked[0].balance);
    if (depBalance < Number(dep.Amount)) throw new HttpError(409, 'Остаток депозитного счёта меньше суммы вклада');
    await q('UPDATE BankAccount SET Balance=0,Status=N\'Закрыт\',CloseDate=CAST(GETDATE() AS DATE) WHERE AccountID=@id', { id: dep.depositAccountId });
    await q('UPDATE BankAccount SET Balance=Balance+@total WHERE AccountID=@id', { total, id: payout.id });
    await q(`UPDATE Deposit SET Status=N'Закрыт' WHERE DepositID=@id`, { id: depositId });
    await q(`INSERT INTO BankOperation (AccountID,OperationType,Amount,Status,Description)
             VALUES (@accountId,N'Закрытие вклада',@amount,N'Проведена',@description)`,
      { accountId: payout.id, amount: total, description: `Возврат вклада №${depositId}; проценты ${actualInterest.toFixed(2)} ₽` });
    await notify(q, user.id, 'Операция', `Вклад №${depositId} закрыт. Возвращено ${total.toFixed(2)} ₽, в том числе проценты ${actualInterest.toFixed(2)} ₽.`);
    await logAudit(user, 'Deposit', depositId, 'Изменение', { status: dep.Status }, { status: 'Закрыт', returned: total, interest: actualInterest }, q);
    return { returned: total, interest: actualInterest, early: !matured };
  });
}

module.exports = {
  CREDIT_PRODUCTS, DEPOSIT_PRODUCTS, getOptions, submitCreditApplication,
  listClientCreditApplications, listStaffCreditApplications, takeCreditApplication,
  rejectCreditApplication, approveCreditApplication, listClientCredits, listStaffCredits,
  repayCredit, listClientDeposits, listStaffDeposits, openDeposit, closeDeposit,
};
