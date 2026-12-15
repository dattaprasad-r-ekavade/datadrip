# Production Dependency Audit Triage (`P0.2.4`)

Date: 15 December 2026 · Command: `npm audit --omit=dev`

## Summary

- **Before remediation:** 17 affected production packages (**5 critical, 12 high**).
- **After remediation:** 2 affected packages (**0 critical, 1 high, 1 moderate**) — both confined to Next.js 15's bundled build-time `postcss` dependency.

## Remediated Packages

| Package | Action Taken | Impact |
| --- | --- | --- |
| `next` | Upgraded `15.5.9` → `15.5.29` | Patched all direct Next.js 15 RSC DoS, request smuggling, middleware cache-poisoning, image optimizer, and XSS advisories. |
| `@auth/core` / `next-auth` | Upgraded to `@auth/core@0.41.3` / `next-auth@5.0.0-beta.32` | Patched Auth.js critical email homoglyph, `getToken()` malformed Bearer header crash, and OAuth provider binding advisories. |
| `nodemailer` | Upgraded `7.0.13` → `10.x` (`latest`) | Patched SMTP command injection, CRLF header injection, addressparser DoS, and TLS OAuth2 advisories across direct and transitive `@auth/core` email paths. |
| `zod` | Upgraded to `4.6.7` | Patched constrained-collection memory exhaustion advisory. |
| `ws`, `sharp`, `cross-spawn`, `defu`, `nanoid`, `source-map-js` | Upgraded via `npm audit fix` | Cleared all transitive runtime critical/high findings. |

## Remaining Triaged Findings (`npm audit --omit=dev`)

| Package | Severity | Reachability & Disposition |
| --- | --- | --- |
| `next` → bundled `postcss` (`<=8.5.22`) | High / Moderate (2 items) | **Not reachable from untrusted runtime input.** `postcss` is used exclusively at build time to compile first-party repository CSS; the app never passes user-supplied CSS or external `sourceMappingURL` inputs to `postcss`. Remediation requires a breaking major upgrade to `next@16`, deferred to a dedicated framework upgrade pass. |
