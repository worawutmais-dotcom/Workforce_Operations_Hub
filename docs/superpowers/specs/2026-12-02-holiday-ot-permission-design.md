# Holiday OT permission design

## Goal

Only an Admin/owner can open a configured public holiday for work.  Employees see the date as an approved working holiday in the mobile calendar only after it is opened.

## Source of truth

Use the existing `holidays.multiplier` field: `0` or empty means closed; a positive value means opened and is the payroll multiplier.  This avoids a second state that could disagree with Payroll.

## Flow

1. In Dashboard > ปฏิทินทีม, the owner right-clicks a holiday.
2. The menu offers opening at x1.5, x2, or x3; x2 is the clear default action.
3. Saving changes the central holiday row.  A closed date can be reopened or its multiplier changed; an open date can be closed.
4. The Edge handler rejects attendance on a configured but closed holiday, calculates holiday OT only for opened days, and returns the explicit state to the PWA.
5. Payroll pays approved OT only if the holiday has a positive multiplier.

## Non-goals

Employees cannot open a holiday themselves.  Weekends without a configured holiday remain governed by the existing weekend rules.
