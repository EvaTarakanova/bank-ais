/** Модули 4–5. Личный кабинет клиента: «Переводы и платежи». */
registerView('payments', async (box) => {
  const first = await api('/my/accounts');
  if (!first.accounts.some((a) => a.operable)) {
    box.innerHTML =
      '<div class="placeholder">Нет счетов, с которых можно выполнять переводы и платежи. ' +
      'Для этого нужен открытый дебетовый или накопительный счёт.</div>';
    return;
  }

  box.innerHTML =
    '<div class="big-actions">' +
    '<button data-k="transfer"><div class="t">Перевод</div>' +
    '<div class="s">Между своими счетами, другому клиенту банка или в другой банк</div></button>' +
    '<button data-k="payment"><div class="t">Оплата услуг</div>' +
    '<div class="s">ЖКХ, связь, интернет и другие платежи</div></button>' +
    '</div>' +
    '<p class="sub">Результат операции и все уведомления отображаются в разделе «История операций».</p>';

  // счета и карты читаем заново при каждом открытии формы, чтобы остатки были актуальны
  // значение a:ID — списание со счёта, c:ID — оплата картой (лимиты и комиссия по тарифу карты)
  async function sourceOptions() {
    const [{ accounts }, { cards }] = await Promise.all([api('/my/accounts'), api('/my/cards')]);
    const operable = accounts.filter((a) => a.operable);
    const byId = new Map(operable.map((a) => [a.id, a]));
    const list = operable.map((a) => ({
      value: 'a:' + a.id,
      label: `Счёт ${a.accountNumber} — ${a.typeName}, ${UI.money(a.balance, a.currency)}`,
    }));
    cards
      .filter((c) => c.status === 'Активна' && byId.has(c.accountId))
      .forEach((c) => {
        const a = byId.get(c.accountId);
        list.push({ value: 'c:' + c.id, label: `Карта ${c.maskedNumber} (счёт ${a.accountNumber}, ${UI.money(a.balance, a.currency)})` });
      });
    return { list, cards };
  }

  function resultText(kind, r) {
    if (kind === 'transfers') {
      if (r.external) {
        const f = r.commission ? ` Комиссия: ${UI.money(r.commission, r.currency || 'RUB')}.` : '';
        return `Перевод отправлен, номер в платёжной системе ${r.paymentSystemTxId}.${f}`;
      }
      const fee = r.commission ? ` Комиссия: ${UI.money(r.commission, r.currency || 'RUB')}.` : '';
      if (r.rate) return `Перевод выполнен. Зачислено ${UI.money(r.credited, r.creditedCurrency)} по курсу ${r.rate}.${fee}`;
      return 'Перевод выполнен.' + fee;
    }
    return `Платёж выполнен. Остаток: ${UI.money(r.balance, r.currency)}`;
  }

  async function openForm(kind) {
    const { list } = await sourceOptions();
    const account = { name: 'source', label: 'Списать с', type: 'select', required: true, options: list };
    const amount = { name: 'amount', label: 'Сумма', type: 'number', required: true, attrs: 'step="0.01" min="0.01"' };

    const fields =
      kind === 'transfers'
        ? [
            account,
            { name: 'targetAccountNumber', label: 'Номер счёта получателя', required: true, placeholder: '20 цифр' },
            { name: 'targetBic', label: 'БИК банка получателя', half: true, hint: 'Только для перевода в другой банк' },
            { name: 'recipientName', label: 'Получатель', half: true, hint: 'Только для перевода в другой банк' },
            amount,
            { name: 'description', label: 'Комментарий' },
          ]
        : [
            account,
            { name: 'payee', label: 'Получатель платежа', required: true, placeholder: 'Например, управляющая компания' },
            { name: 'purpose', label: 'Назначение платежа' },
            amount,
          ];

    UI.formModal({
      title: kind === 'transfers' ? 'Перевод' : 'Оплата услуг',
      submitText: kind === 'transfers' ? 'Перевести' : 'Оплатить',
      fields,
      onSubmit: async (v) => {
        const { source, ...rest } = v;
        const [type, id] = String(source).split(':');
        const body = { ...rest };
        if (type === 'c') {
          // у карты свой счёт; сервер проверяет принадлежность и статус
          const { cards } = await api('/my/cards');
          const card = cards.find((c) => String(c.id) === id);
          if (!card) throw new Error('Карта не найдена');
          body.cardId = card.id;
          body.accountId = card.accountId;
        } else {
          body.accountId = Number(id);
        }
        const r = await api('/my/' + kind, { method: 'POST', body });
        UI.toast(resultText(kind, r));
      },
    });
  }

  box.querySelector('[data-k="transfer"]').onclick = () => openForm('transfers').catch((e) => UI.toast(e.message, true));
  box.querySelector('[data-k="payment"]').onclick = () => openForm('payments').catch((e) => UI.toast(e.message, true));
});
