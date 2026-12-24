/** Модуль 3. Личный кабинет клиента: «Карты и лимиты». */
registerView('cards', async (box) => {
  const [{ cards }, { bounds }] = await Promise.all([api('/my/cards'), api('/my/card-options')]);

  if (!cards.length) {
    box.innerHTML =
      '<div class="placeholder">У вас пока нет карт. Оформить карту можно в разделе <a href="#requests">«Заявки»</a>.</div>';
    return;
  }

  box.innerHTML =
    '<div class="acc-grid">' +
    cards
      .map((c) => (
        `<div class="acc-card${c.status === 'Закрыта' ? ' closed' : ''}">` +
        `<div class="type"><span>${esc(c.cardType)} карта</span>${UI.badge(c.status)}</div>` +
        `<div class="balance number">${esc(c.maskedNumber)}</div>` +
        `<div class="meta">Счёт ${esc(c.accountNumber)} · действует до ${UI.date(c.expiryDate)}</div>` +
        `<div class="meta">Тариф: ${esc(c.tariffName || '—')}</div>` +
        `<div class="meta">Лимиты: ${c.dailyLimit == null ? 'не заданы' :
          `${UI.money(c.dailyLimit)} в сутки, ${UI.money(c.monthlyLimit)} в месяц`}</div>` +
        (c.status === 'Заблокирована'
          ? '<div class="meta">Разблокировать карту можно в отделении банка.</div>' : '') +
        (c.status !== 'Закрыта'
          ? '<div class="actions">' +
            `<button class="btn secondary small" data-limits="${c.id}">Лимиты</button>` +
            (c.status === 'Активна' ? `<button class="btn danger small" data-block="${c.id}">Заблокировать</button>` : '') +
            '</div>'
          : '') +
        '</div>'
      ))
      .join('') +
    '</div>';

  const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

  box.querySelectorAll('[data-block]').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm('Заблокировать карту? Снять блокировку сможет только сотрудник банка.')) return;
      try {
        await api(`/my/cards/${btn.dataset.block}/block`, { method: 'POST' });
        UI.toast('Карта заблокирована');
        refresh();
      } catch (err) {
        UI.toast(err.message, true);
      }
    };
  });

  box.querySelectorAll('[data-limits]').forEach((btn) => {
    btn.onclick = () => {
      const card = cards.find((c) => String(c.id) === btn.dataset.limits);
      const b = bounds.find((x) => x.cardType === card.cardType);
      const range = (min, max) => `от ${UI.money(min)} до ${UI.money(max)}`;
      UI.formModal({
        title: `Лимиты карты ${card.maskedNumber}`,
        fields: [
          {
            name: 'dailyLimit', label: 'Суточный лимит, ₽', type: 'number', required: true, value: card.dailyLimit,
            attrs: 'step="0.01" min="0.01"', hint: b ? 'Допустимо ' + range(b.minDaily, b.maxDaily) : '',
          },
          {
            name: 'monthlyLimit', label: 'Месячный лимит, ₽', type: 'number', required: true, value: card.monthlyLimit,
            attrs: 'step="0.01" min="0.01"', hint: b ? 'Допустимо ' + range(b.minMonthly, b.maxMonthly) : '',
          },
        ],
        onSubmit: async (v) => {
          await api(`/my/cards/${card.id}/limits`, { method: 'POST', body: v });
          UI.toast('Лимиты сохранены');
          refresh();
        },
      });
    };
  });
});
