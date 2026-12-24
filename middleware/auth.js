'use strict';
/** Роли сотрудников — названия совпадают с таблицей Role. */
const ROLES = {
  OPERATOR: 'Операционист',
  CREDIT: 'Кредитный специалист',
  ANALYST: 'Аналитик',
  ADMIN: 'Администратор системы',
};

/** Любой вошедший пользователь (клиент или сотрудник). */
function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Требуется вход в систему' });
  next();
}

/** Только клиент. */
function requireClient(req, res, next) {
  const u = req.session.user;
  if (!u) return res.status(401).json({ error: 'Требуется вход в систему' });
  if (u.kind !== 'client') return res.status(403).json({ error: 'Доступно только клиентам' });
  next();
}

/** Сотрудник одной из перечисленных ролей (без аргументов — любой сотрудник). */
function requireRole(...roles) {
  return (req, res, next) => {
    const u = req.session.user;
    if (!u) return res.status(401).json({ error: 'Требуется вход в систему' });
    if (u.kind !== 'employee') return res.status(403).json({ error: 'Доступно только сотрудникам банка' });
    if (roles.length && !roles.includes(u.role)) {
      return res.status(403).json({ error: 'Недостаточно прав для этого действия' });
    }
    next();
  };
}

module.exports = { ROLES, requireAuth, requireClient, requireRole };
