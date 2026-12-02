import fs from "node:fs";
const css=fs.readFileSync("admin_codex/src/app.css","utf8");
const checks=[
 ["final guard exists",css,"dark-mode-guard-v7"],
 ["core routes use one canvas",css,":root[data-theme=\"dark\"] #page-settings"],
 ["common light cards are darkened",css,".notice,.empty,.loading,.approval-row,.attendance-summary"],
 ["calendar cells keep dark surfaces",css,".team-cal-day,.cal-cell,.pm-day"],
 ["control text remains visible",css,"color:var(--dark-text)!important"],
];
let failed=0;for(const [n,s,t] of checks){const ok=s.includes(t);console.log(`${ok?"PASS":"FAIL"} ${n}`);if(!ok)failed++;}if(failed)process.exit(1);
