'use strict';
require('dotenv').config();

const path = require('path');
const express = require('express');
const session = require('express-session');
const { getPool } = require('./db');

const app = express();

app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 },
  })
);

/* ---------- API ---------- */
app.use('/api/auth', require('./routes/auth'));
app.use('/api/clients', require('./routes/clients')); 
app.use('/api/accounts', require('./routes/accounts')); 
app.use('/api/operations', require('./routes/operations')); 
const cardRoutes = require('./routes/cards');
app.use('/api/cards', cardRoutes.cardsRouter);              
app.use('/api/card-applications', cardRoutes.appsRouter);  
app.use('/api/my', require('./routes/my'));             
app.use('/api/finance', require('./routes/finance'));
app.use('/api/analytics', require('./routes/analytics'));

app.use('/api', (req, res) => res.status(404).json({ error: 'Маршрут не найден' }));

/* ---------- Страницы ---------- */
// кабинеты доступны только после входа
app.use('/staff', (req, res, next) => {
  if (req.session.user && req.session.user.kind === 'employee') return next();
  res.redirect('/login.html');
});
app.use('/client', (req, res, next) => {
  if (req.session.user && req.session.user.kind === 'client') return next();
  res.redirect('/login.html');
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  const u = req.session.user;
  if (!u) return res.redirect('/login.html');
  res.redirect(u.kind === 'employee' ? '/staff/' : '/client/');
});

/* ---------- Обработка ошибок ---------- */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.status) return res.status(err.status).json({ error: err.message });
  console.error(err);
  if (err.dbUnavailable) return res.status(503).json({ error: err.message });
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, async () => {
  console.log(`АИС банка запущена: http://localhost:${PORT}`);
  try {
    await getPool();
    console.log('Подключение к базе данных: OK');
  } catch (err) {
    console.error('Не удалось подключиться к базе данных:', err.message);
    console.error('Проверьте файл .env и запущен ли SQL Server (см. README).');
  }
});
