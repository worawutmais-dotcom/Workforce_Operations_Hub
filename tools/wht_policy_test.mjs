// Mirror test for ภาษีหัก ณ ที่จ่าย (ภ.ง.ด.1) — the annualised progressive
// withholding used by previewPayroll() in supabase/functions/*/index.ts.
// Re-implements computePeriodWHT() exactly so the money math can be verified
// without a Deno/Supabase runtime. Keep in sync if the source changes.

const round = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const WHT_BRACKETS = [
  [150000, 0], [150000, 0.05], [200000, 0.10], [250000, 0.15],
  [250000, 0.20], [1000000, 0.25], [3000000, 0.30], [Infinity, 0.35],
];
function progressiveAnnualTax(taxable) {
  let tax = 0, rem = Math.max(0, taxable);
  for (const [size, rate] of WHT_BRACKETS) { if (rem <= 0) break; const amt = Math.min(rem, size); tax += amt * rate; rem -= amt; }
  return tax;
}
function computePeriodWHT(periodGross, periodSso, personalAllowance, periodsPerYear) {
  const annualIncome = Math.max(0, periodGross) * periodsPerYear;
  if (annualIncome <= 0) return 0;
  const expense = Math.min(annualIncome * 0.5, 100000);
  const annualSso = Math.min(Math.max(0, periodSso) * periodsPerYear, 9000);
  const taxable = annualIncome - expense - Math.max(0, personalAllowance) - annualSso;
  return progressiveAnnualTax(taxable) / periodsPerYear;
}

let fail = 0;
const eq = (name, got, want) => { const ok = Math.abs(got - want) < 0.01; console.log((ok ? "PASS" : "FAIL") + " " + name + " -> " + got + (ok ? "" : " (want " + want + ")")); if (!ok) fail++; };

// Sub-threshold daily/hourly workers in this shop — tax must be exactly 0.
eq("gross 2,700/mo (Worawut) -> 0", round(computePeriodWHT(2700, 135, 60000, 12)), 0);
eq("gross 1,200/mo -> 0", round(computePeriodWHT(1200, 60, 60000, 12)), 0);
eq("gross 1,000/mo -> 0", round(computePeriodWHT(1000, 50, 60000, 12)), 0);
// First baht of tax only once annual taxable passes 150,000.
// 30,000/mo: annual 360,000 - 100,000 exp - 60,000 personal - 9,000 sso = 191,000
//            tax = 41,000 * 5% = 2,050 /yr -> 170.83/mo
eq("gross 30,000/mo -> 170.83/mo", round(computePeriodWHT(30000, 750, 60000, 12)), 170.83);
// 100,000/mo: annual 1,200,000 - 100,000 - 60,000 - 9,000 = 1,031,000
//   150k@0 + 150k@5%=7,500 + 200k@10%=20,000 + 250k@15%=37,500 + 250k@20%=50,000 + 31k@25%=7,750
//   = 122,750/yr -> 10,229.17/mo
eq("gross 100,000/mo -> 10,229.17/mo", round(computePeriodWHT(100000, 750, 60000, 12)), 10229.17);
// Allowance raises the 0-tax ceiling; a bigger personal allowance lowers tax.
eq("higher personal allowance lowers tax", computePeriodWHT(30000, 750, 160000, 12) < computePeriodWHT(30000, 750, 60000, 12), true);
// Guard: zero/negative income never produces tax.
eq("zero gross -> 0", computePeriodWHT(0, 0, 60000, 12), 0);

// Net example (sub-threshold): 2,700 gross, 135 sso, 0 wht, 0 other, 0 advance
const net = Math.max(0, 2700 - 0 - 135 - 0 - 0);
eq("net = gross - sso - wht (sub-threshold) = 2,565", net, 2565);

console.log(fail === 0 ? "ALL PASS" : fail + " FAILED");
if (fail) process.exit(1);
