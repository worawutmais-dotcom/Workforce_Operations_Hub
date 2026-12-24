import fs from 'node:fs';

const css = fs.readFileSync(new URL('../admin_codex/src/app.css', import.meta.url), 'utf8');
const required = [
  'Cross-console readability contract',
  '--ui-text:var(--c-ink)',
  '--ui-secondary:#48647e',
  '--ui-success:#08704e',
  '.page table thead th',
  '.page table tbody td',
  '.page .btn{min-height:32px;font-size:14px',
  '#page-dashboard .cc-work .tc-pill{font-size:13px!important}',
  '#page-dashboard .cc-summary-tiles .cc-stat small{color:#071824!important}',
  '#page-dashboard .wq-copy span{color:#314a61!important}',
  '#page-owner .pm-person small',
  '#page-people .pc-status-grid small',
  '#page-settings .settings-command-card b{color:var(--c-navy)',
  'Settings compact policy desk',
  '#page-settings .settings-policy-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:18px!important',
  '#page-settings .policy-brief-main{min-height:52px!important',
  'Typography option 2 — Operations Modern',
  '--font-sans:"Anuphan"',
  '--font-mono:"IBM Plex Mono"',
  'font-variant-numeric:tabular-nums slashed-zero',
  '@media(max-width:760px)',
  'Team-first dashboard hierarchy',
  'Operations-first dashboard final pass',
  'cc-metric-strip',
  'cc-team-primary',
  'cc-summary-rail',
  'Server health control — option 6',
  'Unified admin surface',
  '.system-status',
  '.system-health-dot',
  'grid-template-columns:minmax(0,1.8fr) minmax(280px,.92fr)',
  'width:38px!important;height:38px!important',
  'padding:15px 16px 15px 70px!important',
  'Adaptive desktop canvas contract',
  '#page-people .employee-table-wrap{min-height:0!important}',
  '.bvn-route,.ledger-dashboard,.hr-command-center,.owner-time-workspace{max-width:none!important}',
  '#page-settings .settings-workspace{max-width:none!important}',
];

// Owner 2026-12-24: customer could not read the small text. Nothing under 13px, and no page shrink.
const tiny = css.match(/(?<!style\*=")font-size:\s*1[0-2](?:\.\d+)?px/g) || [];
if (tiny.length || /#(?:app|modal)[^{}]*\{[^}]*\bzoom:/.test(css)) {
  console.error(`ADMIN_READABILITY_CONTRACT=FAIL text under 13px or page zoom: ${tiny.slice(0, 5)}`);
  process.exit(1);
}

const missing = required.filter((token) => !css.includes(token));
if (missing.length) {
  console.error(`ADMIN_READABILITY_CONTRACT=FAIL missing: ${missing.join(', ')}`);
  process.exit(1);
}
console.log('ADMIN_READABILITY_CONTRACT=PASS');
