'use strict';
/** Модуль 3. Карты и заявки на карты — рабочее место сотрудника. */
const express = require('express');
const { ROLES, requireRole } = require('../middleware/auth');
const cards = require('../services/cards');
const { HttpError, asyncHandler, parseId } = require('../services/errors');

/* ---------- карты ---------- */
const cardsRouter = express.Router();

cardsRouter.get('/', requireRole(ROLES.OPERATOR, ROLES.CREDIT), asyncHandler(async (req, res) => {
  res.json({ cards: await cards.listCards({ search: String(req.query.search || '').trim(), status: String(req.query.status || '') }) });
}));

cardsRouter.get('/:id', requireRole(ROLES.OPERATOR, ROLES.CREDIT), asyncHandler(async (req, res) => {
  const card = await cards.getCard(parseId(req.params.id));
  if (!card) throw new HttpError(404, 'Карта не найдена');
  res.json({ card });
}));

// блокировка, разблокировка, закрытие
cardsRouter.post('/:id/status', requireRole(ROLES.OPERATOR), asyncHandler(async (req, res) => {
  res.json(await cards.setCardStatus(req.session.user, parseId(req.params.id), String(req.body.status || '')));
}));

/* ---------- заявки на карты ---------- */
const appsRouter = express.Router();
const REVIEWERS = requireRole(ROLES.OPERATOR, ROLES.CREDIT);

appsRouter.get('/', REVIEWERS, asyncHandler(async (req, res) => {
  res.json({ applications: await cards.listApplications(req.session.user, String(req.query.status || '')) });
}));
appsRouter.post('/:id/take', REVIEWERS, asyncHandler(async (req, res) => {
  res.json(await cards.takeApplication(parseId(req.params.id), req.session.user));
}));
appsRouter.post('/:id/approve', REVIEWERS, asyncHandler(async (req, res) => {
  res.json(await cards.approveApplication(parseId(req.params.id), req.session.user));
}));
appsRouter.post('/:id/reject', REVIEWERS, asyncHandler(async (req, res) => {
  res.json(await cards.rejectApplication(parseId(req.params.id), req.session.user, req.body.reason));
}));

module.exports = { cardsRouter, appsRouter };
