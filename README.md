# InfraGuard Smart Bridge

Alert acknowledgment and email delivery notes.

## Acknowledgment without sign-in

Alert emails contain a one-click acknowledgment link. Opening it calls
`GET /api/ack/one-click?token=...` directly, so it works without signing in.
The token is also stored in the notification log's `payload_preview` as
`Ack: <url>`. Sign-in (email code or Google OAuth) is still required for the
rest of the app; the acknowledgment link is intentionally a bearer link, so
treat it like a password.

## Email delivery on Render

Render's free web instances block outbound SMTP on ports 465 and 587, so direct
SMTP delivery from the app fails there. Failures are fast (8 s timeout), logged,
and retried with backoff while status is `QUEUED`; after 4 attempts a row is
marked `FAILED`. Authentication or validation failures are not retried. Use a
provider reachable on an allowed port (or an outbound relay) for production
delivery.
