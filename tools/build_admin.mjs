// Build the single deployed admin console file from its split sources.
//
//   admin_codex/src/index.template.html  (shell with CSS/JS markers)
//   admin_codex/src/app.css              (the <style> contents)
//   admin_codex/src/app.js               (the <script> contents)
//        -> admin_codex/index.html        (self-contained, byte-for-byte)
//
// admin_codex/index.html is a BUILD ARTIFACT. Edit the src/ files, then run
// `node tools/build_admin.mjs`. Never hand-edit index.html — the freshness
// guard (tools/admin_build_fresh_test.mjs) fails if it drifts from src.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = new URL('../admin_codex/', import.meta.url);
const CSS_MARKER = '/*__BVN_APP_CSS__*/';
const JS_MARKER = '/*__BVN_APP_JS__*/';

export function buildAdminHtml() {
  const template = fs.readFileSync(new URL('src/index.template.html', root), 'utf8');
  const css = fs.readFileSync(new URL('src/app.css', root), 'utf8');
  const asset = path => fs.readFileSync(new URL('assets/' + path, root)).toString('base64');
  const fonts = [400, 700].flatMap(weight => ['latin','thai'].map(lang => {
    const data = asset(`sarabun/sarabun-${lang}-${weight}-normal.woff2`);
    const range = lang === 'thai' ? 'U+0E00-0E7F,U+25CC' : 'U+0000-0DFF,U+2000-206F,U+20AC,U+2212';
    return `@font-face{font-family:Sarabun;font-weight:${weight};src:url(data:font/woff2;base64,${data}) format("woff2");unicode-range:${range}}`;
  })).join('');
  const js = fs.readFileSync(new URL('src/app.js', root), 'utf8')
    .replace('__PPP_PRINT_LOGO__', asset('ppp-company-logo.jpg'))
    .replace('__PPP_PRINT_FONTS__', fonts);
  if (!template.includes(CSS_MARKER) || !template.includes(JS_MARKER)) {
    throw new Error('template is missing a CSS/JS marker');
  }
  // Function replacers so `$` sequences in css/js are inserted literally.
  const html = template.replace(CSS_MARKER, () => css).replace(JS_MARKER, () => js);
  return withCsp(html);
}

// Content-Security-Policy (audit 2026-12-21). GitHub Pages cannot send
// headers, so the policy is a <meta> tag. Every inline <script> is allowed by
// its SHA-256 hash only; inline event handlers and injected scripts are
// blocked. Styles stay 'unsafe-inline' (style attributes are used widely and
// cannot run code).
const CSP_MARKER = '<!--__BVN_CSP__-->';
export function withCsp(html) {
  if (!html.includes(CSP_MARKER)) throw new Error('template is missing the CSP marker');
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m => `'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
  const policy = [
    "default-src 'self'",
    `script-src ${hashes.join(' ')} https://cdn.jsdelivr.net https://unpkg.com`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://nominatim.openstreetmap.org https://script.google.com https://script.googleusercontent.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-src 'none'",
    "worker-src 'self' blob:",
  ].join('; ');
  return html.replace(CSP_MARKER, () => `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
}

// Run directly (not when imported by the freshness test).
if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const out = buildAdminHtml();
  fs.writeFileSync(new URL('index.html', root), out);
  console.log(`built admin_codex/index.html (${out.length} bytes)`);
}
