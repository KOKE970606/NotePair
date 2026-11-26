const auth = document.getElementById('auth');
const hint = document.getElementById('authHint');
const form = document.getElementById('authForm');
const name = document.getElementById('authName');
const password = document.getElementById('authPw');
const submit = document.getElementById('authSubmit');
const message = document.getElementById('authMsg');
const login = document.getElementById('authLoginTab');
const register = document.getElementById('authRegisterTab');

let authMode = 'login';

function setAuthMode(mode) {
  authMode = mode;
  login.classList.toggle('is-on', mode === 'login');
  register.classList.toggle('is-on', mode === 'register');
  submit.textContent = mode === 'register' ? '注册并进入' : '登录';
  password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  message.textContent = '';
}

async function request(path, body) {
  const response = await fetch('/api/auth/' + path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  return { ok: response.ok, data: await response.json().catch(() => ({})) };
}

login.addEventListener('click', () => setAuthMode('login'));
register.addEventListener('click', () => setAuthMode('register'));
form.addEventListener('submit', async event => {
  event.preventDefault();
  const username = name.value.trim();
  if (!username) {
    message.textContent = '名字不能为空';
    return;
  }
  submit.disabled = true;
  message.textContent = '';
  try {
    const result = await request(authMode, { name: username, password: password.value });
    if (result.ok) location.reload();
    else message.textContent = result.data.error ?? '没登录上';
  } catch {
    message.textContent = '连不上服务';
  } finally {
    submit.disabled = false;
  }
});

async function signOut(button) {
  button.disabled = true;
  try {
    if (!(await request('logout', {})).ok) throw new Error();
    location.reload();
  } catch {
    button.disabled = false;
    hint.textContent = '连不上服务';
  }
}

async function boot() {
  let state = 'logged_out';
  try {
    const result = await request('status');
    if (!result.ok) throw new Error();
    if (result.data.user) {
      state = 'logged_in';
      hint.textContent = '已登录 ' + result.data.user.name + '，可以回到手账。';
      login.parentElement.hidden = true;
      form.hidden = true;
      const exit = document.createElement('button');
      exit.type = 'button';
      exit.textContent = '退出登录';
      exit.addEventListener('click', () => void signOut(exit));
      message.replaceChildren(exit);
    } else if (!result.data.hasUsers) {
      hint.textContent = '第一次来，先给自己起个名字';
    }
  } catch {
    message.textContent = '连不上服务';
  } finally {
    document.body.dataset.state = state;
    auth.hidden = false;
  }
}

void boot();
