// 独立透明日历窗口：复用同一套月历/卡片渲染，只负责取数和关闭信号。
import { createCalendar } from './calendar.js?v=9';

async function api(path, body) {
  const response = await fetch(
    path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

const app = {
  api,
  photos: null,
  write: null,
  setStatus: () => {},
};

function closeWindow() {
  if (window.doubearCalendar?.close) window.doubearCalendar.close();
  else window.close();
}

const calendar = createCalendar(app, {
  windowMode: true,
  onClose: closeWindow,
  ...(new URLSearchParams(location.search).get('town') === '1' && window.doubearCalendar?.selectDate ? {
    selectDate: date => window.doubearCalendar.selectDate(date),
    selectedDate: new URLSearchParams(location.search).get('date'),
    today: new URLSearchParams(location.search).get('today'),
  } : {}),
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    calendar.close();
  }
});

void calendar.open();
