/** Личный кабинет клиента: раздел «Мои счета». */
registerView('accounts', async (box) => {
  const { accounts } = await api('/my/accounts');

  if (!accounts.length) {
    box.innerHTML = '<div class="placeholder">У вас пока нет счетов. Обратитесь в отделение банка, чтобы открыть счёт.</div>';
    return;
  }

  box.innerHTML =
    '<div class="acc-grid">' +
    accounts
      .map((a) => (
        `<div class="acc-card${a.status === 'Закрыт' ? ' closed' : ''}">` +
        `<div class="type"><span>${esc(a.typeName)} счёт</span>${UI.badge(a.status)}</div>` +
        `<div class="balance">${UI.money(a.balance, a.currency)}</div>` +
        `<div class="number">${esc(a.accountNumber)}</div>` +
        `<div class="meta">Открыт ${UI.date(a.openDate)}` +
        (a.closeDate ? `, закрыт ${UI.date(a.closeDate)}` : '') + '</div>' +
        '</div>'
      ))
      .join('') +
    '</div>';
});
