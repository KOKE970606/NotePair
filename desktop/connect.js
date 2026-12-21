const field = document.querySelector('input');
field.value = new URLSearchParams(location.search).get('host') || '';
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  const note = document.querySelector('#message');
  const button = document.querySelector('button');
  button.disabled = true;
  note.textContent = NotePair.t('auth.connecting');
  try {
    const error = await window.bearHost.connect(field.value);
    note.textContent = error ? NotePair.authError(error, 'failed') : '';
  }
  catch { note.textContent = NotePair.t('auth.failed'); }
  finally { button.disabled = false; }
});
