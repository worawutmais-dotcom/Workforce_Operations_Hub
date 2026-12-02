# Holiday OT permission implementation plan

**Spec:** `docs/superpowers/specs/2026-12-02-holiday-ot-permission-design.md`

1. Add failing contracts for closed-holiday payroll, calendar menu, handler response, mobile copy, and mirror parity.
2. Update both mirrored Edge handlers: a holiday needs a positive explicit multiplier to permit attendance, generate holiday OT, or receive holiday OT pay; expose `holidayOpen` and `holidayMultiplier` in `employee_month`.
3. Add the Dashboard team-calendar right-click workflow for holiday dates, including open/change/close choices and visual state.
4. Display the explicit opened state in the employee month calendar and its day detail.
5. Run JS contracts, Flutter analyze, handler parity, then review and commit only the scoped files.
