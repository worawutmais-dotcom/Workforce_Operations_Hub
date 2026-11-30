# Settings Owner Control Center Design

## Intent

Make **ตั้งค่าระบบ** a calm, owner-first control centre. The page must tell an owner what affects payroll and attendance before presenting administrative or destructive operations.

## Goals

- Put company identity, shift rules, social security and check-in sites into a clear operational hierarchy.
- Remove the appearance of stacked, competing cards; use a white surface, divider rhythm, and status colour only where meaning requires it.
- Keep every existing dialog, data source, role gate and destructive safeguard unchanged.
- Make backup, archive and factory reset visibly separate from ordinary settings.

## Non-goals

- No backend, schema, API, payroll calculation or permission changes.
- No change to employee-facing PWA.

## Chosen approach

**Owner Control Center:** a top policy briefing with four named controls, followed by a compact two-column operating area (work policy and check-in sites), then a clearly isolated administration and recovery area. This is preferred over tab-only settings because owners need to scan the effective business rules without hunting between tabs.

## Interaction contract

- Existing buttons retain their IDs and existing click handlers.
- Existing settings summaries remain the source of displayed values.
- Backup, archive, endpoint and factory reset remain available but visually labelled as recovery/system actions.
