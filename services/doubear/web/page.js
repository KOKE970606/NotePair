const auth = document.getElementById('auth');
const title = document.getElementById('authTitle');
const hint = document.getElementById('authHint');
const form = document.getElementById('authForm');
const name = document.getElementById('authName');
const password = document.getElementById('authPw');
const submit = document.getElementById('authSubmit');
const message = document.getElementById('authMsg');
const login = document.getElementById('authLoginTab');
const register = document.getElementById('authRegisterTab');

const word = name => NotePair.t('auth.' + name);
let authMode = 'login';
let hintKey = 'hint', accountName = '', exit;
let notice = null;
function setNotice(key, error) {
  notice = key ? () => NotePair.authError(error, key) : null;
  message.textContent = notice ? notice() : '';
}
function refreshWords() {
  title.textContent = NotePair.locale === 'zh-CN' ? word('app') : exit ? '' : word(authMode);
  const hintId = authMode === 'register' ? 'first' : hintKey;
  hint.textContent = NotePair.t('auth.' + hintId, { name: accountName });
  submit.textContent = word(authMode === 'register' ? 'create' : 'login');
  if (exit) exit.textContent = word('logout');
  if (notice) message.textContent = notice();
}
NotePair.onChange(refreshWords);

function setAuthMode(mode) {
  authMode = mode;
  login.classList.toggle('is-on', mode === 'login');
  register.classList.toggle('is-on', mode === 'register');
  login.setAttribute('aria-pressed', String(mode === 'login'));
  register.setAttribute('aria-pressed', String(mode === 'register'));
  setNotice();
  refreshWords();
  password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
}
setAuthMode('login');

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
    setNotice('empty');
    return;
  }
  submit.disabled = true;
  setNotice();
  try {
    const result = await request(authMode, { name: username, password: password.value });
    if (result.ok) location.reload();
    else setNotice('loginFailed', result.data.error);
  } catch {
    setNotice('offline');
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
    hintKey = 'offline';
    refreshWords();
  }
}

async function boot() {
  let state = 'logged_out';
  try {
    const result = await request('status');
    if (!result.ok) throw new Error();
    if (result.data.user) {
      state = 'logged_in';
      accountName = result.data.user.name;
      hintKey = 'signedIn';
      login.parentElement.hidden = true;
      form.hidden = true;
      exit = document.createElement('button');
      exit.type = 'button';
      exit.addEventListener('click', () => void signOut(exit));
      message.replaceChildren(exit);
    } else if (!result.data.hasUsers) {
      hintKey = 'first';
    }
  } catch {
    setNotice('offline');
  } finally {
    document.body.dataset.state = state;
    refreshWords();
    auth.hidden = false;
  }
}

void boot();
