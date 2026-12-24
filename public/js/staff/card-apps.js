/** Модуль 3. Раздел «Заявки на карты» рабочего места сотрудника. */
(function () {
  const limitsText = (a) =>
    a.dailyLimit == null ? 'по умолчанию (максимум банка)' : `${UI.money(a.dailyLimit)} в сутки, ${UI.money(a.monthlyLimit)} в месяц`;

  async function openApplication(id, row, onChange) {
    const open = ['Подана', 'На рассмотрении'].includes(row.status);
    const node = document.createElement('div');
    const buttons = [];
    if (row.status === 'Подана') buttons.push('<button class="btn secondary small" data-act="take">Взять в работу</button>');
    if (open) {
      buttons.push('<button class="btn small" data-act="approve">Одобрить и выпустить карту</button>');
      buttons.push('<button class="btn danger small" data-act="reject">Отклонить</button>');
    }

    node.innerHTML =
      UI.details([
        ['Заявка №', row.id],
        ['Подана', UI.dateTime(row.createdAt)],
        ['Клиент', esc(row.clientName.trim())],
        ['Тип карты', esc(row.cardType)],
        ['Тариф', esc(row.tariffName || '—')],
        ['Счёт', `${esc(row.accountNumber)} (${esc(row.currency)})`],
        ['Лимиты', esc(limitsText(row))],
        ['Статус', UI.badge(row.status)],
        ...(row.rejectReason ? [['Причина отказа', esc(row.rejectReason)]] : []),
        ...(row.decidedAt ? [['Решение принято', UI.dateTime(row.decidedAt)]] : []),
      ]) + (buttons.length ? `<div class="actions">${buttons.join('')}</div>` : '');

    const m = UI.modal('Заявка на карту', node);
    const done = (text) => { m.close(); UI.toast(text); onChange(); };
    const fail = (err) => UI.toast(err.message, true);

    node.querySelectorAll('[data-act]').forEach((btn) => {
      btn.onclick = async () => {
        const act = btn.dataset.act;
        try {
          if (act === 'take') {
            await api(`/card-applications/${id}/take`, { method: 'POST' });
            done('Заявка взята в работу');
          } else if (act === 'approve') {
            if (!confirm('Одобрить заявку и выпустить карту?')) return;
            const r = await api(`/card-applications/${id}/approve`, { method: 'POST' });
            done(`Карта …${r.last4} выпущена`);
          } else if (act === 'reject') {
            UI.formModal({
              title: 'Отказ по заявке',
              submitText: 'Отклонить',
              fields: [{ name: 'reason', label: 'Причина отказа', type: 'textarea', required: true, hint: 'Причину увидит клиент' }],
              onSubmit: async (v) => {
                await api(`/card-applications/${id}/reject`, { method: 'POST', body: { reason: v.reason } });
                done('Заявка отклонена');
              },
            });
          }
        } catch (err) {
          fail(err);
        }
      };
    });
  }

  registerView('card-apps', async (box, me) => {
    const kind = me.role === 'Операционист' ? 'дебетовые' : 'кредитные';
    box.innerHTML =
      `<p class="sub">Вы рассматриваете заявки на ${kind} карты.</p>` +
      '<div class="toolbar"><select id="ap-st"><option value="">Все статусы</option><option>Подана</option>' +
      '<option>На рассмотрении</option><option>Одобрена</option><option>Отклонена</option></select></div>' +
      '<div id="ap-list"></div>';
    const list = box.querySelector('#ap-list');
    const st = box.querySelector('#ap-st');

    async function load() {
      const { applications } = await api('/card-applications?status=' + encodeURIComponent(st.value));
      list.innerHTML = UI.table(
        [
          { title: '№', render: (r) => r.id },
          { title: 'Подана', render: (r) => UI.dateTime(r.createdAt) },
          { title: 'Клиент', render: (r) => esc(r.clientName.trim()) },
          { title: 'Тариф', render: (r) => esc(r.tariffName || '—') },
          { title: 'Счёт', render: (r) => esc(r.accountNumber) },
          { title: 'Статус', render: (r) => UI.badge(r.status) },
        ],
        applications,
        { onRow: true }
      );
      UI.bindRows(list, applications, (r) => openApplication(r.id, r, () => load().catch(() => {})));
    }

    st.addEventListener('change', () => load().catch((e) => UI.toast(e.message, true)));
    await load();
  });
})();
