# Admin Contrast Pass Design

## Intent

Make every Admin route easier to scan by using the same four text-contrast levels in light and dark mode. Decision data and actions must be strongest; supporting context must remain readable without competing for attention.

## Goals

- Apply one semantic text hierarchy to Dashboard, Timesheet, Employee, Payroll, and Settings.
- Preserve semantic warning, success, and danger colours.
- Improve dark-mode readability without switching secondary text to pure white.
- Leave data, permissions, payroll calculations, and interaction behaviour untouched.

## Non-goals

- No redesign of layouts, no copy rewrite, and no backend/API changes.
- Do not increase the visual intensity of every label, divider, or helper message.

## Approach

Create light/dark semantic contrast tokens for primary, secondary, supporting, and quiet text. Add a final route-scoped CSS pass that maps existing role classes (headings, table data, labels, metadata, helper copy) to those levels. Preserve semantic state colours and use dark-mode-specific values that maintain separation without glare.

## Verification

Add static contract assertions for the token set and its route coverage, run the Admin build/freshness guard, dark-mode guard, and the full test suite. Review the generated artifact after build.
