const field = document.querySelector('input');
const note = document.querySelector('#message');
const button = document.querySelector('button');
let failure = null;
function refreshMessage() {
  if (button.disabled) note.textContent = NotePair.t('auth.connecting');
  else note.textContent = failure ? failure() : '';
}
NotePair.onChange(refreshMessage);
field.value = new URLSearchParams(location.search).get('host') || '';
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  refreshMessage();
  try {
    const error = await window.bearHost.connect(field.value);
    failure = error ? () => NotePair.authError(error, 'failed') : null;
  } catch {
    failure = () => NotePair.t('auth.failed');
  } finally {
    button.disabled = false;
    refreshMessage();
  }
});
