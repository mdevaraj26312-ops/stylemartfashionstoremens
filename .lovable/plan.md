# Manual affiliate imports

## Goal
Let the administrator add Amazon India affiliate products by pasting a bulk product list or uploading a CSV, with no Amazon API credentials required. Keep the existing API sync ready for later activation.

## Build
- Keep the existing admin login, product manager, product database, and homepage query.
- Add a bulk paste flow that accepts complete product rows and feeds them through the same validated, admin-only save path as CSV imports.
- Preserve affiliate URLs exactly as supplied; do not generate or rewrite links, require Amazon API access, or alter the future API sync.
- Report requested, saved, skipped, and failed row counts from confirmed database results; never show success for zero saved rows.
- Ensure newly saved men's products appear through the existing homepage catalog query; make no data/schema changes.

## Technical details
- Reuse the current product schema, `adminBulkImport`, and product list/homepage flow.
- Add focused tests for pasted-row parsing and truthful import counts, then verify the admin import and homepage read-back in preview if an authenticated admin session is available.
