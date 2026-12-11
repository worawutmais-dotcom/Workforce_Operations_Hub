// Unit test for the payroll late-arrival policy.
// Mirrors previewPayroll(): late arrivals beyond the daily grace are charged by
// the ACTUAL minutes missed, prorated against the standard shift — never as a
// whole absent day (deducting more than the unworked time risks LPA s.76).
// When the shortfall policy already pays strictly by worked minutes
// (deduct_wage), lateness is captured there, so no separate late charge applies.

const round = (n) => Math.round(n * 100) / 100;
const dayRateOf = ({ basis, rate, standardHours = 8, daysPerMonth = 30 }) => {
  if (basis === 'monthly') return rate / daysPerMonth;
  if (basis === 'hourly') return rate * standardHours;
  return rate;
};
const applyLatePenalty = ({ baseGross, lateMinutes, shortfallPolicy = 'none', standardHours = 8, ...pay }) => {
  const lateMin = Math.max(0, Math.round(lateMinutes || 0));
  if (!lateMin || shortfallPolicy === 'deduct_wage' || pay.basis === 'hourly') return { deduction: 0, baseGross: round(baseGross) };
  const stdMin = (standardHours || 8) * 60;
  const perMin = stdMin > 0 ? dayRateOf({ ...pay, standardHours }) / stdMin : 0;
  const deduction = Math.min(Math.max(0, baseGross), round(perMin * lateMin));
  return { deduction: round(deduction), baseGross: round(baseGross - deduction) };
};

let pass = 0, fail = 0;
const eq = (label, got, want) => {
  if (Math.abs(got - want) < 0.01) pass++;
  else { fail++; console.error(`FAIL ${label}: got ${got}, want ${want}`); }
};

// daily 500/day, 8h shift => 1.041667 baht/min
let r = applyLatePenalty({ basis: 'daily', rate: 500, baseGross: 2500, lateMinutes: 60 });
eq('daily 60 late minutes', r.deduction, 62.5);
eq('daily base after 60 late minutes', r.baseGross, 2437.5);

// monthly 15000/30days = 500/day over 8h => same per-minute rate
r = applyLatePenalty({ basis: 'monthly', rate: 15000, daysPerMonth: 30, baseGross: 15000, lateMinutes: 120 });
eq('monthly 120 late minutes', r.deduction, 125);
eq('monthly base after 120 late minutes', r.baseGross, 14875);

// hourly staff are paid only for worked minutes, so lateness is already unpaid: no extra charge
r = applyLatePenalty({ basis: 'hourly', rate: 60, standardHours: 8, baseGross: 2400, lateMinutes: 30 });
eq('hourly 30 late minutes', r.deduction, 0);
eq('hourly base after 30 late minutes', r.baseGross, 2400);

// no lateness => no deduction
r = applyLatePenalty({ basis: 'daily', rate: 500, baseGross: 500, lateMinutes: 0 });
eq('no late minutes => no deduction', r.deduction, 0);

// deduction can never exceed base pay
r = applyLatePenalty({ basis: 'daily', rate: 500, baseGross: 20, lateMinutes: 600 });
eq('deduction cannot exceed base', r.deduction, 20);
eq('base is bounded at zero', r.baseGross, 0);

// deduct_wage shortfall policy already prorates worked time => no extra late charge
r = applyLatePenalty({ basis: 'daily', rate: 500, baseGross: 2000, lateMinutes: 90, shortfallPolicy: 'deduct_wage' });
eq('deduct_wage suppresses the separate late charge', r.deduction, 0);
eq('deduct_wage leaves base untouched by late policy', r.baseGross, 2000);

console.log(`late_absence_policy_test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
