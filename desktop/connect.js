const field = document.querySelector('input');
field.value = new URLSearchParams(location.search).get('host') || '';
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  const note = document.querySelector('#message');
  const button = document.querySelector('button');
  button.disabled = true;
  note.textContent = '去找找这台主机…';
  try { note.textContent = (await window.bearHost.connect(field.value)) || ''; }
  catch { note.textContent = '没连上，再试一次。'; }
  finally { button.disabled = false; }
});
