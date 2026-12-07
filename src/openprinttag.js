/**
 * Zero-dependency Prusa OpenPrintTag (ISO15693 / NFC Forum Type 5) NDEF + CBOR parser.
 *
 * Supports:
 *  - RFC 8949 CBOR decoding (unsigned/negative ints, byte/text strings, arrays, maps,
 *    float16/float32/float64, booleans, null, semantic tags, indefinite-length items)
 *  - NFC Forum Type 5 (ISO15693) Capability Container + TLV (`0x03`) + NDEF MIME
 *    record (`application/vnd.openprinttag`) extraction, plus raw CBOR map fallback
 *  - Prusa OpenPrintTag integer-key specification (single main map or meta + main regions)
 *    as well as friendly JSON/string-key objects
 */

const OPENPRINTTAG_MIME = 'application/vnd.openprinttag';

// Prusa OpenPrintTag material_type enum (key 9)
export const MATERIAL_TYPE_ENUM = Object.freeze({
  0: 'PLA',
  1: 'PETG',
  2: 'TPU',
  3: 'ABS',
  4: 'ASA',
  5: 'PC',
  6: 'PCTG',
  7: 'PP',
  8: 'PA6',
  9: 'PA11',
  10: 'PA12',
  11: 'PA66',
  12: 'CPE',
  13: 'TPE',
  14: 'HIPS',
  15: 'PHA',
  16: 'PET',
  17: 'PEI',
  18: 'PBT',
  19: 'PVB',
  20: 'PVA',
  21: 'PEKK',
  22: 'PEEK',
  23: 'BVOH',
  24: 'TPC',
  25: 'PPS',
  26: 'PPSU',
  27: 'PVC',
  28: 'PEBA',
  29: 'PVDF',
  30: 'PPA',
  31: 'PCL',
  32: 'PES',
  33: 'PMMA',
  34: 'POM',
  35: 'PPE',
  36: 'PS',
  37: 'PSU',
  38: 'TPI',
  39: 'SBS'
});

const BREAK_SENTINEL = Symbol('CBOR_BREAK');

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === 'string') {
    const cleaned = input.trim().replace(/^0x/i, '').replace(/[\s:_-]+/g, '');
    if (!cleaned || cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) {
      return null;
    }
    return Buffer.from(cleaned, 'hex');
  }
  return null;
}

function decodeFloat16(u16) {
  const sign = (u16 & 0x8000) ? -1 : 1;
  const exp = (u16 >> 10) & 0x1F;
  const frac = u16 & 0x03FF;
  if (exp === 0) {
    return sign * Math.pow(2, -14) * (frac / 1024);
  }
  if (exp === 0x1F) {
    return frac ? Number.NaN : sign * Infinity;
  }
  return sign * Math.pow(2, exp - 15) * (1 + frac / 1024);
}

function readUintArg(buf, state, ai) {
  if (ai < 24) return ai;
  if (ai === 24) {
    if (state.offset + 1 > buf.length) throw new RangeError('CBOR truncated uint8');
    return buf[state.offset++];
  }
  if (ai === 25) {
    if (state.offset + 2 > buf.length) throw new RangeError('CBOR truncated uint16');
    const v = buf.readUInt16BE(state.offset);
    state.offset += 2;
    return v;
  }
  if (ai === 26) {
    if (state.offset + 4 > buf.length) throw new RangeError('CBOR truncated uint32');
    const v = buf.readUInt32BE(state.offset);
    state.offset += 4;
    return v;
  }
  if (ai === 27) {
    if (state.offset + 8 > buf.length) throw new RangeError('CBOR truncated uint64');
    const hi = buf.readUInt32BE(state.offset);
    const lo = buf.readUInt32BE(state.offset + 4);
    state.offset += 8;
    return hi * 4294967296 + lo;
  }
  throw new Error(`CBOR unsupported additional info: ${ai}`);
}

function decodeItem(buf, state, partial = false) {
  if (state.offset >= buf.length) {
    throw new RangeError('CBOR unexpected end of input');
  }
  const initial = buf[state.offset++];
  const major = initial >> 5;
  const ai = initial & 0x1F;

  switch (major) {
    case 0: // Unsigned integer
      return readUintArg(buf, state, ai);

    case 1: // Negative integer
      return -1 - readUintArg(buf, state, ai);

    case 2: { // Byte string
      if (ai === 31) {
        const chunks = [];
        while (state.offset < buf.length) {
          if (buf[state.offset] === 0xFF) { state.offset++; break; }
          const chunk = decodeItem(buf, state, partial);
          if (!Buffer.isBuffer(chunk)) throw new Error('CBOR indefinite byte string chunk must be bytes');
          chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      }
      const len = readUintArg(buf, state, ai);
      if (state.offset + len > buf.length) throw new RangeError('CBOR truncated byte string');
      const out = Buffer.from(buf.subarray(state.offset, state.offset + len));
      state.offset += len;
      return out;
    }

    case 3: { // UTF-8 text string
      if (ai === 31) {
        let out = '';
        while (state.offset < buf.length) {
          if (buf[state.offset] === 0xFF) { state.offset++; break; }
          const chunk = decodeItem(buf, state, partial);
          if (typeof chunk !== 'string') throw new Error('CBOR indefinite text string chunk must be text');
          out += chunk;
        }
        return out;
      }
      const len = readUintArg(buf, state, ai);
      if (state.offset + len > buf.length) throw new RangeError('CBOR truncated text string');
      const out = buf.toString('utf8', state.offset, state.offset + len);
      state.offset += len;
      return out;
    }

    case 4: { // Array
      const arr = [];
      if (ai === 31) {
        while (state.offset < buf.length) {
          if (buf[state.offset] === 0xFF) { state.offset++; break; }
          try {
            arr.push(decodeItem(buf, state, partial));
          } catch (e) {
            if (partial && e instanceof RangeError) break;
            throw e;
          }
        }
        return arr;
      }
      const len = readUintArg(buf, state, ai);
      for (let i = 0; i < len; i++) {
        try {
          arr.push(decodeItem(buf, state, partial));
        } catch (e) {
          if (partial && e instanceof RangeError) break;
          throw e;
        }
      }
      return arr;
    }

    case 5: { // Map
      const obj = {};
      if (ai === 31) {
        while (state.offset < buf.length) {
          if (buf[state.offset] === 0xFF) { state.offset++; break; }
          try {
            const k = decodeItem(buf, state, partial);
            const v = decodeItem(buf, state, partial);
            obj[String(k)] = v;
          } catch (e) {
            if (partial && e instanceof RangeError) break;
            throw e;
          }
        }
        return obj;
      }
      const len = readUintArg(buf, state, ai);
      for (let i = 0; i < len; i++) {
        try {
          const k = decodeItem(buf, state, partial);
          const v = decodeItem(buf, state, partial);
          obj[String(k)] = v;
        } catch (e) {
          if (partial && e instanceof RangeError) break;
          throw e;
        }
      }
      return obj;
    }

    case 6: { // Semantic tag
      readUintArg(buf, state, ai);
      return decodeItem(buf, state, partial);
    }

    case 7: { // Simple values & floats
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
      if (ai === 23) return undefined;
      if (ai === 24) {
        if (state.offset + 1 > buf.length) throw new RangeError('CBOR truncated simple value');
        return buf[state.offset++];
      }
      if (ai === 25) {
        if (state.offset + 2 > buf.length) throw new RangeError('CBOR truncated float16');
        const u16 = buf.readUInt16BE(state.offset);
        state.offset += 2;
        return decodeFloat16(u16);
      }
      if (ai === 26) {
        if (state.offset + 4 > buf.length) throw new RangeError('CBOR truncated float32');
        const v = buf.readFloatBE(state.offset);
        state.offset += 4;
        return v;
      }
      if (ai === 27) {
        if (state.offset + 8 > buf.length) throw new RangeError('CBOR truncated float64');
        const v = buf.readDoubleBE(state.offset);
        state.offset += 8;
        return v;
      }
      if (ai === 31) return BREAK_SENTINEL;
      return ai;
    }

    default:
      throw new Error(`CBOR invalid major type: ${major}`);
  }
}

/**
 * Decodes a single CBOR item from a Buffer, Uint8Array, or hex string.
 */
export function decodeCbor(buf) {
  const raw = toBuffer(buf);
  if (!raw || raw.length === 0) {
    throw new Error('decodeCbor requires a non-empty Buffer, Uint8Array, or hex string');
  }
  const state = { offset: 0 };
  return decodeItem(raw, state, false);
}

/**
 * Parses an NDEF message buffer and returns the payload Buffer of the first
 * MIME record matching `application/vnd.openprinttag` (or null if absent).
 */
function findOpenPrintTagNdefRecord(ndefBuf) {
  let pos = 0;
  while (pos < ndefBuf.length) {
    const hdr = ndefBuf[pos++];
    const me = (hdr & 0x40) !== 0;
    const sr = (hdr & 0x10) !== 0;
    const il = (hdr & 0x08) !== 0;
    const tnf = hdr & 0x07;

    if (pos >= ndefBuf.length) break;
    const typeLen = ndefBuf[pos++];

    let payloadLen = 0;
    if (sr) {
      if (pos >= ndefBuf.length) break;
      payloadLen = ndefBuf[pos++];
    } else {
      if (pos + 4 > ndefBuf.length) break;
      payloadLen = ndefBuf.readUInt32BE(pos);
      pos += 4;
    }

    let idLen = 0;
    if (il) {
      if (pos >= ndefBuf.length) break;
      idLen = ndefBuf[pos++];
    }

    if (pos + typeLen + idLen > ndefBuf.length) break;
    const typeStr = ndefBuf.toString('ascii', pos, pos + typeLen).toLowerCase();
    pos += typeLen + idLen;

    const availEnd = Math.min(ndefBuf.length, pos + payloadLen);
    if (tnf === 0x02 && typeStr === OPENPRINTTAG_MIME) {
      return Buffer.from(ndefBuf.subarray(pos, availEnd));
    }

    pos = availEnd;
    if (me) break;
  }
  return null;
}

/**
 * Extracts the raw OpenPrintTag CBOR payload Buffer from:
 *  - NFC Forum Type 5 (ISO15693) tag memory starting with CC (`0xE1`/`0xE2`) + TLV `0x03`
 *  - Type 5 TLV stream starting directly with `0x03`
 *  - Raw NDEF message containing an `application/vnd.openprinttag` MIME record
 *  - Raw CBOR map bytes (`0xA0..0xBF`)
 *
 * Returns a Buffer on success, or null if no OpenPrintTag payload can be extracted.
 */
export function extractOpenPrintTagPayload(hexOrBuf) {
  const buf = toBuffer(hexOrBuf);
  if (!buf || buf.length < 2) return null;

  let offset = 0;
  let sawType5Header = false;

  // NFC Forum Type 5 Capability Container (4-byte standard or 8-byte extended when CC[2] == 0x00)
  if (buf.length >= 4 && (buf[0] === 0xE1 || buf[0] === 0xE2)) {
    sawType5Header = true;
    offset = (buf[2] === 0x00 && buf.length >= 8) ? 8 : 4;
  }

  // Scan Type 5 TLV blocks (e.g. 0x00 NULL, 0x03 NDEF Message, 0xFE Terminator)
  if (sawType5Header || buf[0] === 0x03) {
    let pos = offset;
    while (pos < buf.length) {
      const tag = buf[pos++];
      if (tag === 0x00) continue; // NULL TLV
      if (tag === 0xFE) break;    // Terminator TLV
      if (pos >= buf.length) break;

      let len = buf[pos++];
      if (len === 0xFF) {
        if (pos + 2 > buf.length) break;
        len = buf.readUInt16BE(pos);
        pos += 2;
      }

      const end = Math.min(buf.length, pos + len);
      if (tag === 0x03) {
        const ndefSlice = buf.subarray(pos, end);
        const extracted = findOpenPrintTagNdefRecord(ndefSlice);
        if (extracted && extracted.length > 0) return extracted;
      }
      pos = end;
    }
  }

  // Try direct NDEF message (without Type 5 CC/TLV wrapper)
  if ((buf[0] & 0x07) === 0x02 && (buf[0] & 0x80) !== 0) {
    const directNdef = findOpenPrintTagNdefRecord(buf);
    if (directNdef && directNdef.length > 0) return directNdef;
  }

  // Fallback: raw CBOR map (major type 5: 0xA0..0xBF)
  if ((buf[0] & 0xE0) === 0xA0) {
    return Buffer.from(buf);
  }

  return null;
}

function normalizeRgbHex(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    if (value.length >= 3) {
      const r = value[0].toString(16).padStart(2, '0');
      const g = value[1].toString(16).padStart(2, '0');
      const b = value[2].toString(16).padStart(2, '0');
      return `#${(r + g + b).toUpperCase()}`;
    }
    return null;
  }
  if (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const r = value[0].toString(16).padStart(2, '0');
    const g = value[1].toString(16).padStart(2, '0');
    const b = value[2].toString(16).padStart(2, '0');
    return `#${(r + g + b).toUpperCase()}`;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/^#/, '').toUpperCase();
    if (/^[0-9A-F]{6}(?:[0-9A-F]{2})?$/.test(cleaned)) {
      return `#${cleaned.slice(0, 6)}`;
    }
  }
  return null;
}

function inferColorName(hex) {
  if (!hex || !/^#[0-9A-F]{6}$/i.test(hex)) return null;
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));

  if (l <= 0.14) return 'Black';
  if (l >= 0.90 && s <= 0.15) return 'White';
  if (s <= 0.12) return l >= 0.65 ? 'Silver' : 'Gray';

  let h = 0;
  if (delta > 0) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * (((b - r) / delta) + 2);
    else h = 60 * (((r - g) / delta) + 4);
    if (h < 0) h += 360;
  }

  if (h < 15 || h >= 345) return l < 0.35 ? 'Maroon' : 'Red';
  if (h < 42) return l < 0.35 ? 'Brown' : 'Orange';
  if (h < 68) return 'Yellow';
  if (h < 160) return 'Green';
  if (h < 195) return 'Cyan';
  if (h < 255) return 'Blue';
  if (h < 300) return 'Purple';
  return 'Pink';
}

function firstPresent(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
      return obj[k];
    }
  }
  return undefined;
}

function finitePos(v, max = 100000) {
  const n = Number(v);
  return (Number.isFinite(n) && n > 0 && n <= max) ? +n.toFixed(2) : null;
}

function finiteTemp(v) {
  const n = Number(v);
  return (Number.isFinite(n) && n >= 0 && n <= 600) ? Math.round(n) : null;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !Buffer.isBuffer(v) && !(v instanceof Uint8Array);
}

function looksLikeMainMap(map) {
  if (!isPlainObject(map)) return false;
  const mainKeys = [
    '9', '10', '11', '16', '17', '18', '19', '30', '34', '35', '37', '38', '52',
    'brand', 'brand_name', 'manufacturer', 'manufacturer_name',
    'material', 'material_type', 'material_name', 'material_abbreviation', 'filament_type',
    'primary_color', 'color_hex', 'color_rgba', 'color_rgb', 'color_name', 'color',
    'nominal_netto_full_weight', 'actual_netto_full_weight', 'nominal_weight_g', 'initial_weight_g',
    'empty_container_weight', 'empty_spool_tare_g', 'empty_tare_grams', 'tare_weight_g'
  ];
  return mainKeys.some(k => map[k] !== undefined);
}

function decodeOpenPrintTagMaps(payloadBuf) {
  const maps = [];
  const state = { offset: 0 };

  while (state.offset < payloadBuf.length) {
    const startOffset = state.offset;
    let item;
    try {
      item = decodeItem(payloadBuf, state, false);
    } catch {
      // Retry with partial map decoding if a 64-byte hardware read truncated trailing fields
      const partialState = { offset: startOffset };
      try {
        item = decodeItem(payloadBuf, partialState, true);
        if (isPlainObject(item) && Object.keys(item).length > 0) {
          maps.push(item);
        }
      } catch { /* ignore */ }
      break;
    }

    if (isPlainObject(item)) {
      maps.push(item);
      // OpenPrintTag v1 meta section uses key 0 (main_region_offset) to locate the main map after optional padding
      if (maps.length === 1 && !looksLikeMainMap(item) && Number.isInteger(item['0']) && item['0'] >= state.offset && item['0'] < payloadBuf.length) {
        state.offset = item['0'];
      }
    } else {
      break;
    }
  }

  if (maps.length === 0) return null;
  // Prefer the first map that contains main filament fields; otherwise merge all maps
  const mainMap = maps.find(looksLikeMainMap);
  if (mainMap) return mainMap;
  return Object.assign({}, ...maps);
}

const EMPTY_RESULT = Object.freeze({
  brand: null,
  material: null,
  color_name: null,
  color_hex: null,
  initial_weight_g: null,
  empty_spool_tare_g: null,
  notes: null,
  valid: false
});

/**
 * Parses a Prusa OpenPrintTag payload (Type 5 NDEF hex/Buffer, raw CBOR hex/Buffer,
 * or plain JS object with CBOR integer keys or friendly string keys).
 *
 * Returns:
 *   { brand, material, color_name, color_hex, initial_weight_g, empty_spool_tare_g, notes, valid }
 */
export function parseOpenPrintTag(input) {
  if (input == null) return { ...EMPTY_RESULT };

  let map = null;
  if (isPlainObject(input)) {
    map = isPlainObject(input.main) ? { ...input, ...input.main } : input;
  } else {
    const payload = extractOpenPrintTagPayload(input);
    if (!payload || payload.length === 0) return { ...EMPTY_RESULT };
    map = decodeOpenPrintTagMaps(payload);
  }

  if (!isPlainObject(map)) return { ...EMPTY_RESULT };

  // 1. Brand / Manufacturer (CBOR key 11)
  const rawBrand = firstPresent(map, ['11', 'brand_name', 'brand', 'manufacturer', 'manufacturer_name']);
  const brand = typeof rawBrand === 'string' && rawBrand.trim()
    ? rawBrand.trim().slice(0, 100)
    : null;

  // 2. Material (CBOR keys: 52 material_abbreviation, 9 material_type enum, 10 material_name)
  const rawAbbr = firstPresent(map, ['52', 'material_abbreviation']);
  const rawMatType = firstPresent(map, ['9', 'material_type']);
  const rawMatName = firstPresent(map, ['10', 'material_name']);
  const rawGenericMat = firstPresent(map, ['material', 'filament_type']);

  let material = null;
  if (typeof rawAbbr === 'string' && rawAbbr.trim()) {
    material = rawAbbr.trim();
  } else if (typeof rawGenericMat === 'string' && rawGenericMat.trim()) {
    material = rawGenericMat.trim();
  } else if (typeof rawMatType === 'number' && MATERIAL_TYPE_ENUM[rawMatType]) {
    material = MATERIAL_TYPE_ENUM[rawMatType];
  } else if (typeof rawMatType === 'string' && rawMatType.trim()) {
    material = rawMatType.trim();
  } else if (typeof rawMatName === 'string' && rawMatName.trim()) {
    material = rawMatName.trim();
  }
  if (material) material = material.slice(0, 50);

  // 3. Primary color RGB/RGBA (CBOR key 19) -> #RRGGBB + inferred color name
  const rawColor = firstPresent(map, ['19', 'primary_color', 'color_hex', 'color_rgba', 'color_rgb']);
  const colorHex = normalizeRgbHex(rawColor);
  const rawColorName = firstPresent(map, ['color_name', 'color']);
  const colorName = (typeof rawColorName === 'string' && rawColorName.trim())
    ? rawColorName.trim().slice(0, 50)
    : (colorHex ? inferColorName(colorHex) : null);

  // 4. Nominal / Net weight (CBOR keys 16 nominal_netto_full_weight, 17 actual_netto_full_weight)
  const rawWeight = firstPresent(map, [
    '16', '17',
    'nominal_netto_full_weight', 'actual_netto_full_weight',
    'nominal_weight_g', 'initial_weight_g', 'net_weight_g'
  ]);
  const initialWeightG = finitePos(rawWeight, 25000);

  // 5. Empty spool / container tare weight (CBOR key 18 empty_container_weight)
  const rawTare = firstPresent(map, [
    '18',
    'empty_container_weight', 'empty_spool_tare_g', 'empty_tare_grams', 'tare_weight_g'
  ]);
  const emptySpoolTareG = finitePos(rawTare, 5000);

  // 6. Notes (material_name if distinct, filament diameter, nozzle/bed temp ranges)
  const noteParts = [];
  if (typeof rawMatName === 'string' && rawMatName.trim()) {
    const cleanMatName = rawMatName.trim();
    if (!material || cleanMatName.toLowerCase() !== material.toLowerCase()) {
      noteParts.push(cleanMatName);
    }
  }

  const diameter = finitePos(firstPresent(map, ['30', 'filament_diameter', 'diameter_mm']), 10);
  if (diameter != null) {
    noteParts.push(`${diameter}mm`);
  }

  const minNozzle = finiteTemp(firstPresent(map, ['34', 'min_print_temperature', 'nozzle_temp_min_c']));
  const maxNozzle = finiteTemp(firstPresent(map, ['35', 'max_print_temperature', 'nozzle_temp_max_c']));
  if (minNozzle != null && maxNozzle != null) {
    noteParts.push(`Nozzle ${minNozzle}-${maxNozzle}°C`);
  } else if (minNozzle != null || maxNozzle != null) {
    noteParts.push(`Nozzle ${minNozzle ?? maxNozzle}°C`);
  }

  const minBed = finiteTemp(firstPresent(map, ['37', 'min_bed_temperature', 'bed_temp_min_c']));
  const maxBed = finiteTemp(firstPresent(map, ['38', 'max_bed_temperature', 'bed_temp_max_c']));
  if (minBed != null && maxBed != null) {
    noteParts.push(`Bed ${minBed}-${maxBed}°C`);
  } else if (minBed != null || maxBed != null) {
    noteParts.push(`Bed ${minBed ?? maxBed}°C`);
  }

  const notes = noteParts.length ? noteParts.join(' | ').slice(0, 255) : null;
  const valid = Boolean(brand || material || colorHex);

  return {
    brand,
    material,
    color_name: colorName,
    color_hex: colorHex,
    initial_weight_g: initialWeightG,
    empty_spool_tare_g: emptySpoolTareG,
    notes,
    valid
  };
}
