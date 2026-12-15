# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **Master Auth & Verified Email Gate**: Unauthenticated or unverified-email requests are denied across every collection.
2. **RBAC Enforcement**: Only the bootstrapped administrator (`rashidjameel60@gmail.com` with `email_verified == true`) or an active `admin` in `userDirectory/{uid}` can manage roles, settings, or overwrite terminal `Paid` bill records.
3. **Self-Assigned Role Prevention**: A non-admin user creating their own `userDirectory/{uid}` record may only set `role: "pending"` and `isActive: false`, and may never mutate `role` or `isActive`.
4. **PII Isolation**: User email addresses live strictly in `userPrivate/{uid}`, readable only by the owner (`uid == request.auth.uid`) or an `admin`.
5. **Immutable Audit & Identity Fields**: `createdBy`, `psid`, `importedAt`, and `createdAt` cannot be changed after creation; server timestamps (`request.time`) are required on create/update.
6. **Terminal State Locking**: Once a bill's `payment_status` reaches `"Paid"`, non-admin operators cannot modify or delete that bill.
7. **Strict Key & Size Guards**: Every `create` verifies `keys().hasAll(...)` and `keys().hasOnly(...)`; every `update` verifies `affectedKeys().hasOnly(...)`; every string has `.size()` bounds; every document ID matches `^[a-zA-Z0-9_\-]+$` and `<= 128` chars.

## 2. Dirty Dozen Adversarial Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated read** on `/bills/10000001234567890` -> Denied.
2. **Unverified email write** (`email_verified: false`) pretending to be `rashidjameel60@gmail.com` -> Denied.
3. **Self-promotion create**: Non-admin user creating `/userDirectory/{ownUid}` with `role: "admin"`, `isActive: true` -> Denied.
4. **Self-promotion update**: Pending or operator user updating `role` or `isActive` on `/userDirectory/{ownUid}` -> Denied.
5. **PII leak read**: Non-admin operator reading `/userPrivate/{otherUid}` -> Denied.
6. **Shadow/Ghost field injection**: Operator creating a bill with extra key `isAdminOverride: true` -> Denied (`hasOnly`).
7. **ID poisoning**: Creating `/bills/../../etc/passwd` or 1,500-char doc ID -> Denied (`isValidId`).
8. **PSID mismatch**: Creating `/bills/9999` with `psid: "10000001234567890"` -> Denied (`psid == billId`).
9. **Identity spoofing**: Operator creating `/bills/10000001234567890` with `createdBy: "someone_else"` -> Denied.
10. **Terminal state bypass**: Operator modifying `amount_before` or deleting a bill whose `payment_status == "Paid"` -> Denied.
11. **Client timestamp forgery**: Creating or updating a bill with a backdated `updatedAt` != `request.time` -> Denied.
12. **Pending user list scraping**: User with `role: "pending"` running `list` query on `/bills` -> Denied.
