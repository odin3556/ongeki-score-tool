// ID検索の中継サーバー（Cloudflare Workers）
// ongeki-score.net のデータ二次利用ポリシー https://ongeki-score.net/data-policy を守るための決まり:
//   - User-Agent に連絡先（CONTACT_URL）を入れる。未設定なら取得しない
//   - 取りに行くのは入力されたIDの /rating と /technical だけ。エラー時は再試行しない
//   - 全利用者を1つの窓口（Gate）に通し、リクエストの間隔を2秒以上空ける
//   - 取得したデータは保存もログ出力もしない。そのままブラウザに返す

const ORIGIN = 'https://ongeki-score.net';
const INTERVAL_MS = 2100;
const MAX_WAITING = 5;

export class Gate {
  constructor(state, env) {
    this.env = env;
    this.tail = Promise.resolve();
    this.last = 0;
    this.waiting = 0;
  }

  async fetch(request) {
    if (this.waiting >= MAX_WAITING) return fail(429, 'busy');
    this.waiting++;
    const id = new URL(request.url).searchParams.get('id');
    const job = this.tail.then(() => this.collect(id));
    this.tail = job.catch(() => {});
    try {
      return await job;
    } catch (e) {
      return fail(502, 'upstream');
    } finally {
      this.waiting--;
    }
  }

  async get(path) {
    const wait = this.last + INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetch(ORIGIN + path, {
        redirect: 'manual',
        headers: { 'User-Agent': `ongeki-score-tool/1.0 (+${this.env.CONTACT_URL})` },
      });
      if (res.status !== 200) return null;
      return await res.text();
    } finally {
      this.last = Date.now();
    }
  }

  async collect(id) {
    const rating = await this.get(`/user/${id}/rating`);
    if (rating === null) return fail(404, 'unavailable');
    const technical = await this.get(`/user/${id}/technical`);
    if (technical === null) return fail(404, 'unavailable');
    return json({ rating, technical });
  }
}

export default {
  async fetch(request, env) {
    // ALLOWED_ORIGINS（カンマ区切り）に載っている画面からだけ使える
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(origin)) return fail(403, 'origin');

    let res;
    const id = new URL(request.url).searchParams.get('id') || '';
    if (request.method !== 'GET') res = fail(405, 'method');
    else if (!/^[1-9]\d{0,6}$/.test(id)) res = fail(400, 'id');
    else if (!env.CONTACT_URL) res = fail(500, 'contact');
    else res = await env.GATE.get(env.GATE.idFromName('global')).fetch(request.url);

    const out = new Response(res.body, res);
    out.headers.set('Access-Control-Allow-Origin', origin);
    out.headers.set('Vary', 'Origin');
    return out;
  },
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function fail(status, error) {
  return json({ error }, status);
}
