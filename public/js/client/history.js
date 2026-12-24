/** Модули 4–5. Личный кабинет клиента: «История операций». */
registerView('history', async (box) => {
  const { accounts } = await api('/my/accounts');
  if (!accounts.length) {
    box.innerHTML = '<div class="placeholder">У вас пока нет счетов.</div>';
    return;
  }

  box.innerHTML =
    '<div class="toolbar"><select id="h-acc">' +
    accounts
      .map((a) => `<option value="${a.id}">${esc(a.accountNumber)} — ${esc(a.typeName)}, ${UI.money(a.balance, a.currency)}</option>`)
      .join('') +
    '</select></div><div id="h-list"></div>';

  const sel = box.querySelector('#h-acc');
  const list = box.querySelector('#h-list');

  async function load() {
    const { operations } = await api(`/my/accounts/${sel.value}/history`);
    list.innerHTML = UI.historyTable(operations);
  }

  sel.addEventListener('change', () => load().catch((e) => UI.toast(e.message, true)));
  await load();
});
