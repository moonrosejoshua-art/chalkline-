# Chalkline Notifications Module — v1

This package is the first modular implementation for the approved notifications experience.

## Files

- `js/notifications.js` — isolated notification data, grouping, filtering, avatar hydration, read-state and navigation logic.
- `css/notifications.css` — notification-only styling. It uses Chalkline's existing theme variables.
- `tests/notifications-module-test.html` — browser test for grouping, duplicate-reply handling, avatars, and the three filters.
- `INTEGRATION_NOTES.md` — exact integration points for the current production `index.html`.

## Important

- This package does **not** replace `index.html`.
- It does **not** modify Supabase tables, triggers, policies, or functions.
- It does **not** create a second Supabase client.
- It uses the existing `profiles.avatar_url` field and the existing `notifications` records.
- The module is a classic-script module that exposes `window.ChalklineNotifications`. This lets us modularise one feature at a time without converting the entire app to ES modules in one risky change.
- The module is not active in production until the small integration hooks in `INTEGRATION_NOTES.md` are added to `index.html`.

## Upload paths

Upload the folders and files while preserving their structure:

- `js/notifications.js`
- `css/notifications.css`
- `tests/notifications-module-test.html`
- `INTEGRATION_NOTES.md`

Do not overwrite or delete any existing file.
