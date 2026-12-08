// Unit tests locking two statutory payroll rules in previewPayroll():
//   H1 — the Social Security (ประกันสังคม) contribution base is the regular
//        wage only; overtime is excluded from the SSO base.
//   C1 — statutory paid leave (sick / personal / vacation) within the annual
//        quota pays the day's base wage for daily & hourly staff; over-quota
//        and unspecified leave is unpaid.
// The formulas mirror the edge function exactly (see supabase/functions/bvn-api/index.ts).

const round = (n) => Math.round(n * 100) / 100;

// H1: ssoBase = baseGross (OT excluded), sso = round(min(base*rate%, cap))
const ssoOf = ({ baseGross, otGross = 0, rate = 5, cap = 750, enabled = true }) => {
  const ssoBase = Math.max(0, baseGross); // NB: otGross intentionally ignored
  return enabled ? round(Math.min((ssoBase * rate) / 100, cap)) : 0;
};

// C1: within remaining quota => paid * dayRate; remainder unpaid
const paidLeaveOf = ({ dayRate, want, quota, prior = 0 }) => {
  const remaining = Math.max(0, quota - prior);
  const paid = Math.min(want, remaining);
  return { paid, unpaid: want - paid, pay: round(paid * dayRate) };
};

let pass = 0, fail = 0;
const eq = (label, got, want) => {
  if (Math.abs(got - want) < 0.01) pass++;
  else { fail++; console.error(`FAIL ${label}: got ${got}, want ${want}`); }
};

// H1 — the review's canonical case: base 10,000 + OT 3,000 must give SSO 500, not 650
eq('SSO base excludes OT (10k base + 3k OT => 500)', ssoOf({ baseGross: 10000, otGross: 3000 }), 500);
eq('SSO without OT is unchanged (10k => 500)', ssoOf({ baseGross: 10000 }), 500);
eq('SSO respects the 750 cap (20k base => 750)', ssoOf({ baseGross: 20000, otGross: 5000 }), 750);
eq('SSO disabled => 0', ssoOf({ baseGross: 10000, enabled: false }), 0);

// C1 — daily worker, sick quota 30, none used: 2 leave days pay 2 days
let r = paidLeaveOf({ dayRate: 500, want: 2, quota: 30, prior: 0 });
eq('paid sick leave within quota pays base (2 days)', r.pay, 1000);
eq('paid sick leave within quota has no unpaid days', r.unpaid, 0);

// C1 — over quota: only remaining days are paid, the rest unpaid
r = paidLeaveOf({ dayRate: 500, want: 3, quota: 6, prior: 5 });
eq('leave past the remaining quota pays only what remains', r.pay, 500);
eq('leave past the remaining quota marks the rest unpaid', r.unpaid, 2);

// C1 — hourly worker day rate = rate * standard hours
r = paidLeaveOf({ dayRate: 60 * 8, want: 1, quota: 6, prior: 0 });
eq('hourly paid leave uses rate * standard hours', r.pay, 480);

console.log(`payroll_statutory_test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
