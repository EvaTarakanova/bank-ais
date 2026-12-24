/**
 * Личный кабинет клиента: раздел «Заявки».
 * Заявки на карты (модуль 3) и кредиты (модуль 6).
 */
registerView('requests', async (box) => {
  box.innerHTML =
    '<div class="btn-row"><button class="btn" id="new-card">Заказать карту</button></div>' +
    '<h3 class="section-title">Заявки на карты</h3><div id="rq-list"></div>' +
    '<div class="btn-row"><button class="btn" id="new-credit">Подать заявку на кредит</button></div>' +
    '<h3 class="section-title">Кредитные заявки</h3><div id="credit-rq-list"></div>';
  const list = box.querySelector('#rq-list');

  async function load() {
    const { applications } = await api('/my/card-applications');
    list.innerHTML = UI.table(
      [
        { title: '№', render: (r) => r.id },
        { title: 'Подана', render: (r) => UI.dateTime(r.createdAt) },
        { title: 'Карта', render: (r) => esc(r.tariffName || r.cardType) },
        { title: 'Счёт', render: (r) => esc(r.accountNumber) },
        {
          title: 'Статус',
          render: (r) => UI.badge(r.status) + (r.rejectReason ? `<div class="sub">${esc(r.rejectReason)}</div>` : ''),
        },
      ],
      applications
    );
  }

  box.querySelector('#new-card').onclick = async () => {
    try {
      const [{ tariffs, bounds }, { accounts }] = await Promise.all([api('/my/card-options'), api('/my/accounts')]);
      const open = accounts.filter((a) => a.status === 'Открыт');
      if (!open.length) throw new Error('Для заказа карты нужен открытый счёт');

      const rub = (n) => new Intl.NumberFormat('ru-RU').format(n) + ' ₽';
      const boundsHint = bounds
        .map((b) => `${b.cardType.toLowerCase()}: сутки ${rub(b.minDaily)}–${rub(b.maxDaily)}, месяц ${rub(b.minMonthly)}–${rub(b.maxMonthly)}`)
        .join('; ');

      UI.formModal({
        title: 'Заказ карты',
        submitText: 'Отправить заявку',
        wide: true,
        fields: [
          {
            name: 'tariffId', label: 'Тариф', type: 'select', required: true,
            options: tariffs.map((t) => ({
              value: t.id,
              label: `${t.name} — обслуживание ${rub(t.annualFee)} в год, комиссия за переводы ${t.commissionPct}%`,
            })),
          },
          {
            name: 'accountId', label: 'Счёт для карты', type: 'select', required: true,
            options: open.map((a) => ({ value: a.id, label: `${a.accountNumber} — ${a.typeName}` })),
            hint: 'Дебетовая карта — к дебетовому или накопительному счёту, кредитная — к кредитному',
          },
          { name: 'dailyLimit', label: 'Суточный лимит, ₽', type: 'number', half: true, attrs: 'step="0.01" min="0.01"' },
          { name: 'monthlyLimit', label: 'Месячный лимит, ₽', type: 'number', half: true, attrs: 'step="0.01" min="0.01"',
            hint: 'Необязательно. Если оставить пустыми — установятся максимальные. Границы банка — ' + boundsHint },
        ],
        onSubmit: async (v) => {
          const body = { tariffId: Number(v.tariffId), accountId: Number(v.accountId) };
          if (v.dailyLimit) body.dailyLimit = v.dailyLimit;
          if (v.monthlyLimit) body.monthlyLimit = v.monthlyLimit;
          const r = await api('/my/card-applications', { method: 'POST', body });
          UI.toast(`Заявка №${r.id} отправлена`);
          load().catch(() => {});
        },
      });
    } catch (err) {
      UI.toast(err.message, true);
    }
  };

  async function loadCreditApplications() {
    const { applications } = await api('/my/credit-applications');
    box.querySelector('#credit-rq-list').innerHTML = UI.table([
      { title: '№', render: r => r.id }, { title: 'Дата', render: r => UI.dateTime(r.createdAt) },
      { title: 'Сумма', render: r => UI.money(r.amount) }, { title: 'Срок', render: r => `${r.termMonths} мес.` },
      { title: 'Статус', render: r => UI.badge(r.status) + (r.rejectReason ? `<div class="sub">${esc(r.rejectReason)}</div>` : '') },
    ], applications);
  }

  box.querySelector('#new-credit').onclick = async () => {
    try {
      const [{ creditProducts }, { accounts }] = await Promise.all([api('/my/finance-options'), api('/my/accounts')]);
      const eligible = accounts.filter(a => a.status === 'Открыт' && ['Дебетовый','Накопительный'].includes(a.typeName));
      if (!eligible.length) throw new Error('Для зачисления кредита нужен открытый дебетовый или накопительный счёт');
      const product = creditProducts[0];
      UI.formModal({ title: 'Заявка на кредит', submitText: 'Отправить заявку', wide: true, fields: [
        { name: 'productCode', label: 'Кредитный продукт', type: 'select', required: true,
          options: creditProducts.map(p => ({ value: p.code, label: `${p.name} — ${p.rate}% годовых, ${p.minTerm}–${p.maxTerm} мес.` })) },
        { name: 'amount', label: `Сумма, ₽ (${product.min.toLocaleString('ru-RU')}–${product.max.toLocaleString('ru-RU')})`, type: 'number', required: true, attrs: 'min="10000" max="5000000" step="0.01"' },
        { name: 'termMonths', label: 'Срок, месяцев', type: 'number', required: true, attrs: 'min="6" max="84" step="1"' },
        { name: 'monthlyIncome', label: 'Ежемесячный доход, ₽', type: 'number', required: true, attrs: 'min="0" step="0.01"' },
        { name: 'payoutAccountId', label: 'Счёт для зачисления кредита', type: 'select', required: true,
          options: eligible.map(a => ({ value: a.id, label: `${a.accountNumber} — ${a.typeName}` })) },
        { name: 'purpose', label: 'Цель кредита', type: 'textarea' },
        { name: 'bkiConsent', label: 'Согласие на проверку кредитной истории', type: 'select', required: true,
          options: [{ value: 'true', label: 'Согласен(на)' }, { value: 'false', label: 'Не согласен(на)' }] },
      ], onSubmit: async v => {
        const r = await api('/my/credit-applications', { method: 'POST', body: {
          productCode: v.productCode, amount: v.amount, termMonths: Number(v.termMonths),
          monthlyIncome: v.monthlyIncome, payoutAccountId: Number(v.payoutAccountId), purpose: v.purpose, bkiConsent: v.bkiConsent,
        }});
        UI.toast(`Заявка №${r.id} отправлена`); await loadCreditApplications();
      }});
    } catch (e) { UI.toast(e.message, true); }
  };

  await Promise.all([load(), loadCreditApplications()]);
});
