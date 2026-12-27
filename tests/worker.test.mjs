// node --test "tests/*.test.mjs"   (sin red: Microsoft y Google están simulados)
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sm-')), 'w.mjs'); fs.copyFileSync(new URL('../worker.js', import.meta.url), tmp);
const worker = (await import(tmp)).default; const OUT = process.env.OUT;
const { subtle } = globalThis.crypto; const pair = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']); const other = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' }; const u = b => Buffer.from(b).toString('base64url');
const token = async (over = {}, head = {}, key = pair.privateKey) => { const t = Math.floor(Date.now() / 1000); const a = u(JSON.stringify({ alg: 'RS256', kid: 'k1', ...head })) + '.' + u(JSON.stringify({ aud: 'gen-lang-client-0690156638', iss: 'https://securetoken.google.com/gen-lang-client-0690156638', sub: 'x', iat: t, exp: t + 600, email: 'admin@hawlader.eu', email_verified: true, ...over })); return a + '.' + u(await subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(a))); };
let sent = [];
globalThis.fetch = async (url, o = {}) => { url = String(url); if (url.includes('graph.microsoft.com')) { sent.push(JSON.parse(o.body).message); return new Response(null, { status: 202 }); } if (url.includes('googleapis.com/service_accounts')) return Response.json({ keys: [jwk] }); throw new Error('red: ' + url); };
const mk = (extra = {}) => { const m = new Map([['tok', JSON.stringify({ access: 'a', refresh: 'r', exp: 9e9 })]]); return { DB: { get: async k => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), delete: async k => void m.delete(k), getWithMetadata: async () => null }, ...extra }; };
const call = async (env, p, body, h = {}) => { const jobs = []; const r = await worker.fetch(new Request('https://mail.test' + p, { method: 'POST', body: JSON.stringify(body), headers: { origin: 'https://santoro-la-maison.vercel.app', 'cf-connecting-ip': '1.1.1.1', ...h } }), env, { waitUntil: j => jobs.push(j) }); await Promise.all(jobs); return r; };
const jpg = 'data:image/jpeg;base64,' + fs.readFileSync(new URL('./prenda.jpg', import.meta.url)).toString('base64');
const lados = 'data:image/jpeg;base64,' + fs.readFileSync(new URL('./lados.jpg', import.meta.url)).toString('base64');
const lead = { type: 'club_quote', name: 'Marta Solana', company: 'CD Ribera', email: 'marta@cdribera.example', phone: '600000000', reference: 'SC-9K1MTQ', service: 'Configurador: configuración enviada', message: 'La queremos en verde con el escudo bordado en el pecho.', consentPrivacy: true, details: { Tipo: 'Configurador: configuración enviada', Prenda: 'Sudadera', 'Código': 'SUD-CAP-RIB-RIB', Cuello: 'Capucha doble', 'Puño': 'Canalé', Bajo: 'Canalé', Bolsillo: 'Sin bolsillo', 'Tipo de tela': 'Lisa', 'Cantidad aproximada': '24' }, images: { front: jpg, sides: lados } };
const dump = (n, m) => { if (!OUT) return; let h = m.body.content; for (const a of m.attachments || []) { if (a.contentId) h = h.replaceAll('cid:' + a.contentId, 'data:image/jpeg;base64,' + a.contentBytes); else fs.writeFileSync(`${OUT}/${n}.pdf`, Buffer.from(a.contentBytes, 'base64')); } fs.writeFileSync(`${OUT}/${n}.html`, h); };

test('a configured garment reaches Hanif and the client with its picture, every detail and the PDF', async () => {
  sent = []; const r = await call(mk({ PORTAL_URL: 'https://santoro-erp.pages.dev/?portal' }), '/lead', lead); assert.equal(r.status, 200); assert.equal(sent.length, 2);
  const [team, cust] = sent; dump('equipo', team); dump('cliente', cust);
  assert.equal(team.toRecipients[0].emailAddress.address, 'club@hanifhawlader.com'); assert.equal(cust.toRecipients[0].emailAddress.address, 'marta@cdribera.example');
  for (const m of sent) {
    assert.ok(m.body.content.includes('cid:prenda') && m.body.content.includes('cid:lados')); for (const w of ['Sudadera', 'Capucha doble', 'SUD-CAP-RIB-RIB', '24', 'escudo bordado']) assert.ok(m.body.content.includes(w), w);
    const [a, b, pdf] = m.attachments; assert.equal(a.contentId, 'prenda'); assert.ok(a.isInline && b.isInline); assert.equal(pdf.name, 'Santoro-Solicitud-SC-9K1MTQ.pdf'); assert.ok(Buffer.from(pdf.contentBytes, 'base64').toString('latin1').startsWith('%PDF-1.7'));
  }
  assert.ok(cust.body.content.includes('santoro-erp.pages.dev/?portal'));
});
test('a picture that is not a JPEG is left out and the request still arrives', async () => {
  for (const front of ['data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,' + Buffer.from('<script>').toString('base64'), 'https://x.example/a.jpg', { a: 1 }]) { sent = []; const r = await call(mk(), '/lead', { ...lead, images: { front } }); assert.equal(r.status, 200); assert.equal(sent.length, 2); assert.ok(!sent[0].body.content.includes('cid:')); assert.equal(sent[1].attachments.length, 1); }
});
test('what is typed in the form cannot become code in the email', async () => { sent = []; const bad = '<img src=x onerror=1>'; await call(mk(), '/lead', { ...lead, name: bad, company: bad, message: bad, details: { Prenda: bad, 'Código': bad, [bad]: bad } }); for (const m of sent) assert.ok(!m.body.content.includes('<img src=x')); });
test('an old request without pictures works as before', async () => { sent = []; const { images, ...old } = lead; assert.equal((await call(mk(), '/lead', { ...old, details: { Unidades: '20' }, items: [{ name: 'Polo', qty: 20 }], type: 'club_contact' })).status, 200); assert.equal(sent.length, 2); assert.ok(sent[1].body.content.includes('Polo')); });
const espera = { type: 'waitlist', email: 'nadia@correo.example', collection: 'Jubba azul noche, manga abierta, altura 1,75 m, talla M', route: '/coleccion/casa-hawlader', consentPrivacy: true, consentMarketing: true, details: { Prenda: 'Jubba azul noche', Manga: 'Abierta', Altura: '1,75 m', Talla: 'M', Botones: 'De nácar, delante y en la manga', 'Nombre bordado': '«Nadia», en el borde de la manga, hilo crema' }, images: { front: jpg } };
test('the waiting list is of the house: the person gets what they chose, and nothing says Santoro Club', async () => {
  sent = []; assert.equal((await call(mk(), '/lead', espera)).status, 200); assert.equal(sent.length, 2); const [team, cust] = sent; dump('lista-aviso', team); dump('lista', cust);
  assert.equal(team.toRecipients[0].emailAddress.address, 'contacto@hanifhawlader.com'); assert.equal(cust.toRecipients[0].emailAddress.address, espera.email); assert.equal(cust.subject, 'Ya estás en la lista de Santoro');
  for (const m of sent) { const h = m.subject + m.body.content; assert.ok(!/Santoro Club|SANTORO Club|club@|SC-/.test(h)); assert.ok(h.includes('e-cabecera-casa') && h.includes('cid:prenda')); assert.equal(m.attachments.length, 1); for (const w of ['Jubba azul noche', '1,75 m', 'De nácar', '«Nadia»']) assert.ok(h.includes(w), w); }
  assert.ok(cust.body.content.includes('https://santoro-546.pages.dev/#/coleccion/casa-hawlader') && cust.body.content.includes('BAJA'));
});
test('the waiting list without anything chosen, and the notice of a garment that comes back', async () => {
  sent = []; await call(mk(), '/lead', { type: 'waitlist', email: 'a@b.example', collection: 'Santoro Classic' }); assert.equal(sent.length, 2); dump('lista-general', sent[1]); assert.ok(!sent[1].body.content.includes('Lo que has elegido'));
  sent = []; await call(mk(), '/lead', { type: 'waitlist', email: 'a@b.example', collection: 'Polo Somo, Vino, L', route: '/product/polo-somo', details: { aviso: 'vuelve', productId: 'p1', variantId: 'v1', talla: 'L', color: 'Vino' } }); dump('vuelve', sent[1]); const h = sent[1].body.content; assert.ok(h.includes('Polo Somo, Vino, L') && !/productId|p1<|v1</.test(h)); assert.equal(sent[1].subject, 'Te avisamos en cuanto vuelva');
});
test('nobody can put a link or an address of their own in the email of the waiting list', async () => {
  sent = []; await call(mk(), '/lead', { ...espera, route: '//evil.example/x', collection: 'gana en www.evil.example', details: { Prenda: 'https://evil.example', Manga: 'escribe a x@evil.example', Talla: 'evil.example/pago', 'evil.example': 'M' } }); const h = sent[1].body.content; assert.ok(!h.includes('evil.example')); assert.ok(h.includes('https://santoro-546.pages.dev/#/"'));
  const env = mk(); sent = []; for (let i = 0; i < 7; i++) await call(env, '/lead', espera, { 'cf-connecting-ip': '9.9.8.' + i }); assert.equal(sent.filter(m => m.toRecipients[0].emailAddress.address === espera.email).length, 4);
});
test('nobody can use the form to flood another person', async () => { const env = mk(); sent = []; for (let i = 0; i < 7; i++) await call(env, '/lead', lead, { 'cf-connecting-ip': '9.9.9.' + i }); assert.equal(sent.filter(m => m.toRecipients[0].emailAddress.address === lead.email).length, 4); assert.equal(sent.length, 11); });
test('other websites are refused', async () => { assert.equal((await call(mk(), '/lead', lead, { origin: 'https://evil.example' })).status, 403); });

const E = { origin: 'https://santoro-erp.pages.dev' }; const mail = { to: 'marta@cdribera.example', name: 'Marta', subject: 'Tu pedido está confirmado', title: 'Tu pedido está confirmado', sub: 'Pedido SC-1', text: 'Hola Marta,\n\nYa está todo listo.', rows: [['Total', '969,81 €']], button: { label: 'Ver mi pedido', url: 'https://santoro-erp.pages.dev/?portal' }, files: [{ name: 'Santoro-Confirmacion.pdf', data: Buffer.from('%PDF-1.7\nprueba').toString('base64') }, { name: 'x.exe', data: 'TVqQAAMA' }], image: jpg, once: 'o1-confirmacion' };
test('the ERP sends an email with its PDF only with a real admin pass', async () => {
  const env = mk(); sent = []; const ok = await call(env, '/erp/mail', mail, { ...E, authorization: 'Bearer ' + await token() }); assert.equal(ok.status, 200); assert.equal(sent.length, 1); dump('erp', sent[0]);
  assert.deepEqual(sent[0].attachments.map(a => a.name), ['prenda.jpg', 'Santoro-Confirmacion.pdf']); assert.equal(sent[0].from.emailAddress.address, 'club@hanifhawlader.com');
  assert.ok((await (await call(env, '/erp/mail', mail, { ...E, authorization: 'Bearer ' + await token() })).json()).already); assert.equal(sent.length, 1);
  const bad = [undefined, 'x.y.z', await token({ email: 'otro@x.example' }), await token({ email_verified: false }), await token({ exp: 1 }), await token({ aud: 'otro' }), await token({ iss: 'https://securetoken.google.com/otro' }), await token({}, { alg: 'none' }), await token({}, { kid: 'k2' }), await token({}, {}, other.privateKey)];
  for (const b of bad) assert.equal((await call(mk(), '/erp/mail', mail, { ...E, ...(b ? { authorization: 'Bearer ' + b } : {}) })).status, 401); assert.equal(sent.length, 1);
  assert.equal((await call(mk(), '/erp/mail', mail, { origin: 'https://evil.example', authorization: 'Bearer ' + await token() })).status, 403);
  sent = []; await call(mk(), '/erp/mail', { ...mail, once: '', button: { label: 'x', url: 'https://evil.example/' } }, { ...E, authorization: 'Bearer ' + await token() }); assert.ok(!sent[0].body.content.includes('evil.example'));
  sent = []; const env2 = mk(); await call(env2, '/erp/mail', { ...mail, once: '', news: true, alt: 'Edición 00', button: { label: 'Ver la colección', url: 'https://santoro-546.pages.dev/#/collections/00' } }, { ...E, authorization: 'Bearer ' + await token() }); const news = sent[0].body.content; assert.ok(news.includes('santoro-546.pages.dev/#/collections/00')); assert.ok(!/\/o\/[\w-]+\.(gif|png)/.test(news) && !news.includes('/t/'));
});

test('a reference of any length never hangs the PDF', () => {
  const src = fs.readFileSync(new URL('../src/santoro-pdf.js', import.meta.url), 'utf8');
  const pdf = new Function(src + ';return SANTORO_PDF')();
  const long = 'X'.repeat(3000);
  const b = pdf.requestPdf({ reference: long, name: long, email: 'a@b.example', garment: long, code: long, qty: long, specs: [['Cuello', long]], message: long });
  assert.ok(b.length > 1000);
});

test('the pictures inside an email are visible in his own mail app', async () => {
  const env = mk(); await env.DB.put('sess:abc', JSON.stringify({ email: 'x' })); const old = globalThis.fetch, asked = [];
  globalThis.fetch = async url => { url = String(url); asked.push(url); if (/attachments\/a1$/.test(url)) return Response.json({ id: 'a1', contentType: 'image/jpeg', contentId: 'prenda', contentBytes: 'QUJD' });
    if (url.includes('/attachments?')) return Response.json({ value: [{ id: 'a1', name: 'prenda.jpg', contentType: 'image/jpeg', size: 9, isInline: true }, { id: 'p1', name: 'x.pdf', contentType: 'application/pdf', size: 9, isInline: false }] });
    return Response.json({ id: 'm1', hasAttachments: true, from: { emailAddress: { address: 'a@b.es', name: 'A' } }, toRecipients: [], body: { content: '<p>Hola</p><img src="cid:prenda">' } }); };
  try { const r = await worker.fetch(new Request('https://mail.test/api/message/m1', { headers: { authorization: 'Bearer abc' } }), env, { waitUntil() {} }); const d = await r.json(); assert.ok(d.html.includes('src="data:image/jpeg;base64,QUJD"')); assert.deepEqual(d.atts.map(a => a.name), ['x.pdf']); }
  finally { globalThis.fetch = old; }
});
test('no email depends on spaces of the code: Outlook rewrites them', async () => { sent = []; await call(mk(), '/lead', { ...lead, message: 'uno\ndos' }); for (const m of sent) { assert.ok(!m.body.content.includes('pre-wrap')); assert.ok(m.body.content.includes('uno<br>dos')); assert.ok(!/604 ?376/.test(m.body.content)); } });
test("during the move the pass of Santoro's own project works too, but never a mix of the two", async () => {
  const iss = p => 'https://securetoken.google.com/' + p, own = 'santoro-maison', go = async t => (await call(mk(), '/erp/mail', mail, { ...E, authorization: 'Bearer ' + t })).status;
  assert.equal(await go(await token({ aud: own, iss: iss(own) })), 200);
  assert.equal(await go(await token({ aud: own })), 401); assert.equal(await go(await token({ iss: iss(own) })), 401);
  assert.equal(await go(await token({ aud: own, iss: iss(own), email: 'otro@x.example' })), 401);
});

// ---------- la tienda ----------
const order = (x = {}) => ({ number: 'SNT-Q7K2MXA', email: 'ana@correo.example', name: 'Ana', items: [{ title: 'Camisa <b>', variantTitle: 'Blanco / M', price: 90, quantity: 2, image: 'https://x.example/c.jpg' }, { title: 'Polo', variantTitle: 'M', price: 45, quantity: 1, image: 'javascript:1' }], subtotal: 225, discount: 22.5, shipping: 0, shippingName: 'Envío estándar', total: 1202.5, address: { firstName: 'Ana', lastName: 'Gil', address1: 'Calle Alta, 1', zip: '39001', city: 'Santander', phone: '600000000' }, ...x });
const shopCall = async (env, body, o = order(), status = 200) => { const old = globalThis.fetch, asked = []; globalThis.fetch = async (url, q) => { if (String(url).includes('/api/tienda/')) { asked.push(String(url)); return Response.json(o ? { paid: true, order: o } : { error: 'x' }, { status }); } return old(url, q); }; try { const r = await call(env, '/tienda/pedido', body); return { status: r.status, asked, ...(await r.json()) }; } finally { globalThis.fetch = old; } };
const ask = { id: 'pi_abc123456', secret: 'pi_abc123456_secret_x', host: 'santoro-546.pages.dev' };
test('a paid order sends one framed email to the buyer and one notice to the house, and never repeats them', async () => {
  const env = mk(); sent = []; const r = await shopCall(env, ask); assert.equal(r.ok, true); assert.deepEqual(r.asked, ['https://santoro-546.pages.dev/api/tienda/pedido']); assert.equal(sent.length, 2); const [c, t] = sent; dump('pedido', c); dump('pedido-casa', t);
  assert.equal(c.toRecipients[0].emailAddress.address, 'ana@correo.example'); assert.equal(t.toRecipients[0].emailAddress.address, 'contacto@hanifhawlader.com');
  const h = c.body.content; for (const w of ['SNT-Q7K2MXA', '1.202,50', 'Desistir del contrato aquí', 'desistir?pedido=SNT-Q7K2MXA', 'Calle Alta, 1', 'IVA incluido']) assert.ok(h.includes(w), w); assert.ok(!h.includes('<b>,') && !h.includes('Camisa <b>') && !h.includes('javascript:') && !h.includes('Santoro Club'));
  assert.ok((await shopCall(env, ask)).already); assert.equal(sent.length, 2);
});
test('a garment cut for one person arrives with all its measures and its name', async () => {
  sent = []; await shopCall(mk(), ask, order({ items: [{ title: 'Jubba', variantTitle: 'Azul noche, L, manga con puño, altura 1,82 m (largo 152 cm), botones de nácar delante y en la manga', embroideryInitials: '«Yusuf <i>», en el puño, hilo crema, letra clásica', price: 91.9, quantity: 1, image: 'https://santoro-546.pages.dev/assets/jubba/noche-puno.webp' }] }));
  const h = sent[0].body.content; dump('pedido-jubba', sent[0]); for (const w of ['botones de nácar delante y en la manga', 'bordado «Yusuf &lt;i&gt;», en el puño, hilo crema, letra clásica', '91,90']) assert.ok(h.includes(w), w);
});
test('nobody can use the shop email with an invented order or another till', async () => {
  sent = []; assert.equal((await shopCall(mk(), ask, null, 404)).status, 404);
  for (const b of [{ ...ask, host: 'evil.example' }, { ...ask, host: 'santoro-546.pages.dev.evil.example' }, { ...ask, host: 'evil.example/santoro-546.pages.dev' }, { ...ask, id: 'pi_../../x' }, { ...ask, secret: undefined }, {}]) { const r = await shopCall(mk(), b); assert.equal(r.status, 400); assert.equal(r.asked.length, 0); } assert.equal(sent.length, 0);
});
test('a withdrawal always gives a receipt with what was said, the day and the time', async () => {
  sent = []; await call(mk(), '/lead', { type: 'desistimiento', name: 'Ana Gil', email: 'ana@correo.example', reference: 'SNT-Q7K2MXA', message: 'Desisto del contrato', consentPrivacy: true }); assert.equal(sent.length, 2); const c = sent.find(m => m.toRecipients[0].emailAddress.address === 'ana@correo.example'); dump('desistir', c);
  for (const w of ['SNT-Q7K2MXA', 'Desisto del contrato', 'justificante', String(new Date().getFullYear())]) assert.ok(c.body.content.includes(w), w); for (const m of sent) assert.ok(!(m.subject + m.body.content).includes('Santoro Club'));
});

const giftCall = async (env, body, card) => { const old = globalThis.fetch; globalThis.fetch = async (url, q) => String(url).includes('/api/tienda/') ? (assert.ok(String(url).endsWith('/tarjeta-ver')), Response.json(card ? { paid: true, state: 'ok', card } : { paid: false, state: 'processing' })) : old(url, q); try { const r = await call(env, '/tienda/tarjeta', body); return { status: r.status, ...(await r.json()) }; } finally { globalThis.fetch = old; } };
const gift = { code: 'TR-ABCD-EFGH-JKLM-NPQR', amount: 150, from: 'Ana', to: 'Leo', toEmail: 'leo@correo.es', email: 'ana@correo.es', message: 'Feliz <b>día</b>\nun abrazo', number: 'TRG-7K2M9QX' }, giftAsk = { id: 'pi_tarjeta123', secret: 'pi_tarjeta123_secret_x', host: 'santoro-546.pages.dev' };
test('a gift card goes to who receives it, the receipt to who bought it, once each', async () => {
  const env = mk(); sent = []; const r = await giftCall(env, giftAsk, gift); assert.equal(r.ok, true); assert.equal(sent.length, 2); const [a, b] = sent; dump('tarjeta', a); dump('tarjeta-recibo', b);
  assert.equal(a.toRecipients[0].emailAddress.address, 'leo@correo.es'); assert.equal(a.subject, 'Ana te regala Santoro'); assert.ok(a.body.content.includes(gift.code)); assert.ok(a.body.content.includes('Feliz &lt;b&gt;día&lt;/b&gt;<br>un abrazo')); assert.equal(b.toRecipients[0].emailAddress.address, 'ana@correo.es'); assert.ok(b.body.content.includes('TRG-7K2M9QX')); for (const m of [a, b]) { assert.equal(m.attachments.length, 1); assert.equal(m.attachments[0].name, 'Tarjeta-regalo-Santoro.pdf'); assert.ok(Buffer.from(m.attachments[0].contentBytes, 'base64').toString('latin1').startsWith('%PDF-1.7')); }
  assert.equal((await giftCall(env, giftAsk, gift)).already, true); assert.equal(sent.length, 2);
});
test('a gift card given by hand is one email; unpaid or invented ones send nothing', async () => {
  sent = []; await giftCall(mk(), giftAsk, { ...gift, toEmail: '' }); assert.equal(sent.length, 1); assert.equal(sent[0].toRecipients[0].emailAddress.address, 'ana@correo.es');
  sent = []; assert.equal((await giftCall(mk(), giftAsk, null)).status, 404); assert.equal((await giftCall(mk(), { ...giftAsk, host: 'otra.com' }, gift)).status, 400); assert.equal((await giftCall(mk(), { ...giftAsk, id: 'tr_x' }, gift)).status, 400); assert.equal(sent.length, 0);
});
test('an order paid with a gift card says how much came from it', async () => {
  sent = []; const r = await shopCall(mk(), { id: 'tr_' + 'a'.repeat(48), secret: 'x', host: 'santoro-546.pages.dev' }, { ...order(), gift: 20 }); assert.equal(r.ok, true); assert.ok(sent[0].body.content.includes('Con tarjeta regalo'));
});

test('an order repeated in the portal tells Hanif, who asked, the main account and who has to confirm, once', async () => {
  const id = 'AbCdEf1234567890', str = v => ({ stringValue: v }), arr = l => ({ arrayValue: { values: l } }), map = f => ({ mapValue: { fields: f } }); const old = globalThis.fetch; let asked = [], type = 'repetir', emails = ['ana@club.example', 'luis@club.example', 'jefa@club.example'];
  const pass = await token({ email: 'luis@club.example' });
  globalThis.fetch = async (url, o = {}) => { url = String(url); if (!url.includes('firestore.googleapis.com')) return old(url, o); asked.push([url, o.headers.authorization]);
    if (url.endsWith('/portal_actions/' + id)) return Response.json({ fields: { type: str(type), email: str('luis@club.example'), orderId: str('o1'), text: str('<b>Logo</b> en la manga'), data: map({ change: { booleanValue: true }, units: { integerValue: '9' }, items: arr([map({ name: str('Camiseta'), sizes: map({ M: { integerValue: '12' }, L: { integerValue: '6' } }) })]) }) } });
    if (url.endsWith('/portal/o1')) return Response.json({ fields: { number: str('SC-2701-AAAA'), emails: arr(emails.map(str)), client: map({ org: str('CD Ribera') }), direct: map({ on: { booleanValue: true }, approver: str('jefa@club.example') }) } });
    return new Response('{}', { status: 403 }); };
  const go = (env, body = { id }, h = {}) => call(env, '/portal/pedido', body, { ...E, authorization: 'Bearer ' + pass, ...h });
  try {
    const env = mk(); sent = []; assert.equal((await go(env)).status, 200); assert.deepEqual(sent.map(m => m.toRecipients[0].emailAddress.address), ['club@hanifhawlader.com', 'luis@club.example', 'ana@club.example', 'jefa@club.example']); sent.forEach((m, i) => dump('repetir-' + i, m));
    for (const m of sent) { assert.ok(m.body.content.includes('12 de la M, 6 de la L') && m.body.content.includes('18 prendas')); assert.ok(!m.body.content.includes('<b>Logo</b>')); }
    assert.ok(sent[3].body.content.includes('Falta tu confirmación')); assert.ok(asked[0][1] === 'Bearer ' + pass && asked[0][0].includes('/databases/ai-studio-santoro-'));
    assert.ok((await (await go(env)).json()).already); assert.equal(sent.length, 4);
    sent = []; assert.equal((await go(mk(), { id: '../orders/o1' })).status, 400); assert.equal((await go(mk(), { id: 'zzzzzzzzzzzzzz' })).status, 404); assert.equal((await go(mk(), { id }, { authorization: 'Bearer x' })).status, 401); assert.equal((await go(mk(), { id }, { origin: 'https://evil.example' })).status, 403);
    type = 'mensaje'; assert.equal((await go(mk())).status, 404); type = 'repetir'; emails = ['otro@x.example']; assert.equal((await go(mk())).status, 404); assert.equal(sent.length, 0);
  } finally { globalThis.fetch = old; }
});

test('a club that asks for an account: Hanif hears about it, whoever asks gets a receipt, once, and ordinary details send nothing', async () => {
  const id = 'AltaAbCdEf12345678', str = v => ({ stringValue: v }), old = globalThis.fetch; let text = 'Alta en el Club\nClub\n31 a 60 prendas\nEquipación <b>azul</b>', owner = 'luis@club.example';
  const pass = await token({ email: 'luis@club.example' });
  globalThis.fetch = async (url, o = {}) => { url = String(url); if (!url.includes('firestore.googleapis.com')) return old(url, o); return url.endsWith('/portal_actions/' + id) ? Response.json({ fields: { type: str('datos'), email: str(owner), orderId: str('perfil'), text: str(text), data: { mapValue: { fields: { name: str('Luis'), org: str('CD Ribera'), phone: str('600') } } } } }) : new Response('{}', { status: 403 }); };
  const go = env => call(env, '/portal/pedido', { id }, { ...E, authorization: 'Bearer ' + pass });
  try {
    const env = mk(); sent = []; assert.equal((await go(env)).status, 200); assert.deepEqual(sent.map(m => m.toRecipients[0].emailAddress.address), ['club@hanifhawlader.com', 'luis@club.example']); sent.forEach((m, i) => dump('alta-' + i, m));
    assert.equal(sent[0].subject, 'Pide una cuenta del Club: CD Ribera'); assert.ok(sent[0].body.content.includes('31 a 60 prendas')); assert.ok(!sent[0].body.content.includes('<b>azul</b>')); assert.ok((await (await go(env)).json()).already); assert.equal(sent.length, 2);
    sent = []; text = ''; assert.equal((await go(mk())).status, 404); text = 'Alta en el Club\nClub'; owner = 'otra@x.example'; assert.equal((await go(mk())).status, 404); assert.equal(sent.length, 0);
  } finally { globalThis.fetch = old; }
});
