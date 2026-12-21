const auth = document.getElementById('auth');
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
function refreshWords() {
  hint.textContent = NotePair.t('auth.' + hintKey, { name: accountName });
  submit.textContent = word(authMode === 'register' ? 'create' : 'login');
  if (exit) exit.textContent = word('logout');
}
NotePair.onChange(refreshWords);
refreshWords();

function setAuthMode(mode) {
  authMode = mode;
  login.classList.toggle('is-on', mode === 'login');
  register.classList.toggle('is-on', mode === 'register');
  refreshWords();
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
    message.textContent = word('empty');
    return;
  }
  submit.disabled = true;
  message.textContent = '';
  try {
    const result = await request(authMode, { name: username, password: password.value });
    if (result.ok) location.reload();
    else message.textContent = NotePair.authError(result.data.error, 'loginFailed');
  } catch {
    message.textContent = word('offline');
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
    hint.textContent = word('offline');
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
    message.textContent = word('offline');
  } finally {
    document.body.dataset.state = state;
    refreshWords();
    auth.hidden = false;
  }
}

void boot();
