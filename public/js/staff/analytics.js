/** Модуль 8. Аналитическая панель сотрудника с доступом только для роли «Аналитик». */
registerView('analytics', async box => {
  box.innerHTML = `
    <div class="analytics-toolbar">
      <div class="field"><label for="analytics-from">Период с</label><input id="analytics-from" type="date"></div>
      <div class="field"><label for="analytics-to">Период по</label><input id="analytics-to" type="date"></div>
      <button class="btn" id="analytics-apply" type="button">Применить</button>
    </div>
    <div id="analytics-error" class="alert" hidden></div>
    <div id="analytics-content"><div class="placeholder">Загрузка аналитики…</div></div>`;

  const from = box.querySelector('#analytics-from');
  const to = box.querySelector('#analytics-to');
  const content = box.querySelector('#analytics-content');
  const error = box.querySelector('#analytics-error');
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth() - 11, 1);
  const iso = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  from.value = iso(start);
  to.value = iso(today);

  const money = value => `${Number(value || 0).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽`;
  const number = value => Number(value || 0).toLocaleString('ru-RU');
  const safe = value => esc(String(value ?? ''));
  const maxOf = rows => Math.max(1, ...rows.map(x => Number(x.operationsAmount ?? x.amount ?? x.count ?? 0)));
  const barRows = (rows, label, value, formatter) => rows.length ? rows.map(row => {
    const n = Number(row[value] || 0);
    const width = Math.max(2, n / maxOf(rows) * 100);
    return `<div class="analytics-bar-row"><div class="analytics-bar-label">${safe(row[label])}</div><div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${width}%"></div></div><div class="analytics-bar-value">${formatter(n)}</div></div>`;
  }).join('') : '<p class="sub">Нет данных за выбранный период.</p>';

  async function load() {
    error.hidden = true;
    content.innerHTML = '<div class="placeholder">Загрузка аналитики…</div>';
    try {
      const params = new URLSearchParams({ from: from.value, to: to.value });
      const data = await api(`/analytics/dashboard?${params}`);
      const s = data.summary || {};
      content.innerHTML = `
        <p class="sub">Показатели операций за ${UI.date(data.period.from)} — ${UI.date(data.period.to)}. Остатки по кредитам и вкладам приведены на текущий момент.</p>
        <div class="analytics-kpis">
          <article class="analytics-kpi"><div class="k">Активные клиенты</div><div class="v">${number(s.activeClients)}</div></article>
          <article class="analytics-kpi"><div class="k">Открытые счета</div><div class="v">${number(s.openAccounts)}</div></article>
          <article class="analytics-kpi"><div class="k">Действующие кредиты</div><div class="v">${number(s.activeCredits)}</div><div class="hint">Остаток долга: ${money(s.creditOutstanding)}</div></article>
          <article class="analytics-kpi"><div class="k">Действующие вклады</div><div class="v">${number(s.activeDeposits)}</div><div class="hint">Средства во вкладах: ${money(s.depositBalance)}</div></article>
          <article class="analytics-kpi"><div class="k">Проведённые операции</div><div class="v">${number(s.operationsCount)}</div></article>
          <article class="analytics-kpi"><div class="k">Оборот операций</div><div class="v">${money(s.operationsAmount)}</div></article>
        </div>
        <div class="analytics-grid">
          <section class="analytics-panel"><h3>Оборот по месяцам</h3>${barRows(data.monthly, 'month', 'operationsAmount', money)}</section>
          <section class="analytics-panel"><h3>Операции по типам</h3>${barRows(data.operationTypes, 'name', 'amount', money)}</section>
          <section class="analytics-panel"><h3>Кредитные заявки</h3>${barRows(data.applicationStatuses, 'name', 'count', number)}</section>
          <section class="analytics-panel"><h3>Кредиты по статусам</h3>${barRows(data.creditStatuses, 'name', 'count', number)}</section>
          <section class="analytics-panel"><h3>Вклады по статусам</h3>${barRows(data.depositStatuses, 'name', 'count', number)}</section>
        </div>`;
    } catch (e) {
      content.innerHTML = '';
      error.textContent = e.message || 'Не удалось загрузить аналитику';
      error.hidden = false;
    }
  }
  box.querySelector('#analytics-apply').addEventListener('click', load);
  await load();
});
