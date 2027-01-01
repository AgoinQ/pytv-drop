/* 飞天披萨 · 下载水管
   作用：把页面推过来的数据块变成一个真正的下载响应，交给浏览器的下载器。
   这样手机也能下大文件 —— 数据不占页面内存，存哪儿由系统的「下载前询问保存位置」决定。
   背压：页面最多提前推 4 块，每块被下载器真正取走后才回一个 ok。 */

const OPEN = new Map();

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type === 'dl-open') {
    const st = {
      name: d.name || 'download', size: d.size || 0, port: e.ports[0],
      q: [], ended: false, pull: null, closed: false,
    };
    st.kick = () => { if (st.pull) { const p = st.pull; st.pull = null; p(); } };
    OPEN.set(d.id, st);
    st.port.onmessage = ev => {
      const m = ev.data || {};
      if (m.type === 'chunk') {
        if (st.closed) return;
        st.q.push(new Uint8Array(m.buf));
        st.kick();
      } else if (m.type === 'end') {
        st.ended = true;
        st.kick();
      }
    };
    return;
  }
  if (d.type === 'dl-abort') {
    const st = OPEN.get(d.id);
    if (st) { st.ended = true; st.kick(); }
  }
});

function dispName(n) {
  const safe = String(n).replace(/[\r\n"\\/]/g, '_').slice(0, 120) || 'download';
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(safe);
}

self.addEventListener('fetch', e => {
  let u;
  try { u = new URL(e.request.url); } catch { return; }
  if (!/\/sw-dl$/.test(u.pathname)) return;

  const id = u.searchParams.get('id') || '';
  e.respondWith((async () => {
    /* 页面是先 postMessage 再开 iframe 的，但两条链路谁先到不保证，这里等一等 */
    let st = OPEN.get(id);
    for (let i = 0; i < 240 && !st; i++) {
      await new Promise(r => setTimeout(r, 25));
      st = OPEN.get(id);
    }
    if (!st) return new Response('no-channel', { status: 503 });

    const body = new ReadableStream({
      pull(c) {
        return new Promise(res => {
          const take = () => {
            if (st.q.length) {
              c.enqueue(st.q.shift());
              try { st.port.postMessage({ type: 'ok' }); } catch (err) {}
              res();
            } else if (st.ended) {
              st.closed = true;
              try { c.close(); } catch (err) {}
              OPEN.delete(id);
              res();
            } else {
              st.pull = take;
            }
          };
          take();
        });
      },
      cancel() {
        st.closed = true;
        st.ended = true;
        OPEN.delete(id);
      },
    });

    const headers = {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': dispName(st.name),
      'Cache-Control': 'no-store',
    };
    if (st.size > 0) headers['Content-Length'] = String(st.size);
    return new Response(body, { headers });
  })());
});
