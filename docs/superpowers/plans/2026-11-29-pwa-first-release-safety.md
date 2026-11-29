# PWA-first Release Safety Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Align active product code, readiness checks, and runbooks with PWA-only employee delivery.

**Architecture:** Reuse existing version-setting storage for a PWA release label while suppressing APK-only fields at the API boundary. Admin consumes the renamed PWA response; a source contract test prevents regression and CI runs it with existing guards.

**Tech Stack:** Vanilla JavaScript, Deno TypeScript, Node.js guard tests, Flutter Web PWA.

**Spec:** `docs/superpowers/specs/2026-11-29-pwa-first-release-safety-design.md`

## Global Constraints

- Do not alter employee/admin data or authentication.
- Do not delete historical storage columns in this release.
- Keep both Edge Function handler directories byte-identical.
- Use test-first changes and rebuild `admin_codex/index.html` from source.

## Review Focus

- Existing deployment records using legacy app-version settings must still display a release version.
- No active customer/admin copy may suggest an APK upload/download or force update.
- The public version payload must not expose an APK URL.
- The probe must fail clearly when PWA metadata or critical capability is absent.
- Generated admin output must remain fresh after changing source.

---

### Task 1: Add a PWA-first source contract

**Files:**
- Create: `tools/pwa_first_release_contract_test.mjs`
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`

- [ ] Write a failing Node contract test that rejects active APK copy/fields and requires PWA release response fields.
- [ ] Run the test and verify it fails against the current APK surfaces.
- [ ] Add it to `npm test` and CI.

### Task 2: Rename active release interfaces

**Files:**
- Modify: `admin_codex/src/app.js`
- Modify: `supabase/functions/bvn-api/index.ts`
- Modify: `supabase/functions/swift-handler/index.ts`
- Modify: `tools/production_readiness_probe.mjs`

- [ ] Update the source contract assertions before implementation if an interface name is ambiguous.
- [ ] Rename the public version response to PWA metadata, retain existing storage only as compatibility input, and remove APK UI controls/copy.
- [ ] Rebuild generated admin output and run source/mirror/probe contract tests.

### Task 3: Correct operational runbooks

**Files:**
- Modify: `README.md`
- Modify: `docs/DEPLOY_STATUS.md`
- Modify: `supabase/DEPLOY.md`
- Modify: `employee_mobile/PWA_RELEASE.md`

- [ ] Replace active deployment instructions with Supabase + PWA language and preserve historical status only when clearly labelled.
- [ ] Run the full Node suite and record PWA physical-device UAT as a remaining manual gate.

### Task 4: Lock the employee PWA transport endpoint

**Files:**
- Create: `tools/employee_pwa_transport_contract_test.mjs`
- Modify: `employee_mobile/lib/bvn_api.dart`
- Modify: `employee_mobile/lib/main.dart`
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`

- [ ] Write a failing source contract that requires build-time endpoint/key use and rejects persisted endpoint/API-key overrides.
- [ ] Remove unused runtime endpoint storage and configuration loading without changing the compile-time `--dart-define` interface.
- [ ] Run Node guards, Flutter analysis, focused PWA tests, and web release build.

### Task 5: Derive release expectation from canonical source

**Files:**
- Create: `tools/release_expectations.mjs`
- Create: `tools/release_expectations_test.mjs`
- Modify: `tools/production_readiness_probe.mjs`
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`

- [ ] Write a failing unit test for extracting the `sourceRevision` literal and rejecting a missing revision.
- [ ] Make the production probe import the extractor and read the canonical `bvn-api` source to set its expected revision.
- [ ] Run Node guards and confirm the probe remains read-only.
