-- KEY_REPLACEMENT_V1 (2026-12-16) — a new key for a clinic that already exists.
--
-- A clinic whose computer died, whose Windows was reinstalled or whose data was
-- erased could only be brought back as a NEW clinic: a new number, modules,
-- paid date and history from scratch. key_issued_at marks a key the vendor
-- issued for an existing clinic and that nobody has entered yet. It is also the
-- permission for that key to replace the current install: a code on a row that
-- still holds an install_token is refused without it (services/enrollment.js).
-- NULL = no replacement key is waiting. The key itself is never stored here.
ALTER TABLE clinics ADD COLUMN key_issued_at TEXT;
