/** Модуль 3. Раздел «Карты» рабочего места сотрудника. */
(function () {
  const canWrite = (me) => me.role === 'Операционист';

  async function openCard(id, me, onChange) {
    const { card: c } = await api('/cards/' + id);
    const node = document.createElement('div');

    const buttons = [];
    if (canWrite(me) && c.status !== 'Закрыта') {
      buttons.push(c.status === 'Активна'
        ? '<button class="btn secondary small" data-status="Заблокирована">Заблокировать</button>'
        : '<button class="btn secondary small" data-status="Активна">Разблокировать</button>');
      buttons.push('<button class="btn danger small" data-status="Закрыта">Закрыть карту</button>');
    }

    node.innerHTML =
      UI.details([
        ['Номер карты', `<b>${esc(c.maskedNumber)}</b>`],
        ['Тип', esc(c.cardType)],
        ['Клиент', esc(c.clientName)],
        ['Счёт', `${esc(c.accountNumber)} (${esc(c.currency)})`],
        ['Срок действия', UI.date(c.expiryDate)],
        ['Тариф', esc(c.tariffName || '—')],
        ['Обслуживание в год', c.annualFee == null ? '—' : UI.money(c.annualFee)],
        ['Комиссия за переводы', c.commissionPct == null ? '—' : esc(c.commissionPct) + ' %'],
        ['Суточный лимит', c.dailyLimit == null ? '—' : UI.money(c.dailyLimit)],
        ['Месячный лимит', c.monthlyLimit == null ? '—' : UI.money(c.monthlyLimit)],
        ['Статус', UI.badge(c.status)],
      ]) + (buttons.length ? `<div class="actions">${buttons.join('')}</div>` : '');

    const m = UI.modal('Карта', node);
    node.querySelectorAll('[data-status]').forEach((btn) => {
      btn.onclick = async () => {
        const status = btn.dataset.status;
        if (status === 'Закрыта' && !confirm('Закрыть карту? Действие необратимо.')) return;
        try {
          await api(`/cards/${id}/status`, { method: 'POST', body: { status } });
          m.close();
          UI.toast('Статус карты: ' + status);
          onChange();
        } catch (err) {
          UI.toast(err.message, true);
        }
      };
    });
  }

  registerView('cards', async (box, me) => {
    box.innerHTML =
      '<div class="toolbar">' +
      '<input type="search" id="cd-q" placeholder="Поиск: номер карты, номер счёта или ФИО клиента">' +
      '<select id="cd-st"><option value="">Все статусы</option><option>Активна</option><option>Заблокирована</option><option>Закрыта</option></select>' +
      '</div><div id="cd-list"></div>';
    const list = box.querySelector('#cd-list');
    const q = box.querySelector('#cd-q');
    const st = box.querySelector('#cd-st');

    async function load() {
      const qs = new URLSearchParams();
      if (q.value.trim()) qs.set('search', q.value.trim());
      if (st.value) qs.set('status', st.value);
      const { cards } = await api('/cards?' + qs);
      list.innerHTML = UI.table(
        [
          { title: 'Карта', render: (r) => `<b>${esc(r.maskedNumber)}</b>` },
          { title: 'Клиент', render: (r) => esc(r.clientName) },
          { title: 'Счёт', render: (r) => esc(r.accountNumber) },
          { title: 'Тип', render: (r) => esc(r.cardType) },
          { title: 'Срок', render: (r) => UI.date(r.expiryDate) },
          { title: 'Статус', render: (r) => UI.badge(r.status) },
        ],
        cards,
        { onRow: true }
      );
      UI.bindRows(list, cards, (r) => openCard(r.id, me, () => load().catch(() => {})).catch((e) => UI.toast(e.message, true)));
    }

    const reload = () => load().catch((e) => UI.toast(e.message, true));
    q.addEventListener('input', UI.debounce(reload));
    st.addEventListener('change', reload);
    await load();
  });
})();
