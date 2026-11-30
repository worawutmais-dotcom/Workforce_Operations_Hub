# Settings Owner Control Center Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the admin settings route into a compact owner-first control centre without changing settings behavior.

**Architecture:** Keep `renderSettings()` as the route owner and retain its existing element IDs and dialogs. Add semantic presentation wrappers and a final scoped CSS layer so settings behavior remains isolated from the rest of the console.

**Tech Stack:** Vanilla JavaScript, generated static admin HTML, scoped CSS, Node contract tests.

**Spec:** `docs/superpowers/specs/2026-11-30-settings-owner-control-center-design.md`

## Global Constraints

- Do not change APIs, database schema, role permissions, or employee PWA behavior.
- Preserve existing action IDs and dialog entry points.
- Status colour is semantic only; the primary surface stays white.

## Review Focus

- Existing work/social/document actions must still invoke their existing dialogs.
- Narrow layouts must stack without clipping action buttons.
- Recovery actions must remain available and visually distinct.
- Existing summary loaders must still populate their original targets.
- Generated `admin_codex/index.html` must match source build output.

### Task 1: Owner-first settings structure

**Files:**
- Modify: `admin_codex/src/app.js`
- Modify: `tools/client_preview_seed_test.mjs`

- [ ] Add a failing source contract for owner-control-center landmarks.
- [ ] Update `renderSettings()` with semantic grouping while retaining all existing IDs.
- [ ] Run `node tools/client_preview_seed_test.mjs` and confirm PASS.

### Task 2: Scoped visual hierarchy

**Files:**
- Modify: `admin_codex/src/app.css`

- [ ] Add the final `settings-owner-control-center` scoped CSS layer.
- [ ] Verify wide and narrow layout rules preserve controls.
- [ ] Run `node tools/build_admin.mjs` and `npm test`.

### Task 3: Release

**Files:**
- Modify: `admin_codex/index.html`

- [ ] Check `git diff --check`.
- [ ] Commit source, generated HTML, test and documentation.
- [ ] Push `main` and verify the public page includes the release marker.
