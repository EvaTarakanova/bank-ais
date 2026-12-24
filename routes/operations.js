'use strict';
/** Модули 4–5. Операции, выполняемые сотрудником (касса), и журнал операций. */
const express = require('express');
const { query } = require('../db');
const { ROLES, requireRole } = require('../middleware/auth');
const ops = require('../services/operations');
const { asyncHandler, likePattern } = require('../services/errors');

const router = express.Router();
router.use(requireRole(ROLES.OPERATOR));

const TYPES = ['Пополнение', 'Снятие', 'Перевод', 'Платёж'];
const STATUSES = ['Ожидает', 'Проведена', 'Отклонена'];

// журнал последних операций по всему банку
router.get('/', asyncHandler(async (req, res) => {
  const search = String(req.query.search || '').trim();
  const type = String(req.query.type || '');
  const status = String(req.query.status || '');
  const params = {};
  const where = [];

  if (TYPES.includes(type)) { where.push('o.OperationType = @type'); params.type = type; }
  if (STATUSES.includes(status)) { where.push('o.Status = @status'); params.status = status; }
  if (search) {
    params.like = likePattern(search);
    where.push(`(a.AccountNumber LIKE @like OR CONCAT(c.LastName, N' ', c.FirstName) LIKE @like)`);
  }

  const rows = await query(
    `SELECT TOP (100) o.OperationID AS id, o.OperationDate AS opDate, o.OperationType AS opType,
            o.Status AS status, o.Amount AS amount, a.Currency AS currency,
            a.AccountNumber AS accountNumber, CONCAT(c.LastName, N' ', c.FirstName) AS clientName,
            CASE WHEN o.OperationType IN (N'Пополнение', N'Выдача кредита', N'Закрытие вклада') THEN 1 ELSE -1 END AS direction,
            o.RejectReason AS rejectReason, o.Description AS description,
            CASE WHEN tr.OperationID IS NOT NULL
                      THEN COALESCE(tr.RecipientName, CONCAT(tc.LastName, N' ', tc.FirstName))
                 WHEN pm.OperationID IS NOT NULL THEN pm.Payee END AS counterparty,
            RIGHT(RTRIM(bc.CardNumber), 4) AS cardLast4
       FROM BankOperation o
       JOIN BankAccount a ON a.AccountID = o.AccountID
       JOIN Client c      ON c.ClientID = a.ClientID
       LEFT JOIN BankCard bc ON bc.CardID = o.CardID
       LEFT JOIN Transfer tr ON tr.OperationID = o.OperationID
       LEFT JOIN BankAccount ta ON ta.AccountID = tr.TargetAccountID
       LEFT JOIN Client tc ON tc.ClientID = ta.ClientID
       LEFT JOIN Payment pm ON pm.OperationID = o.OperationID` +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY o.OperationDate DESC, o.OperationID DESC',
    params
  );
  res.json({ operations: rows });
}));

const handler = (fn) => asyncHandler(async (req, res) => {
  res.status(201).json(await fn(req.body, req.session.user));
});

router.post('/cash-in', handler(ops.cashIn));
router.post('/cash-out', handler(ops.cashOut));
router.post('/payment', handler(ops.payment));
router.post('/transfer', handler(ops.transfer));

module.exports = router;
