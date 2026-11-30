# Payroll Control Desk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign Payroll Run for faster owner decisions without altering payroll behavior.

**Architecture:** Preserve `renderPayroll()` and `doPreview()` data contracts. Add semantic wrappers and scoped CSS that express period, readiness, action queue and finance summary as one visual system.

**Tech Stack:** Vanilla JavaScript, generated static HTML, CSS, Node contract tests.

**Spec:** `docs/superpowers/specs/2026-11-30-payroll-control-desk-design.md`

## Global Constraints

- Retain all existing IDs, API calls and payroll decision rules.
- Use colour for readiness and risk only.

## Review Focus

- The issue action must remain disabled with no ready rows.
- Existing review, export, print and navigation actions must remain reachable.
- Narrow layouts must not clip dates, totals or primary actions.

### Task 1: Control-desk landmarks and summary

**Files:**
- Modify: `admin_codex/src/app.js`
- Modify: `tools/client_preview_seed_test.mjs`

- [ ] Add a failing contract for control-desk landmarks.
- [ ] Add period and readiness structure while preserving existing controls.
- [ ] Run the targeted contract test and confirm PASS.

### Task 2: Visual hierarchy and release

**Files:**
- Modify: `admin_codex/src/app.css`
- Modify: `admin_codex/index.html`

- [ ] Add final scoped Payroll Control Desk styling.
- [ ] Build generated HTML and run the full test suite.
- [ ] Commit and publish the verified build.
