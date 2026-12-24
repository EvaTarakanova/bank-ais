'use strict';

/**
 * Уведомление клиенту (таблица Notification). Отправка СМС имитируется:
 * запись сразу получает время отправки.
 * q — функция запроса: обычный query или q из withTransaction, чтобы
 * уведомление попало в ту же транзакцию, что и операция.
 * type: 'Операция' | 'Статус заявки' | 'Превышение лимита' | 'Одноразовый код'
 */
async function notify(q, clientId, type, message) {
  await q(
    `INSERT INTO Notification (ClientID, Type, Channel, Message, SentAt)
     VALUES (@clientId, @type, N'СМС', @message, SYSDATETIME())`,
    { clientId, type, message: String(message).slice(0, 500) }
  );
}

module.exports = { notify };
