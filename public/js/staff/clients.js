/** Модуль 1. Раздел «Клиенты» рабочего места сотрудника. */
(function () {
  const canWrite = (me) => me.role === 'Операционист';
  const fullName = (c) => [c.lastName, c.firstName, c.middleName].filter(Boolean).join(' ');

  const clientFields = (c = {}) => [
    { name: 'lastName', label: 'Фамилия', required: true, value: c.lastName, half: true },
    { name: 'firstName', label: 'Имя', required: true, value: c.firstName, half: true },
    { name: 'middleName', label: 'Отчество', value: c.middleName, half: true },
    { name: 'birthDate', label: 'Дата рождения', type: 'date', required: true, value: UI.isoDate(c.birthDate), half: true },
    { name: 'passport', label: 'Паспорт (серия и номер)', required: true, value: c.passport, placeholder: '1234 567890', half: true },
    { name: 'phone', label: 'Телефон', value: c.phone, placeholder: '+7 900 123-45-67', half: true },
    { name: 'email', label: 'Email', type: 'email', value: c.email },
  ];

  function createClient(onDone) {
    UI.formModal({
      title: 'Новый клиент',
      submitText: 'Зарегистрировать',
      wide: true,
      fields: [
        ...clientFields(),
        { name: 'login', label: 'Логин для личного кабинета', half: true, hint: 'Необязательно, можно задать позже' },
        { name: 'password', label: 'Пароль', type: 'password', half: true, hint: 'Не менее 6 символов' },
      ],
      onSubmit: async (v) => {
        const r = await api('/clients', { method: 'POST', body: v });
        UI.toast('Клиент зарегистрирован');
        if (onDone) onDone(r.id);
      },
    });
  }

  async function openClient(id, me, onChange) {
    const [{ client: c }, { accounts }] = await Promise.all([
      api('/clients/' + id),
      api('/accounts?clientId=' + id),
    ]);

    const node = document.createElement('div');
    const archived = c.status === 'Архивирован';
    const buttons = [];
    if (canWrite(me)) {
      if (!archived) {
        buttons.push('<button class="btn small" data-act="edit">Редактировать</button>');
        buttons.push('<button class="btn secondary small" data-act="access">Доступ в кабинет</button>');
        if (c.status === 'Активен') buttons.push('<button class="btn secondary small" data-act="account">Открыть счёт</button>');
        buttons.push(c.status === 'Активен'
          ? '<button class="btn secondary small" data-act="status:Заблокирован">Заблокировать</button>'
          : '<button class="btn secondary small" data-act="status:Активен">Разблокировать</button>');
        buttons.push('<button class="btn danger small" data-act="status:Архивирован">Архивировать</button>');
      } else {
        buttons.push('<button class="btn secondary small" data-act="status:Активен">Восстановить из архива</button>');
      }
    }

    node.innerHTML =
      UI.details([
        ['ФИО', `<b>${esc(fullName(c))}</b>`],
        ['Номер клиента', c.id],
        ['Дата рождения', UI.date(c.birthDate)],
        ['Паспорт', esc(c.passport)],
        ['Телефон', esc(c.phone || '—')],
        ['Email', esc(c.email || '—')],
        ['Логин в кабинете', c.login ? esc(c.login) : '<span style="color:var(--muted)">не задан</span>'],
        ['Дата регистрации', UI.date(c.registerDate)],
        ['Статус', UI.badge(c.status)],
      ]) +
      '<h3 class="section-title">Счета клиента</h3>' +
      UI.table(
        [
          { title: 'Номер счёта', render: (r) => esc(r.accountNumber) },
          { title: 'Тип', render: (r) => esc(r.typeName) },
          { title: 'Остаток', render: (r) => UI.money(r.balance, r.currency) },
          { title: 'Статус', render: (r) => UI.badge(r.status) },
        ],
        accounts,
        { onRow: true }
      ) +
      (buttons.length ? `<div class="actions">${buttons.join('')}</div>` : '');

    const m = UI.modal('Клиент', node, { wide: true });
    UI.bindRows(node, accounts, (r) => window.openAccountDetails(r.id, me, reopen));

    // после изменения закрываем карточку, обновляем список и открываем карточку заново
    function reopen() {
      m.close();
      if (onChange) onChange();
      openClient(id, me, onChange).catch((e) => UI.toast(e.message, true));
    }

    async function changeStatus(status) {
      const text = {
        'Заблокирован': 'Заблокировать клиента? Он не сможет войти в личный кабинет.',
        'Архивирован': 'Архивировать клиента? Клиент будет скрыт из рабочих списков.',
      }[status];
      if (text && !confirm(text)) return;
      try {
        await api(`/clients/${id}/status`, { method: 'POST', body: { status } });
        UI.toast('Статус клиента: ' + status);
        reopen();
      } catch (err) {
        UI.toast(err.message, true);
      }
    }

    node.querySelectorAll('[data-act]').forEach((btn) => {
      btn.onclick = () => {
        const act = btn.dataset.act;
        if (act.startsWith('status:')) return changeStatus(act.slice(7));
        if (act === 'edit') {
          UI.formModal({
            title: 'Редактирование клиента',
            wide: true,
            fields: clientFields(c),
            onSubmit: async (v) => {
              await api('/clients/' + id, { method: 'PUT', body: v });
              UI.toast('Данные сохранены');
              reopen();
            },
          });
        } else if (act === 'access') {
          UI.formModal({
            title: 'Доступ в личный кабинет',
            fields: [
              { name: 'login', label: 'Логин', required: true, value: c.login },
              { name: 'password', label: 'Новый пароль', type: 'password', required: true, hint: 'Не менее 6 символов' },
            ],
            onSubmit: async (v) => {
              await api(`/clients/${id}/access`, { method: 'POST', body: v });
              UI.toast('Доступ обновлён');
              reopen();
            },
          });
        } else if (act === 'account') {
          window.openAccountForm({ id: c.id, name: fullName(c) }, reopen)
            .catch((e) => UI.toast(e.message, true));
        }
      };
    });
  }

  registerView('clients', async (box, me) => {
    box.innerHTML =
      '<div class="toolbar">' +
      '<input type="search" id="cl-q" placeholder="Поиск: ФИО, паспорт, телефон или номер клиента">' +
      '<select id="cl-st"><option value="">Все статусы</option><option>Активен</option><option>Заблокирован</option><option>Архивирован</option></select>' +
      (canWrite(me) ? '<button class="btn" id="cl-add">+ Новый клиент</button>' : '') +
      '</div><div id="cl-list"></div>';

    const list = box.querySelector('#cl-list');
    const q = box.querySelector('#cl-q');
    const st = box.querySelector('#cl-st');

    async function load() {
      const qs = new URLSearchParams();
      if (q.value.trim()) qs.set('search', q.value.trim());
      if (st.value) qs.set('status', st.value);
      const { clients } = await api('/clients?' + qs);
      list.innerHTML = UI.table(
        [
          { title: '№', render: (r) => r.id },
          { title: 'ФИО', render: (r) => `<b>${esc(fullName(r))}</b>` },
          { title: 'Паспорт', render: (r) => esc(r.passport) },
          { title: 'Телефон', render: (r) => esc(r.phone || '—') },
          { title: 'Счетов', render: (r) => r.openAccounts },
          { title: 'Статус', render: (r) => UI.badge(r.status) },
        ],
        clients,
        { onRow: true }
      );
      UI.bindRows(list, clients, (r) => openClient(r.id, me, load).catch((e) => UI.toast(e.message, true)));
    }

    q.addEventListener('input', UI.debounce(() => load().catch((e) => UI.toast(e.message, true))));
    st.addEventListener('change', () => load().catch((e) => UI.toast(e.message, true)));
    const add = box.querySelector('#cl-add');
    if (add) {
      add.onclick = () => createClient((newId) => {
        load().catch(() => {});
        openClient(newId, me, load).catch((e) => UI.toast(e.message, true));
      });
    }

    await load();
  });
})();
