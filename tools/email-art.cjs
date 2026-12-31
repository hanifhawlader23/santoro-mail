// Draws the pictures of the emails (frame with Vincentoro's corners, divider, small signs) with the same strokes as the PDFs.
// node tools/email-art.cjs   →  src/brand/e-*.png   (needs playwright and python3 with Pillow)
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process'), { chromium } = require('playwright');
const root = path.join(__dirname, '..'), W = '#5B1A2C', C = '#F7F5E9', VEIL = '#EDE9DB';
const b64 = f => fs.readFileSync(path.join(root, f)).toString('base64'), SS = 'data:image/png;base64,' + b64('src/brand/ss-wine.png'), RIDER = 'data:image/png;base64,' + b64('src/rider-wine.png');
const petal = (x, y, dx, dy, s, c = W) => { const at = (a, b) => `${(x + (dx * b - dy * a) * s).toFixed(2)} ${(y + (dy * b + dx * a) * s).toFixed(2)}`;
  return `<path fill="${c}" d="M${at(0, 30)}C${at(2, 24)} ${at(5, 21)} ${at(5, 16)}C${at(5, 13.2)} ${at(2.8, 11)} ${at(0, 11)}C${at(-2.8, 11)} ${at(-5, 13.2)} ${at(-5, 16)}C${at(-5, 21)} ${at(-2, 24)} ${at(0, 30)}Z"/>`; };
const dot = (x, y, r, c = W) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`;
const spark = (x, y, size, c = W) => { const s = size / 60; return [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => petal(x, y, a, b, s, c)).join('') + dot(x, y, 5.4 * s, c) + [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => dot(x + a * 15 * s, y + b * 15 * s, 3 * s, c)).join(''); };
const dia = (x, y, r, c = W) => `<path fill="${c}" d="M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z"/>`;
const line = (a, b, c, d, w, col = W) => `<path d="M${a} ${b}L${c} ${d}" stroke="${col}" stroke-width="${w}" stroke-linecap="butt"/>`;
const stroke = (d, w) => `<path d="${d}" fill="none" stroke="${W}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
/** one corner: monogram, two arms and their volutes. k = size, fx / fy = length of each arm */
function corner(cx, cy, dx, dy, k, fx, fy) {
  const at = (a, b) => [cx + dx * a * k, cy + dy * b * k]; let o = `<image href="${SS}" x="${at(13, 13)[0] - 10.5 * k}" y="${at(13, 13)[1] - 9.5 * k}" width="${21 * k}" height="${19 * k}"/>`;
  for (const flip of [false, true]) {
    const q = (a, b) => (flip ? at(b, a) : at(a, b)), p = (a, b) => q(a, b).map(n => n.toFixed(2)).join(' '), to = flip ? [0, dy] : [dx, 0], far = flip ? fy : fx;
    const [x1, y1] = q(31, 0), [x2, y2] = q(far, 0); o += line(x1, y1, x2, y2, 1.5) + petal(...q(far + 1, 0), ...to, .42 * k);
    if (far > 98) o += stroke(`M${p(34, 4.6)}L${p(80, 4.6)}C${p(91, 4.6)} ${p(95, 9)} ${p(93.5, 13.6)}C${p(92, 18)} ${p(85.4, 18)} ${p(84.6, 13.6)}C${p(84.2, 11)} ${p(87.4, 9.6)} ${p(88.8, 11.8)}`, .9) + dot(...q(88.4, 13), 1.25 * k) + petal(...q(56, 14), ...to, .3 * k) + dia(...q(75, 11), 1.6 * k);
    o += stroke(`M${p(31, 0)}C${p(31, 9)} ${p(36, 13)} ${p(44, 13.2)}C${p(53, 13.4)} ${p(57, 20)} ${p(52.6, 24.4)}C${p(48.6, 28.2)} ${p(42.4, 24.6)} ${p(44.8, 20)}`, .9) + dot(...q(45.6, 21.4), 1.25 * k);
  }
  return o + spark(...at(35, 35), 12 * k);
}
const M = 18, K = 1.08, X = 600;
/** the fine line between the arms, that opens around a spark */
const mid = y => line(M + 137 * K, y, X / 2 - 17, y, .8) + line(X / 2 + 17, y, X - M - 137 * K, y, .8) + spark(X / 2, y, 15) + dia(X / 2 - 17, y, 1.7) + dia(X / 2 + 17, y, 1.7);
function veil(H, dy, cy) { let o = ''; for (const [cx, dx] of [[0, 1], [X, -1]]) for (let r = 0; r < 5; r++) for (let q = 0; q < 6; q++) { const px = 42 + q * 27, py = 42 + r * 27; if (px + py > 205 || py > H - 8 || (Math.min(px, py) < 54 && Math.max(px, py) < 130) || (px < 74 && py < 74)) continue; const x = cx + dx * px, y = cy + dy * py; if ((r + q) % 2) o += spark(x, y, 12, VEIL); if (px + py < 190) o += dia(x + dx * 13.5, y + dy * 13.5, 1.6, VEIL); } return o; }
const svg = (w, h, inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`;
const TOP = 206, BOT = 104;
const head = club => svg(X, TOP, veil(TOP, 1, 0) + corner(M, M, 1, 1, K, 118, 118) + corner(X - M, M, -1, 1, K, 118, 118) + mid(M)
  + [M, X - M].map(x => line(x, M + 137 * K, x, TOP, .8) + dia(x, M + 137 * K, 1.7)).join('')
  + `<image href="${RIDER}" x="251" y="42" width="98" height="91.9"/><text x="304.5" y="169" text-anchor="middle" font-family="EM" font-weight="600" font-size="29" letter-spacing="9" fill="${W}">VINCENTORO</text>`
  + (club ? `<text x="301.5" y="192" text-anchor="middle" font-family="EM" font-weight="500" font-size="16" letter-spacing="3" fill="${W}">Club</text>` : ''));
const foot = svg(X, BOT, corner(M, BOT - M, 1, -1, K, 118, 64) + corner(X - M, BOT - M, -1, -1, K, 118, 64) + mid(BOT - M) + [M, X - M].map(x => line(x, 0, x, BOT - M - 72 * K, .8) + dia(x, BOT - M - 73 * K, 1.7)).join(''));
const ART = {
  'e-cabecera': [X, TOP, head(true)], 'e-cabecera-casa': [X, TOP, head(false)], 'e-pie': [X, BOT, foot],
  'e-regla': [520, 20, svg(520, 20, line(4, 10, 243, 10, .9) + line(277, 10, 516, 10, .9) + dia(3, 10, 1.9) + dia(517, 10, 1.9) + dia(243, 10, 1.9) + dia(277, 10, 1.9) + spark(260, 10, 18))],
};
(async () => {
  const br = await chromium.launch(), pg = await br.newPage({ viewport: { width: 620, height: 260 }, deviceScaleFactor: 2 }), out = path.join(root, 'src/brand');
  const face = (w, f) => `@font-face{font-family:EM;font-weight:${w};src:url(data:font/ttf;base64,${b64('apple/Resources/Fonts/' + f)})}`;
  for (const [n, [w, h, s]] of Object.entries(ART)) {
    await pg.setContent(`<style>${face(600, 'ElMessiri-SemiBold.ttf')}${face(500, 'ElMessiri-Medium.ttf')}body{margin:0}svg{display:block}</style>${s}`); await pg.evaluate(() => document.fonts.ready);
    await pg.screenshot({ path: `${out}/${n}.png`, clip: { x: 0, y: 0, width: w, height: h }, omitBackground: true });
  }
  await br.close();
  execFileSync('python3', ['-c', "import sys\nfrom PIL import Image\nfor f in sys.argv[1:]:\n im=Image.open(f).convert('RGBA'); im.quantize(48,method=Image.Quantize.FASTOCTREE).save(f,optimize=True)", ...Object.keys(ART).map(n => `${out}/${n}.png`)]);
})();
