import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { pool } from '../src/db.js';
import {
  PRINTER_PROFILES,
  resolveEnvelope,
  resolvePrusaLegacyPrinterConfig,
  scanGcode,
  repairGcode,
  parseStlTriangles,
  scanMeshTriangles,
  repairMeshToBinaryStl,
  repairMeshTo3mf,
  analyzeMeshTopologyFromTriangles,
  repairManifoldMesh,
  parse3mfBuffer,
  readZipEntries,
  remapPaintColorHex,
  inspect3mfMetadata,
  convert3mfBuffer,
  router as scannerRouter
} from '../src/motion-scanner.js';

function makeBoxTriangles(x0, x1, y0, y1, z0, z1) {
  // 12 triangles forming a solid rectangular prism
  const p = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
  ];
  return [
    [p[0], p[2], p[1]], [p[0], p[3], p[2]],
    [p[4], p[5], p[6]], [p[4], p[6], p[7]],
    [p[0], p[1], p[5]], [p[0], p[5], p[4]],
    [p[2], p[3], p[7]], [p[2], p[7], p[6]],
    [p[1], p[2], p[6]], [p[1], p[6], p[5]],
    [p[3], p[0], p[4]], [p[3], p[4], p[7]]
  ];
}

function makeMinimalZip(files) {
  // Builds a valid Store (method=0) ZIP buffer in pure JS for 3MF testing
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(local, dataBuf);
    cdParts.push(cd);
    offset += local.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(cdParts.length, 8);
  eocd.writeUInt16LE(cdParts.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('G-code scanner catches ceiling crash, XY out-of-bounds, Z-stall speed & dangling G91, and Auto-Fix repairs them cleanly', () => {
  const mk4s = resolveEnvelope('prusa_mk4s');
  const badGcode = [
    'G90',
    'M83',
    'G28',
    'G1 Z0.2 F600',
    'G1 X100 Y100 E1.0 F3000',
    'G1 X265 Y100 F6000 ; slams X endstop!',
    'G1 Z219.5 F3600 ; unsafe Z feedrate + tight ceiling!',
    'G91',
    'G1 Z5.0 F600 ; relative lift pushes Z to 224.5 mm -> CEILING CRASH!',
    'G1 X120 Y120 E2.5 F1800 ; dangling G91 during extrusion!'
  ].join('\n');

  const rep = scanGcode(badGcode, mk4s, 'porch_goose.gcode');
  assert.equal(rep.status, 'FAIL');
  assert.ok(rep.counts.by_code.XY_OUT_OF_BOUNDS >= 1);
  assert.ok(rep.counts.by_code.UNSAFE_Z_FEEDRATE >= 1);
  assert.ok(rep.counts.by_code.Z_CEILING_EXCEEDED >= 1);
  assert.ok(rep.counts.by_code.STUCK_RELATIVE_MODE >= 1);

  const repaired = repairGcode(badGcode, mk4s, { preserve_z_margin: true });
  assert.ok(repaired.stats.clamped_z >= 1);
  assert.ok(repaired.stats.clamped_xy >= 1);
  assert.ok(repaired.stats.capped_z_feed >= 1);
  assert.ok(repaired.stats.fixed_relative_mode >= 1);

  const recheck = scanGcode(repaired.buffer.toString('utf8'), mk4s, 'porch_goose_FIXED.gcode');
  assert.equal(recheck.counts.by_code.Z_CEILING_EXCEEDED || 0, 0);
  assert.equal(recheck.counts.by_code.XY_OUT_OF_BOUNDS || 0, 0);
  assert.equal(recheck.counts.by_code.UNSAFE_Z_FEEDRATE || 0, 0);
  assert.equal(recheck.counts.by_code.STUCK_RELATIVE_MODE || 0, 0);
  assert.ok(recheck.stats.bounds.max_z <= mk4s.z_max - mk4s.z_safe_margin_mm + 0.01);
});

test('STL mesh scanner catches tall Porch Goose + stray outlier triangles, and Auto-Fix strips outliers & scales to fit', () => {
  const mk4s = resolveEnvelope('prusa_mk4s');
  // Main mesh: 100x100x224 mm floating at Z = 5..229 mm (1000 copies to create clean main cluster)
  const tris = [];
  for (let i = 0; i < 40; i++) {
    const z = 5 + (i / 40) * 224;
    tris.push(...makeBoxTriangles(0, 100, 0, 100, z, z + 5.9));
  }
  // Rogue stray floating triangle way up at Z = 320 mm!
  tris.push([[50, 50, 320], [51, 50, 320], [50, 51, 320]]);

  const rep = scanMeshTriangles(tris, mk4s, 'binary_stl', 'porch_goose.stl');
  assert.equal(rep.status, 'FAIL');
  assert.ok(rep.counts.by_code.OUTLIER_STRAY_VERTICES >= 1);
  assert.ok(rep.counts.by_code.Z_CEILING_EXCEEDED >= 1);
  assert.ok(rep.counts.by_code.FLOATING_OFF_BED >= 1);

  const repaired = repairMeshToBinaryStl(tris, mk4s, { strip_outliers: true, scale_to_fit: true, drop_to_bed: true, center_bed: true });
  assert.equal(repaired.stats.removed_outlier_triangles, 1);
  assert.ok(repaired.stats.applied_scale_pct < 100);

  const parsedFixed = parseStlTriangles(repaired.buffer);
  const recheck = scanMeshTriangles(parsedFixed.triangles, mk4s, parsedFixed.subtype, 'porch_goose_FIXED.stl');
  assert.equal(recheck.status, 'PASS');
  assert.equal(recheck.counts.critical, 0);
  assert.ok(recheck.stats.bounds.max_z <= 217.5);
  assert.ok(Math.abs(recheck.stats.bounds.min_z) < 0.05);
});

test('3MF ZIP archive parsing & HTTP /api/scanner/analyze + /api/scanner/repair end-to-end', async () => {
  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
  <model unit="millimeter">
    <resources>
      <object id="1" type="model">
        <mesh>
          <vertices>
            <vertex x="0" y="0" z="0"/>
            <vertex x="80" y="0" z="0"/>
            <vertex x="80" y="80" z="0"/>
            <vertex x="0" y="80" z="0"/>
            <vertex x="0" y="0" z="230"/>
            <vertex x="80" y="0" z="230"/>
            <vertex x="80" y="80" z="230"/>
            <vertex x="0" y="80" z="230"/>
          </vertices>
          <triangles>
            <triangle v1="0" v2="2" v3="1"/>
            <triangle v1="0" v2="3" v3="2"/>
            <triangle v1="4" v2="5" v3="6"/>
            <triangle v1="4" v2="6" v3="7"/>
          </triangles>
        </mesh>
      </object>
    </resources>
    <build>
      <item objectid="1" transform="1 0 0 0 1 0 0 0 1 50 50 0"/>
    </build>
  </model>`;

  const zipBuf = makeMinimalZip({
    '3D/3dmodel.model': modelXml,
    'Metadata/plate_1.gcode': 'G90\nG1 Z228 F600\n'
  });

  const parsed3mf = parse3mfBuffer(zipBuf);
  assert.equal(parsed3mf.triangles.length, 4);
  assert.ok(parsed3mf.embeddedGcode);

  const app = express();
  app.use(scannerRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const res = await fetch(`${base}/api/scanner/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': 'bookshelf.3mf',
        'X-Printer-Profile': 'prusa_mk4s'
      },
      body: zipBuf
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'FAIL');
    assert.equal(body.stats.bounds.size_z, 230);
    assert.equal(body.embedded_gcode_report.status, 'FAIL');

    // Now test HTTP /api/scanner/repair with X-Output-Format=stl scaling it safely down for MK4S
    const repRes = await fetch(`${base}/api/scanner/repair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': 'bookshelf.3mf',
        'X-Printer-Profile': 'prusa_mk4s',
        'X-Scale-To-Fit': 'true',
        'X-Output-Format': 'stl'
      },
      body: zipBuf
    });
    assert.equal(repRes.status, 200);
    assert.match(repRes.headers.get('content-disposition') || '', /bookshelf_FIXED\.stl/);
    const fixedBuf = Buffer.from(await repRes.arrayBuffer());
    const parsedOut = parseStlTriangles(fixedBuf);
    const checkOut = scanMeshTriangles(parsedOut.triangles, PRINTER_PROFILES.prusa_mk4s, 'binary_stl', 'bookshelf_FIXED.stl');
    assert.equal(checkOut.status, 'PASS');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('remapPaintColorHex remaps single-nibble, multi-nibble, and subdivided split trees accurately', () => {
  // Ext 1 ("4") -> Slot 3 ("0C")
  assert.equal(remapPaintColorHex('4', { 1: 3 }).hex, '0C');
  // Ext 3 ("0C") -> Slot 1 ("4")
  assert.equal(remapPaintColorHex('0C', { 3: 1 }).hex, '4');
  // Ext 4 ("1C") -> Slot 2 ("8")
  assert.equal(remapPaintColorHex('1C', { 4: 2 }).hex, '8');
  // Split node (split_sides=1 -> 2 children): root=1, child1=Ext1(4), child2=Ext2(8) -> serialized "841"
  // Swap 1 <-> 3: child1 becomes 0C, child2 stays 8 -> right-to-left: [1, C, 0, 8] -> reversed "80C1"
  const sub = remapPaintColorHex('841', { 1: 3, 2: 2 });
  assert.equal(sub.hex, '80C1');
  assert.deepEqual([...sub.extruders].sort(), [1, 2]);
});

test('Empty layer gap detection flags floating disconnected shells in meshes and missing layers in G-code', () => {
  const mk4s = resolveEnvelope('prusa_mk4s');
  // Two disconnected boxes: Z=0..20 and Z=35..55 -> 15 mm empty layer gap!
  const floatingTris = [
    ...makeBoxTriangles(0, 40, 0, 40, 0, 20),
    ...makeBoxTriangles(0, 40, 0, 40, 35, 55)
  ];
  const meshRep = scanMeshTriangles(floatingTris, mk4s, 'stl', 'floating_part.stl');
  assert.equal(meshRep.status, 'FAIL');
  assert.ok(meshRep.counts.by_code.EMPTY_LAYER_GAP >= 1);

  const gapGcode = 'G90\nM83\nG1 Z0.2 F600\nG1 X50 Y50 E1.0 F1800\nG1 Z2.4 F600\nG1 X60 Y60 E1.0 F1800\n';
  const gRep = scanGcode(gapGcode, mk4s, 'gap.gcode');
  assert.ok(gRep.counts.by_code.EMPTY_LAYER_GAP >= 1);
});

test('Cross-slicer 3MF conversion (Bambu -> PrusaSlicer) remaps paint_color to slic3rpe:mmu_segmentation and custom slots', async () => {
  const bambuModelXml = `<?xml version="1.0" encoding="UTF-8"?>
  <model unit="millimeter">
    <resources>
      <object id="1" name="Body" type="model">
        <mesh>
          <vertices>
            <vertex x="0" y="0" z="0"/><vertex x="40" y="0" z="0"/><vertex x="40" y="40" z="0"/><vertex x="0" y="40" z="0"/>
            <vertex x="0" y="0" z="40"/><vertex x="40" y="0" z="40"/><vertex x="40" y="40" z="40"/><vertex x="0" y="40" z="40"/>
          </vertices>
          <triangles>
            <triangle v1="0" v2="2" v3="1" paint_color="4"/>
            <triangle v1="0" v2="3" v3="2" paint_color="8"/>
            <triangle v1="4" v2="5" v3="6" paint_color="4"/>
            <triangle v1="4" v2="6" v3="7" paint_color="8"/>
          </triangles>
        </mesh>
      </object>
    </resources>
    <build><item objectid="1"/></build>
  </model>`;

  const bambuZip = makeMinimalZip({
    '3D/3dmodel.model': bambuModelXml,
    'Metadata/model_settings.config': '<config><object id="1"><metadata key="extruder" value="1"/></object></config>',
    'Metadata/project_settings.config': JSON.stringify({
      // Include an 8-digit RGBA Bambu hex to verify normalization to 7-char #RRGGBB for PrusaSlicer 3.0!
      filament_colour: ['#1E66D0FF', '#D32F2F'],
      filament_type: ['Bambu PLA Basic', 'PETG HF']
    })
  });

  const meta = inspect3mfMetadata(bambuZip);
  assert.equal(meta.source_slicer, 'bambu');
  assert.equal(meta.tools.length, 2);
  assert.equal(meta.tools[0].color_hex, '#1E66D0');
  assert.equal(meta.tools[0].painted_triangles, 2);

  // Convert Bambu -> PrusaSlicer remapping Tool 1 (Blue) -> Slot 3, Tool 2 (Red) -> Slot 1!
  const conv = convert3mfBuffer(bambuZip, PRINTER_PROFILES.prusa_mk39s, {
    target_slicer: 'prusa',
    tool_map: { 1: 3, 2: 1 },
    scale_to_fit: false
  });
  assert.equal(conv.stats.target_slicer, 'prusa');
  assert.equal(conv.stats.remapped_painted_triangles, 4);
  assert.equal(conv.stats.prusa_printer_model, 'MK3.9SMMU3');
  assert.equal(conv.stats.prusa_slot_count, 5);

  // Verify output ZIP emits a complete PrusaSlicer 2.9.0 project package recognized natively by BOTH
  // PrusaSlicer 2.9.x AND PrusaSlicer 3.0.0-alpha15 (via load_legacy_project + PresetMetadataLegacyLoader)!
  const outEntries = readZipEntries(conv.buffer);
  const outModel = outEntries.get('3D/3dmodel.model').readBuffer().toString('utf8');
  assert.match(outModel, /<metadata name="Application">PrusaSlicer-2\.9\.0<\/metadata>/);
  assert.match(outModel, /<metadata name="slic3rpe:Version3mf">1<\/metadata>/);
  assert.match(outModel, /<metadata name="slic3rpe:MmPaintingVersion">1<\/metadata>/);
  assert.match(outModel, /xmlns:slic3rpe="http:\/\/schemas\.slic3r\.org\/3mf\/2017\/06"/);
  assert.match(outModel, /slic3rpe:mmu_segmentation="0C"/); // Tool 1 -> Slot 3!
  assert.match(outModel, /slic3rpe:mmu_segmentation="4"/);  // Tool 2 -> Slot 1!
  assert.ok(!outEntries.has('Metadata/PrusaSlicer3_project.json'));

  const relsXml = outEntries.get('_rels/.rels').readBuffer().toString('utf8');
  assert.match(relsXml, /\/3D\/3dmodel\.model/);
  assert.doesNotMatch(relsXml, /PrusaSlicer3_project\.json/);

  // Verify PrusaSlicer model config (<volume firstid..lastid> + matrix + extruder)
  const peModelCfg = outEntries.get('Metadata/Slic3r_PE_model.config').readBuffer().toString('utf8');
  assert.match(peModelCfg, /<volume firstid="0" lastid="3">/);
  assert.match(peModelCfg, /key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/);
  assert.match(peModelCfg, /key="extruder" value="3"/);

  // Verify Slic3r_PE.config adheres strictly to PrusaSlicer `load_from_gcode_string_legacy()` rules:
  // Line 1 = header comment; every subsequent line starts with `; key = value`, len >= 10, no blank lines
  const peCfg = outEntries.get('Metadata/Slic3r_PE.config').readBuffer().toString('utf8');
  const peLines = peCfg.trimEnd().split('\n');
  assert.match(peLines[0], /^; generated by PrusaSlicer 2\.9\.0/);
  const kv = new Map();
  for (let i = 1; i < peLines.length; i++) {
    assert.ok(peLines[i].length >= 10, `Config line too short: ${peLines[i]}`);
    assert.match(peLines[i], /^; [a-z][a-z0-9_]{2,} = .+$/, `Invalid legacy INI line: ${peLines[i]}`);
    const m = peLines[i].match(/^; ([a-z0-9_]+) = (.+)$/);
    kv.set(m[1], m[2]);
  }
  assert.equal(kv.get('printer_technology'), 'FFF');
  assert.equal(kv.get('printer_model'), 'MK3.9SMMU3');
  assert.equal(kv.get('single_extruder_multi_material'), '1');
  assert.equal(kv.get('use_relative_e_distances'), '1');
  assert.equal(kv.get('support_material_extruder'), '0');
  assert.equal(kv.get('support_material_interface_extruder'), '0');
  assert.equal(kv.get('nozzle_diameter'), '0.4,0.4,0.4,0.4,0.4');
  assert.equal(kv.get('nozzle_high_flow'), '0,0,0,0,0');
  assert.equal(kv.get('extruder_offset'), '0x0,0x0,0x0,0x0,0x0');
  assert.equal(kv.get('bed_shape'), '0x0,250x0,250x210,0x210');

  // All 5 slot colors MUST be strict 7-char #RRGGBB with mapped Slot 1 = Red, Slot 3 = Blue!
  const extColors = kv.get('extruder_colour').split(';');
  assert.equal(extColors.length, 5);
  assert.equal(extColors[0], '#D32F2F');
  assert.equal(extColors[2], '#1E66D0');
  for (const hex of extColors) assert.match(hex, /^#[0-9A-F]{6}$/);
  assert.equal(kv.get('filament_colour'), kv.get('extruder_colour'));
  assert.equal(kv.get('filament_type').split(';').length, 5);
  assert.equal(kv.get('filament_type').split(';')[0], 'PETG');
  assert.equal(kv.get('filament_type').split(';')[2], 'PLA');
  assert.equal(kv.get('filament_settings_id').split(';').length, 5);
  assert.match(kv.get('filament_settings_id'), /^"Generic PETG";/);

  // Round-trip our converted Prusa 3MF back into inspect3mfMetadata cleanly!
  const roundTrip = inspect3mfMetadata(conv.buffer);
  assert.equal(roundTrip.source_slicer, 'prusa');
  assert.equal(roundTrip.total_painted_triangles, 4);
  assert.equal(roundTrip.tools.find(t => t.tool === 1)?.color_hex, '#D32F2F');
  assert.equal(roundTrip.tools.find(t => t.tool === 3)?.color_hex, '#1E66D0');
});

test('resolvePrusaLegacyPrinterConfig and multi-part Prusa 3MF assemblies select exact vendor models (COREONEMMU3, COREONE_INDX8T) and volume ranges', () => {
  assert.equal(resolvePrusaLegacyPrinterConfig(PRINTER_PROFILES.prusa_core_one, 1).printer_model, 'COREONE');
  assert.equal(resolvePrusaLegacyPrinterConfig(PRINTER_PROFILES.prusa_core_one, 3).printer_model, 'COREONEMMU3');
  assert.equal(resolvePrusaLegacyPrinterConfig(PRINTER_PROFILES.prusa_core_one, 5).slotCount, 5);
  const indx = resolvePrusaLegacyPrinterConfig(PRINTER_PROFILES.prusa_core_one, 7);
  assert.equal(indx.printer_model, 'COREONE_INDX8T');
  assert.equal(indx.slotCount, 8);
  assert.equal(indx.nozzleHighFlow, 1);
  assert.equal(indx.singleExtruderMM, 0);

  // Build a 2-part Bambu assembly (Part A = Tool 1, Part B = Tool 2) mapped to Slots 1 and 7 (INDX 8T!)
  const multiXml = `<?xml version="1.0" encoding="UTF-8"?>
  <model unit="millimeter">
    <resources>
      <object id="1" name="PartA" type="model"><mesh>
        <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="10" y="10" z="0"/><vertex x="0" y="10" z="0"/></vertices>
        <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/></triangles>
      </mesh></object>
      <object id="2" name="PartB" type="model"><mesh>
        <vertices><vertex x="10" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="20" y="10" z="0"/><vertex x="10" y="10" z="0"/></vertices>
        <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/></triangles>
      </mesh></object>
      <object id="3" name="ShelfAssembly" type="model"><components>
        <component objectid="1"/><component objectid="2"/>
      </components></object>
    </resources>
    <build><item objectid="3"/></build>
  </model>`;

  const zip = makeMinimalZip({
    '3D/3dmodel.model': multiXml,
    'Metadata/model_settings.config': '<config><object id="3"><part id="1"><metadata key="extruder" value="1"/></part><part id="2"><metadata key="extruder" value="2"/></part></object></config>',
    'Metadata/project_settings.config': JSON.stringify({ filament_colour: ['#111111', '#9933CC'], filament_type: ['PLA', 'PLA'] })
  });

  const conv = convert3mfBuffer(zip, PRINTER_PROFILES.prusa_core_one, {
    target_slicer: 'prusa',
    tool_map: { 1: 1, 2: 7 }
  });
  assert.equal(conv.stats.prusa_printer_model, 'COREONE_INDX8T');
  assert.equal(conv.stats.prusa_slot_count, 8);
  assert.equal(conv.stats.objects_out, 1); // Grouped into 1 multi-volume Prusa object!

  const outEntries = readZipEntries(conv.buffer);
  const peModelCfg = outEntries.get('Metadata/Slic3r_PE_model.config').readBuffer().toString('utf8');
  assert.match(peModelCfg, /<volume firstid="0" lastid="1">[\s\S]*?key="extruder" value="1"/);
  assert.match(peModelCfg, /<volume firstid="2" lastid="3">[\s\S]*?key="extruder" value="7"/);
  const peCfg = outEntries.get('Metadata/Slic3r_PE.config').readBuffer().toString('utf8');
  assert.match(peCfg, /; printer_model = COREONE_INDX8T/);
  assert.match(peCfg, /; nozzle_diameter = 0\.4,0\.4,0\.4,0\.4,0\.4,0\.4,0\.4,0\.4/);
  assert.match(peCfg, /; nozzle_high_flow = 1,1,1,1,1,1,1,1/);
  const extRow = peCfg.match(/; extruder_colour = (.+)/)[1].split(';');
  assert.equal(extRow.length, 8);
  assert.equal(extRow[0], '#111111');
  assert.equal(extRow[6], '#9933CC');
});

test('PrusaSlicer 3.0 JSON-only facets annotation round-trips cleanly to Bambu Studio with slot remapping', () => {
  const ps3ModelXml = `<?xml version="1.0" encoding="UTF-8"?>
  <model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
    <metadata name="Application">PrusaSlicer-3.0.0</metadata>
    <resources>
      <object id="1" name="StarPanel" type="model">
        <mesh>
          <vertices>
            <vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="20" y="20" z="0"/><vertex x="0" y="20" z="0"/>
          </vertices>
          <triangles>
            <triangle v1="0" v2="2" v3="1"/>
            <triangle v1="0" v2="3" v3="2"/>
          </triangles>
        </mesh>
      </object>
    </resources>
    <build><item objectid="1"/></build>
  </model>`;

  const ps3Zip = makeMinimalZip({
    '3D/3dmodel.model': ps3ModelXml,
    'Metadata/PrusaSlicer3_project.json': JSON.stringify({
      objects: [{ id: 1, volumes: [{ id: 1, type: 'ModelPart', volume_settings: { extruder: 1 } }], object_settings: { extruder: 1 } }],
      project: { id: 'test', version: 1 },
      config_containers: []
    }),
    'Metadata/Slic3r_facets_annotation.json': JSON.stringify([{
      id: 1,
      mmSegmentationFacetsVersion: 1,
      mmSegmentationFacets: [
        { triangle: 0, dividing: '4' },
        { triangle: 1, dividing: '2C' } // Slot 5!
      ]
    }])
  });

  const meta = inspect3mfMetadata(ps3Zip);
  assert.equal(meta.source_slicer, 'prusa');
  assert.equal(meta.total_painted_triangles, 2);
  assert.equal(meta.tools.find(t => t.tool === 5)?.painted_triangles, 1);

  const toBambu = convert3mfBuffer(ps3Zip, PRINTER_PROFILES.prusa_core_one, {
    target_slicer: 'bambu',
    tool_map: { 1: 1, 5: 2 }
  });
  assert.equal(toBambu.stats.remapped_painted_triangles, 2);
  const outEntries = readZipEntries(toBambu.buffer);
  const outModel = outEntries.get('3D/3dmodel.model').readBuffer().toString('utf8');
  assert.match(outModel, /paint_color="4"/);
  assert.match(outModel, /paint_color="8"/); // Slot 5 -> Tool 2!
});

test('Auto-Fix exports repaired 3MF preserving colors, exports STL on demand, and drops post-rounding degenerate slivers', async () => {
  const coloredPrusaXml = `<?xml version="1.0" encoding="UTF-8"?>
  <model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">
    <metadata name="Application">PrusaSlicer-2.9.0</metadata>
    <metadata name="slic3rpe:Version3mf">1</metadata>
    <metadata name="slic3rpe:MmPaintingVersion">1</metadata>
    <resources>
      <object id="1" name="AddieTag" type="model">
        <mesh>
          <vertices>
            <vertex x="0" y="0" z="0"/><vertex x="260" y="0" z="0"/><vertex x="260" y="130" z="0"/><vertex x="0" y="130" z="0"/>
            <vertex x="0" y="0" z="2"/><vertex x="260" y="0" z="2"/><vertex x="260" y="130" z="2"/><vertex x="0" y="130" z="2"/>
            <vertex x="10" y="10" z="0"/><vertex x="10.00001" y="10.00001" z="0"/><vertex x="10.00002" y="10.0000201" z="0"/>
          </vertices>
          <triangles>
            <triangle v1="0" v2="2" v3="1" slic3rpe:mmu_segmentation="4"/>
            <triangle v1="0" v2="3" v3="2" slic3rpe:mmu_segmentation="8"/>
            <triangle v1="4" v2="5" v3="6" slic3rpe:mmu_segmentation="4"/>
            <triangle v1="4" v2="6" v3="7" slic3rpe:mmu_segmentation="8"/>
            <triangle v1="8" v2="9" v3="10" slic3rpe:mmu_segmentation="4"/>
          </triangles>
        </mesh>
      </object>
    </resources>
    <build><item objectid="1"/></build>
  </model>`;

  const prusa3mf = makeMinimalZip({
    '3D/3dmodel.model': coloredPrusaXml,
    'Metadata/Slic3r_PE_model.config': '<config><object id="1"><metadata type="object" key="extruder" value="1"/></object></config>',
    'Metadata/Slic3r_PE.config': '; generated by PrusaSlicer 2.9.0\n; extruder_colour = #FF5500;#00AAFF\n; filament_colour = #FF5500;#00AAFF\n; filament_type = PLA;PETG\n'
  });

  // Also test STL float32 rounding sliver directly (areaSq > 1e-12 in float64, collapses to 0 in float32!)
  const sliverTris = [
    ...makeBoxTriangles(0, 260, 0, 120, 0, 2),
    [[100, 100, 0], [100.00001, 100, 0], [100.000005, 100.000001, 0]]
  ];
  const stlFixed = repairMeshToBinaryStl(sliverTris, PRINTER_PROFILES.prusa_core_one, { scale_to_fit: true });
  const stlRep = scanMeshTriangles(parseStlTriangles(stlFixed.buffer).triangles, PRINTER_PROFILES.prusa_core_one, 'binary_stl', 'sliver_FIXED.stl');
  assert.equal(stlRep.stats.degenerate_triangles, 0);
  assert.equal(stlRep.status, 'PASS');

  const stlAs3mf = repairMeshTo3mf(sliverTris, PRINTER_PROFILES.prusa_core_one, { name: 'Sliver', scale_to_fit: true });
  const stlAs3mfRep = scanMeshTriangles(parse3mfBuffer(stlAs3mf.buffer).triangles, PRINTER_PROFILES.prusa_core_one, '3mf', 'sliver_FIXED.3mf');
  assert.equal(stlAs3mfRep.stats.degenerate_triangles, 0);
  assert.equal(stlAs3mfRep.status, 'PASS');

  const app = express();
  app.use(scannerRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Default repair for .3mf preserves .3mf format, colors, paint attributes, and drops degenerate sliver
    const res3mf = await fetch(`${base}/api/scanner/repair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': 'Addie-Tag_prusa.3mf',
        'X-Printer-Profile': 'prusa_core_one',
        'X-Scale-To-Fit': 'true'
      },
      body: prusa3mf
    });
    assert.equal(res3mf.status, 200);
    assert.match(res3mf.headers.get('content-disposition') || '', /Addie-Tag_prusa_FIXED\.3mf/);
    const sum3mf = JSON.parse(res3mf.headers.get('x-repair-summary') || '{}');
    assert.equal(sum3mf.output_format, '3mf');
    assert.equal(sum3mf.removed_bad_triangles, 1);
    assert.equal(sum3mf.remapped_painted_triangles, 4);

    const fixed3mfBuf = Buffer.from(await res3mf.arrayBuffer());
    const fixedMeta = inspect3mfMetadata(fixed3mfBuf);
    assert.equal(fixedMeta.source_slicer, 'prusa');
    assert.equal(fixedMeta.total_painted_triangles, 4);
    assert.equal(fixedMeta.tools[0].color_hex, '#FF5500');
    assert.equal(fixedMeta.tools[1].color_hex, '#00AAFF');
    const recheck3mf = scanMeshTriangles(parse3mfBuffer(fixed3mfBuf).triangles, PRINTER_PROFILES.prusa_core_one, '3mf', 'Addie-Tag_prusa_FIXED.3mf');
    assert.equal(recheck3mf.stats.degenerate_triangles, 0);
    assert.equal(recheck3mf.status, 'PASS');

    // Explicit X-Output-Format: stl still exports binary STL cleanly with 0 degenerate triangles
    const resStl = await fetch(`${base}/api/scanner/repair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': 'Addie-Tag_prusa.3mf',
        'X-Printer-Profile': 'prusa_core_one',
        'X-Scale-To-Fit': 'true',
        'X-Output-Format': 'stl'
      },
      body: prusa3mf
    });
    assert.equal(resStl.status, 200);
    assert.match(resStl.headers.get('content-disposition') || '', /Addie-Tag_prusa_FIXED\.stl/);
    const fixedStlBuf = Buffer.from(await resStl.arrayBuffer());
    const recheckStl = scanMeshTriangles(parseStlTriangles(fixedStlBuf).triangles, PRINTER_PROFILES.prusa_core_one, 'binary_stl', 'Addie-Tag_prusa_FIXED.stl');
    assert.equal(recheckStl.stats.degenerate_triangles, 0);
    assert.equal(recheckStl.status, 'PASS');

    // STL input can also export repaired .3mf via X-Output-Format: 3mf
    const resStlTo3mf = await fetch(`${base}/api/scanner/repair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': 'tag.stl',
        'X-Printer-Profile': 'prusa_core_one',
        'X-Scale-To-Fit': 'true',
        'X-Output-Format': '3mf'
      },
      body: stlFixed.buffer
    });
    assert.equal(resStlTo3mf.status, 200);
    assert.match(resStlTo3mf.headers.get('content-disposition') || '', /tag_FIXED\.3mf/);
    const recheckStlTo3mf = scanMeshTriangles(parse3mfBuffer(Buffer.from(await resStlTo3mf.arrayBuffer())).triangles, PRINTER_PROFILES.prusa_core_one, '3mf', 'tag_FIXED.3mf');
    assert.equal(recheckStlTo3mf.stats.degenerate_triangles, 0);
    assert.equal(recheckStlTo3mf.status, 'PASS');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Multi-volume Prusa 3MF preserves all volume extruders/names on repair and ignores unused slots when picking MMU3 vs INDX8T', async () => {
  // 1. Bambu 3MF with 5 filament slots where ONLY Tool 1 (Blue) and Tool 3 (Black) are used in geometry.
  //    Mapping unused Tools 4/5 to Slots 6/7 must NOT force COREONE_INDX8T over COREONEMMU3!
  const bambuXml = `<?xml version="1.0" encoding="UTF-8"?>
  <model unit="millimeter">
    <resources>
      <object id="1" type="model"><mesh>
        <vertices><vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="20" y="20" z="0"/><vertex x="0" y="20" z="0"/></vertices>
        <triangles><triangle v1="0" v2="2" v3="1" paint_color="0C"/><triangle v1="0" v2="3" v3="2"/></triangles>
      </mesh></object>
      <object id="2" type="model"><mesh>
        <vertices><vertex x="0" y="0" z="1"/><vertex x="10" y="0" z="1"/><vertex x="10" y="10" z="1"/><vertex x="0" y="10" z="1"/></vertices>
        <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/></triangles>
      </mesh></object>
      <object id="3" type="model"><components>
        <component objectid="1"/><component objectid="2"/>
      </components></object>
    </resources>
    <build><item objectid="3"/></build>
  </model>`;

  const bambuZip = makeMinimalZip({
    '3D/3dmodel.model': bambuXml,
    'Metadata/model_settings.config': [
      '<config><object id="3">',
      '  <metadata value="TagAssembly" key="name"/>',
      '  <metadata value="1" key="extruder"/>',
      '  <part id="1" subtype="normal_part"><metadata value="Base" key="name"/></part>',
      '  <part id="2" subtype="normal_part"><metadata value="Logo" key="name"/><metadata value="3" key="extruder"/></part>',
      '</object></config>'
    ].join('\n'),
    'Metadata/project_settings.config': JSON.stringify({
      filament_colour: ['#0097DF', '#FFFFFF', '#000000', '#161616', '#161616'],
      filament_type: ['PLA', 'PLA', 'PLA', 'ABS', 'TPU']
    })
  });

  const conv = convert3mfBuffer(bambuZip, PRINTER_PROFILES.prusa_core_one, {
    target_slicer: 'prusa',
    tool_map: { 1: 5, 2: 2, 3: 1, 4: 6, 5: 7 }
  });
  assert.equal(conv.stats.prusa_printer_model, 'COREONEMMU3');
  assert.equal(conv.stats.prusa_slot_count, 5);
  assert.deepEqual(conv.stats.active_slots, [1, 5]);
  const convEntries = readZipEntries(conv.buffer);
  const peModel = convEntries.get('Metadata/Slic3r_PE_model.config').readBuffer().toString('utf8');
  assert.match(peModel, /key="name" value="TagAssembly"/);
  assert.match(peModel, /<volume firstid="0" lastid="1">[\s\S]*?key="name" value="Base"[\s\S]*?key="extruder" value="5"/);
  assert.match(peModel, /<volume firstid="2" lastid="3">[\s\S]*?key="name" value="Logo"[\s\S]*?key="extruder" value="1"/);

  // 2. Now repair/re-convert that multi-volume Prusa 3MF and verify BOTH volumes + extruders survive!
  const repaired = convert3mfBuffer(conv.buffer, PRINTER_PROFILES.prusa_core_one, {
    target_slicer: 'prusa',
    tool_map: {}
  });
  assert.equal(repaired.stats.prusa_printer_model, 'COREONEMMU3');
  assert.deepEqual(repaired.stats.active_slots, [1, 5]);
  assert.equal(repaired.stats.remapped_painted_triangles, 1);
  const repEntries = readZipEntries(repaired.buffer);
  const repModelCfg = repEntries.get('Metadata/Slic3r_PE_model.config').readBuffer().toString('utf8');
  assert.match(repModelCfg, /<volume firstid="0" lastid="1">[\s\S]*?key="name" value="Base"[\s\S]*?key="extruder" value="5"/);
  assert.match(repModelCfg, /<volume firstid="2" lastid="3">[\s\S]*?key="name" value="Logo"[\s\S]*?key="extruder" value="1"/);
});

test('Manifold repair detects and closes 60 open boundary edges, fixes T-junctions, welds vertices, and orients normals in STL and colored 3MF', () => {
  // 1. 15 cubes each missing their top face (2 triangles) = 15 * 4 = 60 open boundary edges!
  const openTris = [];
  for (let i = 0; i < 15; i++) {
    const x0 = i * 12;
    const cube = makeBoxTriangles(x0, x0 + 10, 0, 10, 0, 10);
    // Drop top face (triangles index 2 & 3 -> p4..p7 rim open = 4 open edges)
    for (let ti = 0; ti < cube.length; ti++) {
      if (ti === 2 || ti === 3) continue;
      // Flip one side triangle deliberately to test normal orientation repair too!
      if (i === 0 && ti === 4) openTris.push([cube[ti][0], cube[ti][2], cube[ti][1]]);
      else openTris.push(cube[ti]);
    }
  }
  const scanBefore = scanMeshTriangles(openTris, PRINTER_PROFILES.prusa_core_one, 'stl', 'parametric_60_open.stl');
  assert.equal(scanBefore.stats.open_edges, 60);
  assert.ok(scanBefore.counts.by_code.OPEN_BOUNDARY_EDGES >= 1);
  assert.ok(scanBefore.counts.by_code.INVERTED_NORMALS >= 1);

  const stlRepaired = repairMeshToBinaryStl(openTris, PRINTER_PROFILES.prusa_core_one, { scale_to_fit: false });
  assert.equal(stlRepaired.stats.filled_holes, 15);
  assert.equal(stlRepaired.stats.filled_triangles, 30);
  assert.equal(stlRepaired.stats.remaining_open_edges, 0);
  assert.ok(stlRepaired.stats.flipped_triangles >= 1);
  const recheckStl = scanMeshTriangles(parseStlTriangles(stlRepaired.buffer).triangles, PRINTER_PROFILES.prusa_core_one, 'binary_stl', 'fixed.stl');
  assert.equal(recheckStl.status, 'PASS');
  assert.equal(recheckStl.stats.open_edges, 0);
  assert.equal(recheckStl.stats.non_manifold_edges, 0);
  assert.equal(recheckStl.stats.winding_conflicts, 0);

  // 2. T-junction test: cube where front face midpoint splits the top rim edge without splitting the top face
  const tjVerts = [
    [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
    [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10],
    [5, 0, 10] // vertex 8 sits on midpoint of edge (4, 5)!
  ];
  const tjTris = [
    // Bottom
    { v1: 0, v2: 2, v3: 1 }, { v1: 0, v2: 3, v3: 2 },
    // Top (uses unsplit edge 4 -> 5!)
    { v1: 4, v2: 5, v3: 6 }, { v1: 4, v2: 6, v3: 7 },
    // Front split at midpoint 8 -> creates T-junction (5->8, 8->4 vs 4->5)!
    { v1: 0, v2: 1, v3: 8 }, { v1: 1, v2: 5, v3: 8 }, { v1: 0, v2: 8, v3: 4 },
    // Remaining 3 sides
    { v1: 2, v2: 3, v3: 7 }, { v1: 2, v2: 7, v3: 6 },
    { v1: 1, v2: 2, v3: 6 }, { v1: 1, v2: 6, v3: 5 },
    { v1: 3, v2: 0, v3: 4 }, { v1: 3, v2: 4, v3: 7 }
  ];
  const tjFixed = repairManifoldMesh(tjVerts, tjTris);
  assert.ok(tjFixed.stats.fixed_t_junctions >= 1);
  assert.equal(tjFixed.stats.remaining_open_edges, 0);
  assert.equal(tjFixed.stats.remaining_non_manifold_edges, 0);

  // 3. Colored 3MF with missing painted face -> hole gets filled preserving paint_color/mmu_segmentation!
  const openColoredXml = `<?xml version="1.0" encoding="UTF-8"?>
  <model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">
    <metadata name="Application">PrusaSlicer-2.9.0</metadata>
    <resources>
      <object id="1" name="OpenTag" type="model"><mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="10" y="10" z="0"/><vertex x="0" y="10" z="0"/>
          <vertex x="0" y="0" z="10"/><vertex x="10" y="0" z="10"/><vertex x="10" y="10" z="10"/><vertex x="0" y="10" z="10"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1" slic3rpe:mmu_segmentation="4"/>
          <triangle v1="0" v2="3" v3="2" slic3rpe:mmu_segmentation="4"/>
          <triangle v1="0" v2="1" v3="5" slic3rpe:mmu_segmentation="8"/>
          <triangle v1="0" v2="5" v3="4" slic3rpe:mmu_segmentation="8"/>
          <triangle v1="2" v2="3" v3="7" slic3rpe:mmu_segmentation="8"/>
          <triangle v1="2" v2="7" v3="6" slic3rpe:mmu_segmentation="8"/>
          <triangle v1="1" v2="2" v3="6" slic3rpe:mmu_segmentation="8"/>
          <triangle v1="1" v2="6" v3="5" slic3rpe:mmu_segmentation="8"/>
          <triangle v1="3" v2="0" v3="4" slic3rpe:mmu_segmentation="8"/>
          <triangle v1="3" v2="4" v3="7" slic3rpe:mmu_segmentation="8"/>
        </triangles>
      </mesh></object>
    </resources>
    <build><item objectid="1"/></build>
  </model>`;
  const openZip = makeMinimalZip({
    '3D/3dmodel.model': openColoredXml,
    'Metadata/Slic3r_PE.config': '; generated by PrusaSlicer 2.9.0\n; extruder_colour = #FF0000;#00FF00\n; filament_colour = #FF0000;#00FF00\n; filament_type = PLA;PLA\n'
  });
  const fixed3mf = convert3mfBuffer(openZip, PRINTER_PROFILES.prusa_core_one, { target_slicer: 'prusa' });
  assert.equal(fixed3mf.stats.filled_holes, 1);
  assert.equal(fixed3mf.stats.filled_triangles, 2);
  assert.equal(fixed3mf.stats.remaining_open_edges, 0);
  assert.equal(fixed3mf.stats.remapped_painted_triangles, 12);
  const reTopo = analyzeMeshTopologyFromTriangles(parse3mfBuffer(fixed3mf.buffer).triangles);
  assert.equal(reTopo.open_edges, 0);
  assert.equal(reTopo.non_manifold_edges, 0);
  assert.equal(reTopo.winding_conflicts, 0);
});

after(async () => {
  await pool.end();
});
