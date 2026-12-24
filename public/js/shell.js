/**
 * Общий каркас кабинетов (клиент и сотрудник): боковое меню, пользователь, выход.
 *
 */
(function () {
  const views = {};

  window.registerView = function (id, render) {
    views[id] = render;
  };

  window.initShell = async function ({ kind, menu }) {
    let me;
    try {
      me = (await api('/auth/me')).user;
    } catch (_) {
      return;
    }
    if (!me || me.kind !== kind) {
      location.href = '/login.html';
      return;
    }

    // разделы, доступные этой роли
    const items = menu.filter((m) => !m.roles || m.roles.includes(me.role));

    document.getElementById('user-name').textContent = me.name;
    document.getElementById('user-role').textContent = me.role;

    const nav = document.getElementById('nav');
    nav.innerHTML = [{ id: 'home', title: 'Главная' }, ...items]
      .map((i) => `<a href="#${i.id}" data-id="${i.id}">${esc(i.title)}</a>`)
      .join('');

    document.getElementById('logout').onclick = async () => {
      await api('/auth/logout', { method: 'POST' });
      location.href = '/login.html';
    };

    const box = document.getElementById('view');

    async function show() {
      const id = location.hash.slice(1) || 'home';
      nav.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a.dataset.id === id));

      if (id === 'home') {
        box.innerHTML =
          `<h1>Здравствуйте, ${esc(me.name)}</h1>` +
          `<p>Выберите раздел в меню слева или на карточках ниже.</p>` +
          `<div class="cards">` +
          items
            .map((i) => {
              const ready = Boolean(views[i.id]);
              return (
                `<a class="card" href="#${i.id}"><div class="t">${esc(i.title)}</div>` +
                `<div class="s ${ready ? 'ready' : ''}">${ready ? 'Доступно' : 'Модуль ' + esc(i.module) + ' — в разработке'}</div></a>`
              );
            })
            .join('') +
          `</div>`;
        return;
      }

      const item = items.find((i) => i.id === id);
      if (!item) {
        box.innerHTML = '<h1>Раздел недоступен</h1><p>У вашей роли нет доступа к этому разделу.</p>';
        return;
      }

      box.innerHTML = `<h1>${esc(item.title)}</h1><div id="view-body"></div>`;
      const body = document.getElementById('view-body');

      if (!views[id]) {
        body.innerHTML = `<div class="placeholder">Раздел будет реализован в модуле ${esc(item.module)}.</div>`;
        return;
      }
      try {
        await views[id](body, me);
      } catch (err) {
        body.innerHTML = `<div class="alert">${esc(err.message)}</div>`;
      }
    }

    window.addEventListener('hashchange', show);
    show();
  };
})();
