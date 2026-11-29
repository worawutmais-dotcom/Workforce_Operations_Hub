# PWA-first Release Safety Design

## Intent

Remove APK distribution language and controls from the active employee/admin
product flow. The employee channel is a browser-installed PWA for both iPhone
and Android; it must not instruct an operator to upload, download, force, or
validate an APK.

## Goals

- The Admin settings UI calls the employee channel “PWA” and only presents a
  version/release-note status, not an APK download URL or mandatory APK switch.
- The public backend `version` response describes the PWA release and does not
  expose APK URL/mandatory fields.
- The read-only production readiness probe validates PWA release metadata and
  core backend capabilities.
- Root deployment documentation describes Supabase + PWA as the active path.
- CI blocks a regression that reintroduces APK wording/fields into active
  source surfaces.
- The employee PWA uses a build-time backend endpoint only; a stored browser
  setting must not redirect employee tokens to an arbitrary endpoint.

## Non-goals

- Do not delete historical database columns or production data in this change.
- Do not change Admin users, employee records, attendance policy, or GPS rules.
- Do not add App Store packaging, push notifications, or offline attendance.
- Do not remove historical audit documents that accurately describe prior APK
  releases; mark them historical where they could be mistaken for runbooks.

## Constraints

- Keep `supabase/functions/bvn-api` and `supabase/functions/swift-handler`
  byte-identical.
- Existing version database settings may remain as migration-compatible storage,
  but their active product meaning becomes PWA build/version/release note.
- Generated `admin_codex/index.html` must be rebuilt from `src` after source
  changes.

## Acceptance criteria

1. Active admin text uses PWA, not APK, for employee sign-in, profile approval,
   onboarding, and release settings.
2. The Settings release panel contains no APK link or force-update control.
3. `version` returns `pwaVersionCode`, `pwaVersionName`, and `pwaReleaseNotes`;
   it does not return APK URL/mandatory fields.
4. The readiness probe checks the PWA response and remains read-only.
5. A Node contract test and the existing build/mirror checks pass.
6. Employee client source has no runtime-persisted endpoint/API-key override.
7. The read-only readiness probe derives its expected backend revision from
   the canonical Edge source rather than a separately maintained literal.
