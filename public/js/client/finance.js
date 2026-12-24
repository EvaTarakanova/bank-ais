/** Модули 6–7. Кредиты, погашение и вклады в личном кабинете клиента. */
registerView('products', async box => {
  const [{ credits }, { deposits }, { accounts }, options] = await Promise.all([
    api('/my/credits'), api('/my/deposits'), api('/my/accounts'), api('/my/finance-options'),
  ]);
  const usable = accounts.filter(a => a.status === 'Открыт' && ['Дебетовый','Накопительный'].includes(a.typeName));
  box.innerHTML = '<div class="btn-row"><button class="btn" id="new-deposit">Открыть вклад</button></div>' +
    '<h3 class="section-title">Мои кредиты</h3><div id="my-credits"></div>' +
    '<h3 class="section-title">Мои вклады</h3><div id="my-deposits"></div>';
  const creditBox = box.querySelector('#my-credits'), depositBox = box.querySelector('#my-deposits');
  creditBox.innerHTML = UI.table([
    { title: '№', render: r => r.id }, { title: 'Первоначальная сумма', render: r => UI.money(r.principal) },
    { title: 'Задолженность', render: r => UI.money(r.outstanding) }, { title: 'Ставка', render: r => `${Number(r.interestRate).toFixed(2)}%` },
    { title: 'Дата окончания', render: r => UI.date(r.endDate) }, { title: 'Статус', render: r => UI.badge(r.status) },
    { title: 'Действие', render: r => ['Действует','Просрочен'].includes(r.status) ? `<button class="btn small" data-pay="${r.id}">Погасить</button>` : '—' },
  ], credits);
  depositBox.innerHTML = UI.table([
    { title: '№', render: r => r.id }, { title: 'Сумма', render: r => UI.money(r.amount) },
    { title: 'Ставка', render: r => `${Number(r.interestRate).toFixed(2)}%` },
    { title: 'Открыт', render: r => UI.date(r.startDate) }, { title: 'Дата окончания', render: r => UI.date(r.endDate) },
    { title: 'Статус', render: r => UI.badge(r.status) },
    { title: 'Действие', render: r => r.status === 'Действует' ? `<button class="btn small secondary" data-close="${r.id}">Закрыть</button>` : '—' },
  ], deposits);

  creditBox.querySelectorAll('[data-pay]').forEach(btn => btn.onclick = () => {
    const cr = credits.find(x => x.id === Number(btn.dataset.pay));
    if (!usable.length) return UI.toast('Для погашения нужен открытый дебетовый или накопительный счёт', true);
    UI.formModal({ title: `Погашение кредита №${cr.id}`, submitText: 'Погасить', fields: [
      { name: 'sourceAccountId', label: 'Счёт списания', type: 'select', required: true,
        options: usable.map(a => ({ value: a.id, label: `${a.accountNumber} — ${a.typeName}, ${UI.money(a.balance,a.currency)}` })) },
      { name: 'amount', label: `Сумма (не более ${UI.money(cr.outstanding)})`, type: 'number', required: true, attrs: `min="0.01" max="${Number(cr.outstanding)}" step="0.01"`, hint: 'Платёж уменьшает остаток задолженности по основному долгу.' },
    ], onSubmit: async v => {
      const r = await api(`/my/credits/${cr.id}/pay`, { method: 'POST', body: { sourceAccountId: Number(v.sourceAccountId), amount: v.amount } });
      UI.toast(`Платёж принят. Остаток: ${UI.money(r.outstanding)}`); location.reload();
    }});
  });
  depositBox.querySelectorAll('[data-close]').forEach(btn => btn.onclick = () => {
    const dep = deposits.find(x => x.id === Number(btn.dataset.close));
    if (!usable.length) return UI.toast('Нужен открытый счёт для возврата вклада', true);
    UI.formModal({ title: `Закрытие вклада №${dep.id}`, submitText: 'Закрыть вклад', fields: [
      { name: 'payoutAccountId', label: 'Счёт для возврата средств', type: 'select', required: true,
        options: usable.map(a => ({ value: a.id, label: `${a.accountNumber} — ${a.typeName}` })) },
    ], onSubmit: async v => {
      const r = await api(`/my/deposits/${dep.id}/close`, { method: 'POST', body: { payoutAccountId: Number(v.payoutAccountId) } });
      UI.toast(`Вклад закрыт. Возвращено ${UI.money(r.returned)}, проценты: ${UI.money(r.interest)}`); location.reload();
    }});
  });

  box.querySelector('#new-deposit').onclick = () => {
    if (!usable.length) return UI.toast('Для открытия вклада нужен открытый дебетовый или накопительный счёт', true);
    UI.formModal({ title: 'Открытие вклада', submitText: 'Открыть вклад', wide: true, fields: [
      { name: 'productCode', label: 'Вкладный продукт', type: 'select', required: true,
        options: options.depositProducts.map(p => ({ value: p.code, label: `${p.name} — ${p.termMonths} мес., ${p.rate}% годовых` })) },
      { name: 'sourceAccountId', label: 'Счёт списания', type: 'select', required: true,
        options: usable.map(a => ({ value: a.id, label: `${a.accountNumber} — ${a.typeName}, ${UI.money(a.balance,a.currency)}` })) },
      { name: 'amount', label: 'Сумма вклада, ₽ (от 1 000)', type: 'number', required: true, attrs: 'min="1000" step="0.01"' },
    ], onSubmit: async v => {
      const r = await api('/my/deposits', { method: 'POST', body: { productCode: v.productCode, sourceAccountId: Number(v.sourceAccountId), amount: v.amount } });
      UI.toast(`Вклад №${r.id} открыт. Ставка ${r.rate}%`); location.reload();
    }});
  };
});
