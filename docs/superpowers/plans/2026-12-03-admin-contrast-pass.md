# Admin Contrast Pass Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make information and action hierarchy consistently legible across every Admin route in light and dark mode.

**Architecture:** Keep the existing component structure and behaviour. Add semantic contrast tokens at the final CSS layer, then scope route rules to current DOM roles so intentional state colours remain semantic. The generated Admin page continues to be built from split sources.

**Tech Stack:** Vanilla JavaScript, CSS custom properties, Node contract tests.

**Spec:** `docs/superpowers/specs/2026-12-03-admin-contrast-pass-design.md`

## Global Constraints

- Edit `admin_codex/src/app.css`; rebuild `admin_codex/index.html` with `node tools/build_admin.mjs`.
- Preserve time, payroll, permissions, and API behaviour exactly.
- Dark-mode secondary copy must remain muted, not pure white.
- Commit only task files; leave pre-existing temporary files untouched.

## Review Focus

- Dashboard action and attendance statuses remain visually stronger than descriptive copy.
- Timesheet editable values remain stronger than table headers and helper messages.
- Employee and Settings metadata remains readable but subordinate to titles and actionable warnings.
- Payroll money and readiness remain stronger than formula/explanatory copy.
- Dark routes use the dark surface palette and do not inherit light text or borders.

### Task 1: Pin contrast hierarchy with a regression contract

**Files:**
- Modify: `tools/client_preview_seed_test.mjs`

**Interfaces:**
- Consumes: CSS text-role selectors and `app.css` source.
- Produces: `Admin contrast hierarchy contract` check.

- [x] **Step 1: Write the failing test**

Assert that the final stylesheet defines all four Admin contrast tokens and covers Dashboard, Timesheet, Employee, Payroll, and Settings in both theme modes.

- [x] **Step 2: Run test to verify it fails**

Run: `node tools/client_preview_seed_test.mjs`
Expected: FAIL `Admin contrast hierarchy contract` because the final token set does not exist.

- [x] **Step 3: Implement the final route-scoped contrast pass**

Add `admin-contrast-pass-v1` CSS at the end of `admin_codex/src/app.css`; map existing typography roles to primary/secondary/supporting/quiet tokens in light and dark themes.

- [x] **Step 4: Run focused verification**

Run: `node tools/client_preview_seed_test.mjs`
Expected: PASS.

### Task 2: Build, validate, and publish the generated Admin artifact

**Files:**
- Modify: `admin_codex/index.html` (generated)
- Modify: `AI_COLLAB_BRIEF.md`

**Interfaces:**
- Consumes: split Admin CSS source and existing build tool.
- Produces: fresh generated Admin artifact and changelog entry.

- [x] **Step 1: Build Admin artifact**

Run: `node tools/build_admin.mjs`
Expected: generated `admin_codex/index.html` includes the contrast pass.

- [x] **Step 2: Run full verification**

Run: `npm test`, `node tools/dark_mode_guard_contract_test.mjs`, and `git diff --check`.
Expected: all pass.

- [x] **Step 3: Commit and push task files**

Commit the source, generated artifact, test, documentation, and changelog with a contrast-pass message; push `main` and verify the public artifact includes the final marker.
