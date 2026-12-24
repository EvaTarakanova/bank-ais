'use strict';
/** Модули 6–7: рабочее место кредитного специалиста и операциониста. */
const express = require('express');
const { ROLES, requireRole } = require('../middleware/auth');
const finance = require('../services/credit-deposit');
const { asyncHandler, parseId } = require('../services/errors');
const router = express.Router();
const staff = requireRole(ROLES.CREDIT, ROLES.OPERATOR);
router.use(staff);

router.get('/credit-applications', requireRole(ROLES.CREDIT), asyncHandler(async (req, res) => {
  res.json({ applications: await finance.listStaffCreditApplications(String(req.query.status || '')) });
}));
router.post('/credit-applications/:id/take', requireRole(ROLES.CREDIT), asyncHandler(async (req, res) => {
  res.json(await finance.takeCreditApplication(parseId(req.params.id), req.session.user));
}));
router.post('/credit-applications/:id/approve', requireRole(ROLES.CREDIT), asyncHandler(async (req, res) => {
  res.json(await finance.approveCreditApplication(parseId(req.params.id), req.session.user));
}));
router.post('/credit-applications/:id/reject', requireRole(ROLES.CREDIT), asyncHandler(async (req, res) => {
  res.json(await finance.rejectCreditApplication(parseId(req.params.id), req.session.user, req.body.reason));
}));
router.get('/credits', asyncHandler(async (_req, res) => {
  res.json({ credits: await finance.listStaffCredits() });
}));
router.get('/deposits', asyncHandler(async (_req, res) => {
  res.json({ deposits: await finance.listStaffDeposits() });
}));
module.exports = router;
