# RFx Copilot — Security Specification (Phase 0)

## 1. Data Invariants
1. **Authenticated & Verified Buyer Access**: All workspace reads and writes require an authenticated user with `request.auth.token.email_verified == true`.
2. **Workspace Ownership & Admin Isolation**: Every document across all 11 collections (`rfx`, `vendors`, `responses`, `attachments`, `quoteValues`, `vendorTerms`, `questionnaireAnswers`, `documents`, `historicalContract`, `settings`, `auditLog`) MUST carry `ownerUid == request.auth.uid` on creation, and `ownerUid` is strictly immutable on update. Only the owning user or the verified bootstrapped admin (`alpeshshrimal94@gmail.com`) may read or mutate those documents.
3. **Document ID Hardening**: All document IDs must match `^[a-zA-Z0-9_-]+$` and be at most 128 characters.
4. **Attachment Size Ceiling**: Attachments cannot exceed 700 KB binary (`sizeBytes <= 716800`) or 980,000 base64 characters (`dataBase64.size() <= 980000`).
5. **Audit Trail Integrity**: `auditLog` entries cannot be updated (`allow update: if false;`) and may only be created by the owner or deleted during explicit workspace reset.
6. **Strict Schema Keys & Bounded Types**: Every collection enforces `keys().hasAll(...)` and `keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` on update, bounded string lengths, enum validation, and bounded arrays.

## 2. "Dirty Dozen" Adversarial Test Payloads
1. **Unauthenticated Write**: Create `/rfx/rfx_001` with `request.auth = null` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: Create `/rfx/rfx_001` with `email = "alpeshshrimal94@gmail.com"` and `email_verified = false` -> `PERMISSION_DENIED`.
3. **Cross-Owner Spoofing**: Create `/vendors/v_001` with `ownerUid = "other_uid"` when signed in as `"buyer_1"` -> `PERMISSION_DENIED`.
4. **Shadow Ghost Field Injection**: Create `/vendors/v_001` with valid fields plus `"isVerified": true` -> `PERMISSION_DENIED`.
5. **OwnerUid Mutation on Update**: Update `/vendors/v_001` changing `ownerUid` to `"attacker_uid"` -> `PERMISSION_DENIED`.
6. **Oversized Document ID Poisoning**: Create `/rfx/${'a'.repeat(300)}` -> `PERMISSION_DENIED`.
7. **Oversized Attachment (>700 KB)**: Create `/attachments/att_1` with `sizeBytes: 800000` -> `PERMISSION_DENIED`.
8. **Invalid Vendor Status Enum**: Update `/vendors/v_001` with `status: "Hacked"` -> `PERMISSION_DENIED`.
9. **Audit Log Tampering**: Update `/auditLog/aud_1` modifying `action` -> `PERMISSION_DENIED`.
10. **Cross-Tenant List Scraping**: Query `/responses` as `"buyer_2"` without matching `ownerUid == "buyer_2"` -> `PERMISSION_DENIED`.
11. **Unbounded String Resource Exhaustion**: Create `/responses/resp_1` with `subject` of 10,000 characters -> `PERMISSION_DENIED`.
12. **Attachment Kind Enum Bypass**: Create `/attachments/att_2` with `kind: "executable"` -> `PERMISSION_DENIED`.
