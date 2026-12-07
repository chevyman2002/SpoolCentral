# SpoolCentral - Standalone Filament & Print Inventory System

## 1. Overview
SpoolCentral is a lightweight, single-process web application designed for Windows host environments (Node.js + MySQL via XAMPP). It provides a mobile-first QR scanner for managing 3D printer filament spools, polls the PrusaLink APIs for a Prusa Core One+ and a Prusa MK4S (equipped with an MMU3), and automatically increments finished item stock counts in Square upon print completion.

## 2. Technical Stack
- **Backend:** Node.js (Express), ES Modules
- **Database:** MySQL 8.0+ (XAMPP default port 3306, DB name: `spoolcentral_db`)
- **Frontend:** Vanilla HTML5, CSS3, JavaScript (Mobile-first, responsive)
- **Dependencies:** 
  - `express`: Web server & API routing
  - `mysql2`: Async database connection pooling
  - `axios`: PrusaLink REST API polling
  - `html5-qrcode`: In-browser mobile camera QR scanning
  - `qrcode`: Server-side QR SVG/PNG generation
  - `square`: Official Square Web API SDK
  - `dotenv`: Environment configuration

## 3. Database Schema (`spoolcentral_db`)

### `printers`
- `id` (VARCHAR(50), PK) — e.g., 'core_one', 'mk4s'
- `name` (VARCHAR(100))
- `ip_address` (VARCHAR(45))
- `api_key` (VARCHAR(255))
- `has_mmu` (BOOLEAN, default FALSE)

### `spools`
- `id` (INT, AUTO_INCREMENT, PK)
- `qr_code_id` (VARCHAR(100), UNIQUE) — e.g., 'SPOOL-1001'
- `brand` (VARCHAR(100)) — default 'Overture'
- `material` (VARCHAR(50)) — PLA, PETG, TPU, etc.
- `color_name` (VARCHAR(50))
- `initial_weight_g` (DECIMAL(7,2)) — Default 1000.00
- `remaining_weight_g` (DECIMAL(7,2))
- `tare_weight_g` (DECIMAL(7,2)) — Default 210.00
- `purchase_cost` (DECIMAL(9,2)) — Purchase price of the net spool; defaults to 0.00 (unknown)
- `status` (ENUM('unopened', 'active', 'depleted', 'archived'))
- `created_at` (TIMESTAMP)

### `filament_types`
- `id` (INT, AUTO_INCREMENT, PK)
- `qr_code_id` (VARCHAR(100), UNIQUE) — Shared label for identical unopened spools
- `brand`, `material`, `color_name`, `color_hex`
- `initial_weight_g`, `tare_weight_g`, `purchase_cost`
- `quantity` (INT) — Unopened spools in stock

### `active_printer_slots`
- `id` (INT, AUTO_INCREMENT, PK)
- `printer_id` (VARCHAR(50), FK -> printers.id)
- `slot_number` (INT) — 1 for single tool; 1-5 for MK4S MMU3
- `spool_id` (INT, FK -> spools.id, NULLABLE)
- `last_updated` (TIMESTAMP)

Inventory distinguishes shared-label unopened quantities from individual opened spools. An opened spool can be reassigned to a printer slot even when currently loaded; opening from stock consumes one available quantity. Remaining weight can be corrected for an opened spool from either the inventory list or printer dashboard.

### `print_jobs`
- `id` (INT, AUTO_INCREMENT, PK)
- `printer_id` (VARCHAR(50))
- `filename` (VARCHAR(255))
- `grams_used` (DECIMAL(7,2))
- `deducted` (TEXT) — Per-slot grams used
- `slot_spool_ids` (TEXT) — Per-slot spool IDs captured when the print started
- `filament_cost` (DECIMAL(10,4)) — Estimated material cost at use time
- `status` (VARCHAR(50)) — 'printing', 'finished', 'cancelled'
- `last_progress` (DECIMAL(5,2)) — Latest progress saved while tracking an active job
- `file_download_path` (VARCHAR(1024)) — PrusaLink-provided HTTP download path used for restart recovery
- `completed_at` (TIMESTAMP)
- `claimed_at` (TIMESTAMP, NULL) — Set for jobs reviewed or entered manually

### `printer_state`
- `printer_id` (VARCHAR(50), PK)
- `last_job_id` (INT, NULL) — Latest PrusaLink job ID observed
- `last_state` (VARCHAR(50)) — Latest persisted printer/job state
- `updated_at` (TIMESTAMP)

### `square_mappings`
- `id` (INT, AUTO_INCREMENT, PK)
- `gcode_filename` (VARCHAR(255)) — e.g., 'Clicker_Base_Pink.gcode'
- `square_variation_id` (VARCHAR(255)) — CatalogObject ID in Square
- `quantity_produced` (INT) — Default 1

## 4. Key Features & Workflows

### A. QR Generator & Mobile Scanner Interface
- **QR Generation:** Dashboard UI to generate and print QR label sheets containing unique `qr_code_id` values.
- **Mobile QR Scan Workflow:**
  1. Open app on phone browser, tap "Scan Spool".
  2. Camera scans QR code on spool.
  3. App fetches spool details (or prompts to register new spool with custom starting weight if unregistered).
  4. App prompts: "Assign to Printer" -> [ Core One+ | MK4S ].
  5. If MK4S is selected, prompts: "Select MMU Slot" -> [ Slot 1 | Slot 2 | Slot 3 | Slot 4 | Slot 5 ].
  6. Submits assignment to update `active_printer_slots`.

### B. PrusaLink Autonomous Poller
- Polls `/api/v1/status` and `/api/v1/job` every 10–15 seconds.
- Uses the job's PrusaLink-provided download reference over HTTP. Legacy references are resolved through `/api/v1/files/{storage}/{path}` metadata to the documented raw download reference. It requests bytes 0–16383 and stops streaming after the first 16 KB; it never reads printer storage locally or downloads a complete G-code file.
- Reads PrusaLink's parsed file `meta` fields (`filament used [g]` and `filament used [g] per tool`) and falls back to regex-parsing the bounded raw G-code prefix. Per-tool totals are mapped to slots; a total-only estimate is assigned to the sole loaded spool, or shown only as a job total when multiple spools are loaded.
- While a job is active, the dashboard shows a red spool-bar overlay for the full projected filament use if the job completes. This is only a projection; no spool weight is changed during printing.
- At completion, scales G-code totals by the reported completion percentage (100% for a successful finish), then atomically deducts usage and cost only for known spool assignments and records the result in `print_jobs`. Total-only estimates with multiple loaded spools are recorded as print usage without guessing which spool to deduct from. Cancelled/interrupted jobs are settled at their last reported progress.
- `printer_state` persists the last observed job ID/state so a completion seen after a computer sleep or app restart can still be processed. An unfinished log is retried if the file prefix cannot be read or parsed.
- This proportional estimate assumes filament use follows overall progress; tool changes and print geometry can make actual consumption differ. Missing estimates are kept out of the dashboard rather than shown as tracking errors.
- Print claims allow actual grams to be entered for completed and cancelled prints, including jobs SpoolCentral missed.

### C. Square Inventory Sync
- When a job transitions from `PRINTING` to `FINISHED`:
  1. Checks filename against `square_mappings`.
  2. If matched, calls Square Inventory API (`batchChangeInventory`) to increment stock by `quantity_produced`.
  3. Logs entry into `print_jobs`.

### D. Offline Print Claims and Filament Corrections
- The Print jobs tab allows each recorded print to be reviewed/claimed separately and supports older history pagination. Missed jobs are recorded by entering the print name manually.
- The user selects finished or cancelled and records or corrects the grams assigned to each spool. Existing live deductions are not applied twice; correcting a claim reverses its prior spool deductions before applying the edited amounts.
- PrusaLink does not provide print-event history or measured extrusion telemetry; the G-code header provides planned totals, which SpoolCentral scales by reported progress.
- Claims update spool weights and costs and apply Square mappings only for completed prints.
- Correcting an already-finished claim does not change Square inventory; a finished job cannot be changed to cancelled.
- Inventory edits are available for both shared stock filament labels and individual opened spools. Editing a shared stock type also updates descriptive fields and fills in purchase prices on linked spools where the price was unknown. Editing an opened spool does not change its remaining weight; use Set weight for that.
- Filament stock and individual spools can record their purchase price. Per-print and all-time filament costs are estimated from each spool's price per net gram.