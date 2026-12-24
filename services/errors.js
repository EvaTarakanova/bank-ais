'use strict';

/** Ошибка с HTTP-статусом: сообщение показывается пользователю как есть. */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Позволяет писать async-обработчики без try/catch. */
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

/** Проверка идентификатора из адреса запроса. */
function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректный идентификатор');
  return id;
}

/** Экранирует символы шаблона LIKE и формирует строку для поиска по вхождению. */
function likePattern(text) {
  return '%' + String(text).replace(/[%_[]/g, (m) => '[' + m + ']') + '%';
}

module.exports = { HttpError, asyncHandler, parseId, likePattern };
