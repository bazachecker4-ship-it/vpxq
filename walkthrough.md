# Security Summary

During the Phase 1 audit and Phase 2 preparation of **NEXUS VPN Intelligence**, the frontend, backend API, network utilities, AI integration, parser pipeline, and Firestore database rules were reviewed and hardened. All checks ran against the compiled TypeScript project (`tsc --noEmit`), Vite production build, and `bun audit` (0 known vulnerabilities across 408 checked packages).

### Reviewed Files
- `firestore.rules` & `firebase-blueprint.json`
- `server.ts`
- `src/server/auth.ts`
- `src/server/netGuard.ts`
- `src/server/parsers.ts`
- `src/server/probers.ts`
- `src/server/agents.ts`
- `src/server/exporters.ts`
- `src/server/ranking.ts`
- `src/server/storage.ts`
- `src/lib/firebase.ts`, `src/lib/api.ts`, `src/lib/firestoreStore.ts`
- `src/App.tsx` and UI views (`DashboardView`, `SourcesView`, `NodesView`, `SecondaryViews`, `ErrorBoundary`)

### Issues Resolved

| Severity | Issue | Resolution |
| :--- | :--- | :--- |
| Critical | Backend `/api/*` endpoints lacked authentication and role checks. | Added Firebase ID token signature verification (RS256 against Google public keys) with `requireAuth` and `requireAdmin` middleware plus sliding-window rate limits in `server.ts` and `src/server/auth.ts`. Only `/api/health` and token-gated `/sub/:token` remain unauthenticated. |
| Critical | Firestore `profiles` rules allowed any signed-in user to read, modify, or delete other users' profiles and tokens. | Restricted `profiles` and `subscriptions` reads/writes to the owning `userId` or verified admin, and verified parent subscription existence and ownership on profile creation (`firestore.rules`, redeployed). |
| High | Non-admin users could self-assign `admin` or `operator` roles when creating `/users/{userId}` and append entries to `auditLogs`. | Enforced `incoming().role == 'viewer'` for non-admin account creation and locked `auditLogs`, `sourceRuns`, `monitoringEvents`, `sources`, `nodes`, and `quarantineItems` writes to verified administrators (`firestore.rules`). |
| High | Remote source fetching and TCP/TLS probing could be pointed at internal networks or cloud metadata addresses. | Added `src/server/netGuard.ts` to validate schemes, block private/loopback/link-local/CGNAT/metadata IPv4 and IPv6 ranges (including IPv4-mapped IPv6), resolve DNS before connecting, validate each manual redirect hop, enforce timeouts, and cap response bytes. Applied to both `safeFetchText` and `probers.ts`. |
| Medium | Sensitive node credentials and placeholder passwords could leak through API responses or exporters. | Added masked `configPreview` generation in `parsers.ts`, secret stripping before returning node objects from `server.ts`, and removed hardcoded fallback passwords/UUIDs in `exporters.ts`. |
| Medium | Unimplemented metrics, probes, rankings, and AI fallbacks produced fabricated numbers or fake success statuses. | Cleared seeded mock data in `storage.ts`, stopped escalating TLS handshakes to `tunnel_ok`, removed fabricated speed/stability/latency defaults in `ranking.ts` and `probers.ts`, migrated Gemini calls to the Interactions API (`ai.interactions.create` with `gemini-helium`), and surfaced honest `EMPTY STATE`, `NOT CONFIGURED`, and `NOT IMPLEMENTED` indicators. |
| Medium | `X-Frame-Options: SAMEORIGIN` blocked preview embedding, and `hysteria2://` links were misparsed as `vless://`. | Removed the frame-blocking header, added `Referrer-Policy: no-referrer`, implemented dedicated `hysteria2`/`hy2`, `socks5`, `http`, `sing-box` JSON, and multi-line Clash YAML parsing, and isolated malformed entries into Firestore `quarantineItems`. |

### Safeguards Verified

| Area | Verification |
| :--- | :--- |
| Access Control | Every state-changing or sensitive Express endpoint enforces Bearer token verification and checks verified admin email before processing. |
| Database Isolation | `firestore.rules` uses a global default-deny catch-all, strict field allowlists (`hasAll`/`hasOnly`), ID format validation, bounded strings/numbers, and owner checks on user-scoped collections. |
| Network Boundaries | All outbound source fetches and probe sockets pass through `resolveAndValidateHost` and reject restricted IP ranges before initiating connections. |
| UI Hygiene | React `ErrorBoundary` captures runtime and Firestore errors, `window.alert`/`window.open` are unused, and no API keys or private credentials appear in client code or settings forms. |
| Dependency Health | `bun audit` reported 0 vulnerabilities across 408 packages; `tsc --noEmit` and Vite production build succeeded with zero errors. |

---

## PoC Verification

Each check below traces a concrete malicious or malformed input directly through the implemented code paths.

### 1. Metadata / Internal Network Fetch Attempt
- **Input:** Admin submits `POST /api/sources/fetch-parse` with `{ "url": "http://169.254.169.254/latest/meta-data/" }` (or a hostname whose DNS resolves to `127.0.0.1`, `10.x.x.x`, `192.168.x.x`, `::1`, or `::ffff:127.0.0.1`).
- **Observed Defense Path:** `safeFetchText` in `src/server/netGuard.ts` invokes `resolveAndValidateHost(parsed.hostname)` before calling `fetch`. `isBlockedIpAddress` returns `true` for link-local `169.254.0.0/16` and throws `Blocked restricted destination host: 169.254.169.254`. The same check repeats on every manual redirect hop (`redirect: 'manual'`, max 3 hops), and `probers.ts` runs the identical check before opening any TCP/TLS socket.
- **Outcome:** Blocked before any outbound network request or socket connection occurs.

### 2. Unauthenticated Request to Protected Backend Routes
- **Input:** Client calls `POST /api/sources/fetch-parse`, `POST /api/nodes/check`, `POST /api/ai/ask`, or `POST /api/settings` without an `Authorization: Bearer <token>` header (or with a tampered/expired JWT).
- **Observed Defense Path:** `requireAdmin` calls `requireAuth` in `src/server/auth.ts`. Missing headers immediately return HTTP `401`. Present tokens are decoded and cryptographically verified (`RS256` via Google public JWKS) with checks on `exp`, `iat`, `aud` (must match `firebase-applet-config.json` `projectId`), `iss`, and `sub`. Verified tokens without `email_verified === true` and an allowlisted admin email return HTTP `403`.
- **Outcome:** Rejected with HTTP `401` (unauthenticated) or `403` (non-admin).

### 3. Cross-User Firestore Profile & Role Escalation Attempts
- **Input A:** Non-admin user creates `/users/{ownUid}` with `{ role: 'admin', ... }`.
  - **Observed Defense Path:** `firestore.rules` line 234 allows non-admin creation only when `isOwner(userId) && isEmailVerified() && incoming().role == 'viewer'`. Creation with `role: 'admin'` is rejected by Firestore. On subsequent updates, `affectedKeys().hasOnly(['displayName', 'updatedAt'])` and `incoming().role == existing().role` prevent role tampering.
- **Input B:** User A attempts `get` or `list` on `/profiles/{profileOwnedByUserB}`.
  - **Observed Defense Path:** `firestore.rules` lines 318–319 enforce `isAdmin() || resource.data.userId == request.auth.uid`, and `create` validates that the referenced `subscriptionId` exists and belongs to the same user.
- **Outcome:** Denied at the database rule layer regardless of client UI state.

### 4. Malformed or Unsupported Proxy URI Quarantine
- **Input:** Import feed contains a valid `hysteria2://` URI alongside a truncated/corrupt line such as `vless://not-a-valid-uri`.
- **Observed Defense Path:** `src/server/parsers.ts` routes `hysteria2://` and `hy2://` to the dedicated Hysteria2 parser (no longer misclassified as `vless`), masks credentials in `configPreview`, deduplicates by `configurationHash`, and pushes malformed entries into the returned quarantine array with a reason and safe preview. The UI saves those items into Firestore `quarantineItems` and records run counters in `sourceRuns`.
- **Outcome:** Valid nodes enter `nodes` with masked previews and multi-source tracking; malformed configs are cleanly isolated without crashing the importer or inflating node counts.
