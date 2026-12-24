'use strict';
/** Личный кабинет клиента: данные и операции только вошедшего клиента. */
const express = require('express');
const { query } = require('../db');
const { requireClient } = require('../middleware/auth');
const ops = require('../services/operations');
const cardsService = require('../services/cards');
const finance = require('../services/credit-deposit');
const { HttpError, asyncHandler, parseId } = require('../services/errors');

const router = express.Router();
router.use(requireClient);

router.get('/accounts', asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT a.AccountID AS id, a.AccountNumber AS accountNumber, t.Name AS typeName,
            a.Currency AS currency, a.Balance AS balance, a.OpenDate AS openDate,
            a.CloseDate AS closeDate, a.Status AS status
       FROM BankAccount a JOIN AccountType t ON t.AccountTypeID = a.AccountTypeID
      WHERE a.ClientID = @clientId
      ORDER BY CASE WHEN a.Status = N'Закрыт' THEN 1 ELSE 0 END, a.AccountID`,
    { clientId: req.session.user.id }
  );
  // operable — можно ли выполнять операции по счёту
  const accounts = rows.map((a) => ({
    ...a,
    operable: a.status === 'Открыт' && ops.OPERABLE_TYPES.includes(a.typeName),
  }));
  res.json({ accounts });
}));

// история операций по своему счёту
router.get('/accounts/:id/history', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const own = await query('SELECT 1 AS x FROM BankAccount WHERE AccountID = @id AND ClientID = @clientId',
    { id, clientId: req.session.user.id });
  if (!own.length) throw new HttpError(404, 'Счёт не найден');
  res.json({ operations: await ops.getHistory(id, 100) });
}));


/* ---------- модули 6–7: кредиты и вклады ---------- */
router.get('/finance-options', asyncHandler(async (_req, res) => {
  res.json(await finance.getOptions());
}));
router.get('/credit-applications', asyncHandler(async (req, res) => {
  res.json({ applications: await finance.listClientCreditApplications(req.session.user.id) });
}));
router.post('/credit-applications', asyncHandler(async (req, res) => {
  res.status(201).json(await finance.submitCreditApplication(req.session.user, req.body));
}));
router.get('/credits', asyncHandler(async (req, res) => {
  res.json({ credits: await finance.listClientCredits(req.session.user.id) });
}));
router.post('/credits/:id/pay', asyncHandler(async (req, res) => {
  res.json(await finance.repayCredit(req.session.user, parseId(req.params.id), req.body));
}));
router.get('/deposits', asyncHandler(async (req, res) => {
  res.json({ deposits: await finance.listClientDeposits(req.session.user.id) });
}));
router.post('/deposits', asyncHandler(async (req, res) => {
  res.status(201).json(await finance.openDeposit(req.session.user, req.body));
}));
router.post('/deposits/:id/close', asyncHandler(async (req, res) => {
  res.json(await finance.closeDeposit(req.session.user, parseId(req.params.id), req.body));
}));

/* ---------- карты и заявки на карты ---------- */

router.get('/card-options', asyncHandler(async (req, res) => {
  res.json(await cardsService.getCardOptions());
}));

router.get('/card-applications', asyncHandler(async (req, res) => {
  res.json({ applications: await cardsService.listClientApplications(req.session.user.id) });
}));

router.post('/card-applications', asyncHandler(async (req, res) => {
  res.status(201).json(await cardsService.submitApplication(req.session.user, req.body));
}));

router.get('/cards', asyncHandler(async (req, res) => {
  res.json({ cards: await cardsService.listClientCards(req.session.user.id) });
}));

// клиент может только заблокировать свою карту; разблокирует сотрудник
router.post('/cards/:id/block', asyncHandler(async (req, res) => {
  res.json(await cardsService.setCardStatus(req.session.user, parseId(req.params.id), 'Заблокирована'));
}));

router.post('/cards/:id/limits', asyncHandler(async (req, res) => {
  res.json(await cardsService.setLimits(req.session.user, parseId(req.params.id), req.body));
}));

router.post('/transfers', asyncHandler(async (req, res) => {
  res.status(201).json(await ops.transfer(req.body, req.session.user));
}));

router.post('/payments', asyncHandler(async (req, res) => {
  res.status(201).json(await ops.payment(req.body, req.session.user));
}));

module.exports = router;
