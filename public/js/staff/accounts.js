/** Модуль 2. Раздел «Счета» рабочего места сотрудника. */
(function () {
  const canWrite = (me) => me.role === 'Операционист';

  /** Форма открытия счёта. client — { id, name }, если клиент уже известен. */
  async function openAccountForm(client, onDone) {
    const { types, currencies } = await api('/accounts/types');
    UI.formModal({
      title: 'Открытие счёта',
      submitText: 'Открыть счёт',
      fields: [
        client
          ? { name: 'clientId', label: 'Клиент', type: 'static', value: client.id, text: client.name }
          : { name: 'clientId', label: 'Клиент', type: 'client', required: true },
        { name: 'accountTypeId', label: 'Тип счёта', type: 'select', required: true,
          options: types.map((t) => ({ value: t.id, label: t.name })) },
        { name: 'currency', label: 'Валюта', type: 'select', required: true, value: 'RUB',
          options: currencies.map((c) => ({ value: c, label: c })) },
      ],
      onSubmit: async (v) => {
        const r = await api('/accounts', {
          method: 'POST',
          body: { clientId: Number(v.clientId), accountTypeId: Number(v.accountTypeId), currency: v.currency },
        });
        UI.toast('Счёт открыт: ' + r.accountNumber);
        if (onDone) onDone();
      },
    });
  }

  /** Карточка счёта с действиями. */
  async function openAccount(id, me, onChange) {
    const { account: a } = await api('/accounts/' + id);
    const node = document.createElement('div');

    const actions = [];
    const operable = a.status === 'Открыт' && ['Дебетовый', 'Накопительный'].includes(a.typeName);
    if (canWrite(me) && operable) {
      actions.push(
        '<button class="btn small" data-op="cash-in">Пополнить</button>',
        '<button class="btn small" data-op="cash-out">Снять</button>',
        '<button class="btn small" data-op="transfer">Перевод</button>',
        '<button class="btn small" data-op="payment">Платёж</button>'
      );
    }
    if (canWrite(me) && a.status !== 'Закрыт') {
      actions.push(a.status === 'Открыт'
        ? '<button class="btn secondary small" data-act="Заблокирован">Заблокировать</button>'
        : '<button class="btn secondary small" data-act="Открыт">Разблокировать</button>');
      actions.push('<button class="btn danger small" data-act="Закрыт">Закрыть счёт</button>');
    }

    node.innerHTML =
      UI.details([
        ['Номер счёта', `<b>${esc(a.accountNumber)}</b>`],
        ['Клиент', esc(a.clientName.trim())],
        ['Тип счёта', esc(a.typeName)],
        ['Банк', esc(a.bankName)],
        ['Валюта', esc(a.currency)],
        ['Остаток', `<b>${UI.money(a.balance, a.currency)}</b>`],
        ['Дата открытия', UI.date(a.openDate)],
        ['Дата закрытия', UI.date(a.closeDate)],
        ['Статус', UI.badge(a.status)],
      ]) +
      (actions.length ? `<div class="actions">${actions.join('')}</div>` : '') +
      '<h3 class="section-title">Последние операции</h3><div id="acc-history"><div class="sub">Загрузка…</div></div>';

    const m = UI.modal('Счёт', node, { wide: true });

    api(`/accounts/${id}/history`)
      .then(({ operations }) => {
        node.querySelector('#acc-history').innerHTML = UI.historyTable(operations);
      })
      .catch((err) => {
        node.querySelector('#acc-history').innerHTML = `<div class="alert">${esc(err.message)}</div>`;
      });

    // после операции карточка счёта открывается заново с новым остатком
    node.querySelectorAll('[data-op]').forEach((btn) => {
      btn.onclick = () =>
        window.openOperationForm(btn.dataset.op, { id: a.id, accountNumber: a.accountNumber, currency: a.currency }, () => {
          m.close();
          if (onChange) onChange();
          openAccount(id, me, onChange).catch((e) => UI.toast(e.message, true));
        });
    });
    node.querySelectorAll('[data-act]').forEach((btn) => {
      btn.onclick = async () => {
        const status = btn.dataset.act;
        if (status === 'Закрыт' && !confirm('Закрыть счёт? Действие необратимо.')) return;
        try {
          await api(`/accounts/${id}/status`, { method: 'POST', body: { status } });
          m.close();
          UI.toast('Статус счёта: ' + status);
          if (onChange) onChange();
        } catch (err) {
          UI.toast(err.message, true);
        }
      };
    });
  }

  window.openAccountForm = openAccountForm;
  window.openAccountDetails = openAccount;

  registerView('accounts', async (box, me) => {
    box.innerHTML =
      '<div class="toolbar">' +
      '<input type="search" id="acc-q" placeholder="Поиск: номер счёта или ФИО клиента">' +
      '<select id="acc-st"><option value="">Все статусы</option><option>Открыт</option><option>Заблокирован</option><option>Закрыт</option></select>' +
      (canWrite(me) ? '<button class="btn" id="acc-add">+ Открыть счёт</button>' : '') +
      '</div><div id="acc-list"></div>';

    const list = box.querySelector('#acc-list');
    const q = box.querySelector('#acc-q');
    const st = box.querySelector('#acc-st');

    async function load() {
      const qs = new URLSearchParams();
      if (q.value.trim()) qs.set('search', q.value.trim());
      if (st.value) qs.set('status', st.value);
      const { accounts } = await api('/accounts?' + qs);
      list.innerHTML = UI.table(
        [
          { title: 'Номер счёта', render: (r) => `<b>${esc(r.accountNumber)}</b>` },
          { title: 'Клиент', render: (r) => esc(r.clientName.trim()) },
          { title: 'Тип', render: (r) => esc(r.typeName) },
          { title: 'Валюта', render: (r) => esc(r.currency) },
          { title: 'Остаток', render: (r) => UI.money(r.balance, r.currency) },
          { title: 'Статус', render: (r) => UI.badge(r.status) },
        ],
        accounts,
        { onRow: true }
      );
      UI.bindRows(list, accounts, (r) => openAccount(r.id, me, load));
    }

    q.addEventListener('input', UI.debounce(() => load().catch((e) => UI.toast(e.message, true))));
    st.addEventListener('change', () => load().catch((e) => UI.toast(e.message, true)));
    const add = box.querySelector('#acc-add');
    if (add) add.onclick = () => openAccountForm(null, load).catch((e) => UI.toast(e.message, true));

    await load();
  });
})();
