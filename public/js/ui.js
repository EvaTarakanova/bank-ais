/**
 * Общие элементы интерфейса: форматирование, окна, формы, уведомления.
 */
const UI = (function () {
  const BADGES = {
    'Активен': 'ok', 'Открыт': 'ok', 'Активна': 'ok', 'Действует': 'ok', 'Проведена': 'ok', 'Одобрена': 'ok',
    'Заблокирован': 'warn', 'Заблокирована': 'warn', 'Ожидает': 'warn', 'На рассмотрении': 'warn', 'Подана': 'warn',
    'Архивирован': 'muted', 'Закрыт': 'muted', 'Закрыта': 'muted', 'Погашен': 'muted',
    'Отклонена': 'bad', 'Просрочен': 'bad',
  };

  const money = (v, cur = 'RUB') =>
    new Intl.NumberFormat('ru-RU', { style: 'currency', currency: cur }).format(Number(v || 0));
  const date = (v) => (v ? new Date(v).toLocaleDateString('ru-RU', { timeZone: 'UTC' }) : '—');
  const dateTime = (v) =>
    v ? new Date(v).toLocaleString('ru-RU', { timeZone: 'UTC', dateStyle: 'short', timeStyle: 'short' }) : '—';
  const isoDate = (v) => (v ? new Date(v).toISOString().slice(0, 10) : '');
  const badge = (status) => `<span class="badge ${BADGES[status] || ''}">${esc(status)}</span>`;

  /** Список «название — значение»; значения передаются как готовый HTML. */
  function details(pairs) {
    return '<dl class="details">' + pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('') + '</dl>';
  }

  function toast(message, isError = false) {
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' error' : '');
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  /** Модальное окно. content — DOM-элемент. Возвращает { close, body }. */
  function modal(title, content, { wide = false } = {}) {
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML =
      `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">` +
      `<div class="modal-head"><h2>${esc(title)}</h2><button class="x" type="button" aria-label="Закрыть">×</button></div>` +
      `<div class="modal-body"></div></div>`;
    const body = overlay.querySelector('.modal-body');
    body.appendChild(content);

    const onKey = (e) => { if (e.key === 'Escape') close(); };
    function close() {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    }
    overlay.querySelector('.x').onclick = close;
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    return { close, body };
  }

  /**
   * Окно с формой.
   * fields: [{ name, label, type, required, options, placeholder, value, text, hint, half }]
   *   type: text | date | email | password | number | select | textarea | static | client
   *   select: options = [{ value, label }];  static: показывает text и передаёт value;
   *   client: поиск активного клиента по ФИО, паспорту или телефону.
   * onSubmit(values) — async; при ошибке сообщение показывается в окне, при успехе окно закрывается.
   */
  function formModal({ title, fields, submitText = 'Сохранить', onSubmit, wide = false }) {
    const form = document.createElement('form');
    form.noValidate = false;
    form.innerHTML =
      '<div class="alert" hidden></div><div class="form-grid">' +
      fields.map(fieldHtml).join('') +
      `</div><div class="form-actions"><button type="button" class="btn secondary" data-cancel>Отмена</button>` +
      `<button type="submit" class="btn">${esc(submitText)}</button></div>`;

    const { close } = modal(title, form, { wide });
    const errorBox = form.querySelector('.alert');
    form.querySelector('[data-cancel]').onclick = close;
    form.querySelectorAll('[data-picker]').forEach(initPicker);
    const first = form.querySelector('input:not([type=hidden]), select, textarea');
    if (first) first.focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        const values = {};
        for (const [k, v] of new FormData(form).entries()) values[k] = typeof v === 'string' ? v.trim() : v;
        await onSubmit(values);
        close();
      } catch (err) {
        errorBox.textContent = err.message;
        errorBox.hidden = false;
        btn.disabled = false;
      }
    });
    return { close };
  }

  function fieldHtml(f) {
    const type = f.type || 'text';
    const req = f.required ? ' required' : '';
    const val = f.value == null ? '' : esc(f.value);
    const cls = 'field' + (f.half ? ' half' : '');
    const label = `<label>${esc(f.label)}${f.required ? ' *' : ''}</label>`;
    const hint = f.hint ? `<div class="hint">${esc(f.hint)}</div>` : '';
    let input;
    if (type === 'select') {
      input =
        `<select name="${f.name}"${req}>` +
        (f.required ? '' : '<option value="">—</option>') +
        f.options
          .map((o) => `<option value="${esc(o.value)}"${String(o.value) === String(f.value ?? '') ? ' selected' : ''}>${esc(o.label)}</option>`)
          .join('') +
        '</select>';
    } else if (type === 'textarea') {
      input = `<textarea name="${f.name}" rows="3"${req}>${val}</textarea>`;
    } else if (type === 'static') {
      input = `<div class="static">${esc(f.text)}</div><input type="hidden" name="${f.name}" value="${val}">`;
    } else if (PICKERS[type]) {
      input =
        `<div data-picker="${type}"><input type="search" placeholder="${esc(PICKERS[type].placeholder)}" data-picker-q>` +
        `<select name="${f.name}"${req}><option value="">— введите запрос для поиска —</option></select></div>`;
    } else {
      input =
        `<input type="${type}" name="${f.name}" value="${val}"${req}` +
        (f.attrs ? ' ' + f.attrs : '') +
        (f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '') +
        (type === 'password' ? ' autocomplete="new-password"' : '') + '>';
    }
    return `<div class="${cls}">${label}${input}${hint}</div>`;
  }

  // поля с поиском: введите запрос — список подбирается по API
  const PICKERS = {
    client: {
      placeholder: 'Фамилия, паспорт или телефон',
      url: (t) => '/clients?status=' + encodeURIComponent('Активен') + '&search=' + encodeURIComponent(t),
      items: (r) => r.clients,
      value: (c) => c.id,
      label: (c) => `${c.lastName} ${c.firstName} ${c.middleName || ''} — ${c.passport}`,
    },
    account: {
      placeholder: 'Номер счёта или ФИО клиента',
      url: (t) => '/accounts?status=' + encodeURIComponent('Открыт') + '&operable=1&search=' + encodeURIComponent(t),
      items: (r) => r.accounts,
      value: (a) => a.id,
      label: (a) => `${a.accountNumber} — ${a.clientName.trim()} — ${a.typeName} — ${money(a.balance, a.currency)}`,
    },
  };

  function initPicker(wrap) {
    const cfg = PICKERS[wrap.dataset.picker];
    const q = wrap.querySelector('[data-picker-q]');
    const sel = wrap.querySelector('select');
    let timer = null;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const text = q.value.trim();
        if (text.length < 2) return;
        try {
          const items = cfg.items(await api(cfg.url(text)));
          sel.innerHTML = items.length
            ? items.map((it) => `<option value="${esc(cfg.value(it))}">${esc(cfg.label(it))}</option>`).join('')
            : '<option value="">Ничего не найдено</option>';
        } catch (err) {
          sel.innerHTML = `<option value="">${esc(err.message)}</option>`;
        }
      }, 300);
    });
  }

  /** Таблица из массива объектов. columns: [{ title, render(row) → HTML }]. */
  function table(columns, rows, { onRow } = {}) {
    if (!rows.length) return '<div class="placeholder">Ничего не найдено.</div>';
    return (
      '<table class="data' + (onRow ? ' clickable' : '') + '"><thead><tr>' +
      columns.map((c) => `<th>${esc(c.title)}</th>`).join('') +
      '</tr></thead><tbody>' +
      rows.map((r, i) => `<tr data-i="${i}">` + columns.map((c) => `<td>${c.render(r)}</td>`).join('') + '</tr>').join('') +
      '</tbody></table>'
    );
  }

  /** Таблица операций (история по счёту). rows — ответ API истории. */
  function historyTable(rows) {
    return table(
      [
        { title: 'Дата', render: (r) => dateTime(r.opDate) },
        {
          title: 'Операция',
          render: (r) => esc(r.opType) +
            (r.cardLast4 ? `<div class="sub">Карта …${esc(r.cardLast4)}</div>` : '') +
            (r.description ? `<div class="sub">${esc(r.description)}</div>` : ''),
        },
        { title: 'Контрагент', render: (r) => esc(r.counterparty || '—') },
        {
          title: 'Сумма',
          render: (r) =>
            r.status === 'Проведена'
              ? `<span class="${r.direction > 0 ? 'pos' : 'neg'}">${r.direction > 0 ? '+' : '−'}${money(r.amount, r.currency)}</span>`
              : `<span class="sub">${money(r.amount, r.currency)}</span>`,
        },
        { title: 'Статус', render: (r) => badge(r.status) + (r.rejectReason ? `<div class="sub">${esc(r.rejectReason)}</div>` : '') },
      ],
      rows
    );
  }

  /** Привязывает клик по строкам таблицы, созданной через table(). */
  function bindRows(container, rows, handler) {
    container.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => handler(rows[Number(tr.dataset.i)]));
    });
  }

  function debounce(fn, ms = 300) {
    let t = null;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  return { money, date, dateTime, isoDate, badge, details, toast, modal, formModal, table, historyTable, bindRows, debounce };
})();
