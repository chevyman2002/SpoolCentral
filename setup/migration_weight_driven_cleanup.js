// SpoolCentral: Standalone runner for the brand-agnostic, weight-driven database cleanup migration.
// Usage: node setup/migration_weight_driven_cleanup.js
import { migrateWeightDrivenCleanup } from '../src/migrate.js';
import { pool } from '../src/db.js';

try {
  await migrateWeightDrivenCleanup();
  console.log('[migration_weight_driven_cleanup] Complete.');
} finally {
  await pool.end();
}
