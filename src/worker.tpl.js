/*
 * Vincentoro Mail — servidor (Cloudflare Worker)
 * Lee y envía el correo de Microsoft 365 (contacto@hanifhawlader.com y sus alias)
 * y el de Zoho Mail (contacto@vincentoro.com y sus alias),
 * registra aperturas y clics, envía programados, ejecuta automatizaciones
 * y recibe pedidos de la web Vincentoro.
 *
 * Variables (Settings → Variables and Secrets):
 *   CLIENT_ID        Application (client) ID de Microsoft Entra
 *   TENANT_ID        Directory (tenant) ID
 *   CLIENT_SECRET    (secreto) Value del client secret
 *   ALLOWED_EMAIL    contacto@hanifhawlader.com
 *   WEBHOOK_KEY      (secreto, opcional) clave que usará la web para avisar de pedidos
 *   ANTHROPIC_API_KEY (secreto, opcional) para respuestas con Claude
 *   AI_MODEL         (opcional) por defecto claude-haiku-5-5
 *   LEAD_TO / LEAD_FROM (opcional) destino y remitente de los avisos del formulario web, por defecto club@vincentoro.com
 *   SHOP_TO / SHOP_FROM (opcional) lo mismo para la tienda y la lista de espera, por defecto contacto@vincentoro.com
 *   RESEND_KEY       (secreto, opcional) clave de Resend con permiso solo para enviar. Lo que sale de una dirección de vincentoro.com va por ahí
 *   BUFFER_KEY       (secreto, opcional) clave de Buffer para publicar en todas las redes desde el ERP
 *   PORTAL_URL       (opcional) dirección del portal del cliente. Si está puesta, los emails llevan el botón «Ver mi prenda»
 *   ORDER_FROM       (opcional) remitente de los emails de un pedido, por defecto pedidos@vincentoro.com
 * Enlace KV (Bindings): nombre DB
 * Cron (Triggers): 0,10,20,30,40,50 * * * *  (cada 10 minutos)
 */

const APP_HTML = __HTML__;
const PNG = { wine: __PNG_WINE__, cream: __PNG_CREAM__ };
const BRAND_FILES = __BRAND_FILES__;   // firmas GIF, avatares, iconos (src/brand/)
const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPES = 'offline_access User.Read Mail.ReadWrite Mail.Send';
const SEL = 'id,subject,bodyPreview,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,flag,hasAttachments,importance,categories,conversationId,internetMessageId';
const FOLDERS = { inbox: 'inbox', sent: 'sentitems', drafts: 'drafts', archive: 'archive', spam: 'junkemail', trash: 'deleteditems' };

/* ---------------- utils ---------------- */
const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...h } });
const rid = (n = 16) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const lc = s => String(s || '').toLowerCase();
async function kget(env, k, d = null) { const v = await env.DB.get(k); return v == null ? d : JSON.parse(v); }
const kput = (env, k, v, opt) => env.DB.put(k, JSON.stringify(v), opt);
function cookie(req, name) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)')); return m && m[1]; }
const allowed = env => lc(env.ALLOWED_EMAIL || 'contacto@hanifhawlader.com');

/* ---------------- Microsoft auth ---------------- */
function authUrl(env, origin, state) {
  const p = new URLSearchParams({ client_id: env.CLIENT_ID, response_type: 'code', redirect_uri: origin + '/auth/callback', response_mode: 'query', scope: SCOPES, state, login_hint: allowed(env), prompt: 'select_account' });
  return `https://login.microsoftonline.com/${env.TENANT_ID}/oauth2/v2.0/authorize?${p}`;
}
async function tokenReq(env, body) {
  const r = await fetch(`https://login.microsoftonline.com/${env.TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.CLIENT_ID, client_secret: env.CLIENT_SECRET, scope: SCOPES, ...body }) });
  const d = await r.json(); if (!r.ok) throw new Error(d.error_description || d.error || 'token error'); return d;
}
async function accessToken(env) {
  const tok = await kget(env, 'tok'); if (!tok) throw new Error('NOT_CONNECTED');
  if (tok.exp - 120 > Date.now() / 1000) return tok.access;
  const d = await tokenReq(env, { grant_type: 'refresh_token', refresh_token: tok.refresh });
  const n = { access: d.access_token, refresh: d.refresh_token || tok.refresh, exp: Math.floor(Date.now() / 1000) + d.expires_in };
  await kput(env, 'tok', n); return n.access;
}
async function g(env, path, opt = {}) {
  const at = await accessToken(env);
  const r = await fetch(path.startsWith('http') ? path : GRAPH + path, { ...opt, headers: { authorization: 'Bearer ' + at, 'content-type': 'application/json', prefer: 'outlook.body-content-type="html"', ...(opt.headers || {}) } });
  if (r.status === 202 || r.status === 204) return {};
  const t = await r.text(); const d = t ? JSON.parse(t) : {};
  if (!r.ok) { const e = new Error((d.error && d.error.message) || ('Graph ' + r.status)); e.status = r.status; throw e; }
  return d;
}

/* ---------------- the door the emails leave by ---------------- */
// An email that leaves from the house domain (env.HOUSE_DOMAIN, vincentoro.com) goes through Resend when its key is there.
// Without the key, or if Resend refuses it, Microsoft 365 sends it from the mailbox, so no email is ever lost.
const mailDomain = env => lc(env.HOUSE_DOMAIN || 'vincentoro.com'), box = (env, name) => name + '@' + mailDomain(env), fromHouse = (env, a) => lc(a).endsWith('@' + mailDomain(env));
async function byResend(env, msg) {
  const f = msg.from.emailAddress, all = l => (l || []).map(x => x.emailAddress.address), club = /^club@/i.test(f.address);
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_KEY, 'content-type': 'application/json', 'user-agent': 'vincentoro-mail/1.0', 'idempotency-key': rid(24) },
    body: JSON.stringify({ from: `${String(f.name || (club ? 'Vincentoro Club' : 'Vincentoro')).replace(/[<>"\r\n]/g, '')} <${f.address}>`, to: all(msg.toRecipients), cc: all(msg.ccRecipients), bcc: all(msg.bccRecipients), reply_to: msg.replyTo && msg.replyTo.length ? all(msg.replyTo) : [f.address], subject: msg.subject, html: msg.body.content,
      ...(msg.attachments && msg.attachments.length ? { attachments: msg.attachments.map(a => ({ filename: a.name, content: a.contentBytes, content_type: a.contentType, ...(a.contentId ? { content_id: a.contentId } : {}) })) } : {}) }) });
  if (!r.ok) throw new Error('Resend ' + r.status + ' ' + (await r.text()).slice(0, 200));
}
async function sendOut(env, msg, saveToSentItems) {
  const house = msg.from && fromHouse(env, msg.from.emailAddress.address);
  if (house && env.RESEND_KEY) try { return await byResend(env, msg); } catch (e) { console.log('resend', e.message); }
  if (house) { const { from, ...rest } = msg; msg = { ...rest, replyTo: msg.replyTo && msg.replyTo.length ? msg.replyTo : [from] }; } // Microsoft can't sign for that domain
  return g(env, '/me/sendMail', { method: 'POST', body: JSON.stringify({ message: msg, saveToSentItems }) });
}

/* ---------------- Zoho Mail (Vincentoro: contacto@vincentoro.com y sus alias) ----------------
 * Se conecta desde la app (Ajustes → Vincentoro). El Client ID y el secreto se guardan en KV (zcfg),
 * el token en ztok y los datos de la cuenta (alias, carpetas) en zinfo.
 * Los correos de Zoho llevan id «z~carpeta~mensaje» para que la app los trate igual que los de Microsoft. */
const ZSCOPES = 'ZohoMail.accounts.READ,ZohoMail.messages.ALL,ZohoMail.folders.ALL';
const isZ = id => String(id || '').startsWith('z~');
const zid = id => { const [, f, m] = String(id).split('~'); return { f, m }; };
async function zTok(env, cfg, params) {
  const r = await fetch(`${cfg.accounts}/oauth/v2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: cfg.cid, client_secret: cfg.secret, ...params }) });
  const d = await r.json().catch(() => ({})); if (!r.ok || d.error) throw new Error('Zoho: ' + (d.error || r.status)); return d;
}
async function zAccess(env) {
  const t = await kget(env, 'ztok'); if (!t) throw new Error('ZOHO_NOT_CONNECTED');
  if (t.exp - 120 > Date.now() / 1000) return t;
  const cfg = await kget(env, 'zcfg'); const d = await zTok(env, cfg, { grant_type: 'refresh_token', refresh_token: t.refresh });
  const n = { ...t, access: d.access_token, exp: Math.floor(Date.now() / 1000) + (d.expires_in || 3600) }; await kput(env, 'ztok', n); return n;
}
async function z(env, path, opt = {}) {
  const t = await zAccess(env);
  const r = await fetch(t.api + '/api' + path, { ...opt, headers: { authorization: 'Zoho-oauthtoken ' + t.access, accept: 'application/json', ...(opt.raw ? {} : { 'content-type': 'application/json' }), ...(opt.headers || {}) } });
  if (opt.bin) { if (!r.ok) throw new Error('Zoho ' + r.status); return r; }
  const d = await r.json().catch(() => ({}));
  if (!r.ok || (d.status && d.status.code >= 400)) { const e = new Error('Zoho: ' + ((d.data && (d.data.moreInfo || d.data.errorCode)) || (d.status && d.status.description) || r.status)); e.status = r.status; throw e; }
  return d.data;
}
async function zOn(env) { return !!(await env.DB.get('ztok')); }
// cuenta, alias y carpetas (se guardan 6 h; al conectar se leen de nuevo)
async function zInfo(env, fresh) {
  let i = await kget(env, 'zinfo'); if (i && !fresh && Date.now() - i.at < 6 * 3600e3) return i;
  const accs = await z(env, '/accounts'); const a = (accs || [])[0]; if (!a) throw new Error('Zoho: sin cuenta de correo');
  const emails = new Set([lc(a.primaryEmailAddress || a.mailboxAddress || '')]);
  for (const x of a.emailAddress || []) if (x.mailId) emails.add(lc(x.mailId));
  for (const x of a.sendMailDetails || []) if (x.fromAddress) emails.add(lc(x.fromAddress));
  const fl = await z(env, `/accounts/${a.accountId}/folders`); const folders = {};
  const T = { inbox: 'inbox', sent: 'sent', drafts: 'drafts', spam: 'spam', trash: 'trash', archive: 'archive' };
  for (const f of fl || []) { const k = T[lc(f.folderType)] || (lc(f.folderName) === 'archive' || lc(f.folderName) === 'archivo' ? 'archive' : ''); if (k && !folders[k]) folders[k] = String(f.folderId); }
  i = { at: Date.now(), accountId: String(a.accountId), email: lc(a.primaryEmailAddress || a.mailboxAddress || ''), name: a.displayName || 'Vincentoro', aliases: [...emails].filter(Boolean), folders };
  await kput(env, 'zinfo', i); return i;
}
async function zIsFrom(env, from) { if (!from || !(await zOn(env))) return false; const i = await zInfo(env).catch(() => null); return !!i && i.aliases.includes(lc(from)); }
const zAddrs = s => { s = String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"'); return s === 'Not Provided' ? [] : (s.match(/[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g) || []).map(lc); };
function zName(s, e) { s = String(s || '').replace(/&lt;.*$/, '').replace(/<.*$/, '').replace(/&quot;|"/g, '').trim(); return s && !s.includes('@') ? s : e; }

const MIMES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip' };
const mimeOf = n => MIMES[String(n || '').split('.').pop().toLowerCase()] || 'application/octet-stream';
const cdisp = n => { n = String(n || 'archivo'); const ascii = n.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, ''); return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(n)}`; };
function mapZ(m, folder) {
  const e = lc(m.fromAddress || ''), fid = String(m.folderId), flag = String(m.flagid == null ? '' : m.flagid);
  const t = +(m.receivedTime || m.sentDateInGMT || Date.now());
  return { id: `z~${fid}~${m.messageId}`, folder, acct: 'zoho', from: { n: zName(m.sender, e), e }, to: zAddrs(m.toAddress), cc: zAddrs(m.ccAddress), sub: m.subject || '(sin asunto)', snip: m.summary || '', date: new Date(t).toISOString(), sentDate: m.sentDateInGMT ? new Date(+m.sentDateInGMT).toISOString() : null, unread: String(m.status) === '0', star: !!flag && !/^(0|flag_not_set|none)$/.test(flag), att: String(m.hasAttachment) === '1', pri: String(m.priority) === '1' || flag === 'important', cats: [], conv: String(m.threadId || '') };
}
async function zList(env, folder, top) {
  const i = await zInfo(env); const fid = i.folders[folder]; if (!fid) return [];
  const d = await z(env, `/accounts/${i.accountId}/messages/view?folderId=${fid}&limit=${Math.min(top, 200)}&includeto=true&sortorder=false`);
  return (d || []).map(m => mapZ({ ...m, folderId: m.folderId || fid }, folder));
}
async function zUpdate(env, body) { const i = await zInfo(env); return z(env, `/accounts/${i.accountId}/updatemessage`, { method: 'PUT', body: JSON.stringify(body) }); }
async function zSend(env, m, html, draft) {
  const i = await zInfo(env); const acct = `/accounts/${i.accountId}/messages`;
  const list = x => (Array.isArray(x) ? x : String(x || '').split(/[,;]\s*/)).map(s => s.trim()).filter(Boolean).join(',');
  let atts = m.attachments; if (!atts && m.attKey) atts = await kget(env, m.attKey, []);
  const up = [];
  for (const a of atts || []) {
    const bin = Uint8Array.from(atob(a.data), c => c.charCodeAt(0));
    const r = await z(env, `${acct}/attachments?fileName=${encodeURIComponent(a.name || 'archivo')}`, { method: 'POST', raw: true, headers: { 'content-type': 'application/octet-stream' }, body: bin });
    const x = Array.isArray(r) ? r[0] : r; up.push({ storeName: x.storeName, attachmentPath: x.attachmentPath, attachmentName: x.attachmentName });
  }
  const msg = { fromAddress: m.from || i.email, toAddress: list(m.to), subject: m.subject || '', content: html, mailFormat: 'html', askReceipt: 'no' };
  if (list(m.cc)) msg.ccAddress = list(m.cc); if (list(m.bcc)) msg.bccAddress = list(m.bcc);
  if (up.length) msg.attachments = up; if (draft) msg.mode = 'draft';
  return z(env, acct, { method: 'POST', body: JSON.stringify(msg) });
}

/* ---------------- sessions ---------------- */
async function session(req, env) { const b = (req.headers.get('authorization') || '').match(/^Bearer\s+(\S+)/i); const s = (b && b[1]) || cookie(req, 'sm_s'); if (!s) return null; return kget(env, 'sess:' + s); }

/* ---------------- email building ---------------- */
function textToHtml(t) {
  return esc(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#5B1A2C">$1</a>').replace(/\*\*([^*\n][^*]*?)\*\*/g, '<b>$1</b>').replace(/==([^=\n][^=]*?)==/g, '<b style="color:#5B1A2C">$1</b>').replace(/\n/g, '<br>');
}
function wrapEmail(inner, sig) {
  return `<div style="font-family:Georgia,'Times New Roman',serif;font-size:15px;line-height:1.6;color:#111">${inner}${sig ? '<br><br>' + sig : ''}</div>`;
}
function addTracking(html, id, origin, opts) {
  const links = [];
  if (opts.click) html = html.replace(/<a\s([^>]*?)href="(https?:\/\/[^"]+)"/gi, (m, pre, url) => { if (url.startsWith(origin)) return m; links.push(url); return `<a ${pre}href="${origin}/t/c/${id}/${links.length - 1}"`; });
  if (opts.open) html += `<img src="${origin}/t/o/${id}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`;
  return { html, links };
}
const rcpt = list => (Array.isArray(list) ? list : String(list || '').split(/[,;]\s*/)).map(s => s.trim()).filter(Boolean).map(a => ({ emailAddress: { address: a } }));

/*__SIG_JS__*/
/* papeles de Vincentoro en PDF: src/santoro-pdf.js, generado desde el ERP (repo smc, src/erp/pdf) */
/*__PDF_JS__*/
function sigServer(o, prefs, k) {
  const avv = (prefs.av || {})[k];
  return sigMarkup(((prefs.sigs || {})[k]) || {}, k, n => `${o}/brand/${n}?v=${BRANDV[n] || ''}`, avv ? `${o}/brand/avatar-${k}?v=${avv}` : null);
}
/* logos/fotos de remitentes, como Gmail: icono de la web de la empresa o Gravatar para correos personales */
const FREE_MAIL = /^(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|zoho|yandex|mail)\./i;
async function senderLogo(email, ctx) {
  email = lc(email).trim(); const dom = email.split('@')[1] || '';
  if (!dom || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dom)) return new Response('', { status: 404 });
  const cache = caches.default, key = new Request('https://logo.cache/' + encodeURIComponent(FREE_MAIL.test(dom) ? email : dom));
  const hit = await cache.match(key); if (hit) return hit;
  const tries = [];
  if (FREE_MAIL.test(dom)) {
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email)))].map(b => b.toString(16).padStart(2, '0')).join('');
    tries.push(`https://www.gravatar.com/avatar/${h}?s=128&d=404`);
  } else {
    const base = dom.split('.').slice(-2).join('.');
    tries.push(`https://${base}/apple-touch-icon.png`, `https://www.${base}/apple-touch-icon.png`, `https://icons.duckduckgo.com/ip3/${base}.ico`);
  }
  let res = new Response('', { status: 404, headers: { 'cache-control': 'public, max-age=86400' } });
  for (const u of tries) {
    try {
      const r = await fetch(u, { cf: { cacheTtl: 604800 }, redirect: 'follow' });
      const ct = r.headers.get('content-type') || '';
      if (r.ok && /image|icon|octet/.test(ct)) { const b = await r.arrayBuffer(); if (b.byteLength > 200) { res = new Response(b, { headers: { 'content-type': ct.includes('octet') ? 'image/x-icon' : ct, 'cache-control': 'public, max-age=604800' } }); break; } }
    } catch (e) {}
  }
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
async function sendTracked(env, origin, m) {
  // m: {from, to, cc, subject, text|html, sig | sigAuto, track:{open,click}, follow, name}
  const id = rid(10);
  if (!m.sig && m.sigAuto) {
    const prefs = await kget(env, 'prefs', {}); const from = lc(m.from || allowed(env));
    const k = /@vincentoro\.com$/.test(from) || (await zIsFrom(env, from)) ? 'santoro' : 'hanif';   // la firma va con la cuenta: Vincentoro (Zoho) o Hanif Hawlader (Microsoft)
    m.sig = `<div style="margin-top:10px">${sigServer(origin, prefs, k === 'hanif' ? 'hanif' : 'santoro')}</div>`;
  }
  let html = m.html || wrapEmail(textToHtml(m.text || ''), m.sig || '');
  const tr = addTracking(html, id, origin, m.track || { open: true, click: true });
  const msg = { subject: m.subject || '', body: { contentType: 'HTML', content: tr.html }, toRecipients: rcpt(m.to), ccRecipients: rcpt(m.cc), bccRecipients: rcpt(m.bcc) };
  let atts = m.attachments; if (!atts && m.attKey) atts = await kget(env, m.attKey, []);
  if (atts && atts.length) msg.attachments = atts.map(a => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.type || 'application/octet-stream', contentBytes: a.data, ...(a.cid ? { isInline: true, contentId: a.cid } : {}) }));
  const me = allowed(env);
  if (await zIsFrom(env, m.from)) await zSend(env, m, tr.html);          // alias de Vincentoro → sale por Zoho
  else {
    if (m.from && lc(m.from) !== me) msg.from = { emailAddress: { address: m.from } };
    await sendOut(env, msg, true);
  }
  const rec = { id, from: m.from || me, to: { n: m.name || String(m.to).split('@')[0], e: lc(Array.isArray(m.to) ? m.to[0] : String(m.to).split(/[,;]/)[0].trim()) }, sub: m.subject || '', body: m.text || '', date: new Date().toISOString(), opens: [], clicks: [], links: tr.links, replied: false, wait: !!m.follow, follow: m.follow ? new Date(Date.now() + m.follow * 864e5).toISOString() : null, tracked: !!(m.track && (m.track.open || m.track.click)) };
  await kput(env, 'trk:' + id, rec, { expirationTtl: 60 * 60 * 24 * 365 });
  const idx = await kget(env, 'trkidx', []); idx.unshift(id); await kput(env, 'trkidx', idx.slice(0, 400));
  return rec;
}

/* ---------------- branded emails ---------------- */
function brandEmail(origin, k, d = {}, sig = '') {
  // the same paper as the rest: leadShell draws the frame, the corners and the foot
  const name = esc(d.name || ''), p = t => `<p style="margin:0 0 14px">${t}</p>`, btn = (l, u) => `<div style="padding-top:22px">${leadBtn(l, u || 'https://vincentoro.com')}</div>`;
  const items = [...(d.items || []).map(i => [i.name, i.price || '']), ...(d.total ? [['Total', d.total]] : [])];
  let title = '', body = '';
  if (k === 'order') { title = `Gracias, ${name}`; body = p('Tu pedido está confirmado. Cada prenda Vincentoro se revisa a mano antes de salir del taller.') + (items.length ? leadRows(items) : '') + btn('Ver mi pedido', d.url); }
  if (k === 'ship') { title = 'Tu pedido va de camino'; body = p(`Hola ${name}, tu pedido ha salido hoy del taller.`) + (d.tracking ? leadRows([['Seguimiento', d.tracking]]) : '') + btn('Seguir mi envío', d.url); }
  if (k === 'club') { title = `Bienvenido a la casa, ${name}`; body = p('Serás el primero en ver cada colección, tendrás acceso a ediciones limitadas y a encuentros privados.') + btn('Descubrir', d.url); }
  return leadShell(origin, k === 'club' || !d.order ? '' : 'Pedido ' + esc(d.order), title, body, sig ? `<div style="text-align:center">Un saludo,</div><table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:12px auto 0"><tr><td>${sig}</td></tr></table>` : '', '', k === 'club');
}
const BRAND_SUBJ = { order: d => `Tu pedido Vincentoro ${d.order || ''} está confirmado`, ship: d => `Tu pedido Vincentoro ${d.order || ''} va de camino`, club: () => 'Bienvenido a Vincentoro Club' };

/* ---------------- AI ---------------- */
async function claude(env, prompt, max = 900) {
  if (!env.ANTHROPIC_API_KEY) {
    // free fallback: Cloudflare Workers AI (10,000 neurons/day included, no key, no card)
    if (!env.AI) throw new Error('NO_AI_KEY');
    const r = await env.AI.run(env.FREE_AI_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages: [{ role: 'system', content: 'Responde siempre en el idioma que se pida, sin preámbulos ni comentarios. Usa SOLO la información que te dan; si algo no está en el texto, no lo inventes.' }, { role: 'user', content: prompt }], max_tokens: Math.min(max, 1500), temperature: 0.2 });
    const t = typeof r.response === 'string' ? r.response : (r.response ? JSON.stringify(r.response) : (r.result && r.result.response) || '');
    if (!t) throw new Error('IA gratuita: límite diario alcanzado o sin respuesta');
    return t.trim();
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: env.AI_MODEL || 'claude-haiku-5-5', max_tokens: max, messages: [{ role: 'user', content: prompt }] }) });
  const d = await r.json(); if (!r.ok) throw new Error((d.error && d.error.message) || 'AI error');
  return (d.content || []).map(c => c.text || '').join('');
}
const BRAND = 'Escribes para Hanif Hawlader, fundador de Vincentoro (marca de ropa de lujo de Cantabria, España). Estilo: elegante, breve, cálido, sin emojis.';

/* ---------------- tracking endpoints ---------------- */
function device(ua) {
  ua = ua || '';
  if (/GoogleImageProxy/i.test(ua)) return 'Gmail';
  if (/YahooMailProxy/i.test(ua)) return 'Yahoo Mail';
  if (/iPhone/.test(ua)) return 'iPhone'; if (/iPad/.test(ua)) return 'iPad'; if (/Android/.test(ua)) return 'Android';
  if (/Outlook|Microsoft Office/i.test(ua)) return 'Outlook';
  if (/Macintosh/.test(ua)) return 'Mac'; if (/Windows/.test(ua)) return 'Windows';
  return 'Ordenador';
}
async function trackOpen(req, env, id) {
  const rec = await kget(env, 'trk:' + id); if (!rec) return;
  const ip = req.headers.get('cf-connecting-ip') || '', self = await env.DB.get('selfip');
  if (self && ip === self) return;
  const cf = req.cf || {}, ua = req.headers.get('user-agent') || '';
  const auto = /apple/i.test(cf.asOrganization || '') || (Date.now() - new Date(rec.date)) < 15000;
  rec.opens.push({ t: new Date().toISOString(), d: device(ua), p: [cf.city, cf.country].filter(Boolean).join(', ') || '—', auto });
  rec.opens = rec.opens.slice(-60);
  await kput(env, 'trk:' + id, rec, { expirationTtl: 60 * 60 * 24 * 365 });
}

/* ---------------- mapping ---------------- */
const addr = x => x && x.emailAddress ? { n: x.emailAddress.name || x.emailAddress.address, e: lc(x.emailAddress.address) } : { n: '', e: '' };
function mapMsg(m, folder) {
  return { id: m.id, folder, from: addr(m.from), to: (m.toRecipients || []).map(r => lc(r.emailAddress.address)), cc: (m.ccRecipients || []).map(r => lc(r.emailAddress.address)), sub: m.subject || '(sin asunto)', snip: m.bodyPreview || '', date: m.receivedDateTime || m.sentDateTime, sentDate: m.sentDateTime, unread: !m.isRead, star: m.flag && m.flag.flagStatus === 'flagged', att: !!m.hasAttachments, pri: m.importance === 'high', cats: m.categories || [], conv: m.conversationId };
}

/* ---------------- cron: scheduled + rules ---------------- */
async function cron(env, origin) {
  origin = origin || (await env.DB.get('origin')) || '';
  if (!(await env.DB.get('tok'))) return;
  const prefs = await kget(env, 'prefs', {});
  // 1. scheduled sends
  const sched = await kget(env, 'sched', []); const now = Date.now(); let changed = false;
  for (const p of sched.filter(p => new Date(p.at) <= now)) { try { await sendTracked(env, origin, p); } catch (e) { p.error = String(e.message); continue; } p.done = true; changed = true; }
  if (changed) await kput(env, 'sched', sched.filter(p => !p.done));
  // 2. new inbox mail → rules + replied detection
  const state = await kget(env, 'state', { last: new Date(now - 10 * 60000).toISOString() });
  const d = await g(env, `/me/mailFolders/inbox/messages?$top=25&$select=${SEL}&$orderby=receivedDateTime desc&$filter=receivedDateTime gt ${state.last}`);
  const msgs = (d.value || []).map(m => mapMsg(m, 'inbox'));
  if (await zOn(env)) { const zl = await zList(env, 'inbox', 25).catch(() => []); for (const x of zl) if (x.date > state.last) msgs.push(x); }
  const rules = (prefs.rules || []).filter(r => r.on);
  const log = await kget(env, 'alog', []);
  if (msgs.length) {
    const idx = await kget(env, 'trkidx', []);
    const senders = new Set(msgs.map(m => m.from.e));
    for (const id of idx.slice(0, 120)) { const r = await kget(env, 'trk:' + id); if (r && !r.replied && senders.has(r.to.e)) { r.replied = true; r.wait = false; await kput(env, 'trk:' + id, r, { expirationTtl: 60 * 60 * 24 * 365 }); } }
    for (const m of msgs.reverse()) {
      for (const r of rules) {
        if (m.acct === 'zoho' && !['notify', 'pin'].includes(r.d) && r.mode !== 'send') continue;   // las acciones de Outlook no sirven para Zoho
        const hit = (r.w === 'from' && (m.from.e.includes(lc(r.wv)) || lc(m.from.n).includes(lc(r.wv)))) || (r.w === 'to' && m.to.includes(lc(r.wv))) || (r.w === 'has' && lc(m.sub + ' ' + m.snip).includes(lc(r.wv)));
        if (!hit) continue;
        try { const txt = await runAction(env, origin, r, m, prefs); if (txt) log.unshift({ t: new Date().toISOString(), r: r.id, txt }); } catch (e) { log.unshift({ t: new Date().toISOString(), r: r.id, txt: 'Error: ' + e.message }); }
      }
    }
    state.last = msgs.map(m => m.date).sort().pop() || state.last;
  }
  // 3. no-reply reminders (drafts)
  const nr = rules.find(r => r.w === 'noreply');
  if (nr) {
    const idx = await kget(env, 'trkidx', []);
    for (const id of idx.slice(0, 60)) {
      const r = await kget(env, 'trk:' + id);
      if (r && r.wait && !r.replied && !r.reminded && r.follow && new Date(r.follow) < now) {
        const tp = (prefs.templates || []).find(t => t.id === nr.dv); const body = tp ? fillVars(tp.body, r.to.n) : 'Hola,\n\nTe escribo para retomar mi correo anterior.\n\nUn saludo,\nHanif';
        await g(env, '/me/messages', { method: 'POST', body: JSON.stringify({ subject: 'Re: ' + r.sub, body: { contentType: 'HTML', content: wrapEmail(textToHtml(body)) }, toRecipients: rcpt(r.to.e) }) });
        r.reminded = true; await kput(env, 'trk:' + id, r, { expirationTtl: 60 * 60 * 24 * 365 });
        log.unshift({ t: new Date().toISOString(), r: nr.id, txt: 'Borrador de recordatorio para ' + r.to.n });
      }
    }
  }
  await kput(env, 'state', state);
  await kput(env, 'alog', log.slice(0, 60));
}
function fillVars(s, name) { name = String(name || '').trim(); if (!name) return s; const nm = name.includes('·') ? name.split('·').pop().trim().split(/\s+/)[0] : name.split(/\s+/)[0]; const emp = name.includes('·') ? name.split('·')[0].trim() : name; return s.replace(/\{\{nombre\}\}/g, nm).replace(/\{\{empresa\}\}/g, emp); }
async function runAction(env, origin, r, m, prefs) {
  if (r.d === 'star') { await g(env, `/me/messages/${m.id}`, { method: 'PATCH', body: JSON.stringify({ flag: { flagStatus: 'flagged' } }) }); return 'Destacado: ' + m.sub; }
  if (r.d === 'pin') { const p = await kget(env, 'prefs', {}); p.pins = [...new Set([m.id, ...(p.pins || [])])]; await kput(env, 'prefs', p); return 'Fijado: ' + m.sub; }
  if (r.d === 'label') { await g(env, `/me/messages/${m.id}`, { method: 'PATCH', body: JSON.stringify({ categories: [...new Set([...(m.cats || []), r.dv || 'Vincentoro'])] }) }); return 'Etiqueta «' + (r.dv || 'Vincentoro') + '»: ' + m.sub; }
  if (r.d === 'fwd' && r.dv) { await g(env, `/me/messages/${m.id}/forward`, { method: 'POST', body: JSON.stringify({ toRecipients: rcpt(r.dv), comment: '' }) }); return 'Reenviado a ' + r.dv; }
  if (r.d === 'notify') return 'Aviso: ' + m.from.n + ' · ' + m.sub;
  let text = '';
  if (r.d === 'ai') { const tone = { lux: 'elegante y exclusivo', formal: 'formal y profesional', warm: 'cercano y amable' }[r.dv] || 'elegante'; text = await claude(env, `${BRAND}\nResponde a este correo en su mismo idioma, tono ${tone}. No inventes precios ni fechas: usa [corchetes]. Firma "Hanif". Solo el cuerpo.\n\nDe: ${m.from.n} <${m.from.e}>\nAsunto: ${m.sub}\n\n${m.snip}`); }
  if (r.d === 'tpl' || r.d === 'remind') { const tp = (prefs.templates || []).find(t => t.id === r.dv); text = tp ? fillVars(tp.body, m.from.n) : ''; }
  if (!text) return '';
  const from = m.to.find(a => a.endsWith('@hanifhawlader.com') || a.endsWith('@vincentoro.com')) || allowed(env);
  if (r.mode === 'send') { await sendTracked(env, origin, { from, to: m.from.e, name: m.from.n, subject: 'Re: ' + m.sub, text, track: { open: true, click: true } }); return 'Respuesta enviada a ' + m.from.n; }
  const dr = await g(env, `/me/messages/${m.id}/createReply`, { method: 'POST', body: '{}' });
  await g(env, `/me/messages/${dr.id}`, { method: 'PATCH', body: JSON.stringify({ body: { contentType: 'HTML', content: wrapEmail(textToHtml(text)) + (dr.body ? dr.body.content : '') } }) });
  return 'Borrador preparado para ' + m.from.n;
}

/* ---------------- API ---------------- */
async function api(req, env, url, origin) {
  const p = url.pathname.replace(/^\/api/, '').replace(/%7E/gi, '~'), method = req.method;   // el iPhone codifica «~» (ids de Zoho)
  const body = method === 'GET' ? null : await req.json().catch(() => ({}));
  if (p === '/me') { const me = await g(env, '/me?$select=displayName,mail,userPrincipalName,proxyAddresses'); const zi = (await zOn(env)) ? await zInfo(env).catch(e => ({ error: e.message })) : null; return json({ zoho: zi ? { email: zi.email, aliases: zi.aliases || [], error: zi.error || null } : (await env.DB.get('zcfg')) ? { pending: true } : null, name: me.displayName, email: lc(me.mail || me.userPrincipalName), aliases: [...(me.proxyAddresses || []).map(x => lc(x.replace(/^smtp:/i, ''))), ...((zi && zi.aliases) || [])], ai: !!(env.ANTHROPIC_API_KEY || env.AI), aiPro: !!env.ANTHROPIC_API_KEY, origin }); }
  if (p === '/messages' && url.searchParams.get('folder') === 'flagged') {
    // todos los destacados de Microsoft, estén en la carpeta que estén (no solo lo que ya está cargado)
    let fids = await kget(env, 'fids');
    if (!fids || Date.now() - (fids.t || 0) > 6 * 3600e3) {
      fids = { t: Date.now() };
      await Promise.all(Object.entries(FOLDERS).map(([k, wk]) => g(env, `/me/mailFolders/${wk}?$select=id`).then(r => { fids[r.id] = k }).catch(() => {})));
      await kput(env, 'fids', fids);
    }
    const d = await g(env, `/me/messages?$top=150&$select=${SEL},parentFolderId&$filter=flag/flagStatus eq 'flagged'`).catch(() => ({ value: [] }));
    return json((d.value || []).map(m => mapMsg(m, fids[m.parentFolderId] || 'archive')).filter(m => m.folder !== 'trash' && m.folder !== 'drafts').sort((a, b) => String(b.date).localeCompare(String(a.date))));
  }
  if (p === '/messages') {
    const f = FOLDERS[url.searchParams.get('folder') || 'inbox'] || 'inbox', top = Math.min(+url.searchParams.get('top') || 60, 200);
    const ord = f === 'sentitems' || f === 'drafts' ? 'sentDateTime' : 'receivedDateTime';
    const fk = url.searchParams.get('folder') || 'inbox';
    const [d, zl] = await Promise.all([g(env, `/me/mailFolders/${f}/messages?$top=${top}&$select=${SEL}&$orderby=${f === 'drafts' ? 'lastModifiedDateTime' : ord} desc`), zOn(env).then(on => on ? zList(env, fk, top).catch(e => (console.error('zoho', e.message), [])) : [])]);
    const all = [...(d.value || []).map(m => mapMsg(m, fk)), ...zl].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return json(all.slice(0, zl.length ? top * 2 : top));
  }
  if (p === '/zoho/config' && method === 'POST') {
    // Client ID y secreto de la consola de Zoho (api-console.zoho.eu). Se guardan aquí, nunca en GitHub.
    const dc = /^(com|eu|in|com\.au|jp|ca|sa|com\.cn)$/.test(body.dc || '') ? body.dc : 'eu';
    if (!body.cid || !body.secret) return json({ error: 'Faltan el Client ID o el Client Secret' }, 400);
    await kput(env, 'zcfg', { cid: String(body.cid).trim(), secret: String(body.secret).trim(), dc, accounts: 'https://accounts.zoho.' + dc });
    return json({ ok: true, url: origin + '/zoho/connect' });
  }
  if (p === '/zoho' && method === 'DELETE') { await env.DB.delete('ztok'); await env.DB.delete('zinfo'); return json({ ok: true }); }
  if (p === '/renew') {
    // el iPhone pide al Mac que renueve la app (cuenta gratuita de Apple = 7 días)
    if (method === 'POST') await env.DB.put('renew:req', String(Date.now()));
    const st = JSON.parse(await env.DB.get('renew:status') || '{}');
    return json({ requested: !!(await env.DB.get('renew:req')), ...st });
  }
  let m;
  if ((m = p.match(/^\/sigimg\/(santoro|hanif)\/(mail|web|loc)$/))) {
    if (method === 'DELETE') { await env.DB.delete('sigimg:' + m[1] + ':' + m[2]); return json({ ok: true }); }
    const mm = String(body.data || '').match(/^data:image\/png;base64,(.+)$/); if (!mm) return json({ error: 'PNG no válido' }, 400);
    const bin = Uint8Array.from(atob(mm[1]), c => c.charCodeAt(0)); if (bin.length > 400000) return json({ error: 'Imagen demasiado grande' }, 413);
    await env.DB.put('sigimg:' + m[1] + ':' + m[2], bin); return json({ ok: true });
  }
  if ((m = p.match(/^\/avatar\/(santoro|hanif)$/))) {
    if (method === 'DELETE') { await env.DB.delete('av:' + m[1]); return json({ ok: true }); }
    const mm = String(body.data || '').match(/^data:(image\/(?:gif|png|jpeg|webp));base64,(.+)$/);
    if (!mm) return json({ error: 'Formato de imagen no válido' }, 400);
    const bin = Uint8Array.from(atob(mm[2]), c => c.charCodeAt(0));
    if (bin.length > 3e6) return json({ error: 'Imagen demasiado grande (máx. 3 MB)' }, 413);
    await env.DB.put('av:' + m[1], bin, { metadata: { type: mm[1] } });
    return json({ v: Date.now() });
  }
  if ((m = p.match(/^\/message\/(z~[^/]+)$/)) && method === 'GET') {
    const zi = await zInfo(env), { f, m: mid } = zid(decodeURIComponent(m[1])), base = `/accounts/${zi.accountId}/folders/${f}/messages/${mid}`;
    const [det, con, ai] = await Promise.all([z(env, base + '/details'), z(env, base + '/content'), z(env, base + '/attachmentinfo').catch(() => null)]);
    const fk = Object.keys(zi.folders).find(k => zi.folders[k] === f) || '';
    const atts = ((ai && ai.attachments) || []).map(x => ({ id: String(x.attachmentId), name: x.attachmentName, type: '', size: +x.attachmentSize || 0 }));
    return json({ ...mapZ({ ...det, folderId: f, messageId: mid }, fk), html: (con && con.content) || '', atts });
  }
  if ((m = p.match(/^\/message\/(z~[^/]+)\/att\/([^/]+)$/))) {
    const zi = await zInfo(env), { f, m: mid } = zid(decodeURIComponent(m[1]));
    const r = await z(env, `/accounts/${zi.accountId}/folders/${f}/messages/${mid}/attachments/${encodeURIComponent(decodeURIComponent(m[2]))}`, { bin: true });
    const ct = r.headers.get('content-type') || '', nm = ((r.headers.get('content-disposition') || '').match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1] || '';
    return new Response(r.body, { headers: { 'content-type': ct && !/octet-stream/.test(ct) ? ct : mimeOf(decodeURIComponent(nm)), 'content-disposition': cdisp(decodeURIComponent(nm) || 'archivo'), 'cache-control': 'private, max-age=3600' } });
  }
  if ((m = p.match(/^\/message\/(z~[^/]+)$/)) && method === 'PATCH') {
    const { f, m: mid } = zid(decodeURIComponent(m[1])), ids = [mid];
    if ('read' in body) await zUpdate(env, { mode: body.read ? 'markAsRead' : 'markAsUnread', messageId: ids });
    if ('star' in body) await zUpdate(env, { mode: 'setFlag', flagid: body.star ? 'important' : 'flag_not_set', messageId: ids, isFolderSpecific: true, folderId: f });
    return json({ ok: true });
  }
  if ((m = p.match(/^\/message\/(z~[^/]+)\/move$/))) {
    const zi = await zInfo(env), { m: mid } = zid(decodeURIComponent(m[1])), dest = zi.folders[body.folder];
    if (!dest) return json({ error: 'Esa carpeta no existe en Zoho' }, 400);
    await zUpdate(env, { mode: 'moveMessage', destfolderId: dest, messageId: [mid] });
    return json({ ok: true, id: `z~${dest}~${mid}` });
  }
  if ((m = p.match(/^\/message\/(z~[^/]+)$/)) && method === 'DELETE') {
    const zi = await zInfo(env), { f, m: mid } = zid(decodeURIComponent(m[1]));
    await z(env, `/accounts/${zi.accountId}/folders/${f}/messages/${mid}`, { method: 'DELETE' }); return json({ ok: true });
  }
  if ((m = p.match(/^\/message\/([^/]+)$/)) && method === 'GET') {
    const id = encodeURIComponent(decodeURIComponent(m[1]));
    const d = await g(env, `/me/messages/${id}?$select=${SEL},body`);
    let atts = []; if (d.hasAttachments) { const a = await g(env, `/me/messages/${id}/attachments?$select=id,name,contentType,size,isInline`); atts = (a.value || []).filter(x => !x.isInline).map(x => ({ id: x.id, name: x.name, type: x.contentType, size: x.size })); }
    return json({ ...mapMsg(d, ''), html: await inlinePics(env, id, d.body ? d.body.content : ''), atts });
  }
  if ((m = p.match(/^\/message\/([^/]+)\/att\/([^/]+)$/))) {
    const a = await g(env, `/me/messages/${encodeURIComponent(decodeURIComponent(m[1]))}/attachments/${encodeURIComponent(decodeURIComponent(m[2]))}`);
    const bin = Uint8Array.from(atob(a.contentBytes || ''), c => c.charCodeAt(0));
    return new Response(bin, { headers: { 'content-type': a.contentType || mimeOf(a.name), 'content-disposition': cdisp(a.name), 'cache-control': 'private, max-age=3600' } });
  }
  if ((m = p.match(/^\/message\/([^/]+)$/)) && method === 'PATCH') {
    const id = encodeURIComponent(decodeURIComponent(m[1])), patch = {};
    if ('read' in body) patch.isRead = !!body.read;
    if ('star' in body) patch.flag = { flagStatus: body.star ? 'flagged' : 'notFlagged' };
    if ('cats' in body) patch.categories = body.cats;
    await g(env, `/me/messages/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }); return json({ ok: true });
  }
  if ((m = p.match(/^\/message\/([^/]+)\/move$/))) {
    const r = await g(env, `/me/messages/${encodeURIComponent(decodeURIComponent(m[1]))}/move`, { method: 'POST', body: JSON.stringify({ destinationId: FOLDERS[body.folder] || body.folder }) });
    return json({ ok: true, id: r.id });
  }
  if ((m = p.match(/^\/message\/([^/]+)$/)) && method === 'DELETE') { await g(env, `/me/messages/${encodeURIComponent(decodeURIComponent(m[1]))}`, { method: 'DELETE' }); return json({ ok: true }); }
  if (p === '/send') {
    const rec = await sendTracked(env, origin, body);
    if (body.draftId && !isZ(body.draftId)) await g(env, `/me/messages/${encodeURIComponent(body.draftId)}`, { method: 'DELETE' }).catch(() => {});
    return json(rec);
  }
  if (p === '/draft' && (await zIsFrom(env, body.from))) { const r = await zSend(env, { from: body.from, to: body.to, subject: body.subject }, wrapEmail(textToHtml(body.text || '')), true); return json({ id: r && r.messageId ? 'z~~' + r.messageId : null }); }
  if (p === '/draft') {
    const msg = { subject: body.subject || '', body: { contentType: 'HTML', content: wrapEmail(textToHtml(body.text || '')) }, toRecipients: rcpt(body.to) };
    if (body.from && lc(body.from) !== allowed(env)) msg.from = { emailAddress: { address: body.from } };
    const r = body.id ? await g(env, `/me/messages/${encodeURIComponent(body.id)}`, { method: 'PATCH', body: JSON.stringify(msg) }) : await g(env, '/me/messages', { method: 'POST', body: JSON.stringify(msg) });
    return json({ id: r.id || body.id });
  }
  if (p === '/emptytrash') {
    const d = await g(env, `/me/mailFolders/deleteditems/messages?$top=100&$select=id`); for (const x of d.value || []) await g(env, `/me/messages/${x.id}`, { method: 'DELETE' }).catch(() => {});
    if (await zOn(env)) { const zi = await zInfo(env); for (const x of await zList(env, 'trash', 100).catch(() => [])) { const { f, m: mid } = zid(x.id); await z(env, `/accounts/${zi.accountId}/folders/${f}/messages/${mid}`, { method: 'DELETE' }).catch(() => {}); } }
    return json({ ok: true });
  }
  if (p === '/tracking') { const idx = await kget(env, 'trkidx', []); const recs = (await Promise.all(idx.slice(0, +url.searchParams.get('n') || 80).map(id => kget(env, 'trk:' + id)))).filter(Boolean); return json(recs); }
  if (p === '/sched') {
    let s = await kget(env, 'sched', []);
    if (method === 'POST') { const id = 'p' + rid(5), it = { ...body, id }; if (it.attachments && it.attachments.length) { it.attKey = 'schedatt:' + id; it.attN = it.attachments.length; await kput(env, it.attKey, it.attachments, { expirationTtl: 60 * 60 * 24 * 60 }); } delete it.attachments; s.push(it); await kput(env, 'sched', s); }
    return json(s);
  }
  if ((m = p.match(/^\/sched\/([^/]+)(\/now)?$/))) {
    let s = await kget(env, 'sched', []); const it = s.find(x => x.id === m[1]);
    s = s.filter(x => x.id !== m[1]); await kput(env, 'sched', s);
    if (m[2] && it) { const rec = await sendTracked(env, origin, it); return json(rec); }
    return json({ ok: true });
  }
  const m0 = p.match(/^\/sig\/(santoro|hanif)$/); if (m0) return json({ html: sigServer(origin, await kget(env, 'prefs', {}), m0[1]) });
  if (p === '/prefs') { if (method === 'PUT') { await kput(env, 'prefs', body); return json({ ok: true }); } return json(await kget(env, 'prefs', {})); }
  if (p === '/alog') return json(await kget(env, 'alog', []));
  if (p === '/ai') { try { return json({ text: await claude(env, body.prompt, body.max || 1200) }); } catch (e) { return json({ error: e.message }, e.message === 'NO_AI_KEY' ? 501 : 500); } }
  if (p === '/brand-test') { const k = body.k || 'order'; const d = { name: body.name || 'Hanif', order: '#TEST', items: [{ name: 'Camisa Oxford crema · M', price: '89,00 €' }], total: '89,00 €' }; await g(env, '/me/sendMail', { method: 'POST', body: JSON.stringify({ message: { subject: '[Prueba] ' + BRAND_SUBJ[k](d), body: { contentType: 'HTML', content: brandEmail(origin, k, d) }, toRecipients: rcpt(allowed(env)) } }) }); return json({ ok: true }); }
  if (p === '/cron') { await cron(env, origin); return json({ ok: true }); }
  return json({ error: 'not found' }, 404);
}

/* fotos dentro del email (cid:): solo existen como adjunto, así que se meten en el propio HTML para que la app las enseñe */
async function inlinePics(env, id, html) {
  if (!/["'(]cid:/i.test(html)) return html;
  try {
    const list = ((await g(env, `/me/messages/${id}/attachments?$select=id,contentType,size,isInline`)).value || []).filter(x => /^image\/(png|jpe?g|gif|webp)$/i.test(x.contentType || '') && x.size < 3e6).slice(0, 12);
    const full = await Promise.all(list.map(x => g(env, `/me/messages/${id}/attachments/${encodeURIComponent(x.id)}`).catch(() => null)));
    for (const x of full) if (x && x.contentId && x.contentBytes) html = html.split('cid:' + x.contentId.replace(/^<|>$/g, '')).join(`data:${x.contentType};base64,${x.contentBytes}`);
  } catch (e) { /* sin fotos, pero el email se lee */ }
  return html;
}

/* ---------------- webhook from the Vincentoro website ---------------- */
async function webhook(req, env, origin) {
  const key = req.headers.get('x-santoro-key') || new URL(req.url).searchParams.get('key');
  if (!env.WEBHOOK_KEY || key !== env.WEBHOOK_KEY) return json({ error: 'unauthorized' }, 401);
  const d = await req.json(); const type = d.type === 'ship' ? 'ship' : d.type === 'signup' || d.type === 'club' ? 'club' : 'order';
  const prefs = await kget(env, 'prefs', {}); const trig = { order: 'order', ship: 'ship', club: 'signup' }[type];
  const rule = (prefs.rules || []).find(r => r.on && r.w === trig && r.d === 'brand');
  if (!rule) return json({ ok: true, skipped: 'rule off' });
  const from = env.ORDER_FROM || box(env, 'pedidos');
  const html = brandEmail(origin, rule.dv || type, d, sigServer(origin, prefs, 'santoro'));
  if (rule.mode === 'send') await sendTracked(env, origin, { from, to: d.email, name: d.name, subject: BRAND_SUBJ[rule.dv || type](d), html, track: { open: true, click: true } });
  else await g(env, '/me/messages', { method: 'POST', body: JSON.stringify({ subject: BRAND_SUBJ[rule.dv || type](d), body: { contentType: 'HTML', content: html }, toRecipients: rcpt(d.email), from: { emailAddress: { address: from } } }) });
  const log = await kget(env, 'alog', []); log.unshift({ t: new Date().toISOString(), r: rule.id, txt: `${rule.name} → ${d.name || d.email}` }); await kput(env, 'alog', log.slice(0, 60));
  return json({ ok: true });
}

/* ---------------- web forms ----------------
 * Vincentoro Club (club@): the configurator and the contact forms. Vincentoro, the house (contacto@): the waiting list, and ayuda@: the
 * withdrawal from a purchase. The two never share a name, a signature nor an address. */
/* las direcciones de la casa: la web, el portal del cliente y el ERP */
const SITE = env => env.SHOP_URL || 'https://vincentoro.com', PORTAL = env => env.PORTAL_URL || 'https://portal.vincentoro.com/?portal', ERP_HOME = 'https://erp.vincentoro.com';
/* one short answer of a form that may be shown to whoever owns the address: no links, no addresses */
const plainBit = (v, n = 90) => { const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n); return /:\/\/|www\.|@|[a-z0-9]\.[a-z]{2,}/i.test(t) ? '' : t; };
/* the page where the person left the email, only if it is ours; without what may come after */
const ownPage = (v, env) => { const m = String(v || '').match(/^#?(\/[a-z0-9/_-]{0,80})$/i); return SITE(env) + '/#' + (m ? m[1] : '/'); };
const LEAD_ORIGINS = [/^https:\/\/(www\.)?vincentoro\.com$/, /^https:\/\/([a-z0-9-]+\.)?santoro(-546)?\.pages\.dev$/, /^https:\/\/santoro-la-maison(-[a-z0-9-]+)?\.vercel\.app$/, /^https:\/\/(www\.)?hanifhawlader\.com$/, /^http:\/\/localhost(:\d+)?$/];
function leadCors(req) {
  const o = req.headers.get('origin') || '';
  if (!LEAD_ORIGINS.some(r => r.test(o))) return null;
  return { 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' };
}
const LEAD_KIND = { club_quote: 'Solicitud de presupuesto', club_contact: 'Nuevo contacto', waitlist: 'Reserva de prenda', desistimiento: 'Desistimiento' };
/* Los emails llevan el mismo papel que los PDFs: marco con los signos de Vincentoro en las cuatro esquinas.
 * Outlook reescribe el HTML con saltos y sangrías, así que nunca se usa white-space:pre-wrap: los saltos son <br>.
 * Gmail quita las fuentes de fuera: en iPhone y Mac entra Optima, la más parecida a El Messiri y con cifras alineadas. */
const PAPER = { W: '#5B1A2C', C: '#F7F5E9', INK: '#110D0E', MUT: '#5C534A', LINE: '#D9D0BA', F: "'El Messiri',Optima,'Palatino Linotype',Palatino,'Times New Roman',serif" };
const nl = t => esc(t).replace(/\r?\n/g, '<br>');
const artUrl = (origin, n) => `${origin}/brand/${n}.png?v=${BRANDV[n + '.png'] || ''}`;
const ART_IMG = 'display:block;width:100%;height:auto;border:0';
const leadRule = origin => `<img src="${artUrl(origin, 'e-regla')}" width="520" alt="" style="${ART_IMG};max-width:520px;margin:0 auto">`;
function leadShell(origin, kicker, title, inner, sig = '', legal = '', club = true) {
  const { W, C, INK, MUT, F } = PAPER;
  const strip = (n, h, alt) => `<tr><td style="padding:0;font-size:0;line-height:0"><img src="${artUrl(origin, n)}" width="600" height="${h}" alt="${alt}" style="${ART_IMG};color:${W};font-family:${F};font-size:22px;line-height:1.4;text-align:center"></td></tr>`;
  const body = `<div style="text-align:center;font-size:27px;line-height:1.25;color:${INK};padding-top:8px">${title}</div>${kicker ? `<div style="text-align:center;font-size:14px;line-height:1.5;color:${W};padding-top:5px">${kicker}</div>` : ''}<div style="padding:18px 0 20px">${leadRule(origin)}</div>${inner}${sig ? `<div style="padding-top:26px">${sig}</div>` : ''}`;
  const small = `${legal ? legal + '<br>' : ''}${club ? 'Vincentoro Club' : 'Vincentoro'} (est. 2027), de Hanif Hawlader. Calle San Camilo, 12, 39600 Maliaño, Cantabria.`;
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><link href="https://fonts.googleapis.com/css2?family=El+Messiri:wght@400;600&display=swap" rel="stylesheet"></head><body style="margin:0;padding:0;background:#ECE8D8;font-family:${F}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ECE8D8"><tr><td align="center" style="padding:16px 6px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${C};font-family:${F};color:${INK};border-collapse:collapse">
${strip(club ? 'e-cabecera' : 'e-cabecera-casa', 206, club ? 'VINCENTORO Club' : 'VINCENTORO')}
<tr><td style="padding:0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse"><tr><td width="3%" style="width:3%;font-size:0;line-height:0">&nbsp;</td><td width="94%" style="width:94%;border-left:1px solid #7E4A58;border-right:1px solid #7E4A58;padding:0 5%;font-family:${F};font-size:15.5px;line-height:1.6;color:${INK}">${body}<div style="text-align:center;font-size:11px;line-height:1.55;color:${MUT};padding:26px 4px 4px">${small}</div></td><td width="3%" style="width:3%;font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>
${strip('e-pie', 104, '')}
</table></td></tr></table></body></html>`;
}
/* botones en tabla: en el móvil se tocan bien y ningún correo los rompe */
function leadBtn(label, url, solid = true) {
  const { W, C, F } = PAPER;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto 10px;border-collapse:separate"><tr><td align="center" width="290" style="width:290px;background:${solid ? W : C};border:1px solid ${W};border-radius:12px"><a href="${esc(url)}" style="display:block;color:${solid ? C : W};text-decoration:none;font-family:${F};font-size:15px;line-height:1.3;padding:13px 14px">${label}</a></td></tr></table>`;
}
function leadRows(rows) {
  const { W, INK, MUT, LINE, F } = PAPER, td = `border-bottom:1px solid ${LINE};font-family:${F};font-size:14.5px;line-height:1.45;padding:9px 0`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse;margin:4px 0 6px">${rows.map(([k, v]) => `<tr><td width="38%" valign="top" align="left" style="width:38%;color:${MUT};${td};padding-right:12px">${esc(k)}</td><td width="62%" valign="top" align="left" style="width:62%;color:${INK};font-weight:600;word-wrap:break-word;overflow-wrap:break-word;${td}">${nl(v)}</td></tr>`).join('')}</table>`;
}
/* título de apartado como en los PDFs: palabra en vino y una línea fina que acaba en rombo */
const leadHead = t => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:26px 0 6px"><tr><td style="white-space:nowrap;font-family:${PAPER.F};font-size:19px;line-height:1.3;color:${PAPER.W};padding-right:14px">${esc(t)}</td><td width="100%" valign="middle" style="width:100%"><div style="height:1px;background:${PAPER.LINE};font-size:0;line-height:0">&nbsp;</div></td></tr></table>`;
const leadText = t => t.split(/\n{2,}/).map(p => `<p style="margin:0 0 14px">${nl(p)}</p>`).join('');
const leadPic = (cid, alt) => `<img src="cid:${cid}" width="506" alt="${esc(alt)}" style="${ART_IMG};background:#ECE8D8;margin:0 0 10px">`;
/* firma de los emails de Vincentoro Club: el sello en movimiento y los datos del club, siempre los mismos */
const clubSig = (origin, mail = 'club@vincentoro.com') => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="font-family:${PAPER.F};font-size:15px;line-height:1.6;color:${PAPER.INK}">Un saludo,<div style="padding:12px 0 10px"><img src="${origin}/brand/head-santoro.gif?v=${BRANDV['head-santoro.gif'] || ''}" width="300" height="120" alt="Hanif Hawlader, fundador de Vincentoro" style="display:block;width:300px;max-width:100%;height:auto;border:0;border-radius:12px"></div><a href="mailto:${mail}" style="color:${PAPER.W};text-decoration:none">${mail}</a><br><a href="https://wa.me/34621309048" style="color:${PAPER.W};text-decoration:none">+34 621 309 048</a></td></tr></table>`;
/* Vincentoro Classic: la misma firma, con el correo general de la casa */
const houseSig = (origin, mail = 'contacto@vincentoro.com') => clubSig(origin, mail);
/* una foto que llega de fuera: solo JPEG de verdad y de tamaño razonable */
function jpegIn(v, max = 260000) {
  const m = typeof v === 'string' && v.length < max * 1.4 && v.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/); if (!m) return null;
  try { const bin = Uint8Array.from(atob(m[1]), c => c.charCodeAt(0)), im = bin.length <= max && SANTORO_PDF.pdfImage(bin); return im && im.w <= 2400 && im.h <= 2400 ? { data: m[1], bin } : null; } catch (e) { return null; }
}
function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); }
/* cuenta con tope por día: true si todavía cabe uno más */
async function under(env, key, max, ttl = 86400) { const n = +(await env.DB.get(key) || 0); if (n >= max) return false; await env.DB.put(key, String(n + 1), { expirationTtl: ttl }); return true; }
function leadPhone(p) { let n = String(p || '').replace(/[^\d+]/g, ''); if (!n) return ''; if (n.startsWith('+')) n = n.slice(1); else if (n.startsWith('00')) n = n.slice(2); else if (n.length === 9) n = '34' + n; return n; }
async function lead(req, env, origin, ctx) {
  const cors = leadCors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: cors ? 204 : 403, headers: cors || {} });
  if (!cors) return json({ error: 'origin' }, 403);
  const raw = await req.text(); if (raw.length > 760000) return json({ error: 'too_large' }, 413, cors);
  let d; try { d = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400, cors); }
  if (d.website || d._gotcha) return json({ ok: true }, 200, cors);            // honeypot: bots fill hidden fields
  const s = (v, n = 300) => String(v == null ? '' : v).trim().slice(0, n);
  const email = lc(s(d.email, 160));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'email' }, 400, cors);
  const ip = req.headers.get('cf-connecting-ip') || 'x', rk = 'rl:lead:' + ip, n = +(await env.DB.get(rk) || 0);
  if (n >= 6) return json({ error: 'rate' }, 429, cors);
  await env.DB.put(rk, String(n + 1), { expirationTtl: 3600 });
  const type = LEAD_KIND[d.type] ? d.type : 'club_contact';
  const name = s(d.name, 120), company = s(d.company, 160), phone = s(d.phone, 40), wait = type === 'waitlist', back = wait && !!d.details && d.details.aviso === 'vuelve', ref = s(d.reference, 20) || ((wait ? 'LE-' : 'SC-') + rid(2).toUpperCase());
  const items = (Array.isArray(d.items) ? d.items : []).slice(0, 30).map(i => [s(i && i.name, 120), s(i && (i.qty || i.quantity), 10), s(i && i.ref, 40)]);
  const det = d.details && typeof d.details === 'object' ? Object.entries(d.details).slice(0, 30).map(([k, v]) => [s(k, 60), s(v, 1500)]).filter(r => r[1]) : [];
  const who = company || name || email, first = (name || '').split(' ')[0];
  const quits = type === 'desistimiento', shop = quits || wait, brand = shop ? 'Vincentoro' : 'Vincentoro Club', house = box(env, quits ? 'ayuda' : 'contacto');
  const to = shop ? env.SHOP_TO || house : env.LEAD_TO || box(env, 'club'), from = quits ? house : shop ? env.SHOP_FROM || house : env.LEAD_FROM || box(env, 'club');
  // the garment as the client left it: front and back, and the two sides
  const pics = d.images && typeof d.images === 'object' ? d.images : {}, front = jpegIn(pics.front), sides = front && jpegIn(pics.sides);
  const own = k => det.find(r => lc(r[0]) === k), garment = (own('prenda') || [])[1] || '', code = (own('código') || [])[1] || '', qty = (own('cantidad aproximada') || [])[1] || '';
  const spec = det.filter(r => !/^(tipo|prenda|código|cantidad aproximada|aviso|productid|variantid|_.*)$/i.test(r[0])), message = s(d.message, 3000);
  const inline = [front && { name: 'prenda.jpg', type: 'image/jpeg', data: front.data, cid: 'prenda' }, sides && { name: 'lados.jpg', type: 'image/jpeg', data: sides.data, cid: 'lados' }].filter(Boolean);
  const made = !shop && !!garment && !!(front || code), drawing = (front ? leadPic('prenda', (garment || 'Tu prenda') + (wait ? '' : ', delante y detrás')) : '') + (sides ? leadPic('lados', 'Los dos lados') : '');
  let pdf = [];
  if (made) try { pdf = [{ name: `Vincentoro-Solicitud-${ref.replace(/[^\w-]/g, '')}.pdf`, type: 'application/pdf', data: b64(SANTORO_PDF.requestPdf({ reference: ref, name: name || email, company, email, phone, garment, code, qty, specs: spec, message, front: front && front.bin, sides: sides && sides.bin })) }]; } catch (e) { pdf = []; }
  const asked = [garment && ['Prenda', garment], code && ['Código', code], qty && ['Cantidad', qty], ...spec].filter(Boolean);
  // 1 · notice to the team
  const people = wait ? [['Email', email], ...(name ? [['Nombre', name]] : []), ...(phone ? [['Teléfono', phone]] : [])] : [['Nombre', name || '-'], ...(quits ? [] : [['Club o empresa', company || '-']]), ['Email', email], ['Teléfono', phone || '-']];
  if (d.service) people.push(['Servicio', s(d.service)]);
  if (d.collection && !(wait && !back && spec.length)) people.push([wait ? 'Qué espera' : 'Colección', s(d.collection)]);
  const itemsTxt = items.map(([nm, q, r]) => (q ? q + ' × ' : '') + nm + (r ? ' (' + r + ')' : '')).join('\n');
  people.push(['Privacidad', d.consentPrivacy ? 'Aceptada' : 'No'], ['Ofertas por email', d.consentMarketing ? 'Sí' : 'No']);
  const wa = leadPhone(phone);
  const reply = `mailto:${email}?subject=${encodeURIComponent(wait ? 'Vincentoro, la prenda que te interesa' : quits ? 'Vincentoro, pedido ' + ref : 'Vincentoro Club, solicitud ' + ref)}&body=${encodeURIComponent('Hola ' + (first || '') + ',\n\n')}`;
  const team = leadShell(origin, back ? 'Avisar cuando vuelva' : wait ? 'Alguien espera a Vincentoro' : `${LEAD_KIND[type]}, ${esc(ref)}`, esc(who), drawing + (asked.length || itemsTxt ? leadHead('Lo que ha elegido') + leadRows([...(itemsTxt ? [['Prendas', itemsTxt]] : []), ...asked]) : '') + (message ? leadHead('Su mensaje') + `<p style="margin:6px 0 0">${nl(message)}</p>` : '') + leadHead('Quién es') + leadRows(people) + `<div style="padding-top:22px">${leadBtn('Responder', reply)}${wa ? leadBtn('WhatsApp', 'https://wa.me/' + wa + '?text=' + encodeURIComponent('Hola ' + (first || '') + ', soy Hanif de ' + brand + '. Te escribo por tu ' + (quits ? 'pedido ' : 'solicitud ') + ref + '.'), false) : ''}</div>`, '', '', !shop);
  const files = [...inline, ...pdf].map(a => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.type, contentBytes: a.data, ...(a.cid ? { isInline: true, contentId: a.cid } : {}) }));
  const msg = { subject: wait ? `Vincentoro · ${back ? 'Avisar cuando vuelva' : LEAD_KIND[type]} · ${garment || s(d.collection, 60) || 'Vincentoro Classic'} · ${who}` : `${brand} · ${made ? garment : LEAD_KIND[type]} · ${who} · ${ref}`, body: { contentType: 'HTML', content: team }, toRecipients: rcpt(to), replyTo: rcpt(email), ...(files.length ? { attachments: files } : {}) };
  if (lc(from) !== allowed(env)) msg.from = { emailAddress: { address: from, name: 'Web Vincentoro' } };
  try { await sendOut(env, msg, false); }
  catch (e) { return json({ error: 'mail', detail: e.message }, 502, cors); }
  // Withdrawal from a purchase: the law asks for an immediate receipt with what was said, the day and the time
  if (quits) {
    const when = new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    if (await under(env, 'rl:quit:' + email, 6) && await under(env, 'rl:quit-all:' + new Date().toISOString().slice(0, 10), 100, 172800)) ctx.waitUntil(sendTracked(env, origin, { from, to: email, name: name || email, subject: `Hemos recibido tu desistimiento, pedido ${ref}`, html: leadShell(origin, `Pedido ${esc(ref)}`, 'Hemos recibido tu desistimiento', `<p style="margin:0 0 14px">Este email es el justificante de que nos has comunicado que desistes de la compra. Guárdalo.</p>${leadRows([['Pedido', ref], ['Nombre', name || '-'], ['Recibido', when], ['Tu mensaje', message || '-']])}${leadHead('Qué pasa ahora')}<p style="margin:6px 0 0">Te escribimos con la dirección a la que enviar las prendas, sin usar y con sus etiquetas. Tienes 14 días para enviarlas y nosotros 14 días para devolverte el dinero por el mismo medio con el que pagaste.</p>`, houseSig(origin, house), 'Has recibido este email porque alguien ha enviado el formulario de desistimiento con tu dirección. Si no has sido tú, responde a este mensaje.', false), track: { open: false, click: false } }).catch(() => {}));
  }
  // The waiting list: the person sees what was kept, as it was left. Whoever writes the address may not be its owner, so nothing here can carry a link of theirs
  if (wait && await under(env, 'rl:cust:' + email, 4) && await under(env, 'rl:cust-all:' + new Date().toISOString().slice(0, 10), 150, 172800)) {
    const piece = plainBit(garment, 60), about = plainBit(d.collection, 120), kept = spec.slice(0, 10).map(([k, v]) => [plainBit(k, 30), plainBit(v)]).filter(r => r[0] && r[1]);
    const rows = back ? [['Prenda', about]].filter(r => r[1]) : [...(piece ? [['Prenda', piece]] : []), ...kept];
    const say = back ? 'Hemos apuntado la prenda y tu talla. En cuanto vuelva a estar lista, te escribimos a este correo.' : rows.length ? 'Gracias. Hemos guardado lo que has elegido, tal como lo has dejado.' : 'Gracias por escribirnos. Ya tenemos tu email.';
    const next = back ? 'Las prendas que vuelven no se apartan: van a quien llega primero. Por eso te avisamos en el momento.' : 'Te escribimos a este correo con el precio y el plazo. Hasta entonces no tienes que pagar nada.';
    ctx.waitUntil(sendTracked(env, origin, { from, to: email, name: name || email, subject: back ? 'Te avisamos en cuanto vuelva' : 'Hemos recibido tu petición, Vincentoro', html: leadShell(origin, back ? '' : 'Vincentoro Classic', back ? 'Te avisamos en cuanto vuelva' : 'Hemos recibido tu petición', `<p style="margin:0 0 16px">${say}</p>${front ? leadPic('prenda', piece || 'Vincentoro Classic') : ''}${rows.length ? leadHead(back ? 'Lo que esperas' : 'Lo que has elegido') + leadRows(rows) : ''}${leadHead('Qué pasa ahora')}<p style="margin:6px 0 0">${next}</p>${back ? '' : '<p style="margin:12px 0 0">Cada prenda se cose para quien la pide, en nuestro taller de Cantabria.</p>'}<div style="padding-top:22px">${leadBtn(back ? 'Volver a la tienda' : piece ? 'Ver la prenda' : 'Descubrir la casa', ownPage(d.route, env))}</div>`, houseSig(origin), 'Has recibido este email porque alguien ha escrito tu dirección en la web de Vincentoro. Si no has sido tú, o si no quieres más emails, responde con la palabra BAJA.', false), track: { open: false, click: false }, attachments: inline.slice(0, 1) }).catch(() => {}));
  }
  // 2 · confirmation to the customer of Vincentoro Club. Anyone can type any address in a form,
  // so the same person never gets more than 4 a day and the whole site never sends more than 150.
  if (!shop && await under(env, 'rl:cust:' + email, 4) && await under(env, 'rl:cust-all:' + new Date().toISOString().slice(0, 10), 150, 172800)) {
    const steps = [['1', 'Te escribimos en menos de 24 h laborables para concretar.'], ['2', 'Diseño 3D de tus prendas, gratis, en 48 h.'], ['3', 'Muestra física si la quieres, desde 5 días laborables.'], ['4', 'Producción y entrega a tu club o negocio.']];
    const stepsHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:4px 0 0">${steps.map(([n2, t]) => `<tr><td width="34" valign="top" style="width:34px;padding:7px 0;color:${PAPER.W};font-family:${PAPER.F};font-size:19px;line-height:1.25;font-weight:600">${n2}</td><td valign="top" style="padding:7px 0;font-family:${PAPER.F};font-size:15px;line-height:1.5">${t}</td></tr>`).join('')}</table>`;
    const sig = clubSig(origin);
    const portal = env.PORTAL_URL && made ? leadBtn('Ver mi prenda en mi espacio', env.PORTAL_URL) : '';
    const cust = leadShell(origin, `Solicitud ${esc(ref)}`, `Gracias${first ? ', ' + esc(first) : ''}`, `<p style="margin:0 0 16px">${made ? 'Hemos recibido tu prenda tal como la has configurado. Esto es lo que nos has pedido:' : 'Hemos recibido tu solicitud.'}</p>${drawing}${itemsTxt ? leadHead('Tus prendas') + leadRows(items.map(([nm, q]) => [nm, q ? q + ' uds' : ''])) : ''}${asked.length ? leadHead(made ? garment : 'Tu solicitud') + leadRows(made ? asked.slice(1) : asked) : ''}${message ? leadHead('Tu mensaje') + `<p style="margin:6px 0 0">${nl(message)}</p>` : ''}${leadHead('Qué pasa ahora')}${stepsHtml}<div style="padding-top:22px">${portal}${leadBtn('Escribir por WhatsApp', 'https://wa.me/34621309048?text=' + encodeURIComponent('Hola, tengo la solicitud ' + ref + ' de Vincentoro Club.'), !portal)}${leadBtn('Responder', 'mailto:${mail}?subject=' + encodeURIComponent('Solicitud ' + ref), false)}</div>`, sig, 'Has recibido este email porque has hecho una solicitud en la web de Vincentoro Club. Si no has sido tú, ignóralo. No es un presupuesto ni te compromete a comprar.');
    ctx.waitUntil(sendTracked(env, origin, { from, to: email, name: name || email, subject: made ? `Tu ${lc(garment)} Vincentoro, solicitud ${ref}` : `Hemos recibido tu solicitud ${ref}, Vincentoro Club`, html: cust, track: { open: true, click: false }, attachments: [...inline, ...pdf] }).catch(() => {}));
  }
  ctx.waitUntil((async () => { const log = await kget(env, 'alog', []); log.unshift({ t: new Date().toISOString(), r: 'lead', txt: `Web · ${LEAD_KIND[type]} → ${who} (${ref})` }); await kput(env, 'alog', log.slice(0, 60)); })());
  return json({ ok: true, ref }, 200, cors);
}

/* ---------------- emails del ERP de Vincentoro Club (con el PDF adjunto) ----------------
 * No hay ninguna clave que guardar: el ERP manda el pase de Google con el que Hanif ha entrado, y aquí se
 * comprueba su firma con las claves públicas de Google. Solo valen los emails de administrador. */
const ERP_ORIGINS = [/^https:\/\/(erp|portal)\.vincentoro\.com$/, /^https:\/\/([a-z0-9-]+\.)?santoro-erp\.pages\.dev$/];
// El proyecto compartido de siempre y el propio de Vincentoro: durante la mudanza valen los pases de los dos.
const ERP_PROJECTS = ['santoro-maison', 'gen-lang-client-0690156638'], ERP_ADMINS = ['admin@hawlader.eu', 'contacto@hanifhawlader.com'];
// Este repositorio es público: de las demás cuentas de administrador solo está la huella SHA-256 del email.
const ERP_ADMIN_SHA = ['e831e89a0d032af7c6c913fc4dc22418637085d0ef556aa5ca8349f23bb1c279'];
const isErpAdmin = async e => ERP_ADMINS.includes(e) || ERP_ADMIN_SHA.includes([...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e)))].map(b => b.toString(16).padStart(2, '0')).join(''));
let JWKS = { at: 0, keys: [] };
const ub64 = t => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
/* El pase de Google de cualquiera, comprobado: su email verificado y de qué proyecto es. Quien no lo tiene, null. */
async function passOf(token) {
  try {
    const [h, p, sg, extra] = String(token || '').split('.'); if (!sg || extra !== undefined) return null;
    const head = JSON.parse(new TextDecoder().decode(ub64(h))), c = JSON.parse(new TextDecoder().decode(ub64(p))), t = Date.now() / 1000;
    if (head.alg !== 'RS256' || !head.kid) return null;
    if (!ERP_PROJECTS.includes(c.aud) || c.iss !== 'https://securetoken.google.com/' + c.aud || !c.sub || !(c.exp > t) || !(c.iat <= t + 300)) return null;
    if (c.email_verified !== true || !c.email) return null;
    if (Date.now() - JWKS.at > 36e5 || !JWKS.keys.some(k => k.kid === head.kid)) { const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'); if (!r.ok) return null; JWKS = { at: Date.now(), keys: (await r.json()).keys || [] }; }
    const jwk = JWKS.keys.find(k => k.kid === head.kid); if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, ub64(sg), new TextEncoder().encode(h + '.' + p)) ? { email: lc(c.email), project: c.aud, session: `${c.sub}_${c.auth_time}` } : null;
  } catch (e) { return null; }
}
async function erpUser(env, token, seal) { const who = await passOf(token); return who && await isErpAdmin(who.email) && await gateOpen(env, who, seal) ? who.email : null; }

/* ---------------- el candado del ERP: un solo email, un código y la cara de Hanif ----------------
 * El ERP entra con Google como siempre. Con el candado puesto, además:
 *   1. en un aparato nuevo, un código de 6 cifras que solo llega al buzón de contacto@;
 *   2. la cara (o la huella) de Hanif: una llave de acceso que vive en su aparato. Aquí solo está la parte
 *      pública, que no sirve para entrar; su cara nunca sale del teléfono.
 * Quien pasa los dos recibe un sello de 12 horas para esa sesión, y la base de datos no abre sin él: la
 * pantalla se podría saltar, el sello no. El secreto con el que se sella nace aquí y no está en el código. */
const GATE = 'puerta:v1', /* una llave de cara vale para la dirección en la que se hizo */ gateRp = o => (/\.vincentoro\.com$/.test(o) ? 'erp.vincentoro.com' : 'santoro-erp.pages.dev'), GATE_HOURS = 12, GATE_DEVICE = 60 * 60 * 24 * 30, te = t => new TextEncoder().encode(t);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''), sha = async t => hex(await crypto.subtle.digest('SHA-256', typeof t === 'string' ? te(t) : t));
const u64 = b => b64(new Uint8Array(b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const same = (a, b) => { a = String(a); b = String(b); let n = a.length ^ b.length; for (let i = 0; i < a.length; i++) n |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1)); return n === 0; };
const sealOf = (secret, session, until) => sha(`${secret}|${session}|${until}`);
/* el sello de la sesión que manda el ERP, comprobado sin leer nada más */
async function gateOpen(env, who, pass) { const g = await kget(env, GATE); if (!g || !g.on) return true; const [until, seal] = String(pass || '').split('.'); return who.email === g.email && +until > Date.now() && !!seal && same(seal, await sealOf(g.secret, who.session, until)); }
/* la firma de una llave de acceso llega en DER y WebCrypto la quiere en 64 bytes seguidos */
function derToRaw(d) { const out = new Uint8Array(64); let i = 2 + (d[1] & 0x80 ? d[1] & 0x7f : 0); for (const end of [32, 64]) { if (d[i] !== 2) throw new Error('der'); const n = d[i + 1]; let v = d.subarray(i + 2, i + 2 + n); i += 2 + n; while (v.length > 32 && v[0] === 0) v = v.subarray(1); if (v.length > 32) throw new Error('der'); out.set(v, end - v.length); } return out; }
/* lo que firma el aparato tiene que ser de esta casa, de este momento, y con la persona reconocida (UV) */
async function gateSaid(d, type, challenge) {
  const raw = ub64(String(d.client || '')), c = JSON.parse(new TextDecoder().decode(raw)), a = ub64(String(d.auth || ''));
  if (c.type !== type || c.challenge !== challenge || !ERP_ORIGINS.some(r => r.test(c.origin)) || c.crossOrigin === true) return null;
  if (a.length < 37 || hex(a.subarray(0, 32)) !== await sha(gateRp(c.origin)) || (a[32] & 5) !== 5) return null;
  return { raw, a };
}
const keyIn = (alg, spki) => crypto.subtle.importKey('spki', ub64(spki), alg === -7 ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
async function gateFace(d, challenge, keys) {
  try {
    const k = keys.find(x => x.id === d.id), said = k && await gateSaid(d, 'webauthn.get', challenge); if (!said) return null;
    const msg = new Uint8Array(said.a.length + 32); msg.set(said.a); msg.set(new Uint8Array(await crypto.subtle.digest('SHA-256', said.raw)), said.a.length);
    const sig = ub64(String(d.sig || '')), key = await keyIn(k.alg, k.pub);
    return await crypto.subtle.verify(k.alg === -7 ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', key, k.alg === -7 ? derToRaw(sig) : sig, msg) ? k : null;
  } catch (e) { return null; }
}
async function gateKey(d, challenge) {
  try {
    const said = await gateSaid(d, 'webauthn.create', challenge), alg = d.alg === -7 || d.alg === -257 ? d.alg : 0; if (!said || !alg || !(said.a[32] & 64)) return null;
    const n = said.a[53] * 256 + said.a[54], id = u64(said.a.subarray(55, 55 + n)); if (!n || id !== d.id) return null;
    await keyIn(alg, String(d.pub)); return { id, alg, pub: String(d.pub), name: lead1(d.name, 60) || 'Aparato', at: new Date().toISOString() };
  } catch (e) { return null; }
}
const lead1 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
async function gateLog(env, req, email, ok, what, device) {
  const l = await kget(env, 'puerta:log', []), cf = req.cf || {};
  l.unshift({ at: new Date().toISOString(), email: lead1(email, 120), ok, what, device: lead1(device, 60), place: lead1([cf.city, cf.country].filter(Boolean).join(', '), 80) });
  await kput(env, 'puerta:log', l.slice(0, 80), { expirationTtl: 60 * 60 * 24 * 90 });
}
async function gateMail(env, origin, to, subject, title, inner) { await sendTracked(env, origin, { from: 'contacto@hanifhawlader.com', to, name: 'Hanif Hawlader', subject, html: leadShell(origin, 'ERP de Vincentoro', title, inner, '', '', false), track: { open: false, click: false } }); }
async function gate(req, env, origin, path, ctx) {
  const o = req.headers.get('origin') || '', okO = ERP_ORIGINS.some(r => r.test(o));
  const cors = okO ? { 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization, x-santoro-sello', 'access-control-max-age': '86400', vary: 'origin' } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: okO ? 204 : 403, headers: cors });
  if (!okO || req.method !== 'POST') return json({ error: 'origin' }, 403, cors);
  const say = (d, s = 200) => json(d, s, cors), who = await passOf((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')); if (!who) return say({ error: 'login' }, 401);
  const text = await req.text(); if (text.length > 20000) return say({ error: 'too_large' }, 413); let d; try { d = JSON.parse(text) || {}; } catch { return say({ error: 'bad_json' }, 400); }
  const step = path.slice(8), device = lead1(d.name, 60), g = await kget(env, GATE), day = new Date().toISOString().slice(0, 10), box = allowed(env);

  // Una cuenta que no es de aquí: se apunta, se avisa (tres veces al día como mucho) y se queda fuera
  if (!await isErpAdmin(who.email) || (g && g.on && g.email !== who.email)) {
    if (await under(env, 'rl:puerta-no:' + (req.headers.get('cf-connecting-ip') || ''), 10) && await under(env, 'rl:puerta-no-dia:' + day, 100, 172800)) {
      await gateLog(env, req, who.email, false, 'cuenta', device);
      if (await under(env, 'rl:puerta-aviso:' + day, 3, 172800)) ctx.waitUntil(gateMail(env, origin, box, 'Otra cuenta ha intentado entrar en el ERP', 'No ha entrado', leadRows([['Cuenta', who.email], ['Aparato', device || '-'], ['Hora', new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })]])).catch(() => {}));
    }
    return say({ error: 'cuenta' }, 403);
  }
  const ask = async x => { const id = rid(), challenge = u64(crypto.getRandomValues(new Uint8Array(32))); await kput(env, 'puerta:reto:' + id, { ...x, challenge, session: who.session }, { expirationTtl: 600 }); return { reto: id, challenge, rp: gateRp(o), user: u64(te((await sha(who.email)).slice(0, 32))), email: who.email, llaves: x.kind === 'cara' ? g.keys.map(k => k.id) : [] }; };
  const take = async kind => { const id = String(d.reto || ''), k = 'puerta:reto:' + id, r = /^[0-9a-f]{32}$/.test(id) ? await kget(env, k) : null; if (!r || r.kind !== kind || r.session !== who.session) return null; await env.DB.delete(k); return r; };
  const pass = async s => { const until = Date.now() + GATE_HOURS * 36e5; return { until, sello: await sealOf(s.secret, who.session, until) }; };
  const remember = async s => { const t = rid(24); s.devices = [{ h: await sha(t), name: device, at: new Date().toISOString() }, ...(s.devices || [])].slice(0, 12); return t; };
  const newRescue = async s => { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', c = [...crypto.getRandomValues(new Uint8Array(20))].map(x => a[x % 31]).join(''); s.rescue = await sha(s.secret + c); return c.match(/.{5}/g).join('-'); };
  const fresh = x => Date.now() - Date.parse(x.at) < GATE_DEVICE * 1000, on = !!(g && g.on), sealed = on && await gateOpen(env, who, req.headers.get('x-santoro-sello'));

  if (step === 'entrar') { // ¿por qué paso va?
    if (!on) return say({ on: false });
    const h = d.aparato ? await sha(String(d.aparato)) : ''; return h && (g.devices || []).some(x => x.h === h && fresh(x)) ? say({ on: true, paso: 'cara', ...await ask({ kind: 'cara' }) }) : say({ on: true, paso: 'codigo' });
  }
  if (step === 'codigo') {
    if (!await under(env, 'rl:puerta-cod:' + who.email, 6, 3600)) return say({ error: 'rate' }, 429);
    const id = rid(), code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0'); await kput(env, 'puerta:cod:' + id, { h: await sha(id + code), session: who.session, tries: 0 }, { expirationTtl: 600 });
    try { await gateMail(env, origin, box, `${code} es tu código para el ERP`, 'Tu código', `<p style="margin:0 0 18px;text-align:center;font-size:40px;line-height:1.2;letter-spacing:.22em;color:${PAPER.W};font-weight:600">${code}</p>${leadRows([['Vale', '10 minutos'], ['Aparato', device || '-']])}<p style="margin:16px 0 0"><b>¿No has sido tú?</b> No se lo des a nadie y cambia la contraseña de tu cuenta de Google.</p>`); } catch (e) { return say({ error: 'mail' }, 502); }
    return say({ codigo: id, a: box.replace(/^(.{3}).*(@.*)$/, '$1…$2') });
  }
  if (step === 'comprobar') {
    const id = String(d.codigo || ''), k = 'puerta:cod:' + id, r = /^[0-9a-f]{32}$/.test(id) ? await kget(env, k) : null; if (!r || r.session !== who.session || r.tries >= 5) return say({ error: 'caducado' }, 410);
    if (!same(r.h, await sha(id + String(d.cifras || '').replace(/\D/g, '')))) { await kput(env, k, { ...r, tries: r.tries + 1 }, { expirationTtl: 600 }); await gateLog(env, req, who.email, false, 'codigo', device); return say({ error: 'codigo', quedan: 4 - r.tries }, 403); }
    await env.DB.delete(k); return say({ paso: on ? 'cara' : 'nueva', ...await ask({ kind: on ? 'cara' : 'nueva', code: true }) });
  }
  if (step === 'cara') {
    const r = on && await take('cara'); if (!r) return say({ error: 'caducado' }, 410);
    const k = await gateFace(d, r.challenge, g.keys); if (!k) { await gateLog(env, req, who.email, false, 'cara', device); return say({ error: 'cara' }, 403); }
    const out = await pass(g); if (r.code) { out.aparato = await remember(g); await kput(env, GATE, g); ctx.waitUntil(gateMail(env, origin, box, 'Un aparato nuevo ha entrado en el ERP', 'Aparato nuevo', leadRows([['Aparato', device || '-'], ['Hora', new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })]]) + '<p style="margin:16px 0 0"><b>¿No has sido tú?</b> Quítalo en el ERP, en Seguridad.</p>').catch(() => {})); }
    await gateLog(env, req, who.email, true, 'cara', device); return say(out);
  }
  if (step === 'rescate') { // sin teléfono: el código del email y el papel que guardó
    if (!on || !await under(env, 'rl:puerta-resc:' + day, 8, 172800)) return say({ error: 'rate' }, 429);
    const r = await take('cara'); if (!r || !r.code) return say({ error: 'caducado' }, 410);
    if (!same(g.rescue, await sha(g.secret + String(d.papel || '').toUpperCase().replace(/[^A-Z0-9]/g, '')))) { await gateLog(env, req, who.email, false, 'rescate', device); return say({ error: 'papel', ...await ask({ kind: 'cara', code: true }) }, 403); }
    return say({ paso: 'nueva', ...await ask({ kind: 'nueva', code: true, paper: true }) });
  }
  if (step === 'otra') return sealed ? say(await ask({ kind: 'nueva' })) : say({ error: 'sello' }, 403);
  if (step === 'nueva') {
    const r = await take('nueva'); if (!r || (on ? !sealed && !r.paper : !r.code)) return say({ error: 'caducado' }, 410);
    const key = await gateKey(d, r.challenge); if (!key) return say({ error: 'cara' }, 403);
    const s = on ? g : { email: who.email, secret: g && g.email === who.email ? g.secret : rid(32), keys: [], devices: [], on: false }; s.keys = [key, ...s.keys.filter(k => k.id !== key.id)].slice(0, 8);
    const out = await pass(s); out.aparato = await remember(s); if (!on || r.paper) out.rescate = await newRescue(s); if (!on) { out.secreto = s.secret; out.email = s.email; }
    await kput(env, GATE, s); await gateLog(env, req, who.email, true, on ? 'nueva' : 'candado', device); return say(out);
  }
  if (step === 'puesto') { // el ERP ya ha guardado el secreto en la base de datos: desde ahora manda el candado
    if (on) return say({ ok: true }); if (!g || g.email !== who.email || !same(d.sello, await sealOf(g.secret, who.session, d.until)) || !(+d.until > Date.now())) return say({ error: 'sello' }, 403);
    await kput(env, GATE, { ...g, on: true }); return say({ ok: true });
  }
  if (step === 'registro' || step === 'quitar') {
    if (on && !sealed) return say({ error: 'sello' }, 403);
    if (step === 'quitar' && on) { const id = String(d.id || ''); if (g.keys.some(k => k.id === id)) { if (g.keys.length < 2) return say({ error: 'ultima' }, 409); g.keys = g.keys.filter(k => k.id !== id); } g.devices = g.devices.filter(x => x.h !== id); await kput(env, GATE, g); }
    return say({ on, email: on ? g.email : '', log: await kget(env, 'puerta:log', []), llaves: on ? g.keys.map(({ id, name, at }) => ({ id, name, at })) : [], aparatos: on ? g.devices.filter(fresh).map(x => ({ id: x.h, name: x.name, at: x.at })) : [] });
  }
  return say({ error: 'paso' }, 404);
}
async function erpMail(req, env, origin) {
  const o = req.headers.get('origin') || '', okO = ERP_ORIGINS.some(r => r.test(o));
  const cors = okO ? { 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization, x-santoro-sello', 'access-control-max-age': '86400', vary: 'origin' } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: okO ? 204 : 403, headers: cors });
  if (!okO || req.method !== 'POST') return json({ error: 'origin' }, 403, cors);
  const user = await erpUser(env, (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), req.headers.get('x-santoro-sello')); if (!user) return json({ error: 'login' }, 401, cors);
  const raw = await req.text(); if (raw.length > 3600000) return json({ error: 'too_large' }, 413, cors);
  let d; try { d = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400, cors); }
  const s = (v, n = 300) => String(v == null ? '' : v).trim().slice(0, n), to = lc(s(d.to, 160));
  if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(to)) return json({ error: 'email' }, 400, cors);
  // the same automatic email never leaves twice, even with the ERP open in two places
  const once = s(d.once, 120); if (once && await env.DB.get('erp:once:' + once)) return json({ ok: true, already: true }, 200, cors);
  if (!await under(env, 'rl:erp:' + new Date().toISOString().slice(0, 10), 300, 172800)) return json({ error: 'rate' }, 429, cors);
  const files = (Array.isArray(d.files) ? d.files : []).slice(0, 4).map(f => ({ name: s(f && f.name, 120).replace(/[^\w.\- ]/g, '') || 'Vincentoro.pdf', type: 'application/pdf', data: s(f && f.data, 3400000) })).filter(f => /^JVBERi0[A-Za-z0-9+/]+=*$/.test(f.data)); // only real PDFs
  const front = jpegIn(d.image), inline = front ? [{ name: 'prenda.jpg', type: 'image/jpeg', data: front.data, cid: 'prenda' }] : [];
  const rows = (Array.isArray(d.rows) ? d.rows : []).slice(0, 30).map(r => [s(r && r[0], 80), s(r && r[1], 600)]).filter(r => r[1]);
  const b = d.button && /^https:\/\/([a-z0-9-]+\.)*(vincentoro\.com|santoro-erp\.pages\.dev|santoro-546\.pages\.dev|hanifhawlader\.com)\//.test(s(d.button.url, 400)) ? leadBtn(esc(s(d.button.label, 60)), s(d.button.url, 400)) : '';
  // the ERP says which desk it is (pedidos, ayuda, recibos...); only the ones of the house are taken
  const desk = ['contacto', 'club', 'pedidos', 'ayuda', 'compras', 'facturas', 'recibos', 'hanif'].includes(d.box) ? box(env, d.box) : '';
  const shop = d.world === 'classic', from = desk || (shop ? env.SHOP_FROM || box(env, 'contacto') : env.LEAD_FROM || box(env, 'club')); // `news`: the person asked for them, so nobody counts when they open it
  const html = leadShell(origin, esc(s(d.sub, 160)), esc(s(d.title, 160)), leadText(s(d.text, 6000)) + (front ? leadPic('prenda', s(d.alt, 120) || 'Tu prenda, delante y detrás') : '') + (rows.length ? leadRows(rows) : '') + (b ? `<div style="padding-top:20px">${b}</div>` : ''), clubSig(origin, from), esc(s(d.legal, 700)), !shop);
  if (once) await env.DB.put('erp:once:' + once, '1', { expirationTtl: 60 * 60 * 24 * 90 });
  try { await sendTracked(env, origin, { from, to, name: s(d.name, 120) || to, subject: s(d.subject, 200) || 'Vincentoro', html, text: s(d.text, 2000), track: { open: d.news !== true, click: false }, attachments: [...inline, ...files] }); }
  catch (e) { if (once) await env.DB.delete('erp:once:' + once); return json({ error: 'mail', detail: e.message }, 502, cors); }
  return json({ ok: true }, 200, cors);
}

/* ---------------- pedido repetido desde el portal de Vincentoro Club ----------------
 * El portal solo dice el número de su petición. Se lee en la base de datos con el pase del propio cliente, así que
 * las reglas deciden si es suya. Avisa a Hanif y, por seguridad, a la cuenta que lo ha pedido, a la principal del club
 * y a quien lo tiene que confirmar: si alguien entra en una cuenta ajena, el club se entera al momento. */
const ERP_DB = { 'gen-lang-client-0690156638': 'ai-studio-santoro-1a68814b-85dc-4b7e-8146-c2fab6cc34f6', 'santoro-maison': '(default)' };
const fsVal = v => !v ? null : 'stringValue' in v ? v.stringValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : 'booleanValue' in v ? v.booleanValue : v.arrayValue ? (v.arrayValue.values || []).map(fsVal) : v.mapValue ? fsMap(v.mapValue.fields) : null;
const fsMap = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, fsVal(v)]));
/* Un club o una empresa pide su cuenta: Hanif lo sabe aunque el ERP esté cerrado, y quien la pide sabe que ha llegado. Abrirla es cosa del ERP. */
async function altaNotice(env, origin, cors, mark, email, a) {
  const s = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n), d = a.data || {}, [, kind, units, ...need] = String(a.text).slice(0, 3000).split('\n'), org = s(d.org) || email, from = env.LEAD_FROM || box(env, 'club');
  await env.DB.put(mark, '1', { expirationTtl: 60 * 60 * 24 * 90 });
  const list = leadRows([['Quién', s(kind, 60)], ['Nombre', s(d.name)], ['Email', email], ['Teléfono', s(d.phone, 60)], ['CIF', s(d.nif, 40)], ['Prendas', s(units, 60)], ['Qué busca', s(need.join('\n'), 2000)]].filter(r => r[1]));
  try { await sendTracked(env, origin, { from, to: env.LEAD_TO || box(env, 'club'), name: 'Vincentoro Club', subject: `Pide una cuenta del Club: ${org}`, html: leadShell(origin, 'Pide una cuenta del Club', esc(org), list + `<div style="padding-top:22px">${leadBtn('Decidir en el ERP', ERP_HOME + '/')}</div>`), track: { open: false, click: false } }); }
  catch (e) { await env.DB.delete(mark); return json({ error: 'mail' }, 502, cors); }
  if (SHOP_MAIL.test(email)) try { await sendTracked(env, origin, { from, to: email, name: org, subject: 'Hemos recibido tu solicitud, Vincentoro Club', html: leadShell(origin, esc(org), 'Estamos abriendo tu cuenta', leadText('Una persona revisa tus datos en menos de 24 horas laborables. Cuando tu espacio esté abierto te llega otro email para entrar.') + '<p style="margin:18px 0 0"><b>¿No has sido tú?</b> Responde a este email y lo borramos.</p>', clubSig(origin)), track: { open: false, click: false } }); } catch (e) { /* Hanif already knows */ }
  return json({ ok: true }, 200, cors);
}
async function againNotice(req, env, origin) {
  const o = req.headers.get('origin') || '', okO = ERP_ORIGINS.some(r => r.test(o));
  const cors = okO ? { 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization', 'access-control-max-age': '86400', vary: 'origin' } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: okO ? 204 : 403, headers: cors });
  if (!okO || req.method !== 'POST') return json({ error: 'origin' }, 403, cors);
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), who = await passOf(token); if (!who) return json({ error: 'login' }, 401, cors);
  const raw = await req.text(); if (raw.length > 500) return json({ error: 'too_large' }, 413, cors);
  let id; try { id = String(JSON.parse(raw).id || ''); } catch { return json({ error: 'bad_json' }, 400, cors); }
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return json({ error: 'id' }, 400, cors);
  const mark = 'again:' + id; if (await env.DB.get(mark)) return json({ ok: true, already: true }, 200, cors);
  if (!await under(env, 'rl:again:' + who.email, 12)) return json({ error: 'rate' }, 429, cors);
  const read = async path => { const r = await fetch(`https://firestore.googleapis.com/v1/projects/${who.project}/databases/${ERP_DB[who.project]}/documents/${path}`, { headers: { authorization: 'Bearer ' + token } }); return r.ok ? fsMap((await r.json()).fields) : null; };
  const a = await read('portal_actions/' + id);
  if (a && a.type === 'datos' && lc(a.email) === who.email && /^Alta en el Club\n/.test(a.text || '')) return altaNotice(env, origin, cors, mark, who.email, a);
  if (!a || a.type !== 'repetir' || lc(a.email) !== who.email || !a.data || !Array.isArray(a.data.items)) return json({ error: 'not_found' }, 404, cors);
  const src = /^[\w-]{1,120}$/.test(a.orderId || '') ? await read('portal/' + a.orderId) : null; if (!src || !(src.emails || []).map(lc).includes(who.email)) return json({ error: 'not_found' }, 404, cors);
  const s = (v, n = 300) => String(v == null ? '' : v).trim().slice(0, n), num = v => Math.max(0, Math.floor(Number(v) || 0)); let units = 0;
  const rows = a.data.items.slice(0, 20).map(i => { const z = Object.entries((i && i.sizes) || {}).slice(0, 60).filter(([, n]) => num(n)); units += z.reduce((t, [, n]) => t + num(n), 0); return [s(i && i.name, 120) || 'Prenda', z.map(([k, n]) => `${num(n)} de la ${s(k, 12)}`).join(', ') || '-']; });
  await env.DB.put(mark, '1', { expirationTtl: 60 * 60 * 24 * 90 });
  const club = s((src.client || {}).org || (src.client || {}).name, 160) || who.email, d = src.direct || {}, boss = d.on && d.approver && lc(d.approver) !== who.email ? lc(d.approver) : '', change = a.data.change === true, from = env.LEAD_FROM || box(env, 'club'), portal = PORTAL(env);
  const list = leadRows([...rows, ['Total', `${units} ${units === 1 ? 'prenda' : 'prendas'}`], ['Repite', s(src.number, 40)], ['Diseño', change ? 'Con un cambio' : 'Igual que la última vez'], ...(s(a.text, 2000) ? [['Nota', s(a.text, 2000)]] : [])]);
  try { await sendTracked(env, origin, { from, to: env.LEAD_TO || box(env, 'club'), name: 'Vincentoro Club', subject: `Pedido desde el portal, ${club}, ${units} prendas`, html: leadShell(origin, 'Pedido desde el portal', esc(club), leadRows([['Lo pide', who.email]]) + list + `<div style="padding-top:22px">${leadBtn('Abrir el ERP', ERP_HOME + '/')}</div>`), track: { open: false, click: false } }); }
  catch (e) { await env.DB.delete(mark); return json({ error: 'mail' }, 502, cors); }
  // never to an address the caller has chosen: only those of the client's own card
  for (const to of [...new Set([who.email, lc((src.emails || [])[0]), boss])].filter(t => SHOP_MAIL.test(t))) {
    const yours = to === boss, title = yours ? 'Falta tu confirmación' : 'Hemos recibido tu pedido';
    const say = yours ? `${who.email} ha pedido estas prendas para ${club}. No empezamos nada hasta que lo confirmes desde tu cuenta.` : `Esto es lo que se ha pedido desde ${to === who.email ? 'tu cuenta' : who.email}. ${boss ? `Lo tiene que confirmar ${boss}.` : 'Todavía no hemos cortado ninguna tela: en tu espacio tienes el estado y, si algo no está bien, lo puedes anular.'}`;
    try { await sendTracked(env, origin, { from, to, name: club, subject: `${title}, ${units} prendas`, html: leadShell(origin, esc(club), title, leadText(say) + list + `<p style="margin:18px 0 0"><b>¿No has sido tú?</b> Responde a este email o escríbenos al +34 621 309 048 y lo paramos.</p><div style="padding-top:22px">${leadBtn(yours ? 'Ver y confirmar' : 'Ver mi pedido', portal)}</div>`, clubSig(origin)), track: { open: false, click: false } }); } catch (e) { /* the order is already with Hanif */ }
  }
  return json({ ok: true }, 200, cors);
}

/* ---------------- pedido de la tienda (Vincentoro Classic) ----------------
 * La caja de la web avisa con el número del pago y su secreto. Aquí no se cree nada de lo que llega: se pregunta a la
 * propia caja, que lo comprueba en Stripe, y el email va solo a la dirección con la que se compró. Un pago, un email. */
const TILL_HOST = /^((www\.)?vincentoro\.com|([a-z0-9-]+\.)?santoro-546\.pages\.dev)$/;
const money = n => (Number(n) || 0).toLocaleString('es-ES', { style: 'currency', currency: 'EUR', useGrouping: 'always' });
const SHOP_MAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;
/* Pregunta a la caja. Devuelve { stop } si ya está hecho o no es válido, o { d, got } con lo que dice la caja */
async function askTill(req, env, route, ids) {
  if (req.method !== 'POST') return { stop: json({ error: 'method' }, 405) };
  const raw = await req.text(); if (raw.length > 2000) return { stop: json({ error: 'too_large' }, 413) };
  let d; try { d = JSON.parse(raw); } catch { return { stop: json({ error: 'bad_json' }, 400) }; }
  if (!d || !ids.test(d.id || '') || typeof d.secret !== 'string' || d.secret.length > 200 || !TILL_HOST.test(d.host || '')) return { stop: json({ error: 'data' }, 400) };
  if (await env.DB.get('shop:once:' + d.id)) return { stop: json({ ok: true, already: true }) };
  if (!await under(env, 'rl:shop:' + (req.headers.get('cf-connecting-ip') || 'x'), 200, 3600)) return { stop: json({ error: 'rate' }, 429) };
  const r = await fetch(`https://${d.host}/api/tienda/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id, secret: d.secret }) }).catch(() => null);
  return { d, got: r && r.ok ? await r.json().catch(() => ({})) : {} };
}
async function shopOrder(req, env, origin) {
  // pi_ es un pago de Stripe; tr_ es un pedido pagado entero con una tarjeta regalo
  const { stop, d, got } = await askTill(req, env, 'pedido', /^(pi_[A-Za-z0-9]{6,80}|tr_[a-f0-9]{48})$/); if (stop) return stop;
  const once = 'shop:once:' + d.id, o = got.order; if (!o || !o.number || !SHOP_MAIL.test(o.email || '')) return json({ error: 'order' }, 404);
  await env.DB.put(once, '1', { expirationTtl: 60 * 60 * 24 * 120 }); await bagForget(env, o.email).catch(() => {});
  const s = (v, n = 200) => String(v == null ? '' : v).slice(0, n), { W, INK, MUT, LINE, F } = PAPER, a = o.address || {}, site = SITE(env);
  const cell = `border-bottom:1px solid ${LINE};font-family:${F};font-size:15px;line-height:1.4;padding:12px 0;color:${INK}`;
  const items = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:4px 0 6px">${(o.items || []).slice(0, 40).map(i => `<tr>${/^https:\/\/[^\s"'<>]+$/.test(i.image || '') ? `<td width="76" valign="top" style="width:76px;${cell}"><img src="${esc(i.image)}" width="62" alt="" style="display:block;width:62px;height:auto;border:0;background:#ECE8D8"></td>` : ''}<td valign="top" align="left"${/^https:/.test(i.image || '') ? '' : ' colspan="2"'} style="${cell};padding-right:12px">${esc(s(i.title))}<div style="font-size:13.5px;color:${MUT}">${esc([s(i.variantTitle, 200), i.embroideryInitials ? 'bordado ' + s(i.embroideryInitials, 160) : '', i.quantity > 1 ? i.quantity + ' unidades' : ''].filter(Boolean).join(', '))}</div></td><td valign="top" align="right" style="${cell};white-space:nowrap">${money(i.price * i.quantity)}</td></tr>`).join('')}</table>`;
  const sums = leadRows([['Prendas', money(o.subtotal)], ...(o.discount ? [['Descuento', '-' + money(o.discount)]] : []), [o.shippingName ? s(o.shippingName, 60) : 'Envío', o.shipping ? money(o.shipping) : 'Gratis'], ['Total, IVA incluido', money(o.total)], ...(o.gift ? [['Con tarjeta regalo', '-' + money(o.gift)], ['Pagado ahora', money(o.total - o.gift)]] : [])]);
  const where = leadRows([['Nombre', `${s(a.firstName, 80)} ${s(a.lastName, 80)}`.trim()], ['Dirección', [s(a.address1), s(a.address2)].filter(Boolean).join(', ')], ['Ciudad', [s(a.zip, 10), s(a.city, 80)].filter(Boolean).join(' ')], ...(a.phone ? [['Teléfono', s(a.phone, 40)]] : [])]);
  const quit = `${site}/#/desistir?pedido=${encodeURIComponent(o.number)}`, test = o.test ? '[Prueba] ' : '', first = s(a.firstName || o.name, 60).split(' ')[0], from = env.ORDER_FROM || box(env, 'pedidos');
  const html = leadShell(origin, `Pedido ${esc(o.number)}`, `Gracias${first ? ', ' + esc(first) : ''}`, `<p style="margin:0 0 16px">${o.test ? '<b>Es una compra de prueba: no se ha cobrado nada.</b><br>' : ''}Hemos recibido tu pago y tu pedido ya está en nuestro taller de Cantabria. Te escribiremos en cuanto salga, con su número de seguimiento.</p>${leadHead('Tus prendas')}${items}${sums}${leadHead('Dónde lo enviamos')}${where}<div style="padding-top:22px">${leadBtn('Ver mi pedido', site + '/#/account')}${leadBtn('Escribir por WhatsApp', 'https://wa.me/34621309048?text=' + encodeURIComponent('Hola, tengo el pedido ' + o.number + ' de Vincentoro.'), false)}</div>${leadHead('Si cambias de idea')}<p style="margin:6px 0 0">Tienes 14 días desde que lo recibes para devolverlo sin dar explicaciones. Quedan fuera las prendas bordadas para ti. <a href="${esc(quit)}" style="color:${W};text-decoration:underline">Desistir del contrato aquí</a></p>`, houseSig(origin, from), `Este email confirma tu compra. Las condiciones que has aceptado están en <a href="${esc(site)}/#/legal/condiciones" style="color:${MUT}">las condiciones de venta</a>.`, false);
  try { await sendTracked(env, origin, { from, to: o.email, name: s(a.firstName || o.email, 80), subject: `${test}Tu pedido Vincentoro ${o.number}`, html, track: { open: false, click: false } }); }
  catch (e) { await env.DB.delete(once); return json({ error: 'mail', detail: e.message }, 502); }
  // a notice for the house; if this one fails the client has already been told, so nothing is repeated
  try {
    const team = leadShell(origin, `Pedido ${esc(o.number)}`, `${test}${esc(money(o.total))}`, leadHead('Prendas') + items + sums + leadHead('Cliente') + leadRows([['Email', o.email]]) + where + `<div style="padding-top:22px">${leadBtn('Abrir en el ERP', ERP_HOME + '/#classic/orders')}</div>`, '', '', false);
    const msg = { subject: `${test}Pedido nuevo ${o.number} · ${money(o.total)}`, body: { contentType: 'HTML', content: team }, toRecipients: rcpt(env.SHOP_TO || box(env, 'pedidos')), replyTo: rcpt(o.email) };
    if (lc(from) !== allowed(env)) msg.from = { emailAddress: { address: from, name: 'Tienda Vincentoro' } };
    await sendOut(env, msg, false);
  } catch (e) { /* the order is in the ERP anyway */ }
  return json({ ok: true });
}

/* ---------------- la bolsa que se quedó a medias ----------------
 * Solo si la persona marca la casilla en la compra. Dos avisos como mucho (a las 2 horas y al día siguiente), nunca de noche,
 * y con un enlace para no recibir más. Los nombres y los precios los dice la caja, no el navegador: nadie puede meter
 * su propio texto en un email de Vincentoro. Al pagar, la bolsa se borra. */
const BAG_FIRST = 2 * 36e5, BAG_NEXT = 22 * 36e5, BAG_LIFE = 60 * 60 * 24 * 30;
const madridHour = t => +new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: 'numeric', hourCycle: 'h23' }).format(t);
const bagPut = (env, b, next) => env.DB.put('bolsa:' + b.id, JSON.stringify(b), { expirationTtl: BAG_LIFE, metadata: { n: next } });
async function bagForget(env, email) { const k = 'bolsa-de:' + await sha(lc(email)), id = await env.DB.get(k); if (id) { await env.DB.delete('bolsa:' + id); await env.DB.delete(k); } return id; }
async function bag(req, env, path) {
  const cors = leadCors(req); if (req.method === 'OPTIONS') return new Response(null, { status: cors ? 204 : 403, headers: cors || {} });
  if (!cors || req.method !== 'POST') return json({ error: 'origin' }, 403);
  const raw = await req.text(); if (raw.length > 20000) return json({ error: 'too_large' }, 413, cors); let d; try { d = JSON.parse(raw) || {}; } catch { return json({ error: 'bad_json' }, 400, cors); }
  if (!await under(env, 'rl:bolsa:' + (req.headers.get('cf-connecting-ip') || 'x'), 40, 3600)) return json({ error: 'rate' }, 429, cors);
  if (path !== '/tienda/bolsa') { // volver a la bolsa, o no recibir más avisos
    const b = /^[a-f0-9]{32}$/.test(d.id || '') ? await kget(env, 'bolsa:' + d.id) : null; if (!b) return json({ error: 'gone' }, 404, cors);
    if (path === '/tienda/bolsa-ver') return json({ items: b.lines }, 200, cors);
    await bagForget(env, b.email); await env.DB.put('bolsa-no:' + await sha(b.email), '1', { expirationTtl: 60 * 60 * 24 * 365 }); return json({ ok: true }, 200, cors);
  }
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n), email = lc(s(d.email, 160));
  if (d.consent !== true || !SHOP_MAIL.test(email) || !TILL_HOST.test(d.host || '') || !Array.isArray(d.items) || !d.items.length) return json({ error: 'data' }, 400, cors);
  const who = await sha(email); if (await env.DB.get('bolsa-no:' + who) || !await under(env, 'rl:bolsa-de:' + who, 12)) return json({ ok: true }, 200, cors);
  const r = await fetch(`https://${d.host}/api/tienda/calcular`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: d.items.slice(0, 15) }) }).catch(() => null), q = r && r.ok ? await r.json().catch(() => null) : null;
  if (!q || !Array.isArray(q.lines) || !q.lines.length) return json({ error: 'items' }, 400, cors);
  const asked = d.items, lines = q.lines.slice(0, 15).map(l => ({ id: s(l.variantId, 160), productId: s(l.productId, 120), name: s(l.title, 160), variant: s(l.variant, 200), image: (u => /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '')(/^\/[^/]/.test(l.image || '') ? `https://${d.host}${l.image}` : String(l.image || '')), price: (Number(l.unit) || 0) / 100, quantity: Math.max(1, Math.min(10, +l.qty || 1)), ...(l.bordado ? { bordado: { id: s(l.bordado.id, 90), text: s(l.bordado.text, 160), price: +l.bordado.price || 0 } } : {}), ...(() => { const m = asked.find(i => i && i.medida && i.productId === l.productId && i.variantId === l.variantId); return m && !l.bordado ? { medida: { id: s(m.medida, 300), text: s(l.medida && l.medida.text, 200), price: +(l.medida && l.medida.price) || 0 } } : {}; })() }));
  const old = await env.DB.get('bolsa-de:' + who), was = old ? await kget(env, 'bolsa:' + old) : null, t = Date.now();
  const b = { id: was ? was.id : rid(16), email, name: plainBit(d.name, 60), lines, total: (Number(q.subtotal) || 0) / 100, at: t, sent: was ? was.sent : 0, test: d.test === true };
  await bagPut(env, b, b.sent >= 2 ? 0 : t + (b.sent ? BAG_NEXT : BAG_FIRST)); await env.DB.put('bolsa-de:' + who, b.id, { expirationTtl: BAG_LIFE }); return json({ ok: true }, 200, cors);
}
function bagMail(env, origin, b) {
  const site = SITE(env) + '/#/bolsa?b=' + b.id, first = b.name.split(' ')[0], again = b.sent > 0, { INK, MUT, LINE, F } = PAPER, cell = `border-bottom:1px solid ${LINE};font-family:${F};font-size:15px;line-height:1.4;padding:12px 0;color:${INK}`;
  const items = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:4px 0 6px">${b.lines.map(i => `<tr>${i.image ? `<td width="96" valign="top" style="width:96px;${cell}"><img src="${esc(i.image)}" width="82" alt="" style="display:block;width:82px;height:auto;border:0;background:#ECE8D8"></td>` : ''}<td valign="top" align="left"${i.image ? '' : ' colspan="2"'} style="${cell};padding-right:12px">${esc(i.name)}<div style="font-size:13.5px;color:${MUT}">${esc([i.variant, i.bordado && i.bordado.text, i.medida && i.medida.text, i.quantity > 1 ? i.quantity + ' unidades' : ''].filter(Boolean).join(', '))}</div></td><td valign="top" align="right" style="${cell};white-space:nowrap">${money(i.price * i.quantity)}</td></tr>`).join('')}</table>`;
  const say = again ? 'Seguimos guardando lo que elegiste. Es el último aviso que te mandamos sobre esta bolsa.' : 'Lo que elegiste sigue en tu bolsa, tal como lo dejaste. Si algo no te quedó claro (la talla, el envío o el pago), responde a este email y te ayudamos.';
  return { subject: again ? 'Tu bolsa de Vincentoro, por si la quieres' : 'Tu bolsa te espera en Vincentoro', html: leadShell(origin, again ? 'Último aviso' : 'La hemos guardado', `${first ? esc(first) + ', tu' : 'Tu'} bolsa te espera`, `<p style="margin:0 0 16px">${say}</p>${leadHead('En tu bolsa')}${items}<div style="padding-top:22px">${leadBtn('Volver a mi bolsa', site)}${leadBtn('Preguntar por WhatsApp', 'https://wa.me/34621309048', false)}</div>`, '', `Recibes este email porque marcaste «Guárdame la bolsa» al comprar. <a href="${esc(site + '&fin=1')}" style="color:${PAPER.W}">No quiero más avisos</a>.`, false) };
}
/* lo llama el reloj cada 10 minutos */
async function bagsGo(env, origin, t = Date.now()) {
  const h = madridHour(t); if (h < 9 || h >= 21) return; const l = await env.DB.list({ prefix: 'bolsa:', limit: 1000 });
  for (const k of (l.keys || []).filter(k => k.metadata && k.metadata.n && k.metadata.n <= t).slice(0, 10)) {
    const b = await kget(env, k.name); if (!b || b.sent >= 2) continue; const m = bagMail(env, origin, b); b.sent++; await bagPut(env, b, b.sent < 2 ? t + BAG_NEXT : 0); // se apunta antes de mandar: si algo falla no se repite
    try { await sendTracked(env, origin, { from: env.SHOP_FROM || box(env, 'contacto'), to: b.email, name: b.name || b.email, subject: (b.test ? '[Prueba] ' : '') + m.subject, html: m.html, track: { open: false, click: false } }); } catch (e) { console.error('bolsa', e.message); }
  }
}
/* la lista para el ERP */
async function bagList(req, env) {
  const o = req.headers.get('origin') || '', ok = ERP_ORIGINS.some(r => r.test(o)), cors = ok ? { 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization, x-santoro-sello', vary: 'origin' } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: ok ? 204 : 403, headers: cors }); if (!ok || req.method !== 'POST') return json({ error: 'origin' }, 403, cors);
  if (!await erpUser(env, (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), req.headers.get('x-santoro-sello'))) return json({ error: 'login' }, 401, cors);
  const l = await env.DB.list({ prefix: 'bolsa:', limit: 200 }), all = await Promise.all((l.keys || []).slice(0, 100).map(k => kget(env, k.name).then(b => b && { ...b, next: (k.metadata && k.metadata.n) || 0 }))); return json({ bags: all.filter(Boolean).sort((a, b) => b.at - a.at) }, 200, cors);
}

/* ---------------- tarjeta regalo comprada en la web ----------------
 * Un email con la tarjeta para quien la recibe (o para quien la compra, si prefiere darla en mano) y un recibo. */
async function shopCard(req, env, origin) {
  const { stop, d, got } = await askTill(req, env, 'tarjeta-ver', /^pi_[A-Za-z0-9]{6,80}$/); if (stop) return stop;
  const k = got.paid && got.card; if (!k || !/^TR(-[2-9A-HJ-NP-Z]{4}){4}$/.test(k.code || '') || !SHOP_MAIL.test(k.email || '')) return json({ error: 'card' }, 404);
  const s = (v, n = 80) => String(v == null ? '' : v).trim().slice(0, n), { W, F } = PAPER, direct = SHOP_MAIL.test(k.toEmail || '') && lc(k.toEmail) !== lc(k.email), site = SITE(env);
  const from = env.ORDER_FROM || box(env, 'pedidos'), test = k.test ? '[Prueba] ' : '', mark = 'shop:once:' + d.id, ttl = { expirationTtl: 60 * 60 * 24 * 120 }, worth = money(k.amount).replace(',00', '');
  const said = s(k.message, 300).split('\n').map(esc).join('<br>');
  // la tarjeta en el propio email: tapa vino con su etiqueta crema, como la del PDF
  const cream = PAPER.C, line = (px, txt, extra = '') => `<div style="font-size:${px}px;line-height:1.4;${extra}">${txt}</div>`;
  const card = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:6px 0 20px"><tr><td align="center" bgcolor="${W}" style="background:${W};padding:26px 20px 20px;font-family:${F}"><table role="presentation" width="300" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:300px"><tr><td align="center" bgcolor="${cream}" style="background:${cream};border:6px solid ${cream};outline:1px solid ${cream};outline-offset:5px;text-align:center"><div style="border:1px solid ${W};padding:24px 14px 22px;color:${W}"><img src="${artUrl(origin, 'rider-wine')}" width="104" alt="Vincentoro" style="display:block;width:104px;height:auto;border:0;margin:0 auto 12px">${line(17, 'VINCENTORO', 'letter-spacing:6px')}${line(18, 'Tarjeta regalo', 'padding-top:14px')}${line(44, esc(worth), 'line-height:1.25')}</div></td></tr></table><div style="color:${cream};padding-top:26px">${s(k.to) ? line(21, `Para ${esc(s(k.to))}`) : ''}${said ? line(16, said, 'line-height:1.55;padding-top:8px') : ''}${line(16, `De ${esc(s(k.from))}`, 'padding-top:8px')}${line(17, esc(k.code), `letter-spacing:.5px;white-space:nowrap;border-top:1px solid ${cream};margin-top:18px;padding-top:15px`)}</div></td></tr></table>`;
  let pdf; try { pdf = [{ name: 'Tarjeta-regalo-Vincentoro.pdf', type: 'application/pdf', data: b64(SANTORO_PDF.renderPdf(SANTORO_PDF.giftPaper({ id: k.code, amount: Number(k.amount), to: s(k.to), from: s(k.from), message: s(k.message, 300), shop: site }))) }]; } catch (e) { /* el código ya va en el email */ }
  const how = `<p style="margin:0 0 18px">Te la adjuntamos también en PDF, para imprimirla o guardarla. Escribe el código en la bolsa o al pagar. Si sobra saldo, queda guardado para la próxima compra. La tarjeta no caduca. Guarda el código como si fuera dinero.</p>${leadBtn('Ver las prendas', site + '/#/collections/all')}`;
  const fake = k.test ? '<p style="margin:0 0 14px"><b>Es una compra de prueba: no se ha cobrado nada.</b></p>' : '';
  const post = async (part, to, name, subject, html) => { if (await env.DB.get(mark + part)) return; await sendTracked(env, origin, { from, to, name, subject: test + subject, html, attachments: pdf, track: { open: false, click: false } }); await env.DB.put(mark + part, '1', ttl); };
  try {
    if (direct) await post(':para', k.toEmail, s(k.to) || k.toEmail, `${s(k.from)} te regala Vincentoro`, leadShell(origin, 'Tarjeta regalo', `${esc(s(k.from))} te hace un regalo`, fake + card + how, houseSig(origin, from), '', false));
    await post(':recibo', k.email, s(k.from) || k.email, `Tu tarjeta regalo Vincentoro ${s(k.number, 30)}`, leadShell(origin, `Recibo ${esc(s(k.number, 30))}`, 'Tu tarjeta regalo está lista',
      `${fake}<p style="margin:0 0 14px">${direct ? `Se la hemos mandado a ${esc(s(k.toEmail, 160))}.` : 'Aquí la tienes, para que la regales cuando quieras. Puedes reenviar este email o copiar el código.'}</p>${card}${direct ? '' : how}${leadHead('Tu compra')}${leadRows([['Número', s(k.number, 30)], ['Importe pagado', money(k.amount)]])}<p style="margin:14px 0 0">Tienes 14 días para devolverla si no se ha usado. Respóndenos a este email.</p>`, houseSig(origin, from), '', false));
    await env.DB.put(mark, '1', ttl);
  } catch (e) { return json({ error: 'mail', detail: e.message }, 502); }
  return json({ ok: true });
}

/* ---------------- Instagram desde el ERP ----------------
 * Hanif conecta su propia cuenta profesional una vez (Instagram Login) y el ERP publica en ella. La app de Meta es suya
 * y solo sirve a su cuenta, así que no necesita revisión de Meta. Las dos claves de la app las pone él en Cloudflare:
 * IG_APP_ID e IG_APP_SECRET. El permiso dura 60 días y se renueva solo; nunca sale de aquí. */
const IG = 'https://graph.instagram.com', IG_KEY = 'redes:instagram', IG_SCOPE = 'instagram_business_basic,instagram_business_content_publish', IG_ID = /^[\w.]{1,40}$/;
async function igAsk(url, o) { const r = await fetch(url, o), d = await r.json().catch(() => ({})); if (!r.ok || d.error) { const e = new Error((d.error && (d.error.error_user_msg || d.error.message)) || d.error_message || 'instagram ' + r.status); e.code = d.error && d.error.code; throw e; } return d; }
const igForm = o => ({ method: 'POST', body: new URLSearchParams(o) });
/* ---------------- todas las redes desde un solo sitio ----------------
 * El ERP escribe una vez y sale en Instagram, TikTok, YouTube, LinkedIn... al momento o a una hora. TikTok y YouTube no
 * dejan publicar en abierto a una app propia, así que pasa por Buffer, que ya tiene su permiso. La clave la pone Hanif en
 * Cloudflare (BUFFER_KEY); nunca sale de aquí. Gratis con 3 cuentas; las demás se pagan en Buffer. */
const BUF = 'https://api.buffer.com', BUF_UP = 'https://uploads.buffer.com/uploads', BRANDS = ['vincentoro', 'hanif', 'expediente'], BRAND_KEY = 'redes:marcas', BUF_ID = /^[\w-]{6,60}$/;
const NET = { instagram: { max: 2200, tags: 5, media: 1 }, tiktok: { max: 2200, tags: 5, media: 1 }, youtube: { max: 4900, tags: 3, media: 1, video: 1 }, linkedin: { max: 3000, tags: 3 }, facebook: { max: 5000, tags: 3 }, pinterest: { max: 500, tags: 3, media: 1 }, threads: { max: 500, tags: 1 }, twitter: { max: 280, tags: 2 } };
const ABOUT = { vincentoro: 'Vincentoro, marca española de ropa de Cantabria desde 2027 (Vincentoro Classic: ropa de vestir cosida al pedirla; Vincentoro Club: equipaciones para clubes y empresas). Lema: Vence con elegancia. Tono: lujo discreto, breve, cálido, sin emojis ni exageraciones.', hanif: 'Hanif Hawlader, creador y diseñador que vive en Santander. Habla en primera persona, cercano y sencillo, sin emojis o con uno como mucho.', expediente: 'Expediente, canal de YouTube que empieza en 2027. Tono: intriga, claro y directo, sin prometer nada que el vídeo no dé.' };
async function buf(env, query, variables) {
  const r = await fetch(BUF, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.BUFFER_KEY }, body: JSON.stringify({ query, variables }) }), d = await r.json().catch(() => ({}));
  if (r.status === 401 || r.status === 403) { const e = new Error('clave'); e.code = 'clave'; throw e; } if (r.status === 429) { const e = new Error('Buffer pide esperar un rato'); e.code = 'rate'; throw e; }
  if (!r.ok || !d.data) { const e = new Error((d.errors && d.errors[0] && d.errors[0].message) || 'buffer ' + r.status); e.code = 'buffer'; throw e; } return d.data;
}
const bufErr = e => String(e && e.message || '').slice(0, 300);
async function cuentas(env) {
  const orgs = (await buf(env, '{ account { organizations { id name } } }')).account.organizations || [], marks = await kget(env, BRAND_KEY, {}), out = [];
  for (const o of orgs) for (const c of (await buf(env, `{ channels(input: { organizationId: ${JSON.stringify(o.id)} }) { id name displayName service avatar isDisconnected isLocked } }`)).channels || []) {
    const n = `${c.name || ''} ${c.displayName || ''}`.toLowerCase(), brand = marks[c.id] || (/vincentoro/.test(n) ? 'vincentoro' : /expediente/.test(n) ? 'expediente' : /hanif|hawlader/.test(n) ? 'hanif' : 'vincentoro');
    if (NET[c.service]) out.push({ id: c.id, org: o.id, service: c.service, name: c.name || c.displayName || '', avatar: /^https:\/\//.test(c.avatar || '') ? c.avatar : '', brand, off: !!(c.isDisconnected || c.isLocked) });
  }
  // un pin va siempre a un tablero
  for (const org of [...new Set(out.filter(c => c.service === 'pinterest').map(c => c.org))]) for (const c of (await buf(env, `{ channels(input: { organizationId: ${JSON.stringify(org)} }) { id metadata { ... on PinterestMetadata { boards { serviceId name } } } } }`).catch(() => ({}))).channels || []) { const t = out.find(x => x.id === c.id); if (t && t.service === 'pinterest') t.boards = ((c.metadata && c.metadata.boards) || []).map(b => ({ id: String(b.serviceId), name: String(b.name) })); }
  return out;
}
/** lo que cada red pide además del texto */
function netMeta(c, it, asset, story) {
  const video = asset && asset.kind === 'video';
  if (c.service === 'instagram') return { instagram: { type: story ? 'story' : video ? 'reel' : 'post', shouldShareToFeed: !story } };
  if (c.service === 'facebook') return { facebook: { type: story ? 'story' : video && asset.tall ? 'reel' : 'post' } };
  if (c.service === 'pinterest') return { pinterest: { boardServiceId: it.board, ...(it.title ? { title: it.title } : {}), ...(it.link ? { url: it.link } : {}) } };
  if (c.service === 'youtube') return { youtube: { title: it.title, categoryId: c.brand === 'vincentoro' ? '26' : c.brand === 'expediente' ? '24' : '22', privacy: 'public', madeForKids: false, type: asset.tall && asset.seconds <= 180 ? 'short' : 'regularVideo' } };
  if (c.service === 'tiktok') return { tiktok: { ...(video ? {} : { title: it.title.slice(0, 90) }), ...(c.brand === 'vincentoro' ? { isBrandOrganic: true } : {}) } };
}
async function redesTodas(req, env, path, say, url) {
  const step = path.slice(7), ready = !!env.BUFFER_KEY; if (step === 'cuentas' && !ready) return say({ ready, channels: [] });
  const day = new Date().toISOString().slice(0, 10), q = k => url.searchParams.get(k) || '';
  if (step === 'escribir') {
    const d = await req.json().catch(() => ({})), brand = BRANDS.includes(d.brand) ? d.brand : 'vincentoro', idea = String(d.idea || '').trim().slice(0, 1500); if (idea.length < 3) return say({ error: 'idea' }, 400);
    if (!await under(env, 'rl:redes:ia:' + day, 60, 172800)) return say({ error: 'rate' }, 429); const lang = { es: 'español de España', en: 'inglés', bn: 'bengalí (escritura bengalí)' }[d.lang] || 'español de España', nets = (Array.isArray(d.nets) ? d.nets : []).filter(n => NET[n]).join(', ') || 'instagram';
    try {
      const t = await claude(env, `Escribes una publicación para redes sociales (${nets}) de: ${ABOUT[brand]}\n\nDe qué va, dicho por su dueño (puede venir en bengalí; es la única información que tienes, no inventes datos, precios ni fechas):\n"""${idea}"""\n\nEscribe en ${lang}. Devuelve SOLO un objeto JSON con estas claves: "title" (título para YouTube, máximo 70 caracteres, con la palabra que la gente buscaría al principio), "text" (descripción de 2 a 5 frases cortas; la primera engancha por sí sola; sin hashtags), "tags" (lista de 8 hashtags sin almohadilla, del más concreto al más general, sin espacios, sin inventar marcas).`, 900);
      const m = t.match(/\{[\s\S]*\}/), j = m ? JSON.parse(m[0]) : {}; const text = String(j.text || '').replace(/(^|\s)#[^\s#]+/g, '$1').trim().slice(0, 2000); if (!text) throw new Error('sin texto');
      return say({ title: String(j.title || '').trim().slice(0, 95), text, tags: [...new Set((Array.isArray(j.tags) ? j.tags : []).map(x => String(x).replace(/[^\p{L}\p{M}\p{N}_]/gu, '').slice(0, 40)).filter(Boolean))].slice(0, 10) });
    } catch (e) { return say({ error: 'ia', detail: bufErr(e) }, 502); }
  }
  if (!ready) return say({ error: 'claves' }, 409);
  try {
    if (step === 'cuentas') return say({ ready, channels: await cuentas(env) });
    if (step === 'marca') { const d = await req.json().catch(() => ({})); if (!BUF_ID.test(d.id || '') || !BRANDS.includes(d.brand)) return say({ error: 'marca' }, 400); await kput(env, BRAND_KEY, { ...await kget(env, BRAND_KEY, {}), [d.id]: d.brand }); return say({ ok: true }); }
    // el archivo pasa de largo, sin guardarse aquí; los vídeos grandes llegan en trozos (Cloudflare admite 100 MB por petición)
    if (step === 'subir' || step === 'trozo') {
      const auth = { authorization: 'Bearer ' + env.BUFFER_KEY, 'tus-resumable': '1.0.0' }, size = Number(req.headers.get('content-length')) || 0; let r;
      if (step === 'subir') {
        const org = q('org'), name = q('nombre').replace(/[^\w.-]/g, '').slice(-80) || 'archivo.jpg', total = Number(q('total')) || size, parts = total > 9e7; if (!BUF_ID.test(org) || !(total > 0) || total > 9e8 || !/\.(jpe?g|png|webp|mp4|mov|m4v)$/i.test(name)) return say({ error: 'archivo' }, 400);
        r = await fetch(BUF_UP, { method: 'POST', headers: { ...auth, ...(parts ? {} : { 'content-type': 'application/offset+octet-stream' }), 'upload-length': String(total), 'upload-metadata': `filename ${btoa(name)},organizationId ${btoa(org)}` }, ...(parts ? {} : { body: req.body, duplex: 'half' }) });
        if (parts && r.ok) { const to = new URL(r.headers.get('location') || '', BUF_UP).href; if (!to.startsWith('https://uploads.buffer.com/')) return say({ error: 'buffer' }, 502); const up = rid(16); await kput(env, 'redes:sube:' + up, { to }, { expirationTtl: 7200 }); return say({ up }); }
      } else {
        const u = /^[\w-]{16,}$/.test(q('up')) && await kget(env, 'redes:sube:' + q('up')), at = Number(q('at')); if (!u || !(at >= 0)) return say({ error: 'archivo' }, 400);
        r = await fetch(u.to, { method: 'PATCH', headers: { ...auth, 'content-type': 'application/offset+octet-stream', 'upload-offset': String(at) }, body: req.body, duplex: 'half' }); if (r.status === 204) return say({ more: true });
      }
      const d = await r.json().catch(() => ({})); if (r.status === 401 || r.status === 403) return say({ error: 'clave' }, 409); if (!r.ok || !d.id) return say({ error: 'archivo', detail: String(d.message || d.error || r.status).slice(0, 200) }, 502); return say({ id: d.id });
    }
    if (step === 'lista') {
      const orgs = [...new Set((await cuentas(env)).map(c => c.org))], out = [];
      for (const o of orgs) for (const [st, dir] of [['scheduled, sending, error', 'asc'], ['sent', 'desc']]) out.push(...((await buf(env, `{ posts(first: 20, input: { organizationId: ${JSON.stringify(o)}, filter: { status: [${st}] }, sort: [{ field: dueAt, direction: ${dir} }] }) { edges { node { id text status dueAt sentAt channelId channelService externalLink error { message } } } } }`)).posts.edges || []).map(e => e.node));
      return say({ posts: out.map(p => ({ id: p.id, text: String(p.text || '').slice(0, 160), status: p.status, at: p.sentAt || p.dueAt || '', channel: p.channelId, service: p.channelService, link: /^https:\/\//.test(p.externalLink || '') ? p.externalLink : '', error: p.error ? String(p.error.message).slice(0, 240) : '' })) });
    }
    if (step === 'anular') { const d = await req.json().catch(() => ({})); if (!BUF_ID.test(d.id || '')) return say({ error: 'id' }, 400); const r = (await buf(env, 'mutation($i: DeletePostInput!) { deletePost(input: $i) { ... on DeletePostSuccess { id } ... on VoidMutationError { message } } }', { i: { id: d.id } })).deletePost; return r && r.id ? say({ ok: true }) : say({ error: 'buffer', detail: r && r.message }, 502); }
    if (step === 'enviar') {
      const d = await req.json().catch(() => ({})), once = 'redes:todas:' + String(d.once || '').replace(/[^\w-]/g, '').slice(0, 60), items = (Array.isArray(d.items) ? d.items : []).slice(0, 20), a = d.asset && BUF_ID.test(d.asset.id || '') ? { id: d.asset.id, kind: d.asset.kind === 'video' ? 'video' : 'image', tall: !!d.asset.tall, seconds: Number(d.asset.seconds) || 0 } : null;
      const at = d.at ? new Date(d.at) : null; if (once.length < 28 || !items.length) return say({ error: 'once' }, 400); if (at && !(at.getTime() > Date.now() + 6e4 && at.getTime() < Date.now() + 366 * 864e5)) return say({ error: 'hora' }, 400);
      if (!await under(env, 'rl:redes:todas:' + day, 60, 172800)) return say({ error: 'rate' }, 429); const all = await cuentas(env), done = await kget(env, once, {}), keep = () => kput(env, once, done, { expirationTtl: 172800 });
      for (const it of items) {
        const c = all.find(x => x.id === it.channel), prev = done[it.channel]; if (!c || (prev && (prev.ok || prev.doubt))) continue; // lo que ya salió no sale dos veces
        const net = NET[c.service], clean = { text: String(it.text || '').trim().slice(0, net.max), title: String(it.title || '').trim().slice(0, 100), link: /^https:\/\/[^\s]{4,500}$/.test(it.link || '') ? it.link : '', board: String(it.board || '') };
        if ((net.media && !a) || (net.video && a.kind !== 'video')) { done[c.id] = { error: net.video ? 'video' : 'imagen' }; continue; } if (c.service === 'pinterest' && !(c.boards || []).some(b => b.id === clean.board)) { done[c.id] = { error: 'tablero' }; continue; } if (c.service === 'youtube' && !clean.title) { done[c.id] = { error: 'titulo' }; continue; }
        done[c.id] = { doubt: true }; await keep(); // si la respuesta se pierde, no se repite a ciegas
        try {
          const meta = netMeta(c, clean, a, d.story === true && a), r = (await buf(env, 'mutation($i: CreatePostInput!) { createPost(input: $i) { ... on PostActionSuccess { post { id } } ... on MutationError { message } } }', { i: { text: clean.text, channelId: c.id, schedulingType: 'automatic', mode: at ? 'customScheduled' : 'shareNow', ...(at ? { dueAt: at.toISOString() } : {}), assets: a ? [{ [a.kind]: { id: a.id } }] : [], ...(meta ? { metadata: meta } : {}) } })).createPost;
          done[c.id] = r && r.post ? { ok: true, id: r.post.id } : { error: 'red', detail: String(r && r.message || '').slice(0, 300) };
        } catch (e) { if (e.code) done[c.id] = { error: e.code, detail: bufErr(e) }; if (e.code === 'clave') { await keep(); throw e; } }
      }
      await keep(); return say({ results: done });
    }
    return say({ error: 'paso' }, 404);
  } catch (e) { return say({ error: e.code || 'buffer', detail: bufErr(e) }, e.code === 'clave' ? 409 : e.code === 'rate' ? 429 : 502); }
}
async function redes(req, env, origin, path) {
  const o = req.headers.get('origin') || '', ok = ERP_ORIGINS.some(r => r.test(o)), cors = ok ? { 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization, x-santoro-sello', 'access-control-max-age': '86400', vary: 'origin' } : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: ok ? 204 : 403, headers: cors }); if (!ok || req.method !== 'POST') return json({ error: 'origin' }, 403, cors);
  const user = await erpUser(env, (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), req.headers.get('x-santoro-sello')); if (!user) return json({ error: 'login' }, 401, cors);
  const say = (d, s = 200) => json(d, s, cors), ready = !!(env.IG_APP_ID && env.IG_APP_SECRET), c = await kget(env, IG_KEY), on = !!(c && c.token && c.until > Date.now());
  if (/^\/redes\/(cuentas|marca|escribir|subir|trozo|enviar|lista|anular)$/.test(path)) return redesTodas(req, env, path, say, new URL(req.url));
  if (path === '/redes/estado') return say({ ready, on, name: on ? c.name : '', until: on ? c.until : 0, vuelta: origin + '/redes/vuelta' });
  if (path === '/redes/quitar') { await env.DB.delete(IG_KEY); return say({ ok: true }); }
  if (path === '/redes/conectar') {
    if (!ready) return say({ error: 'claves' }, 409); const st = rid(24); await kput(env, 'redes:paso:' + st, { back: o }, { expirationTtl: 900 });
    return say({ url: 'https://www.instagram.com/oauth/authorize?' + new URLSearchParams({ client_id: env.IG_APP_ID, redirect_uri: origin + '/redes/vuelta', response_type: 'code', scope: IG_SCOPE, state: st }) });
  }
  if (path !== '/redes/publicar') return say({ error: 'paso' }, 404); if (!on) return say({ error: 'cuenta' }, 409);
  const raw = await req.text(); if (raw.length > 9000000) return say({ error: 'too_large' }, 413); let d; try { d = JSON.parse(raw); } catch { return say({ error: 'bad_json' }, 400); }
  const data = String(d.image || '').replace(/^data:image\/jpeg;base64,/, ''); if (!/^\/9j\/[A-Za-z0-9+/]+=*$/.test(data)) return say({ error: 'imagen' }, 400);
  const story = d.kind === 'historia', once = 'redes:once:' + String(d.once || '').replace(/[^\w-]/g, '').slice(0, 60); if (once.length < 20) return say({ error: 'once' }, 400);
  const before = await kget(env, once); if (before) return say(before.link || before.ok ? before : { error: 'espera' }, before.ok ? 200 : 409); // dos toques seguidos publican una vez
  if (!await under(env, 'rl:redes:' + new Date().toISOString().slice(0, 10), 25, 172800)) return say({ error: 'rate' }, 429);
  await kput(env, once, { at: Date.now() }, { expirationTtl: 86400 });
  const file = rid(24); await env.DB.put('redes:foto:' + file, Uint8Array.from(atob(data), x => x.charCodeAt(0)), { expirationTtl: 3600 }); // Instagram viene a buscarla
  try {
    const box = await igAsk(`${IG}/${c.id}/media`, igForm({ image_url: `${origin}/redes/foto/${file}.jpg`, ...(story ? { media_type: 'STORIES' } : { caption: String(d.text || '').slice(0, 2200), ...(d.alt ? { alt_text: String(d.alt).slice(0, 1000) } : {}) }), access_token: c.token }));
    for (let i = 0; ; i++) { const s = await igAsk(`${IG}/${box.id}?fields=status_code&access_token=${encodeURIComponent(c.token)}`); if (s.status_code === 'FINISHED') break; if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED' || i > 12) throw new Error('Instagram no ha aceptado la imagen'); await new Promise(r => setTimeout(r, env.IG_WAIT ?? 1500)); }
    const p = await igAsk(`${IG}/${c.id}/media_publish`, igForm({ creation_id: box.id, access_token: c.token })), done = { ok: true, id: p.id, link: '' };
    await kput(env, once, done, { expirationTtl: 86400 }); // ya está publicada, pase lo que pase después
    try { done.link = (await igAsk(`${IG}/${p.id}?fields=permalink&access_token=${encodeURIComponent(c.token)}`)).permalink || ''; await kput(env, once, done, { expirationTtl: 86400 }); } catch (e) { /* sin enlace */ }
    return say(done);
  } catch (e) { const b = await kget(env, once); if (b && b.ok) return say(b); await env.DB.delete(once); if (e.code === 190) { await env.DB.delete(IG_KEY); return say({ error: 'cuenta' }, 409); } return say({ error: 'instagram', detail: String(e.message).slice(0, 300) }, 502); }
}
/* Instagram vuelve aquí con el permiso */
async function redesVuelta(env, url, origin) {
  const st = url.searchParams.get('state') || '', p = /^[\w-]{20,}$/.test(st) ? await kget(env, 'redes:paso:' + st) : null; if (!p) return new Response('Ha pasado demasiado tiempo. Vuelve al ERP y pulsa Conectar otra vez.', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  await env.DB.delete('redes:paso:' + st); const back = s => Response.redirect(`${p.back}/?instagram=${s}#classic/social`, 302), code = (url.searchParams.get('code') || '').replace(/#_$/, ''); if (!code) return back('no');
  try {
    const a = await igAsk('https://api.instagram.com/oauth/access_token', igForm({ client_id: env.IG_APP_ID, client_secret: env.IG_APP_SECRET, grant_type: 'authorization_code', redirect_uri: origin + '/redes/vuelta', code })), short = (a.data && a.data[0]) || a;
    const l = await igAsk(`${IG}/access_token?` + new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: env.IG_APP_SECRET, access_token: short.access_token }));
    const me = await igAsk(`${IG}/me?` + new URLSearchParams({ fields: 'user_id,username', access_token: l.access_token })), id = String(me.user_id || short.user_id || ''); if (!/^\d{5,30}$/.test(id) || !IG_ID.test(me.username || '')) throw new Error('cuenta');
    await kput(env, IG_KEY, { id, name: me.username, token: l.access_token, at: Date.now(), until: Date.now() + (Number(l.expires_in) || 5184000) * 1000 }); return back('si');
  } catch (e) { console.error('instagram', e.message); return back('no'); }
}
async function redesFoto(env, path) { const id = path.slice(12).replace(/\.jpg$/, ''), b = /^[\w-]{20,}$/.test(id) && await env.DB.get('redes:foto:' + id, 'arrayBuffer'); return b ? new Response(b, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } }) : new Response('', { status: 404 }); }
/* el permiso se renueva cuando le quedan menos de 25 días, una vez al día como mucho */
async function redesAlDia(env) {
  const c = await kget(env, IG_KEY), t = Date.now(); if (!c || c.until < t || c.until - t > 25 * 864e5 || t - (c.tried || 0) < 864e5) return; await kput(env, IG_KEY, { ...c, tried: t });
  try { const l = await igAsk(`${IG}/refresh_access_token?` + new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: c.token })); await kput(env, IG_KEY, { ...c, tried: t, token: l.access_token, until: t + (Number(l.expires_in) || 5184000) * 1000 }); } catch (e) { console.error('instagram', e.message); }
}

/* ---------------- router ---------------- */
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), origin = url.origin, path = url.pathname;
    try {
      if (path.startsWith('/t/o/')) { const id = path.slice(5).replace(/\.gif$/, ''); ctx.waitUntil(trackOpen(req, env, id)); return new Response(GIF, { headers: { 'content-type': 'image/gif', 'cache-control': 'no-store, no-cache, must-revalidate, max-age=0' } }); }
      if (path.startsWith('/t/c/')) {
        const [, , , id, n] = path.split('/'); const rec = await kget(env, 'trk:' + id); const to = rec && rec.links && rec.links[+n];
        if (!to) return Response.redirect('https://hanifhawlader.com', 302);
        const ip = req.headers.get('cf-connecting-ip'), self = await env.DB.get('selfip');
        if (ip !== self) { rec.clicks.push({ t: new Date().toISOString(), u: to, d: device(req.headers.get('user-agent')) }); ctx.waitUntil(kput(env, 'trk:' + id, rec, { expirationTtl: 60 * 60 * 24 * 365 })); }
        return Response.redirect(to, 302);
      }
      if (path.startsWith('/brand/rider-')) { const k = path.includes('cream') ? 'cream' : 'wine'; return new Response(Uint8Array.from(atob(PNG[k]), c => c.charCodeAt(0)), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=604800' } }); }
      if (path.startsWith('/brand/') && BRAND_FILES[path.slice(7)]) { const n = path.slice(7); return new Response(Uint8Array.from(atob(BRAND_FILES[n]), c => c.charCodeAt(0)), { headers: { 'content-type': n.endsWith('.gif') ? 'image/gif' : 'image/png', 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' } }); }
      if (path === '/logo') return senderLogo(url.searchParams.get('e') || '', ctx);
      const sgm = path.match(/^\/brand\/sigimg-(santoro|hanif)-(mail|web|loc)\.png$/);
      if (sgm) {
        const r = await env.DB.get('sigimg:' + sgm[1] + ':' + sgm[2], 'arrayBuffer'); if (!r) return new Response('', { status: 404 });
        return new Response(r, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' } });
      }
      if (path.startsWith('/brand/avatar-')) {
        const k = path.slice(14); if (!/^(santoro|hanif)$/.test(k)) return new Response('', { status: 404 });
        const r = await env.DB.getWithMetadata('av:' + k, 'arrayBuffer'); if (!r || !r.value) return new Response('', { status: 404 });
        return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.type) || 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } });
      }
      if (path === '/manifest.json') return json({ name: 'Vincentoro Mail', short_name: 'Vincentoro', start_url: '/', display: 'standalone', background_color: '#F7F5E9', theme_color: '#5B1A2C', icons: [{ src: '/brand/rider-wine.png', sizes: '176x165', type: 'image/png' }] });
      if (path === '/api/pedido' && req.method === 'POST') return webhook(req, env, origin);
      if (path === '/lead') return lead(req, env, origin, ctx);
      if (path === '/erp/mail') return erpMail(req, env, origin);
      if (path.startsWith('/puerta/')) return gate(req, env, origin, path, ctx);
      if (path === '/portal/pedido') return againNotice(req, env, origin);
      if (path === '/tienda/pedido') return shopOrder(req, env, origin);
      if (/^\/tienda\/bolsa(-ver|-fin)?$/.test(path)) return bag(req, env, path);
      if (path === '/tienda/bolsas') return bagList(req, env);
      if (path === '/redes/vuelta') return redesVuelta(env, url, origin);
      if (path.startsWith('/redes/foto/')) return redesFoto(env, path);
      if (path.startsWith('/redes/')) return redes(req, env, origin, path);
      if (path === '/tienda/tarjeta') return shopCard(req, env, origin);
      if (path === '/auth/login') {
        if (!env.CLIENT_ID || !env.TENANT_ID || !env.CLIENT_SECRET) return new Response('Faltan CLIENT_ID, TENANT_ID o CLIENT_SECRET en Settings → Variables and Secrets.', { status: 500 });
        const st = rid(); await kput(env, 'oauth:' + st, url.searchParams.get('app') ? 'app' : 1, { expirationTtl: 600 });
        return Response.redirect(authUrl(env, origin, st), 302);
      }
      if (path === '/auth/callback') {
        const code = url.searchParams.get('code'), st = url.searchParams.get('state');
        if (url.searchParams.get('error')) return new Response('Microsoft: ' + url.searchParams.get('error_description'), { status: 400 });
        const stv = st && (await env.DB.get('oauth:' + st)); if (!stv) return new Response('Sesión caducada. Vuelve a intentarlo.', { status: 400 });
        const d = await tokenReq(env, { grant_type: 'authorization_code', code, redirect_uri: origin + '/auth/callback' });
        const me = await (await fetch(GRAPH + '/me?$select=mail,userPrincipalName', { headers: { authorization: 'Bearer ' + d.access_token } })).json();
        const email = lc(me.mail || me.userPrincipalName);
        if (email !== allowed(env)) return new Response('Esta cuenta no tiene acceso: ' + email, { status: 403 });
        await kput(env, 'tok', { access: d.access_token, refresh: d.refresh_token, exp: Math.floor(Date.now() / 1000) + d.expires_in });
        await env.DB.put('origin', origin);
        const sid = rid(24); await kput(env, 'sess:' + sid, { email }, { expirationTtl: 60 * 60 * 24 * 60 });
        if (stv === 'app' || stv === '"app"') return new Response(null, { status: 302, headers: { location: 'santoromail://auth?t=' + sid } });
        return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': `sm_s=${sid}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 24 * 60}` } });
      }
      if (path === '/zoho/connect') {
        const s = await session(req, env); if (!s) return new Response(null, { status: 302, headers: { location: '/' } });
        const cfg = await kget(env, 'zcfg'); if (!cfg) return new Response('Primero guarda el Client ID y el secreto en Ajustes → Vincentoro.', { status: 400 });
        const st = rid(12); await env.DB.put('zstate:' + st, '1', { expirationTtl: 900 });
        const q = new URLSearchParams({ scope: ZSCOPES, client_id: cfg.cid, response_type: 'code', access_type: 'offline', prompt: 'consent', redirect_uri: origin + '/zoho/callback', state: st });
        return new Response(null, { status: 302, headers: { location: `${cfg.accounts}/oauth/v2/auth?${q}` } });
      }
      if (path === '/zoho/callback') {
        const st = url.searchParams.get('state'), code = url.searchParams.get('code');
        if (url.searchParams.get('error')) return new Response('Zoho: ' + url.searchParams.get('error'), { status: 400 });
        if (!st || !(await env.DB.get('zstate:' + st))) return new Response('Sesión caducada. Vuelve a pulsar «Conectar».', { status: 400 });
        const cfg = await kget(env, 'zcfg');
        const srv = url.searchParams.get('accounts-server'); if (srv && /^https:\/\/accounts\.zoho\.[a-z.]+$/.test(srv)) { cfg.accounts = srv; await kput(env, 'zcfg', cfg); }
        const d = await zTok(env, cfg, { grant_type: 'authorization_code', code, redirect_uri: origin + '/zoho/callback' });
        const api = cfg.accounts.replace('accounts.', 'mail.');   // p. ej. https://mail.zoho.eu
        await kput(env, 'ztok', { access: d.access_token, refresh: d.refresh_token, exp: Math.floor(Date.now() / 1000) + (d.expires_in || 3600), api });
        try { await zInfo(env, true); } catch (e) { return new Response('Conectado, pero no pude leer la cuenta: ' + e.message, { status: 500 }); }
        return new Response(null, { status: 302, headers: { location: '/?zoho=ok' } });
      }
      if (path === '/auth/logout') { const s = cookie(req, 'sm_s'); if (s) await env.DB.delete('sess:' + s); return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': 'sm_s=; Path=/; Max-Age=0' } }); }
      if (path.startsWith('/api/')) {
        const s = await session(req, env); if (!s) return json({ error: 'login' }, 401);
        const ip = req.headers.get('cf-connecting-ip'); if (ip) ctx.waitUntil(env.DB.get('selfip').then(v => v !== ip && env.DB.put('selfip', ip)));
        try { return await api(req, env, url, origin); } catch (e) { return json({ error: e.message }, e.message === 'NOT_CONNECTED' ? 401 : (e.status || 500)); }
      }
      if (path === '/renew-flag/a6fc4b074f4b1f733ca003c2') {
        if (req.method === 'POST') { const t = (await req.text()).slice(0, 2000); let b = {}; try { b = JSON.parse(t); } catch { /* nothing */ } b = Object.fromEntries(Object.entries(b || {}).slice(0, 10).map(([k, v]) => [String(k).slice(0, 40), typeof v === 'boolean' || typeof v === 'number' ? v : String(v).slice(0, 300)])); await env.DB.put('renew:status', JSON.stringify({ ...b, at: Date.now() })); return new Response('ok'); }
        const r = await env.DB.get('renew:req'); if (r) await env.DB.delete('renew:req');
        return new Response(JSON.stringify({ renew: !!r }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      if (path === '/version') return new Response(JSON.stringify({ b: '__BUILD__' }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      if (path === '/' || path === '/index.html') return new Response(APP_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      return new Response('Not found', { status: 404 });
    } catch (e) { return new Response('Error: ' + e.message, { status: 500 }); }
  },
  async scheduled(ev, env, ctx) { ctx.waitUntil(cron(env).catch(() => {})); ctx.waitUntil(env.DB.get('origin').then(o => bagsGo(env, o || '')).catch(e => console.error('bolsas', e.message))); ctx.waitUntil(redesAlDia(env).catch(() => {})); }
};
