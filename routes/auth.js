'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');

const router = express.Router();

const fullName = (r) => `${r.LastName} ${r.FirstName}${r.MiddleName ? ' ' + r.MiddleName : ''}`;

/** Вход: сначала ищем среди сотрудников, затем среди клиентов. */
router.post('/login', async (req, res, next) => {
  try {
    const login = String(req.body.login || '').trim();
    const password = String(req.body.password || '');
    if (!login || !password) {
      return res.status(400).json({ error: 'Введите логин и пароль' });
    }

    let account = null;

    const emp = await query(
      `SELECT e.EmployeeID AS id, e.LastName, e.FirstName, e.MiddleName,
              e.PasswordHash, e.Status, r.Name AS role
         FROM Employee e JOIN Role r ON r.RoleID = e.RoleID
        WHERE e.Login = @login`,
      { login }
    );
    if (emp[0]) {
      account = { kind: 'employee', role: emp[0].role, row: emp[0] };
    } else {
      const cl = await query(
        `SELECT ClientID AS id, LastName, FirstName, MiddleName, PasswordHash, Status
           FROM Client WHERE Login = @login`,
        { login }
      );
      if (cl[0]) account = { kind: 'client', role: 'Клиент', row: cl[0] };
    }

    const hash = account && account.row.PasswordHash;
    const ok = hash ? await bcrypt.compare(password, hash) : false;
    if (!ok) return res.status(401).json({ error: 'Неверный логин или пароль' });

    if (account.row.Status !== 'Активен') {
      return res.status(403).json({ error: 'Учётная запись заблокирована или архивирована' });
    }

    const user = {
      kind: account.kind,
      id: account.row.id,
      name: fullName(account.row),
      role: account.role,
    };

    // новая сессия после входа (защита от фиксации сессии)
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = user;
      res.json({ user });
    });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

/** Текущий пользователь (для интерфейса). */
router.get('/me', (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Требуется вход в систему' });
  res.json({ user: req.session.user });
});

module.exports = router;
