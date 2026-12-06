# Phase 3 — catalogue review and export UX

The React application served by FastAPI at `http://127.0.0.1:8000/#products` includes:

- Inline title, description and price editing. Tab/blur saves; Enter saves single-line cells; Escape discards the current unsubmitted edit. A request already in progress completes normally.
- IndexedDB drafts scoped by user, workspace, product and field. A row version update from one cell does not overwrite an edit in another. Pending saves are serialized against the latest server row version.
- Visible dirty/error states, decimal validation and an export barrier that waits for saving and rejects unresolved edits. Pagination and search remain disabled while cells have unsaved changes.
- Page selection with an indeterminate select-all checkbox and Ctrl+Enter / Cmd+Enter to review selected products in the export drawer.
- A floating product preview after a 2,000 ms hover or row focus delay, containing photos, title, description and price. Multiple photos form a manual carousel with previous/next controls, arrow keys, a photo counter and deduplication of the main image. A thumbnail button opens it directly for keyboard/touch access. A short close delay allows moving from the row into the gallery. Escape, outside clicks, external scrolling and resizing close it; focus returns to the thumbnail when leaving the gallery. Timers are cleared on unmount. Broken photos have a fallback and do not prevent navigating to another image. Previews stay within the viewport and can scroll on short screens.
- Emerald/teal light and dark themes with a saved preference and the operating system preference as the initial default.
- An export drawer for Excel, CSV, Google Sheets and Prom. Registered users see connection availability; guest workspaces only export files. API credentials are configured on the server/in workspace settings.
- Independent channel progress and results. A file failure does not prevent the other channels from running. Retrying failed operations skips successful, pending and unknown deliveries. An unknown remote result requires checking the destination and log before a new operation; it is not automatically resent. Prom imports show acceptance separately from completion.
- Keyboard focus trapping, body scroll locking, Escape dismissal while idle, focus restoration and toast feedback. Initial API connection failures show a retry action and local launcher instructions.

The server uses the existing workspace permissions, optimistic row versions, confirmation endpoint, export adapters and operation logs. This phase does not add payment processing or configure real external accounts.

## Local launch

Double-click `start-local.cmd` and keep its terminal open. It uses `.venv-server` and port 8000; a Windows restart or closing the terminal stops the local server. Startup logs are in `.runtime/start-*.log`. See [backend startup](backend-startup.md) for installation, rebuilding and diagnostics.

## Verification

`frontend/e2e/catalog.spec.ts` covers concurrent cell editing, invalid-value export blocking, save-before-export, both export hotkeys, cancellation, selection, hover timing/cancellation, saved themes, partial file failure, retries without duplicate successful syncs, unknown deliveries, Prom status checking, drawer focus, mobile sizing and API connection recovery. External API responses in those tests are mocked; they do not send real marketplace or Sheets writes.

The carousel scenarios also cover crossing into the floating card, duplicate photos, wraparound, arrow-key navigation, focus restoration without reopening, direct mobile access and recovery from a broken image.

The existing guest end-to-end flow verifies real local FastAPI CRUD, confirmation and XLSX download. Billing checks remain in their separate browser scenario.
