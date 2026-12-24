/** Модуль 6. Рассмотрение заявок на кредит. */
(function () {
  async function openApplication(row, reload) {
    const node = document.createElement('div');
    const actions = [];
    if (['Подана','На рассмотрении'].includes(row.status)) {
      if (row.status === 'Подана') actions.push('<button class="btn secondary small" data-act="take">Взять в работу</button>');
      actions.push('<button class="btn small" data-act="approve">Одобрить и выдать кредит</button>');
      actions.push('<button class="btn danger small" data-act="reject">Отклонить</button>');
    }
    node.innerHTML = UI.details([
      ['Заявка №', row.id], ['Дата подачи', UI.dateTime(row.createdAt)], ['Клиент', esc(row.clientName)],
      ['Телефон', esc(row.phone || '—')], ['Сумма', UI.money(row.amount)], ['Срок', `${row.termMonths} мес.`],
      ['Ставка', `${Number(row.requestedRate || 0).toFixed(2)}% годовых`], ['Ежемесячный доход', UI.money(row.monthlyIncome)],
      ['Цель', esc(row.purpose || '—')], ['Счёт зачисления', esc(row.payoutAccountNumber || '—')],
      ['Согласие на проверку БКИ', row.bkiConsent ? 'Да' : 'Нет'], ['Статус', UI.badge(row.status)],
      ...(row.rejectReason ? [['Причина отказа', esc(row.rejectReason)]] : []),
    ]) + (actions.length ? `<div class="actions">${actions.join('')}</div>` : '');
    const m = UI.modal('Кредитная заявка', node);
    node.querySelectorAll('[data-act]').forEach(btn => btn.onclick = async () => {
      const act = btn.dataset.act;
      try {
        if (act === 'take') {
          await api(`/finance/credit-applications/${row.id}/take`, { method: 'POST' });
          m.close(); UI.toast('Заявка взята в работу'); await reload();
        } else if (act === 'approve') {
          if (!confirm('Одобрить заявку и зачислить сумму кредита на выбранный счёт клиента?')) return;
          const r = await api(`/finance/credit-applications/${row.id}/approve`, { method: 'POST' });
          m.close(); UI.toast(`Кредит №${r.creditId} оформлен, ставка ${r.rate}%`); await reload();
        } else if (act === 'reject') {
          UI.formModal({ title: 'Отказ по кредитной заявке', submitText: 'Отклонить',
            fields: [{ name: 'reason', label: 'Причина отказа', type: 'textarea', required: true }],
            onSubmit: async v => {
              await api(`/finance/credit-applications/${row.id}/reject`, { method: 'POST', body: { reason: v.reason } });
              m.close(); UI.toast('Заявка отклонена'); await reload();
            }
          });
        }
      } catch (e) { UI.toast(e.message, true); }
    });
  }
  registerView('credit-apps', async box => {
    box.innerHTML = '<p class="sub">Здесь отображаются заявки клиентов на потребительские и целевые кредиты.</p>' +
      '<div class="toolbar"><select id="ca-status"><option value="">Все статусы</option><option>Подана</option><option>На рассмотрении</option><option>Одобрена</option><option>Отклонена</option></select></div><div id="ca-list"></div>';
    const status = box.querySelector('#ca-status'), list = box.querySelector('#ca-list');
    async function load() {
      const { applications } = await api('/finance/credit-applications?status=' + encodeURIComponent(status.value));
      list.innerHTML = UI.table([
        { title: '№', render: r => r.id }, { title: 'Дата', render: r => UI.dateTime(r.createdAt) },
        { title: 'Клиент', render: r => esc(r.clientName) }, { title: 'Сумма', render: r => UI.money(r.amount) },
        { title: 'Срок', render: r => `${r.termMonths} мес.` }, { title: 'Ставка', render: r => `${Number(r.requestedRate || 0).toFixed(2)}%` },
        { title: 'Статус', render: r => UI.badge(r.status) },
      ], applications, { onRow: true });
      UI.bindRows(list, applications, row => openApplication(row, load));
    }
    status.onchange = () => load().catch(e => UI.toast(e.message, true));
    await load();
  });
})();
