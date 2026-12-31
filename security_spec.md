# NEXUS VPN Intelligence Security Specification

## 1. Data Invariants
- Invariant 1: System-wide node mutations, source addition, and agent orchestrations require authenticated administration (`isAdmin()`).
- Invariant 2: Profile access and subscription retrieval require ownership matching (`isOwner(resource.data.userId)`) or admin rights.
- Invariant 3: Unauthenticated clients cannot write, alter, or poison nodes, sources, monitoring events, or system settings.
- Invariant 4: No string field can exceed maximum declared boundaries (prevents Denial of Wallet memory exhaustion attacks).
- Invariant 5: Document IDs must strictly conform to `^[a-zA-Z0-9_\-]+$` and be 128 characters or fewer.
- Invariant 6: Public `/sub/:token` client endpoints are resolved via server-side verification rather than exposed direct client writes.

## 2. The "Dirty Dozen" Threat Payloads
1. **Ghost Field Poisoning**: Inserting `__role: 'admin'` or `shadowField: 'hack'` into an arbitrary collection payload.
2. **Denial of Wallet String Bomb**: Writing a 2MB base64 payload into node `rawConfig` or profile `name`.
3. **Invalid ID Traversal**: Using `../../etc/passwd` or oversized junk IDs to corrupt Firestore tree.
4. **Identity Spoofing**: An authenticated user creating a subscription with another user's `userId`.
5. **Privilege Escalation**: Modifying one's own role from `viewer` to `admin`.
6. **Orphan Profile Creation**: Creating a client profile referencing a non-existent or inaccessible subscription ID.
7. **Node Tampering**: Unverified client flipping a quarantine node to `probeStatus: 'tunnel_ok'`.
8. **Setting Override**: Unauthenticated user disabling `autoHealEnabled`.
9. **Fake Event Injection**: Injecting fake critical security events to flood monitoring.
10. **Audit Log Erasure**: Attempting to delete or alter historical audit logs.
11. **Negative Latency Attack**: Storing negative latency or NaN in node metrics.
12. **Unvalidated Protocol Injection**: Attempting to inject unsupported malicious protocols or arbitrary command strings into protocol fields.
