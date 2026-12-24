'use strict';
const { query } = require('../db');

/**
 * Запись в журнал изменений (таблица AuditLog): кто, когда и что изменил.
 *   await logAudit(req.session.user, 'Client', 5, 'Изменение', { phone: 'старый' }, { phone: 'новый' });
 * action: 'Создание' | 'Изменение' | 'Архивирование'
 * run — функция запроса; внутри транзакции передаётся её q, чтобы запись вошла в ту же транзакцию.
 */
async function logAudit(user, entityName, entityId, action, oldValue, newValue, run = query) {
  await run(
    `INSERT INTO AuditLog (EmployeeID, ClientID, EntityName, EntityID, Action, OldValue, NewValue)
     VALUES (@employeeId, @clientId, @entityName, @entityId, @action, @oldValue, @newValue)`,
    {
      employeeId: user.kind === 'employee' ? user.id : null,
      clientId: user.kind === 'client' ? user.id : null,
      entityName,
      entityId,
      action,
      oldValue: oldValue == null ? null : JSON.stringify(oldValue),
      newValue: newValue == null ? null : JSON.stringify(newValue),
    }
  );
}

module.exports = { logAudit };
