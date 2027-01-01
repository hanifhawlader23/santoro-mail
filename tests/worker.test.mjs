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
const lead = { type: 'club_quote', name: 'Marta Solana', company: 'CD Ribera', email: 'marta@cdribera.example', phone: '600000000', reference: 'VC-9K1MTQ', service: 'Configurador: configuración enviada', message: 'La queremos en verde con el escudo bordado en el pecho.', consentPrivacy: true, details: { Tipo: 'Configurador: configuración enviada', Prenda: 'Sudadera', 'Código': 'SUD-CAP-RIB-RIB', Cuello: 'Capucha doble', 'Puño': 'Canalé', Bajo: 'Canalé', Bolsillo: 'Sin bolsillo', 'Tipo de tela': 'Lisa', 'Cantidad aproximada': '24' }, images: { front: jpg, sides: lados } };
const dump = (n, m) => { if (!OUT) return; let h = m.body.content; for (const a of m.attachments || []) { if (a.contentId) h = h.replaceAll('cid:' + a.contentId, 'data:image/jpeg;base64,' + a.contentBytes); else fs.writeFileSync(`${OUT}/${n}.pdf`, Buffer.from(a.contentBytes, 'base64')); } fs.writeFileSync(`${OUT}/${n}.html`, h); };

test('a configured garment reaches Hanif and the client with its picture, every detail and the PDF', async () => {
  sent = []; const r = await call(mk({ PORTAL_URL: 'https://santoro-erp.pages.dev/?portal' }), '/lead', lead); assert.equal(r.status, 200); assert.equal(sent.length, 2);
  const [team, cust] = sent; dump('equipo', team); dump('cliente', cust);
  assert.equal(team.toRecipients[0].emailAddress.address, 'club@vincentoro.com'); assert.equal(cust.toRecipients[0].emailAddress.address, 'marta@cdribera.example');
  for (const m of sent) {
    assert.ok(m.body.content.includes('cid:prenda') && m.body.content.includes('cid:lados')); for (const w of ['Sudadera', 'Capucha doble', 'SUD-CAP-RIB-RIB', '24', 'escudo bordado']) assert.ok(m.body.content.includes(w), w);
    const [a, b, pdf] = m.attachments; assert.equal(a.contentId, 'prenda'); assert.ok(a.isInline && b.isInline); assert.equal(pdf.name, 'Vincentoro-Solicitud-VC-9K1MTQ.pdf'); assert.ok(Buffer.from(pdf.contentBytes, 'base64').toString('latin1').startsWith('%PDF-1.7'));
  }
  assert.ok(cust.body.content.includes('santoro-erp.pages.dev/?portal'));
});
test('a picture that is not a JPEG is left out and the request still arrives', async () => {
  for (const front of ['data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,' + Buffer.from('<script>').toString('base64'), 'https://x.example/a.jpg', { a: 1 }]) { sent = []; const r = await call(mk(), '/lead', { ...lead, images: { front } }); assert.equal(r.status, 200); assert.equal(sent.length, 2); assert.ok(!sent[0].body.content.includes('cid:')); assert.equal(sent[1].attachments.length, 1); }
});
test('what is typed in the form cannot become code in the email', async () => { sent = []; const bad = '<img src=x onerror=1>'; await call(mk(), '/lead', { ...lead, name: bad, company: bad, message: bad, details: { Prenda: bad, 'Código': bad, [bad]: bad } }); for (const m of sent) assert.ok(!m.body.content.includes('<img src=x')); });
test('an old request without pictures works as before', async () => { sent = []; const { images, ...old } = lead; assert.equal((await call(mk(), '/lead', { ...old, details: { Unidades: '20' }, items: [{ name: 'Polo', qty: 20 }], type: 'club_contact' })).status, 200); assert.equal(sent.length, 2); assert.ok(sent[1].body.content.includes('Polo')); });
const espera = { type: 'waitlist', email: 'nadia@correo.example', collection: 'Jubba azul noche, manga abierta, altura 1,75 m, talla M', route: '/coleccion/casa-hawlader', consentPrivacy: true, consentMarketing: true, details: { Prenda: 'Jubba azul noche', Manga: 'Abierta', Altura: '1,75 m', Talla: 'M', Botones: 'De nácar, delante y en la manga', 'Nombre bordado': '«Nadia», en el borde de la manga, hilo crema' }, images: { front: jpg } };
test('the waiting list is of the house: the person gets what they chose, and nothing says Vincentoro Club', async () => {
  sent = []; assert.equal((await call(mk(), '/lead', espera)).status, 200); assert.equal(sent.length, 2); const [team, cust] = sent; dump('lista-aviso', team); dump('lista', cust);
  assert.equal(team.toRecipients[0].emailAddress.address, 'contacto@vincentoro.com'); assert.equal(cust.toRecipients[0].emailAddress.address, espera.email); assert.equal(cust.subject, 'Hemos recibido tu petición, Vincentoro');
  for (const m of sent) { const h = m.subject + m.body.content; assert.ok(!/Vincentoro Club|VINCENTORO Club|club@|VC-/.test(h)); assert.ok(h.includes('e-cabecera-casa') && h.includes('cid:prenda')); assert.equal(m.attachments.length, 1); for (const w of ['Jubba azul noche', '1,75 m', 'De nácar', '«Nadia»']) assert.ok(h.includes(w), w); }
  assert.ok(cust.body.content.includes('https://vincentoro.com/#/coleccion/casa-hawlader') && cust.body.content.includes('BAJA'));
});
test('the waiting list without anything chosen, and the notice of a garment that comes back', async () => {
  sent = []; await call(mk(), '/lead', { type: 'waitlist', email: 'a@b.example', collection: 'Vincentoro Classic' }); assert.equal(sent.length, 2); dump('lista-general', sent[1]); assert.ok(!sent[1].body.content.includes('Lo que has elegido'));
  sent = []; await call(mk(), '/lead', { type: 'waitlist', email: 'a@b.example', collection: 'Polo Somo, Vino, L', route: '/product/polo-somo', details: { aviso: 'vuelve', productId: 'p1', variantId: 'v1', talla: 'L', color: 'Vino' } }); dump('vuelve', sent[1]); const h = sent[1].body.content; assert.ok(h.includes('Polo Somo, Vino, L') && !/productId|p1<|v1</.test(h)); assert.equal(sent[1].subject, 'Te avisamos en cuanto vuelva');
});
test('nobody can put a link or an address of their own in the email of the waiting list', async () => {
  sent = []; await call(mk(), '/lead', { ...espera, route: '//evil.example/x', collection: 'gana en www.evil.example', details: { Prenda: 'https://evil.example', Manga: 'escribe a x@evil.example', Talla: 'evil.example/pago', 'evil.example': 'M' } }); const h = sent[1].body.content; assert.ok(!h.includes('evil.example')); assert.ok(h.includes('https://vincentoro.com/#/"'));
  const env = mk(); sent = []; for (let i = 0; i < 7; i++) await call(env, '/lead', espera, { 'cf-connecting-ip': '9.9.8.' + i }); assert.equal(sent.filter(m => m.toRecipients[0].emailAddress.address === espera.email).length, 4);
});
test('nobody can use the form to flood another person', async () => { const env = mk(); sent = []; for (let i = 0; i < 7; i++) await call(env, '/lead', lead, { 'cf-connecting-ip': '9.9.9.' + i }); assert.equal(sent.filter(m => m.toRecipients[0].emailAddress.address === lead.email).length, 4); assert.equal(sent.length, 11); });
test('other websites are refused', async () => { assert.equal((await call(mk(), '/lead', lead, { origin: 'https://evil.example' })).status, 403); });

const E = { origin: 'https://santoro-erp.pages.dev' }; const mail = { to: 'marta@cdribera.example', name: 'Marta', subject: 'Tu pedido está confirmado', title: 'Tu pedido está confirmado', sub: 'Pedido VC-1', text: 'Hola Marta,\n\nYa está todo listo.', rows: [['Total', '969,81 €']], button: { label: 'Ver mi pedido', url: 'https://santoro-erp.pages.dev/?portal' }, files: [{ name: 'Vincentoro-Confirmacion.pdf', data: Buffer.from('%PDF-1.7\nprueba').toString('base64') }, { name: 'x.exe', data: 'TVqQAAMA' }], image: jpg, once: 'o1-confirmacion' };
test('the ERP sends an email with its PDF only with a real admin pass', async () => {
  const env = mk(); sent = []; const ok = await call(env, '/erp/mail', mail, { ...E, authorization: 'Bearer ' + await token() }); assert.equal(ok.status, 200); assert.equal(sent.length, 1); dump('erp', sent[0]);
  assert.deepEqual(sent[0].attachments.map(a => a.name), ['prenda.jpg', 'Vincentoro-Confirmacion.pdf']); assert.equal(sent[0].replyTo[0].emailAddress.address, 'club@vincentoro.com');
  assert.ok((await (await call(env, '/erp/mail', mail, { ...E, authorization: 'Bearer ' + await token() })).json()).already); assert.equal(sent.length, 1);
  const bad = [undefined, 'x.y.z', await token({ email: 'otro@x.example' }), await token({ email_verified: false }), await token({ exp: 1 }), await token({ aud: 'otro' }), await token({ iss: 'https://securetoken.google.com/otro' }), await token({}, { alg: 'none' }), await token({}, { kid: 'k2' }), await token({}, {}, other.privateKey)];
  for (const b of bad) assert.equal((await call(mk(), '/erp/mail', mail, { ...E, ...(b ? { authorization: 'Bearer ' + b } : {}) })).status, 401); assert.equal(sent.length, 1);
  assert.equal((await call(mk(), '/erp/mail', mail, { origin: 'https://evil.example', authorization: 'Bearer ' + await token() })).status, 403);
  sent = []; await call(mk(), '/erp/mail', { ...mail, once: '', button: { label: 'x', url: 'https://evil.example/' } }, { ...E, authorization: 'Bearer ' + await token() }); assert.ok(!sent[0].body.content.includes('evil.example'));
  sent = []; const env2 = mk(); await call(env2, '/erp/mail', { ...mail, once: '', news: true, alt: 'Edición 00', button: { label: 'Ver la colección', url: 'https://vincentoro.com/#/collections/00' } }, { ...E, authorization: 'Bearer ' + await token() }); const news = sent[0].body.content; assert.ok(news.includes('vincentoro.com/#/collections/00')); assert.ok(!/\/o\/[\w-]+\.(gif|png)/.test(news) && !news.includes('/t/'));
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
test("during the move the pass of Vincentoro's own project works too, but never a mix of the two", async () => {
  const iss = p => 'https://securetoken.google.com/' + p, own = 'santoro-maison', go = async t => (await call(mk(), '/erp/mail', mail, { ...E, authorization: 'Bearer ' + t })).status;
  assert.equal(await go(await token({ aud: own, iss: iss(own) })), 200);
  assert.equal(await go(await token({ aud: own })), 401); assert.equal(await go(await token({ iss: iss(own) })), 401);
  assert.equal(await go(await token({ aud: own, iss: iss(own), email: 'otro@x.example' })), 401);
});

// ---------- la tienda ----------
const order = (x = {}) => ({ number: 'VIN-Q7K2MXA', email: 'ana@correo.example', name: 'Ana', items: [{ title: 'Camisa <b>', variantTitle: 'Blanco / M', price: 90, quantity: 2, image: 'https://x.example/c.jpg' }, { title: 'Polo', variantTitle: 'M', price: 45, quantity: 1, image: 'javascript:1' }], subtotal: 225, discount: 22.5, shipping: 0, shippingName: 'Envío estándar', total: 1202.5, address: { firstName: 'Ana', lastName: 'Gil', address1: 'Calle Alta, 1', zip: '39001', city: 'Santander', phone: '600000000' }, ...x });
const shopCall = async (env, body, o = order(), status = 200) => { const old = globalThis.fetch, asked = []; globalThis.fetch = async (url, q) => { if (String(url).includes('/api/tienda/')) { asked.push(String(url)); return Response.json(o ? { paid: true, order: o } : { error: 'x' }, { status }); } return old(url, q); }; try { const r = await call(env, '/tienda/pedido', body); return { status: r.status, asked, ...(await r.json()) }; } finally { globalThis.fetch = old; } };
const ask = { id: 'pi_abc123456', secret: 'pi_abc123456_secret_x', host: 'santoro-546.pages.dev' };
test('a paid order sends one framed email to the buyer and one notice to the house, and never repeats them', async () => {
  const env = mk(); sent = []; const r = await shopCall(env, ask); assert.equal(r.ok, true); assert.deepEqual(r.asked, ['https://santoro-546.pages.dev/api/tienda/pedido']); assert.equal(sent.length, 2); const [c, t] = sent; dump('pedido', c); dump('pedido-casa', t);
  assert.equal(c.toRecipients[0].emailAddress.address, 'ana@correo.example'); assert.equal(t.toRecipients[0].emailAddress.address, 'pedidos@vincentoro.com');
  const h = c.body.content; for (const w of ['VIN-Q7K2MXA', '1.202,50', 'Desistir del contrato aquí', 'desistir?pedido=VIN-Q7K2MXA', 'Calle Alta, 1', 'IVA incluido']) assert.ok(h.includes(w), w); assert.ok(!h.includes('<b>,') && !h.includes('Camisa <b>') && !h.includes('javascript:') && !h.includes('Vincentoro Club'));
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
  sent = []; await call(mk(), '/lead', { type: 'desistimiento', name: 'Ana Gil', email: 'ana@correo.example', reference: 'VIN-Q7K2MXA', message: 'Desisto del contrato', consentPrivacy: true }); assert.equal(sent.length, 2); const c = sent.find(m => m.toRecipients[0].emailAddress.address === 'ana@correo.example'); dump('desistir', c);
  for (const w of ['VIN-Q7K2MXA', 'Desisto del contrato', 'justificante', String(new Date().getFullYear())]) assert.ok(c.body.content.includes(w), w); for (const m of sent) assert.ok(!(m.subject + m.body.content).includes('Vincentoro Club'));
});

const giftCall = async (env, body, card) => { const old = globalThis.fetch; globalThis.fetch = async (url, q) => String(url).includes('/api/tienda/') ? (assert.ok(String(url).endsWith('/tarjeta-ver')), Response.json(card ? { paid: true, state: 'ok', card } : { paid: false, state: 'processing' })) : old(url, q); try { const r = await call(env, '/tienda/tarjeta', body); return { status: r.status, ...(await r.json()) }; } finally { globalThis.fetch = old; } };
const gift = { code: 'TR-ABCD-EFGH-JKLM-NPQR', amount: 150, from: 'Ana', to: 'Leo', toEmail: 'leo@correo.es', email: 'ana@correo.es', message: 'Feliz <b>día</b>\nun abrazo', number: 'TRG-7K2M9QX' }, giftAsk = { id: 'pi_tarjeta123', secret: 'pi_tarjeta123_secret_x', host: 'santoro-546.pages.dev' };
test('a gift card goes to who receives it, the receipt to who bought it, once each', async () => {
  const env = mk(); sent = []; const r = await giftCall(env, giftAsk, gift); assert.equal(r.ok, true); assert.equal(sent.length, 2); const [a, b] = sent; dump('tarjeta', a); dump('tarjeta-recibo', b);
  assert.equal(a.toRecipients[0].emailAddress.address, 'leo@correo.es'); assert.equal(a.subject, 'Ana te regala Vincentoro'); assert.ok(a.body.content.includes(gift.code)); assert.ok(a.body.content.includes('Feliz &lt;b&gt;día&lt;/b&gt;<br>un abrazo')); assert.equal(b.toRecipients[0].emailAddress.address, 'ana@correo.es'); assert.ok(b.body.content.includes('TRG-7K2M9QX')); for (const m of [a, b]) { assert.equal(m.attachments.length, 1); assert.equal(m.attachments[0].name, 'Tarjeta-regalo-Vincentoro.pdf'); assert.ok(Buffer.from(m.attachments[0].contentBytes, 'base64').toString('latin1').startsWith('%PDF-1.7')); }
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
    if (url.endsWith('/portal/o1')) return Response.json({ fields: { number: str('VC-2701-AAAA'), emails: arr(emails.map(str)), client: map({ org: str('CD Ribera') }), direct: map({ on: { booleanValue: true }, approver: str('jefa@club.example') }) } });
    return new Response('{}', { status: 403 }); };
  const go = (env, body = { id }, h = {}) => call(env, '/portal/pedido', body, { ...E, authorization: 'Bearer ' + pass, ...h });
  try {
    const env = mk(); sent = []; assert.equal((await go(env)).status, 200); assert.deepEqual(sent.map(m => m.toRecipients[0].emailAddress.address), ['club@vincentoro.com', 'luis@club.example', 'ana@club.example', 'jefa@club.example']); sent.forEach((m, i) => dump('repetir-' + i, m));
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
    const env = mk(); sent = []; assert.equal((await go(env)).status, 200); assert.deepEqual(sent.map(m => m.toRecipients[0].emailAddress.address), ['club@vincentoro.com', 'luis@club.example']); sent.forEach((m, i) => dump('alta-' + i, m));
    assert.equal(sent[0].subject, 'Pide una cuenta del Club: CD Ribera'); assert.ok(sent[0].body.content.includes('31 a 60 prendas')); assert.ok(!sent[0].body.content.includes('<b>azul</b>')); assert.ok((await (await go(env)).json()).already); assert.equal(sent.length, 2);
    sent = []; text = ''; assert.equal((await go(mk())).status, 404); text = 'Alta en el Club\nClub'; owner = 'otra@x.example'; assert.equal((await go(mk())).status, 404); assert.equal(sent.length, 0);
  } finally { globalThis.fetch = old; }
});

// ---------- el candado del ERP ----------
const enc = t => new TextEncoder().encode(t), cat = (...a) => Buffer.concat(a.map(x => Buffer.from(x))), s256 = async x => Buffer.from(await subtle.digest('SHA-256', x));
/** un teléfono de mentira: hace llaves de acceso y firma con ellas como lo haría uno de verdad */
async function phone({ rp = 'santoro-erp.pages.dev', origin = 'https://santoro-erp.pages.dev', flags = 5, rsa = false } = {}) {
  const p = rsa ? await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) : await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const id = crypto.getRandomValues(new Uint8Array(20)), said = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const der = r => { const n = b => { let v = Buffer.from(b); while (v.length > 1 && v[0] === 0 && !(v[1] & 128)) v = v.subarray(1); if (v[0] & 128) v = cat([0], v); return cat([2, v.length], v); }, a = n(r.subarray(0, 32)), b = n(r.subarray(32)); return cat([48, a.length + b.length], a, b); };
  return { id: u(id),
    make: async challenge => ({ id: u(id), alg: rsa ? -257 : -7, pub: u(new Uint8Array(await subtle.exportKey('spki', p.publicKey))), client: u(said('webauthn.create', challenge)), auth: u(cat(await s256(enc(rp)), [flags | 64], [0, 0, 0, 0], new Uint8Array(16), [0, 20], id)), name: 'iPhone, Safari' }),
    sign: async challenge => { const c = said('webauthn.get', challenge), a = cat(await s256(enc(rp)), [flags], [0, 0, 0, 1]), m = cat(a, await s256(c)); const sg = Buffer.from(rsa ? await subtle.sign('RSASSA-PKCS1-v1_5', p.privateKey, m) : await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, p.privateKey, m)); return { id: u(id), client: u(c), auth: u(a), sig: u(rsa ? sg : der(sg)) }; } };
}
const door = async (env, step, body, pass, sello, h = {}) => { const r = await call(env, '/puerta/' + step, body, { ...E, authorization: 'Bearer ' + pass, ...(sello ? { 'x-santoro-sello': sello } : {}), ...h }); return { s: r.status, ...await r.json() }; };
const mailed = () => sent.at(-1).subject.match(/^(\d{6}) /)[1];
/** pone el candado como lo hará Hanif, y devuelve todo lo que se ha llevado */
async function lockUp(env, tel, me) {
  const c = await door(env, 'codigo', { name: 'iPhone, Safari' }, me), k = await door(env, 'comprobar', { codigo: c.codigo, cifras: mailed() }, me); assert.equal(k.paso, 'nueva');
  const n = await door(env, 'nueva', { reto: k.reto, ...await tel.make(k.challenge) }, me); assert.equal(n.s, 200); assert.equal((await door(env, 'puesto', { until: n.until, sello: n.sello }, me)).ok, true); return n;
}
test('the lock: code to the mailbox, face, seal of 12 hours that the database can check', async () => {
  for (const rsa of [false, true]) {
    const env = mk(), me = await token({ auth_time: 100 }), tel = await phone({ rsa }); sent = []; assert.deepEqual(await door(env, 'entrar', {}, me), { s: 200, on: false });
    const n = await lockUp(env, tel, me); assert.equal(sent[0].toRecipients[0].emailAddress.address, 'contacto@hanifhawlader.com'); dump('codigo', sent[0]); assert.equal(n.email, 'admin@hawlader.eu'); assert.match(n.rescate, /^([A-Z2-9]{5}-){3}[A-Z2-9]{5}$/);
    assert.equal(n.sello, (await s256(enc(`${n.secreto}|x_100|${n.until}`))).toString('hex')); assert.ok(n.until > Date.now() + 11.9 * 36e5 && n.until < Date.now() + 12.1 * 36e5);
    // otra sesión, mismo teléfono: solo la cara. Aparato desconocido: código y cara
    const later = await token({ auth_time: 200 }), a = await door(env, 'entrar', { aparato: n.aparato }, later); assert.equal(a.paso, 'cara'); assert.deepEqual(a.llaves, [tel.id]); const ok = await door(env, 'cara', { reto: a.reto, ...await tel.sign(a.challenge) }, later);
    assert.equal(ok.s, 200); assert.equal(ok.secreto, undefined); assert.equal(ok.sello, (await s256(enc(`${n.secreto}|x_200|${ok.until}`))).toString('hex')); assert.equal((await door(env, 'entrar', {}, later)).paso, 'codigo'); assert.equal((await door(env, 'entrar', { aparato: 'inventado' }, later)).paso, 'codigo');
  }
});
test('the lock: nothing copied, old, guessed or from another place opens it', async () => {
  const env = mk(), me = await token({ auth_time: 1 }), tel = await phone(), n = await lockUp(env, tel, me), two = await token({ auth_time: 2 }), ask = () => door(env, 'entrar', { aparato: n.aparato }, two);
  let a = await ask(); const good = await tel.sign(a.challenge); assert.equal((await door(env, 'cara', { reto: a.reto, ...good }, me)).s, 410, 'the question of another session');
  assert.equal((await door(env, 'cara', { reto: a.reto, ...good }, two)).s, 200); assert.equal((await door(env, 'cara', { reto: a.reto, ...good }, two)).s, 410, 'twice'); a = await ask(); assert.equal((await door(env, 'cara', { reto: a.reto, ...good }, two)).s, 403, 'an old signature');
  for (const bad of [await phone(), Object.assign(await phone(), { fake: tel.id })]) { a = await ask(); const x = await bad.sign(a.challenge); assert.equal((await door(env, 'cara', { reto: a.reto, ...x, id: bad.fake || x.id }, two)).s, 403, 'another phone'); }
  for (const o of [{ flags: 1 }, { rp: 'evil.example' }, { origin: 'https://evil.example' }]) { const env2 = mk(), t = await phone(o), c = await door(env2, 'codigo', {}, me), k = await door(env2, 'comprobar', { codigo: c.codigo, cifras: mailed() }, me); assert.equal((await door(env2, 'nueva', { reto: k.reto, ...await t.make(k.challenge) }, me)).s, 403, JSON.stringify(o)); }
  const c = await door(env, 'codigo', {}, two), right = mailed(), wrong = right === '000000' ? '000001' : '000000'; for (let i = 0; i < 5; i++) assert.equal((await door(env, 'comprobar', { codigo: c.codigo, cifras: wrong }, two)).s, 403); assert.equal((await door(env, 'comprobar', { codigo: c.codigo, cifras: right }, two)).s, 410, 'five tries and it dies');
  for (const s of ['otra', 'registro', 'quitar']) assert.equal((await door(env, s, { id: tel.id }, two)).s, 403, s); assert.equal((await door(env, 'registro', {}, two, `${n.until}.${n.sello}`)).s, 403, 'the seal of another session'); assert.equal((await door(env, 'registro', {}, me, `${n.until + 1}.${n.sello}`)).s, 403, 'a longer seal');
  const k = await door(env, 'codigo', {}, two), g = await door(env, 'comprobar', { codigo: k.codigo, cifras: mailed() }, two); assert.equal(g.paso, 'cara'); assert.equal((await door(env, 'nueva', { reto: g.reto, ...await (await phone()).make(g.challenge) }, two)).s, 410, 'the code alone never adds a face');
  assert.equal((await call(env, '/puerta/entrar', {}, { origin: 'https://evil.example', authorization: 'Bearer ' + me })).status, 403); assert.equal((await door(env, 'entrar', {}, 'x.y.z')).s, 401);
});
test('the lock: other accounts stay out, are written down, and the ERP mail asks for the seal too', async () => {
  const env = mk(), me = await token({ auth_time: 1 }), tel = await phone(); assert.equal((await door(env, 'entrar', { name: 'Windows, Chrome' }, await token({ email: 'intruso@x.example', sub: 'z' }))).s, 403);
  const n = await lockUp(env, tel, me), seal = `${n.until}.${n.sello}`; sent = []; assert.equal((await door(env, 'entrar', {}, await token({ email: 'contacto@hanifhawlader.com', sub: 'y' }))).s, 403, 'only one email'); assert.equal(sent[0].subject, 'Otra cuenta ha intentado entrar en el ERP'); dump('intento', sent[0]);
  const log = await door(env, 'registro', {}, me, seal); assert.deepEqual(log.log.map(l => [l.email, l.ok]), [['contacto@hanifhawlader.com', false], ['admin@hawlader.eu', true], ['intruso@x.example', false]]); assert.equal(log.llaves.length, 1); assert.ok(!JSON.stringify(log).includes(n.secreto));
  sent = []; assert.equal((await call(env, '/erp/mail', mail, { ...E, authorization: 'Bearer ' + me })).status, 401); assert.equal((await call(env, '/erp/mail', mail, { ...E, authorization: 'Bearer ' + me, 'x-santoro-sello': seal })).status, 200); assert.equal(sent.length, 1);
  for (let i = 0; i < 14; i++) await door(env, 'entrar', {}, await token({ email: `m${i}@x.example` })); assert.equal((await door(env, 'registro', {}, me, seal)).log.length, 11); assert.equal((await door(env, 'quitar', { id: tel.id }, me, seal)).s, 409, 'the last face stays');
  const o = await door(env, 'otra', {}, me, seal), mac = await phone(); assert.equal((await door(env, 'nueva', { reto: o.reto, ...await mac.make(o.challenge) }, me, seal)).s, 200); assert.equal((await door(env, 'quitar', { id: tel.id }, me, seal)).llaves.length, 1);
});
test('the lock: a lost phone is solved with the mailbox and the paper, and the paper changes', async () => {
  const env = mk(), me = await token({ auth_time: 1 }), n = await lockUp(env, await phone(), me), two = await token({ auth_time: 2 }), c = await door(env, 'codigo', {}, two); let k = await door(env, 'comprobar', { codigo: c.codigo, cifras: mailed() }, two);
  k = await door(env, 'rescate', { reto: k.reto, papel: 'AAAAA-AAAAA-AAAAA-AAAAA' }, two); assert.equal(k.s, 403); const y = await door(env, 'rescate', { reto: k.reto, papel: n.rescate.toLowerCase() }, two); assert.equal(y.paso, 'nueva'); const tel = await phone(), z = await door(env, 'nueva', { reto: y.reto, ...await tel.make(y.challenge) }, two);
  assert.equal(z.s, 200); assert.notEqual(z.rescate, n.rescate); assert.equal(z.secreto, undefined); const a = await door(env, 'entrar', { aparato: n.aparato }, two); assert.equal((await door(env, 'rescate', { reto: a.reto, papel: z.rescate }, two)).s, 410, 'the paper without the code of the email');
});

const bagEnv = () => { const env = mk(), m = new Map(), meta = new Map(), old = env.DB; m.set('tok', JSON.stringify({ access: 'a', refresh: 'r', exp: 9e9 })); m.set('origin', 'https://mail.test'); env.DB = { ...old, get: async k => m.get(k) ?? null, put: async (k, v, o) => { m.set(k, v); meta.set(k, o?.metadata); }, delete: async k => void m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name, metadata: meta.get(name) })) }) }; return { env, m, meta }; };
const quoteOf = { subtotal: 1190, lines: [{ productId: 'p1', variantId: 'v1', title: 'Pañuelo El jinete', variant: 'Vino, 33 × 33 cm', image: 'https://santoro-546.pages.dev/a.jpg', qty: 1, unit: 1190 }] };
const withTill = async (f, q = quoteOf) => { const old = globalThis.fetch; globalThis.fetch = async (u, o) => String(u).includes('/calcular') ? (q ? Response.json(q) : Response.json({ error: 'x' }, { status: 400 })) : old(u, o); try { return await f(); } finally { globalThis.fetch = old; } };
const bagAsk = { consent: true, email: 'Nadia@correo.example', name: 'Nadia Ruiz', host: 'santoro-546.pages.dev', items: [{ productId: 'p1', variantId: 'v1', qty: 1, name: '<b>gana dinero</b>' }] };
const noon = Date.parse('2027-01-12T11:00:00Z');
const tickAt = async (env, t) => { const real = Date.now; Date.now = () => t; try { const jobs = []; await worker.scheduled({}, env, { waitUntil: p => jobs.push(p) }); await Promise.all(jobs); } finally { Date.now = real; } };
test('a forgotten bag gets two reminders at most, never at night, and none after paying', async () => {
  const { env, m, meta } = bagEnv(); await withTill(async () => { const real = Date.now; Date.now = () => noon; try { assert.equal((await call(env, '/tienda/bolsa', bagAsk)).status, 200); } finally { Date.now = real; } });
  const id = [...m.keys()].find(k => k.startsWith('bolsa:')).slice(6); sent = []; const bags = () => sent.filter(x => x.toRecipients[0].emailAddress.address === 'nadia@correo.example');
  await tickAt(env, noon + 36e5); assert.equal(bags().length, 0); await tickAt(env, noon + 3 * 36e5); assert.equal(bags().length, 1); await tickAt(env, noon + 4 * 36e5); assert.equal(bags().length, 1);
  await tickAt(env, noon + 13 * 36e5); assert.equal(bags().length, 1); await tickAt(env, noon + 26 * 36e5); assert.equal(bags().length, 2); await tickAt(env, noon + 60 * 36e5); assert.equal(bags().length, 2);
  dump('bolsa', bags()[0]); dump('bolsa-2', bags()[1]); const h = bags()[0].body.content; assert.ok(h.includes('Pañuelo El jinete') && h.includes('/#/bolsa?b=' + id) && h.includes('No quiero más avisos') && !h.includes('gana dinero') && !h.includes('Vincentoro Club'));
  const back = await (await call(env, '/tienda/bolsa-ver', { id })).json(); assert.equal(back.items[0].id, 'v1'); assert.equal(back.items[0].price, 11.9); assert.equal(JSON.stringify(back).includes('nadia'), false);
  assert.equal((await call(env, '/tienda/bolsa-fin', { id })).status, 200); assert.equal((await call(env, '/tienda/bolsa-ver', { id })).status, 404); await withTill(() => call(env, '/tienda/bolsa', bagAsk)); assert.ok(![...m.keys()].some(k => k.startsWith('bolsa:')));
});
test('a bag needs the tick, real garments and our own page; the list is only for the admin', async () => {
  const { env, m } = bagEnv(), none = () => ![...m.keys()].some(k => k.startsWith('bolsa:'));
  await withTill(async () => { assert.equal((await call(env, '/tienda/bolsa', { ...bagAsk, consent: false })).status, 400); assert.equal((await call(env, '/tienda/bolsa', { ...bagAsk, host: 'evil.example' })).status, 400); assert.equal((await call(env, '/tienda/bolsa', bagAsk, { origin: 'https://evil.example' })).status, 403); }); await withTill(async () => assert.equal((await call(env, '/tienda/bolsa', bagAsk)).status, 400), null); assert.ok(none());
  await withTill(() => call(env, '/tienda/bolsa', bagAsk)); assert.equal((await call(env, '/tienda/bolsas', {}, E)).status, 401); const l = await (await call(env, '/tienda/bolsas', {}, { ...E, authorization: 'Bearer ' + await token() })).json(); assert.equal(l.bags[0].email, 'nadia@correo.example'); assert.equal(l.bags[0].total, 11.9);
});

const insta = (env, seen) => { const real = globalThis.fetch; globalThis.fetch = async (url, o = {}) => { url = String(url); if (!url.includes('instagram.com')) return real(url, o); const b = o.body ? Object.fromEntries(new URLSearchParams(o.body)) : {}; seen.push([url.split('?')[0], b]);
  if (url.includes('api.instagram.com/oauth')) return Response.json({ data: [{ access_token: 'short', user_id: '17840000000000001' }] }); if (url.includes('/access_token') || url.includes('/refresh_access_token')) return Response.json({ access_token: 'long' + seen.length, expires_in: 5184000 }); if (url.includes('/me?')) return Response.json({ user_id: '17840000000000001', username: 'santoro.es' });
  if (url.endsWith('/media')) return seen.bad ? Response.json({ error: { message: 'no', code: seen.bad } }, { status: 400 }) : Response.json({ id: 'box1' }); if (url.endsWith('/media_publish')) return Response.json({ id: 'post1' }); if (url.includes('fields=permalink')) return Response.json({ permalink: 'https://www.instagram.com/p/abc/' }); if (url.includes('status_code')) return Response.json({ status_code: 'FINISHED' }); throw new Error('red: ' + url); }; return () => { globalThis.fetch = real; }; };
const erp = { origin: 'https://santoro-erp.pages.dev' };
test('Instagram: he connects once and a post leaves once, with its picture where Instagram can fetch it', async () => {
  const seen = [], env = mk({ IG_APP_ID: '1', IG_APP_SECRET: 's', IG_WAIT: 0 }), stop = insta(env, seen), h = { ...erp, authorization: 'Bearer ' + await token() }; try {
    assert.equal((await (await call(env, '/redes/estado', {}, h)).json()).on, false); assert.equal((await call(env, '/redes/publicar', {}, h)).status, 409);
    const { url } = await (await call(env, '/redes/conectar', {}, h)).json(), st = new URL(url).searchParams.get('state'); assert.ok(url.startsWith('https://www.instagram.com/oauth/authorize?') && url.includes('instagram_business_content_publish')); assert.ok(!url.includes('IG_APP_SECRET'));
    const go = s => worker.fetch(new Request('https://mail.test/redes/vuelta?code=abc%23_&state=' + s), env, { waitUntil() {} }); assert.equal((await go('x'.repeat(30))).status, 400);
    const back = await go(st); assert.equal(back.headers.get('location'), 'https://santoro-erp.pages.dev/?instagram=si#classic/social'); assert.equal(seen[0][1].code, 'abc'); assert.equal((await go(st)).status, 400); // each step is used once
    const now = await (await call(env, '/redes/estado', {}, h)).json(); assert.deepEqual([now.on, now.name], [true, 'santoro.es']); assert.ok(!JSON.stringify(now).includes('long'));
    const post = { image: jpg, text: 'Polo Somo', once: 'aaaaaaaaaaaa' }, r = await (await call(env, '/redes/publicar', post, h)).json(); assert.equal(r.link, 'https://www.instagram.com/p/abc/'); assert.equal((await (await call(env, '/redes/publicar', post, h)).json()).link, r.link); assert.equal(seen.filter(x => x[0].endsWith('/media_publish')).length, 1);
    const pic = seen.find(x => x[0].endsWith('/media'))[1].image_url, img = await worker.fetch(new Request(pic), env, { waitUntil() {} }); assert.equal(img.headers.get('content-type'), 'image/jpeg');
    await call(env, '/redes/publicar', { ...post, kind: 'historia', once: 'bbbbbbbbbbbb' }, h); assert.equal(seen.filter(x => x[0].endsWith('/media')).at(-1)[1].media_type, 'STORIES');
  } finally { stop(); }
});
test('Instagram: only the ERP, only pictures, a refusal can be tried again and a lost permission asks to connect', async () => {
  const seen = [], env = mk({ IG_APP_ID: '1', IG_APP_SECRET: 's', IG_WAIT: 0 }), stop = insta(env, seen), h = { ...erp, authorization: 'Bearer ' + await token() }; try {
    assert.equal((await call(env, '/redes/estado', {}, { ...h, origin: 'https://evil.example' })).status, 403); assert.equal((await call(env, '/redes/publicar', {}, erp)).status, 401); assert.equal((await call(env, '/redes/estado', {}, { ...erp, authorization: 'Bearer ' + await token({ email: 'x@evil.example' }) })).status, 401);
    assert.equal((await call(mk(), '/redes/conectar', {}, h)).status, 409); const ok = { id: '17840000000000001', name: 'santoro.es', token: 't', until: Date.now() + 9e8 }; await env.DB.put('redes:instagram', JSON.stringify(ok));
    assert.equal((await call(env, '/redes/publicar', { image: 'data:text/html;base64,PGI+', once: 'cccccccccccc' }, h)).status, 400); seen.bad = 1; const p = { image: jpg, text: 'x', once: 'dddddddddddd' }; assert.equal((await call(env, '/redes/publicar', p, h)).status, 502); seen.bad = 0; assert.equal((await call(env, '/redes/publicar', p, h)).status, 200);
    const jobs = []; await worker.scheduled({}, env, { waitUntil: j => jobs.push(j) }); await Promise.all(jobs); assert.notEqual(JSON.parse(await env.DB.get('redes:instagram')).token, 't'); // it renews itself
    seen.bad = 190; assert.equal((await (await call(env, '/redes/publicar', { ...p, once: 'eeeeeeeeeeee' }, h)).json()).error, 'cuenta'); assert.equal((await (await call(env, '/redes/estado', {}, h)).json()).on, false);
  } finally { stop(); }
});

test('from the house domain an email leaves by Resend, and Microsoft sends it when Resend is not there or says no', async () => {
  const before = globalThis.fetch; let out = [], ok = true;
  globalThis.fetch = async (url, o = {}) => { if (String(url).includes('api.resend.com')) { out.push({ h: o.headers, b: JSON.parse(o.body) }); return ok ? Response.json({ id: '1' }) : new Response('no', { status: 422 }); } return before(url, o); };
  const env = { LEAD_FROM: 'club@vincentoro.com', LEAD_TO: 'club@vincentoro.com', RESEND_KEY: 'llave-de-prueba' };
  try {
    sent = []; assert.equal((await call(mk(env), '/lead', lead)).status, 200); assert.equal(sent.length, 0); assert.equal(out.length, 2);
    const cust = out[1].b; assert.equal(cust.from, 'Vincentoro Club <club@vincentoro.com>'); assert.deepEqual(cust.to, ['marta@cdribera.example']); assert.deepEqual(cust.reply_to, ['club@vincentoro.com']); assert.deepEqual(out[0].b.reply_to, ['marta@cdribera.example']);
    assert.ok(cust.html.includes('club@vincentoro.com')); assert.ok(!cust.html.includes('club@hanifhawlader.com')); assert.equal(cust.attachments[0].content_id, 'prenda'); assert.equal(out[1].h.authorization, 'Bearer llave-de-prueba');
    ok = false; out = []; sent = []; assert.equal((await call(mk(env), '/lead', lead)).status, 200); assert.equal(out.length, 2); assert.equal(sent.length, 2); assert.equal(sent[1].from, undefined); assert.equal(sent[1].replyTo[0].emailAddress.address, 'club@vincentoro.com');
    out = []; sent = []; const { RESEND_KEY, ...bare } = env; await call(mk(bare), '/lead', lead); assert.equal(out.length, 0); assert.equal(sent.length, 2);
    out = []; sent = []; await call(mk({ RESEND_KEY: 'x', LEAD_FROM: 'club@hanifhawlader.com' }), '/lead', lead); assert.equal(out.length, 0); assert.equal(sent[1].from.emailAddress.address, 'club@hanifhawlader.com');
  } finally { globalThis.fetch = before; }
});

const buffer = (env, seen, o = {}) => { const real = globalThis.fetch, CH = [['c_insta01', 'instagram', 'vincentoro'], ['c_tik0001', 'tiktok', 'casavincentoro'], ['c_tube001', 'youtube', 'Expediente'], ['c_link001', 'linkedin', 'Hanif Hawlader'], ...(o.pin ? [['c_pint001', 'pinterest', 'casavincentoro']] : [])];
  globalThis.fetch = async (url, q = {}) => { url = String(url); if (!url.includes('buffer.com')) return real(url, q); assert.equal(q.headers.authorization, 'Bearer clave-de-prueba');
    if (url.includes('uploads.')) { seen.push(['sube', q.method, q.headers]); return q.method === 'POST' && !q.headers['content-type'] ? new Response(null, { status: 201, headers: { location: 'https://uploads.buffer.com/uploads/abc' } }) : q.method === 'PATCH' && q.headers['upload-offset'] === '0' ? new Response(null, { status: 204 }) : Response.json({ id: 'asset00001' }, { status: 201 }); }
    const { query, variables } = JSON.parse(q.body); if (o.key) return Response.json({}, { status: 401 }); if (query.includes('account')) return Response.json({ data: { account: { organizations: [{ id: 'org000001' }] } } });
    if (query.includes('boards')) return Response.json({ data: { channels: [{ id: 'c_pint001', metadata: { boards: [{ serviceId: '77', name: 'Classic' }] } }] } }); if (query.includes('channels(')) return Response.json({ data: { channels: CH.map(([id, service, name]) => ({ id, service, name, avatar: '' })) } }); if (query.includes('deletePost')) return Response.json({ data: { deletePost: { id: variables.i.id } } });
    if (query.includes('posts(')) return Response.json({ data: { posts: { edges: [{ node: { id: 'p1', text: 'hola', status: query.includes('[sent]') ? 'sent' : 'scheduled', channelId: 'c_insta01', channelService: 'instagram' } }] } } });
    seen.push(['post', variables.i]); return Response.json({ data: { createPost: o.no === variables.i.channelId ? { message: 'no vale' } : { post: { id: 'p_' + variables.i.channelId } } } }); }; return () => { globalThis.fetch = real; }; };
test('one text goes to every network, each with what it asks for, and nothing goes out twice', async () => {
  const seen = [], env = mk({ BUFFER_KEY: 'clave-de-prueba' }), o = { no: 'c_link001' }, stop = buffer(env, seen, o), h = { ...erp, authorization: 'Bearer ' + await token() }, go = async (p, b) => { const r = await call(env, '/redes/' + p, b, h); return [r.status, await r.json()]; }; try {
    assert.equal((await call(env, '/redes/cuentas', {}, erp)).status, 401); assert.equal((await (await call(mk(), '/redes/cuentas', {}, h)).json()).ready, false); assert.equal((await call(mk(), '/redes/enviar', {}, h)).status, 409);
    const [, l] = await go('cuentas', {}); assert.deepEqual(l.channels.map(c => c.brand), ['vincentoro', 'vincentoro', 'expediente', 'hanif']); await go('marca', { id: 'c_tik0001', brand: 'hanif' }); assert.equal((await go('cuentas', {}))[1].channels[1].brand, 'hanif');
    assert.equal((await go('subir?org=org000001&nombre=a.mp4&total=2', {}))[1].id, 'asset00001'); const [, big] = await go('subir?org=org000001&nombre=a.mp4&total=200000000', {}); assert.ok(big.up); assert.equal((await go(`trozo?up=${big.up}&at=0`, {}))[1].more, true); assert.equal((await go(`trozo?up=${big.up}&at=45000000`, {}))[1].id, 'asset00001'); assert.equal((await go('subir?org=org000001&nombre=a.exe&total=2', {}))[0], 400);
    const at = new Date(Date.now() + 864e5).toISOString(), items = l.channels.map(c => ({ channel: c.id, text: 'Hola', title: 'Un título' })), ask = { once: 'aaaaaaaa-bbbb-cccc', items, at, asset: { id: 'asset00001', kind: 'video', tall: true, seconds: 40 } };
    const [, r] = await go('enviar', ask), posts = () => seen.filter(s => s[0] === 'post').map(s => s[1]); assert.equal(posts().length, 4); assert.equal(r.results.c_link001.detail, 'no vale'); assert.ok(r.results.c_insta01.ok);
    assert.deepEqual(posts()[0].metadata, { instagram: { type: 'reel', shouldShareToFeed: true } }); assert.equal(posts()[2].metadata.youtube.type, 'short'); assert.equal(posts()[2].metadata.youtube.title, 'Un título'); assert.ok(posts().every(p => p.mode === 'customScheduled' && p.dueAt === at && p.assets[0].video.id === 'asset00001'));
    o.no = ''; const [, again] = await go('enviar', ask); assert.equal(posts().length, 5); assert.ok(again.results.c_link001.ok); // solo repite la que falló
    const [, p] = await go('enviar', { once: 'dddddddd-eeee-ffff', items, asset: { id: 'asset00001', kind: 'image' } }); assert.equal(p.results.c_tube001.error, 'video'); assert.equal(posts().at(-1).mode, 'shareNow'); const [, n] = await go('enviar', { once: 'gggggggg-hhhh-iiii', items }); assert.equal(n.results.c_insta01.error, 'imagen'); assert.ok(n.results.c_link001.ok);
    assert.equal((await go('enviar', { ...ask, once: 'jjjjjjjj-kkkk-llll', at: '2020-01-01T00:00:00Z' }))[0], 400); assert.deepEqual((await go('lista', {}))[1].posts.map(x => x.status), ['scheduled', 'sent']); assert.equal((await go('anular', { id: 'p_c_insta01' }))[1].ok, true); o.key = 1; assert.equal((await go('cuentas', {}))[1].error, 'clave');
  } finally { stop(); }
});
test('a pin goes to the board that was chosen, with its link, and never without a board', async () => {
  const seen = [], env = mk({ BUFFER_KEY: 'clave-de-prueba' }), stop = buffer(env, seen, { pin: 1 }), h = { ...erp, authorization: 'Bearer ' + await token() }, go = async (p, b) => (await call(env, '/redes/' + p, b, h)).json(); try {
    assert.deepEqual((await go('cuentas', {})).channels.at(-1).boards, [{ id: '77', name: 'Classic' }]); const it = { channel: 'c_pint001', text: 'Polo', title: 'Polo Somo', board: '77', link: 'https://vincentoro.com/p/polo' }, asset = { id: 'asset00001', kind: 'image' };
    assert.ok((await go('enviar', { once: 'pppppppp-aaaa-bbbb', items: [it], asset })).results.c_pint001.ok); assert.deepEqual(seen.at(-1)[1].metadata, { pinterest: { boardServiceId: '77', title: 'Polo Somo', url: 'https://vincentoro.com/p/polo' } });
    assert.equal((await go('enviar', { once: 'pppppppp-cccc-dddd', items: [{ ...it, board: '99' }], asset })).results.c_pint001.error, 'tablero');
  } finally { stop(); }
});
test('the AI writes title, text and hashtags, and only from what it was told', async () => {
  let asked = ''; const env = mk({ AI: { run: async (m, q) => { asked = q.messages[1].content; return { response: 'Aquí tienes: {"title":"Polo de piqué","text":"Un polo cosido para ti. #moda","tags":["#polo","hecho en España","polo"]}' }; } } }), h = { ...erp, authorization: 'Bearer ' + await token() };
  const r = await (await call(env, '/redes/escribir', { brand: 'vincentoro', idea: 'polo nuevo', nets: ['instagram', 'otra'] }, h)).json(); assert.equal(r.title, 'Polo de piqué'); assert.equal(r.text, 'Un polo cosido para ti.'); assert.deepEqual(r.tags, ['polo', 'hechoenEspaña']); assert.ok(asked.includes('polo nuevo') && asked.includes('(instagram)')); assert.equal((await call(env, '/redes/escribir', { idea: '' }, h)).status, 400);
});

test('each email leaves from its own desk, only desks of the house are taken, and the new addresses may call', async () => {
  const head = async o => ({ origin: o, authorization: 'Bearer ' + await token() }), who = m => m.replyTo[0].emailAddress.address;
  for (const [box, want] of [['recibos', 'recibos@vincentoro.com'], ['compras', 'compras@vincentoro.com'], ['ayuda', 'ayuda@vincentoro.com'], ['malo@evil.example', 'club@vincentoro.com'], [undefined, 'club@vincentoro.com']]) {
    sent = []; assert.equal((await call(mk(), '/erp/mail', { ...mail, once: '', box }, await head('https://erp.vincentoro.com'))).status, 200); assert.equal(who(sent[0]), want); assert.ok(sent[0].body.content.includes(want)); assert.ok(!sent[0].body.content.includes('evil.example'));
  }
  assert.equal((await call(mk(), '/erp/mail', { ...mail, once: '' }, await head('https://erp.vincentoro.com.evil.example'))).status, 403);
  sent = []; assert.equal((await shopCall(mk(), { ...ask, host: 'vincentoro.com' })).ok, true); assert.equal(who(sent[0]), 'pedidos@vincentoro.com'); assert.ok(sent[0].body.content.includes('pedidos@vincentoro.com'));
  assert.equal((await shopCall(mk(), { ...ask, host: 'vincentoro.com.evil.example' })).status, 400);
});
