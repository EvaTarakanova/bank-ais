/** Модули 4–5. Раздел «Операции и переводы» рабочего места сотрудника. */
(function () {
  const KINDS = {
    'cash-in': { title: 'Пополнение счёта', submit: 'Пополнить' },
    'cash-out': { title: 'Снятие наличных', submit: 'Снять' },
    transfer: { title: 'Перевод', submit: 'Выполнить перевод' },
    payment: { title: 'Платёж', submit: 'Оплатить' },
  };

  function fieldsFor(kind, account) {
    const acc = account
      ? { name: 'accountId', label: 'Счёт', type: 'static', value: account.id, text: `${account.accountNumber} (${account.currency})` }
      : { name: 'accountId', label: 'Счёт', type: 'account', required: true };
    const amount = { name: 'amount', label: 'Сумма', type: 'number', required: true, attrs: 'step="0.01" min="0.01"' };
    const comment = { name: 'description', label: 'Комментарий' };

    if (kind === 'payment') {
      return [
        acc,
        { name: 'payee', label: 'Получатель платежа', required: true, placeholder: 'Например, управляющая компания' },
        { name: 'purpose', label: 'Назначение платежа' },
        amount,
      ];
    }
    if (kind === 'transfer') {
      return [
        acc,
        { name: 'targetAccountNumber', label: 'Номер счёта получателя', required: true, placeholder: '20 цифр' },
        { name: 'targetBic', label: 'БИК банка получателя', half: true, hint: 'Только для перевода в другой банк' },
        { name: 'recipientName', label: 'Получатель', half: true, hint: 'Только для перевода в другой банк' },
        amount,
        comment,
      ];
    }
    return [acc, amount, comment];
  }

  function resultText(kind, r) {
    if (kind === 'transfer') {
      if (r.external) return `Перевод отправлен, номер в платёжной системе ${r.paymentSystemTxId}`;
      if (r.rate) return `Перевод выполнен. Зачислено ${UI.money(r.credited, r.creditedCurrency)} по курсу ${r.rate}`;
      return 'Перевод выполнен';
    }
    return `Операция проведена. Остаток: ${UI.money(r.balance, r.currency)}`;
  }

  /** Форма операции. account — { id, accountNumber, currency }, если счёт уже выбран. */
  function openOperationForm(kind, account, onDone) {
    const spec = KINDS[kind];
    UI.formModal({
      title: spec.title,
      submitText: spec.submit,
      fields: fieldsFor(kind, account),
      onSubmit: async (v) => {
        const r = await api('/operations/' + kind, { method: 'POST', body: { ...v, accountId: Number(v.accountId) } });
        UI.toast(resultText(kind, r));
        if (onDone) onDone();
      },
    });
  }
  window.openOperationForm = openOperationForm;

  registerView('operations', async (box) => {
    box.innerHTML =
      '<div class="btn-row">' +
      Object.entries(KINDS).map(([k, s]) => `<button class="btn" data-kind="${k}">${esc(s.title)}</button>`).join('') +
      '</div>' +
      '<div class="toolbar">' +
      '<input type="search" id="op-q" placeholder="Поиск: номер счёта или ФИО клиента">' +
      '<select id="op-type"><option value="">Все операции</option><option>Пополнение</option><option>Снятие</option><option>Перевод</option><option>Платёж</option></select>' +
      '<select id="op-st"><option value="">Все статусы</option><option>Проведена</option><option>Отклонена</option></select>' +
      '</div><div id="op-list"></div>';

    const list = box.querySelector('#op-list');
    const q = box.querySelector('#op-q');
    const type = box.querySelector('#op-type');
    const st = box.querySelector('#op-st');

    async function load() {
      const qs = new URLSearchParams();
      if (q.value.trim()) qs.set('search', q.value.trim());
      if (type.value) qs.set('type', type.value);
      if (st.value) qs.set('status', st.value);
      const { operations } = await api('/operations?' + qs);
      list.innerHTML = UI.table(
        [
          { title: 'Дата', render: (r) => UI.dateTime(r.opDate) },
          { title: 'Счёт', render: (r) => `${esc(r.accountNumber)}<div class="sub">${esc(r.clientName)}</div>` },
          {
            title: 'Операция',
            render: (r) => esc(r.opType) +
              (r.cardLast4 ? `<div class="sub">Карта …${esc(r.cardLast4)}</div>` : '') +
              (r.description ? `<div class="sub">${esc(r.description)}</div>` : ''),
          },
          { title: 'Контрагент', render: (r) => esc(r.counterparty || '—') },
          {
            title: 'Сумма',
            render: (r) =>
              r.status === 'Проведена'
                ? `<span class="${r.direction > 0 ? 'pos' : 'neg'}">${r.direction > 0 ? '+' : '−'}${UI.money(r.amount, r.currency)}</span>`
                : `<span class="sub">${UI.money(r.amount, r.currency)}</span>`,
          },
          { title: 'Статус', render: (r) => UI.badge(r.status) + (r.rejectReason ? `<div class="sub">${esc(r.rejectReason)}</div>` : '') },
        ],
        operations
      );
    }

    const reload = () => load().catch((e) => UI.toast(e.message, true));
    q.addEventListener('input', UI.debounce(reload));
    type.addEventListener('change', reload);
    st.addEventListener('change', reload);
    box.querySelectorAll('[data-kind]').forEach((b) => {
      b.onclick = () => openOperationForm(b.dataset.kind, null, reload);
    });

    await load();
  });
})();
