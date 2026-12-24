/**
 * Обёртка над fetch для обращения к API.
 *   const data = await api('/clients');
 *   await api('/clients', { method: 'POST', body: { ... } });
 */
async function api(path, options = {}) {
  const res = await fetch('/api' + path, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    /* пустой ответ */
  }

  // сессия истекла — возвращаем на страницу входа
  if (res.status === 401 && !location.pathname.endsWith('login.html')) {
    location.href = '/login.html';
    throw new Error('Требуется вход в систему');
  }
  if (!res.ok) {
    throw new Error((data && data.error) || `Ошибка запроса (${res.status})`);
  }
  return data;
}

/** Экранирование текста перед вставкой в HTML. */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
