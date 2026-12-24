'use strict';
/** Аналитическая панель. Все маршруты доступны только сотруднику с ролью «Аналитик». */
const express = require('express');
const { query } = require('../db');
const { ROLES, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../services/errors');

const router = express.Router();
router.use(requireRole(ROLES.ANALYST));

function parseDate(value, label) {
  if (!value) return null;
  const s = String(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const valid = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).toISOString().slice(0, 10) === s;
  if (!valid) {
    const err = new Error(`Некорректная дата «${label}»`);
    err.status = 400;
    throw err;
  }
  return s;
}

router.get('/dashboard', asyncHandler(async (req, res) => {
  const toDate = parseDate(req.query.to, 'по');
  const fromDate = parseDate(req.query.from, 'с');
  if (fromDate && toDate && fromDate > toDate) {
    return res.status(400).json({ error: 'Начальная дата не может быть позже конечной' });
  }

  const dates = await query(
    `SELECT COALESCE(@fromDate, CONVERT(date, DATEADD(month,-11,GETDATE()))) AS dateFrom,
            COALESCE(@toDate, CONVERT(date, GETDATE())) AS dateTo`,
    { fromDate, toDate }
  );
  const dateFrom = dates[0].dateFrom;
  const dateTo = dates[0].dateTo;
  const params = { dateFrom, dateTo };

  const [summary, monthly, operationTypes, applicationStatuses, creditStatuses, depositStatuses] = await Promise.all([
    query(
      `SELECT
        (SELECT COUNT(*) FROM Client WHERE Status=N'Активен') AS activeClients,
        (SELECT COUNT(*) FROM BankAccount WHERE Status=N'Открыт') AS openAccounts,
        (SELECT COUNT(*) FROM Credit WHERE Status IN (N'Действует',N'Просрочен')) AS activeCredits,
        (SELECT COALESCE(SUM(a.Balance),0) FROM Credit cr JOIN BankAccount a ON a.AccountID=cr.AccountID WHERE cr.Status IN (N'Действует',N'Просрочен')) AS creditOutstanding,
        (SELECT COUNT(*) FROM Deposit WHERE Status=N'Действует') AS activeDeposits,
        (SELECT COALESCE(SUM(a.Balance),0) FROM Deposit d JOIN BankAccount a ON a.AccountID=d.AccountID WHERE d.Status=N'Действует') AS depositBalance,
        (SELECT COUNT(*) FROM BankOperation o WHERE o.Status=N'Проведена' AND o.OperationDate >= @dateFrom AND o.OperationDate < DATEADD(day,1,@dateTo)) AS operationsCount,
        (SELECT COALESCE(SUM(o.Amount),0) FROM BankOperation o WHERE o.Status=N'Проведена' AND o.OperationDate >= @dateFrom AND o.OperationDate < DATEADD(day,1,@dateTo)) AS operationsAmount`, params
    ),
    query(
      `SELECT CONVERT(char(7),o.OperationDate,120) AS month,
              COUNT(*) AS operationsCount, COALESCE(SUM(o.Amount),0) AS operationsAmount
         FROM BankOperation o
        WHERE o.Status=N'Проведена' AND o.OperationDate >= @dateFrom AND o.OperationDate < DATEADD(day,1,@dateTo)
        GROUP BY YEAR(o.OperationDate),MONTH(o.OperationDate),CONVERT(char(7),o.OperationDate,120)
        ORDER BY YEAR(o.OperationDate),MONTH(o.OperationDate)`, params
    ),
    query(
      `SELECT o.OperationType AS name, COUNT(*) AS count, COALESCE(SUM(o.Amount),0) AS amount
         FROM BankOperation o
        WHERE o.Status=N'Проведена' AND o.OperationDate >= @dateFrom AND o.OperationDate < DATEADD(day,1,@dateTo)
        GROUP BY o.OperationType ORDER BY amount DESC`
      , params
    ),
    query(`SELECT Status AS name, COUNT(*) AS count FROM CreditApplication GROUP BY Status ORDER BY count DESC`),
    query(`SELECT cr.Status AS name, COUNT(*) AS count, COALESCE(SUM(a.Balance),0) AS balance
             FROM Credit cr JOIN BankAccount a ON a.AccountID=cr.AccountID
            GROUP BY cr.Status ORDER BY count DESC`),
    query(`SELECT d.Status AS name, COUNT(*) AS count, COALESCE(SUM(a.Balance),0) AS balance
             FROM Deposit d JOIN BankAccount a ON a.AccountID=d.AccountID
            GROUP BY d.Status ORDER BY count DESC`),
  ]);

  res.json({
    period: { from: dateFrom, to: dateTo },
    summary: summary[0], monthly, operationTypes,
    applicationStatuses, creditStatuses, depositStatuses,
  });
}));

module.exports = router;
