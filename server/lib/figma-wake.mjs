/**
 * Будим Figma Desktop на время рендера: окно на другом рабочем столе Chromium
 * считает скрытым и не рисует кадры, exportAsync висит. Через CDP (Figma Linux:
 * settings.json → mcp.cdpEnabled, порт 9222) включаем эмуляцию фокуса и активное
 * состояние страницы, после рендера отпускаем — в фоне Figma снова спит.
 */
const PORT = Number(process.env.PG_FIGMA_CDP_PORT || 9222);
let socks = null;
let holds = 0;
let timer = null;

async function targets() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(800) });
    const list = await r.json();
    return list.filter((t) => t.type === 'page' && /figma\.com\/(design|file|board)/.test(t.url) && t.webSocketDebuggerUrl);
  } catch { return []; }
}

function send(ws, method, params = {}) {
  return new Promise((res) => {
    const id = Math.floor(Math.random() * 1e9);
    const on = (ev) => { try { const m = JSON.parse(ev.data); if (m.id === id) { ws.removeEventListener('message', on); res(m); } } catch {} };
    ws.addEventListener('message', on);
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { ws.removeEventListener('message', on); res(null); }, 1500);
  });
}

async function open() {
  const ts = await targets();
  const out = [];
  for (const t of ts) {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const ok = await new Promise((res) => { ws.onopen = () => res(true); ws.onerror = () => res(false); setTimeout(() => res(false), 1500); });
    if (!ok) continue;
    await send(ws, 'Page.setWebLifecycleState', { state: 'active' });
    await send(ws, 'Emulation.setFocusEmulationEnabled', { enabled: true });
    // скринкаст заставляет композитор выдавать кадры даже для невидимого окна
    await send(ws, 'Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32, everyNthFrame: 60 });
    ws.addEventListener('message', (ev) => { try { const m = JSON.parse(ev.data); if (m.method === 'Page.screencastFrame') ws.send(JSON.stringify({ id: 1, method: 'Page.screencastFrameAck', params: { sessionId: m.params.sessionId } })); } catch {} });
    out.push(ws);
  }
  return out;
}

async function close() {
  const list = socks || [];
  socks = null;
  for (const ws of list) {
    await send(ws, 'Page.stopScreencast');
    await send(ws, 'Emulation.setFocusEmulationEnabled', { enabled: false });
    try { ws.close(); } catch {}
  }
}

/** Выполнить fn с разбуженной Figma; отпускаем через 5 с после последнего вызова. */
export async function withFigmaAwake(fn) {
  holds++;
  clearTimeout(timer);
  if (!socks) socks = await open();
  try { return await fn(); }
  finally {
    holds--;
    if (!holds) timer = setTimeout(() => { close(); }, 5000);
  }
}
