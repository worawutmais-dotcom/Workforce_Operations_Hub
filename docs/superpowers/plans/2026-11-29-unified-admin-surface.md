# Unified Admin Surface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the box-by-box admin presentation with one cohesive operational workspace and implement the approved focused Dashboard overview.

**Architecture:** Keep page behavior in `app.js`; replace only the dashboard composition markup and add a final CSS cascade layer in `app.css`. Static contract tests guard the approved visual structure because the admin build is a generated single-file application.

**Tech Stack:** Vanilla JavaScript, CSS, Node.js contract tests, generated `admin_codex/index.html`.

**Spec:** `docs/superpowers/specs/2026-11-29-unified-admin-surface-design.md`

## Global Constraints

- Do not change API calls, attendance calculations, payroll data, roles, or Supabase files.
- White surface, dark readable text, hairline dividers, and semantic-only colour.
- Preserve responsive behavior and existing Dashboard controls.

## Review Focus

- Empty or small Team Today lists must not leave a coloured or oversized surface.
- Status meaning must remain available via text/pills, not colour alone.
- Existing Timesheet, Employee, Payroll, and Settings tables must retain their controls after global flattening.
- Dashboard actions must still target the existing owner/time-entry route.
- Generated `admin_codex/index.html` must include the source changes after build.

---

### Task 1: Guard the approved dashboard structure

**Files:**
- Modify: `tools/admin_redesign_contract_test.mjs`
- Test: `tools/admin_redesign_contract_test.mjs`

**Interfaces:**
- Consumes: generated `admin_codex/index.html`
- Produces: static guarantees for the focused overview and replacement-time action.

- [x] **Step 1: Add failing required tokens**

Add `focused-attendance-overview`, `dashboard-time-entry`, and `Unified admin surface` to the required contract token list.

- [x] **Step 2: Run the contract to verify it fails**

Run: `node tools/admin_redesign_contract_test.mjs`
Expected: FAIL listing the three missing tokens.

- [x] **Step 3: Implement minimal markup and style hooks**

Add the exact source hooks in Dashboard markup and the final CSS layer.

- [x] **Step 4: Build and run the contract**

Run: `node tools/build_admin.mjs && node tools/admin_redesign_contract_test.mjs`
Expected: generated HTML contains every required token and contract passes.

### Task 2: Implement the focused attendance overview

**Files:**
- Modify: `admin_codex/src/app.js`
- Modify: `admin_codex/src/app.css`
- Test: `tools/admin_redesign_contract_test.mjs`

**Interfaces:**
- Consumes: existing `cOn`, `cLate`, `cDone`, `cOut`, `data.exceptions`, and `teamHtml` values.
- Produces: `focused-attendance-overview` using existing navigation handlers and Team Today markup.

- [x] **Step 1: Replace alert/card composition with focused overview markup**

Render one command row with date, time, shift and `data-nav="owner"` replacement-time action. Render a single attendance focus surface and remove payroll/exception alert insertion from this dashboard branch.

- [x] **Step 2: Add source-first CSS for the chosen visual direction**

Use white surfaces, a restrained donut, compact semantic legend, quiet Team Today table, and responsive stack rules. Do not alter data behavior.

- [x] **Step 3: Build and run the full suite**

Run: `npm test`
Expected: all project contracts pass.

### Task 3: Add the unified cross-page surface layer

**Files:**
- Modify: `admin_codex/src/app.css`
- Test: `tools/admin_readability_contract_test.mjs`

**Interfaces:**
- Consumes: existing panel, table, toolbar, and page selectors.
- Produces: `Unified admin surface` final CSS cascade layer.

- [x] **Step 1: Add a failing readability-contract requirement**

Require the literal `Unified admin surface` from `app.css`.

- [x] **Step 2: Run the readability contract to verify it fails**

Run: `node tools/admin_readability_contract_test.mjs`
Expected: FAIL for the new missing token.

- [x] **Step 3: Add the minimal cross-page CSS layer**

Flatten normal content panels on light mode: remove non-semantic shadows and excessive radii, make adjacent workspace panels share divider rules, and retain contrast/focus styles.

- [x] **Step 4: Build and run the full suite**

Run: `npm test`
Expected: all project contracts pass.
