const form = document.getElementById('login-form');
const errorBox = document.getElementById('error');
const submitBtn = document.getElementById('submit');

// уже вошли — сразу в свой кабинет
api('/auth/me')
  .then(({ user }) => redirect(user))
  .catch(() => {});

function redirect(user) {
  location.href = user.kind === 'employee' ? '/staff/' : '/client/';
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorBox.hidden = true;
  submitBtn.disabled = true;
  try {
    const { user } = await api('/auth/login', {
      method: 'POST',
      body: {
        login: form.login.value.trim(),
        password: form.password.value,
      },
    });
    redirect(user);
  } catch (err) {
    errorBox.textContent = err.message;
    errorBox.hidden = false;
    submitBtn.disabled = false;
  }
});
