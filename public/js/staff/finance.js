/** Модули 6–7. Реестр выданных кредитов и открытых вкладов для сотрудников. */
registerView('products', async box => {
  const [{ credits }, { deposits }] = await Promise.all([api('/finance/credits'), api('/finance/deposits')]);
  box.innerHTML = '<h3 class="section-title">Кредиты</h3><div id="staff-credits"></div>' +
    '<h3 class="section-title">Вклады</h3><div id="staff-deposits"></div>';
  box.querySelector('#staff-credits').innerHTML = UI.table([
    { title: '№', render: r => r.id }, { title: 'Клиент', render: r => esc(r.clientName) },
    { title: 'Сумма', render: r => UI.money(r.principal) }, { title: 'Остаток', render: r => UI.money(r.outstanding) },
    { title: 'Ставка', render: r => `${Number(r.interestRate).toFixed(2)}%` },
    { title: 'Срок до', render: r => UI.date(r.endDate) }, { title: 'Статус', render: r => UI.badge(r.status) },
  ], credits);
  box.querySelector('#staff-deposits').innerHTML = UI.table([
    { title: '№', render: r => r.id }, { title: 'Клиент', render: r => esc(r.clientName) },
    { title: 'Сумма', render: r => UI.money(r.amount) }, { title: 'Баланс', render: r => UI.money(r.balance) },
    { title: 'Ставка', render: r => `${Number(r.interestRate).toFixed(2)}%` },
    { title: 'Дата окончания', render: r => UI.date(r.endDate) }, { title: 'Статус', render: r => UI.badge(r.status) },
  ], deposits);
});
