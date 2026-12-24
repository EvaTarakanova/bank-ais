'use strict';
/** Модуль 1. Клиенты: регистрация, поиск, редактирование, блокировка, архивирование. */
const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { ROLES, requireRole } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { HttpError, asyncHandler, parseId, likePattern } = require('../services/errors');

const router = express.Router();
const READ = requireRole(ROLES.OPERATOR, ROLES.CREDIT);
const WRITE = requireRole(ROLES.OPERATOR);

const STATUSES = ['Активен', 'Заблокирован', 'Архивирован'];

const CLIENT_SELECT = `
  SELECT c.ClientID AS id, c.LastName AS lastName, c.FirstName AS firstName, c.MiddleName AS middleName,
         c.BirthDate AS birthDate, c.Passport AS passport, c.Phone AS phone, c.Email AS email,
         c.Login AS login, c.Status AS status, c.RegisterDate AS registerDate,
         (SELECT COUNT(*) FROM BankAccount a
           WHERE a.ClientID = c.ClientID AND a.Status <> N'Закрыт') AS openAccounts
    FROM Client c`;

/* ---------- проверки ввода ---------- */

function parseClient(body) {
  const s = (v) => (v == null ? '' : String(v).trim());
  const d = {
    lastName: s(body.lastName),
    firstName: s(body.firstName),
    middleName: s(body.middleName) || null,
    birthDate: s(body.birthDate),
    passport: s(body.passport).replace(/\s+/g, ''),
    phone: s(body.phone) || null,
    email: s(body.email) || null,
  };

  if (!d.lastName || !d.firstName) throw new HttpError(400, 'Укажите фамилию и имя');
  if ([d.lastName, d.firstName, d.middleName || ''].some((v) => v.length > 60)) {
    throw new HttpError(400, 'ФИО: не более 60 символов в каждой части');
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.birthDate) || Number.isNaN(Date.parse(d.birthDate))) {
    throw new HttpError(400, 'Укажите корректную дату рождения');
  }
  const bd = new Date(d.birthDate + 'T00:00:00Z');
  const now = new Date();
  let age = now.getUTCFullYear() - bd.getUTCFullYear();
  const m = now.getUTCMonth() - bd.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < bd.getUTCDate())) age -= 1;
  if (age < 18) throw new HttpError(400, 'Клиентом банка может быть только совершеннолетний');
  if (age > 120) throw new HttpError(400, 'Проверьте дату рождения');

  if (!/^\d{10}$/.test(d.passport)) {
    throw new HttpError(400, 'Паспорт: 10 цифр (серия 4 цифры и номер 6 цифр)');
  }
  d.passport = d.passport.slice(0, 4) + ' ' + d.passport.slice(4);

  if (d.phone && !/^[+\d][\d\s()-]{5,18}$/.test(d.phone)) throw new HttpError(400, 'Некорректный телефон');
  if (d.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) throw new HttpError(400, 'Некорректный email');
  if (d.email && d.email.length > 100) throw new HttpError(400, 'Email слишком длинный');

  return d;
}

function validateAccess(login, password) {
  if (!/^[A-Za-z0-9_.-]{3,50}$/.test(login)) {
    throw new HttpError(400, 'Логин: 3–50 символов, латиница, цифры, точка, дефис, подчёркивание');
  }
  if (password.length < 6) throw new HttpError(400, 'Пароль: не менее 6 символов');
}

/** Логин должен быть уникален среди и сотрудников, и клиентов (вход общий). */
async function loginTaken(login, exceptClientId = 0) {
  const r = await query(
    `SELECT 1 AS x FROM Employee WHERE Login = @login
     UNION ALL
     SELECT 1 FROM Client WHERE Login = @login AND ClientID <> @except`,
    { login, except: exceptClientId }
  );
  return r.length > 0;
}

async function passportTaken(passport, exceptClientId = 0) {
  const r = await query('SELECT 1 AS x FROM Client WHERE Passport = @passport AND ClientID <> @except', {
    passport,
    except: exceptClientId,
  });
  return r.length > 0;
}

async function getClient(id) {
  const r = await query(CLIENT_SELECT + ' WHERE c.ClientID = @id', { id });
  return r[0] || null;
}

const isoDate = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);

/* ---------- маршруты ---------- */

// список с поиском: ФИО, паспорт, телефон или номер клиента
router.get('/', READ, asyncHandler(async (req, res) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '');
  const params = {};
  const where = [];

  if (STATUSES.includes(status)) {
    where.push('c.Status = @status');
    params.status = status;
  }
  if (search) {
    params.like = likePattern(search);
    params.search = search;
    where.push(
      `(CONCAT(c.LastName, N' ', c.FirstName, N' ', ISNULL(c.MiddleName, N'')) LIKE @like
        OR c.Passport LIKE @like OR c.Phone LIKE @like
        OR CAST(c.ClientID AS NVARCHAR(10)) = @search)`
    );
  }

  const rows = await query(
    CLIENT_SELECT.replace('SELECT', 'SELECT TOP (200)') +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY c.LastName, c.FirstName',
    params
  );
  res.json({ clients: rows });
}));

router.get('/:id', READ, asyncHandler(async (req, res) => {
  const client = await getClient(parseId(req.params.id));
  if (!client) throw new HttpError(404, 'Клиент не найден');
  res.json({ client });
}));

// регистрация клиента (доступ в личный кабинет можно задать сразу или позже)
router.post('/', WRITE, asyncHandler(async (req, res) => {
  const d = parseClient(req.body);
  const login = String(req.body.login || '').trim();
  const password = String(req.body.password || '');

  let hash = null;
  if (login || password) {
    validateAccess(login, password);
    if (await loginTaken(login)) throw new HttpError(409, 'Такой логин уже занят');
    hash = await bcrypt.hash(password, 10);
  }
  if (await passportTaken(d.passport)) {
    throw new HttpError(409, 'Клиент с таким паспортом уже зарегистрирован');
  }

  const r = await query(
    `INSERT INTO Client (LastName, FirstName, MiddleName, BirthDate, Passport, Phone, Email, Login, PasswordHash)
     OUTPUT INSERTED.ClientID AS id
     VALUES (@lastName, @firstName, @middleName, @birthDate, @passport, @phone, @email, @login, @hash)`,
    { ...d, login: login || null, hash }
  );
  const id = r[0].id;
  await logAudit(req.session.user, 'Client', id, 'Создание', null, d);
  res.status(201).json({ id });
}));

router.put('/:id', WRITE, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const old = await getClient(id);
  if (!old) throw new HttpError(404, 'Клиент не найден');
  if (old.status === 'Архивирован') throw new HttpError(409, 'Архивного клиента редактировать нельзя');

  const d = parseClient(req.body);
  if (await passportTaken(d.passport, id)) {
    throw new HttpError(409, 'Клиент с таким паспортом уже зарегистрирован');
  }

  await query(
    `UPDATE Client
        SET LastName = @lastName, FirstName = @firstName, MiddleName = @middleName,
            BirthDate = @birthDate, Passport = @passport, Phone = @phone, Email = @email
      WHERE ClientID = @id`,
    { ...d, id }
  );

  // в журнал попадают только изменившиеся поля
  const before = {};
  const after = {};
  for (const key of Object.keys(d)) {
    const o = isoDate(old[key]) ?? null;
    if (o !== d[key]) {
      before[key] = o;
      after[key] = d[key];
    }
  }
  if (Object.keys(after).length) await logAudit(req.session.user, 'Client', id, 'Изменение', before, after);
  res.json({ ok: true });
}));

// блокировка, разблокировка, архивирование (вместо удаления) и восстановление
router.post('/:id/status', WRITE, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const status = String(req.body.status || '');
  if (!STATUSES.includes(status)) throw new HttpError(400, 'Некорректный статус');

  const client = await getClient(id);
  if (!client) throw new HttpError(404, 'Клиент не найден');
  if (client.status === status) throw new HttpError(409, 'Этот статус уже установлен');

  if (status === 'Архивирован' && client.openAccounts > 0) {
    throw new HttpError(409, 'Нельзя архивировать клиента, у которого есть незакрытые счета');
  }

  await query('UPDATE Client SET Status = @status WHERE ClientID = @id', { status, id });
  await logAudit(
    req.session.user, 'Client', id,
    status === 'Архивирован' ? 'Архивирование' : 'Изменение',
    { status: client.status }, { status }
  );
  res.json({ ok: true });
}));

// логин и пароль для входа в личный кабинет
router.post('/:id/access', WRITE, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const login = String(req.body.login || '').trim();
  const password = String(req.body.password || '');

  const client = await getClient(id);
  if (!client) throw new HttpError(404, 'Клиент не найден');
  if (client.status === 'Архивирован') throw new HttpError(409, 'Клиент в архиве');

  validateAccess(login, password);
  if (await loginTaken(login, id)) throw new HttpError(409, 'Такой логин уже занят');

  const hash = await bcrypt.hash(password, 10);
  await query('UPDATE Client SET Login = @login, PasswordHash = @hash WHERE ClientID = @id', { login, hash, id });
  // пароль в журнал не пишем
  await logAudit(req.session.user, 'Client', id, 'Изменение', { login: client.login }, { login });
  res.json({ ok: true });
}));

module.exports = router;
