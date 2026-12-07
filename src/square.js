import { SquareClient, SquareEnvironment } from 'square';
import { randomUUID } from 'node:crypto';
import './secrets.js';
import { pool } from './db.js';

let client = process.env.SQUARE_ACCESS_TOKEN
  ? new SquareClient({
      token: process.env.SQUARE_ACCESS_TOKEN,
      environment: process.env.SQUARE_ENV === 'sandbox' ? SquareEnvironment.Sandbox : SquareEnvironment.Production
    })
  : null;

export function _setSquareClient(testClient) {
  const previous = client;
  client = testClient;
  return previous;
}

/**
 * Trigger Square POS inventory sync from settled spool weight thresholds.
 * When a spool settles and consumed grams meet or exceed a configured threshold,
 * stock is incremented in Square POS using the Square SDK.
 *
 * @param {object} spool - The spool record from database
 * @param {number} consumedG - Positive amount of filament consumed in grams
 * @param {number|string} eventId - Unique identifier (e.g. spool_usage_events ID) for idempotency
 * @returns {Promise<Array>} List of synchronized mappings
 */
export async function syncSettledWeight(spool, consumedG, eventId = randomUUID()) {
  if (!spool || !Number.isFinite(consumedG) || consumedG <= 0) return [];

  const [mappings] = await pool.query(
    `SELECT * FROM square_mappings
     WHERE weight_threshold_g IS NOT NULL
       AND weight_threshold_g > 0
       AND (spool_id IS NULL OR spool_id = ?)
     ORDER BY weight_threshold_g DESC`,
    [spool.id]
  );

  if (!mappings.length) return [];
  if (!client) {
    console.warn('[square] No Square access token configured; skipping inventory sync');
    return [];
  }

  const synced = [];
  for (const map of mappings) {
    const threshold = Number(map.weight_threshold_g);
    if (consumedG >= threshold) {
      const unitsProduced = Math.max(1, Math.floor(consumedG / threshold) * (Number(map.quantity_produced) || 1));
      const idempotencyKey = `spoolcentral-event-${eventId}-map-${map.id}`;

      try {
        await client.inventory.batchCreateChanges({
          idempotencyKey,
          changes: [{
            type: 'ADJUSTMENT',
            adjustment: {
              catalogObjectId: map.square_variation_id,
              locationId: process.env.SQUARE_LOCATION_ID,
              fromState: 'NONE',
              toState: 'IN_STOCK',
              quantity: String(unitsProduced),
              occurredAt: new Date().toISOString()
            }
          }]
        });

        console.log(`[square] Synced +${unitsProduced} for variation ${map.square_variation_id} (consumed ${consumedG.toFixed(1)}g >= threshold ${threshold}g)`);
        synced.push({
          mapping_id: map.id,
          square_variation_id: map.square_variation_id,
          units_produced: unitsProduced,
          threshold_g: threshold
        });
      } catch (err) {
        console.error(`[square] Failed to sync variation ${map.square_variation_id}:`, err.message);
      }
    }
  }

  return synced;
}
