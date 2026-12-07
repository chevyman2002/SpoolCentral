// ============================================================================
// SPOOLCENTRAL UNIVERSAL DROP-IN SCALE PUCK — v1.0 (MANIFOLD, SUPPORT-FREE)
// ============================================================================
// Phase C Companion Hardware CAD for SpoolCentral-Node.ino (v8.8+)
//
// TARGET UNIVERSAL FIT:
//   - Standard 4L Cereal Dryboxes (Wildone / PRAKI / Skroam: ~205 x 100 x 240 mm)
//   - IKEA Samla 22L Bins (fits 4 pucks side-by-side: 4 x 92 = 368 mm < 390 mm)
//   - Polymaker PolyDryer Boxes & Open Shelf Filament Racks
//
// ASSEMBLED ENVELOPE & VERIFIED CLEARANCE SUMMARY:
//   - Outer Chassis Footprint : 190.0 mm (L) x 92.0 mm (W) x 36.0 mm (H bezel)
//                               (37.0 mm crest at 608ZZ bearing top)
//   - 180 mm Mini Bed Fit     : EVERY printable part <= 176.0 mm (fits flat on
//                               Prusa MINI / Bambu A1 Mini 180 x 180 mm beds!)
//   - Roller Pitch            : 115.0 mm center-to-center (Y_f=45.5, Y_r=160.5)
//   - Spool Center (Nadir)    : Y = 103.0 mm (200 mm spool spans Y = 3.0..203.0,
//                               fits inside 205 mm 4L cereal box with OLED flush
//                               against front wall!)
//   - Spool Tangency (200 mm) : R_spool=100, R_608ZZ=11, d=57.5 ->
//                               h_c = sqrt(111^2 - 57.5^2) = 94.946 mm
//                               Z_axle = 26.0 mm ->
//                                 Spool Bottom = 20.95 mm (195 mm spool: 20.51 mm)
//                                 Spool Top    = 220.95 mm (19.05 mm headroom in
//                                                240 mm tall 4L cereal drybox!)
//   - Spool-to-Base-Deck Gap  : 20.95 - 14.20 = 6.75 mm (>= 4.0 mm target)
//   - RFID Antenna-to-Spool   : 20.95 - 12.50 = 8.45 mm (<= 12.0 mm target)
//   - Load Cell Deflection Gap: 5.00 - 2.20 = 2.80 mm (>= 2.5 mm target)
//   - Cradle-to-Fixed-LC Gap  : 20.20 - 17.70 = 2.50 mm (true scale isolation)
//   - Spool Width Support     : 50 to 74 mm wide 1 kg spools (76.0 mm inner
//                               cradle width; zero wall contact!)
//
// RECOMMENDED PRINT SETTINGS (100% SUPPORT-FREE):
//   - Material     : PETG or ABS recommended (handles heated dryboxes / PolyDryer)
//   - Layer Height : 0.20 mm
//   - Perimeters   : 3 walls (1.2-1.35 mm perimeter thickness)
//   - Infill       : 20% Gyroid (use 35-40% on "cradle" for maximum stiffness)
//   - Supports     : NONE (all overhangs <= 45 deg; roller pins print flat)
//
// BILL OF MATERIALS (PER PUCK):
//   - 1x 5 kg Straight-Bar Load Cell (80 x 12.7 x 12.7 mm, M5 fixed / M4 load, 15 mm pitch)
//   - 4x 608ZZ Ball Bearings (22 mm OD x 7 mm W x 8 mm ID)
//   - 2x M5 x 12 mm Flat-Head Countersunk Screws (load cell fixed end -> base)
//   - 2x M4 x 12 mm Flat-Head Countersunk Screws (cradle + 2.5 mm spacer -> load cell free end)
//   - 4x M2.5 x 6 mm Screws (+ optional M2.5 brass heat-set inserts for Carrier PCB)
//   - 2x M2.5 x 6 mm Screws (optional front bezel locking screws)
//   - 1x 0.96" SSD1306 I2C OLED (27.3 x 27.8 mm PCB)
//   - 1x RFID Module: PN5180 (25 x 25 mm, default) OR PN532 (42.7 x 40.4 mm)
//   - 1x SpoolCentral Carrier PCB v1.0 (54 x 38 mm) OR discrete ESP32-C3 SuperMini
//        + HX711 + AHT20 + compact 5V power perfboard (28.8 x 8.75 mm)
//   - 1x 5V Power Input (USB-C pigtail or 2-pin JST-SM; + optional 2nd JST-SM for PWR OUT)
// ============================================================================

/* [Export & Part Selection] */
// Select part to render/export:
part = "all"; // ["all", "base", "cradle", "roller_pins", "bezel_cover", "assembled"]

/* [Electronics Configuration] */
// Parametric RFID module pocket (auto-detected by SpoolCentral-Node.ino v8.8+):
rfid_type = "pn5180"; // ["pn5180", "pn532"]
// Electronics mounting bay layout:
mounting_mode = "carrier_pcb"; // ["carrier_pcb", "discrete"]
// Carrier PCB M2.5 standoff bore (3.2 mm = heat-set brass insert, 2.3 mm = direct self-tap):
carrier_boss_bore = 3.2;
// Rear daisy-chain PWR OUT port (false = breakaway knockout, true = open cutout):
pwr_out_open = false;

/* [Preview Options] */
// In part = "assembled", show translucent load cell, 608ZZ bearings & 200 mm spool:
show_hardware_preview = false;

/* [Quality & Tolerance] */
$fn = 60;
eps = 0.05; // Clean manifold boolean overlap (zero coplanar faces)
tol = 0.25; // General print fitment clearance

// ============================================================================
// MASTER DIMENSIONS & COORDINATE SYSTEM (ASSEMBLED PUCK FRAME)
//   X: 0 .. 92.0 mm  (Center cx = 46.0 mm)
//   Y: 0 .. 190.0 mm (Front bezel nose = 0, Base starts at Y = 14.0, Rear = 190.0)
//   Z: 0 .. 36.0 mm  (Bottom rests at Z = 0; 608ZZ bearing top at Z = 37.0 mm)
// ============================================================================
puck_w        = 92.0;
puck_l        = 190.0;
puck_h        = 36.0;
puck_r        = 5.0;
cx            = puck_w / 2;       // 46.0 mm

wall          = 2.8;              // Outer chassis wall thickness
inner_r       = puck_r - wall;    // 2.2 mm inner corner radius
base_y0       = 14.0;             // Front seam of base chassis (base length = 176.0 mm <= 180 mm!)
base_l        = puck_l - base_y0; // 176.0 mm
base_wall_h   = 16.0;             // Uniform 16.0 mm low perimeter walls (4.2 mm below cradle, 4.95 mm below spool)
rear_wall_h   = base_wall_h;
base_floor_t  = 2.5;              // General base floor thickness
free_floor_t  = 2.2;              // Shallow 0.3 mm relief pocket under load cell free end

// Roller & Spool Geometry (exact tangency for 200 mm OD spool on 22 mm OD 608ZZ)
roller_pitch   = 115.0;
spool_center_y = 103.0;           // Spool nadir (200 mm spool spans Y = 3.0 .. 203.0 mm)
axle_front_y   = spool_center_y - roller_pitch / 2; // 45.5 mm
axle_rear_y    = spool_center_y + roller_pitch / 2; // 160.5 mm
axle_z         = 26.0;            // Bearing top = 37.0 mm; 200 mm spool bottom = 20.95 mm
brg_od         = 22.0;
brg_w          = 7.0;
brg_id         = 8.0;

// 5 kg Straight-Bar Load Cell (80.0 x 12.7 x 12.7 mm, transverse at Y = 140.5 mm)
// Fixed end (M5, left): holes at +5 mm and +20 mm from X_left (X = 11.0 & 26.0 mm)
// Free/Load end (M4, right): holes at +60 mm and +75 mm from X_left (X = 66.0 & 81.0 mm)
lc_len        = 80.0;
lc_w          = 12.7;
lc_h          = 12.7;
lc_hole_pitch = 15.0;
lc_end_inset  = 5.0;
lc_x0         = cx - lc_len / 2;  // 6.0 mm (3.2 mm clear of left & right inner walls)
lc_cy         = 140.5;            // Y span = 134.15 .. 146.85 mm (2.65 mm clear of rear bearings)
lc_bot_z      = 5.0;              // Deflection gap over 2.2 mm floor = 2.80 mm (>= 2.5 mm!)
lc_top_z      = lc_bot_z + lc_h;  // 17.7 mm

lc_m5_x       = [lc_x0 + lc_end_inset, lc_x0 + lc_end_inset + lc_hole_pitch];              // [11.0, 26.0]
lc_m4_x       = [lc_x0 + lc_len - lc_end_inset - lc_hole_pitch, lc_x0 + lc_len - lc_end_inset]; // [66.0, 81.0]
lc_m5_hole_d  = 5.4;
lc_m5_csink_d = 10.2;
lc_m4_hole_d  = 4.3;
lc_m4_csink_d = 8.2;

// Isolated Upper Roller Cradle
cradle_w         = 84.0;          // X = 4.0 .. 88.0 mm (1.2 mm clear of base inner walls, 4.7 mm above!)
cradle_x0        = cx - cradle_w / 2; // 4.0 mm
cradle_rail_w    = 4.0;           // Inner clear width = 84.0 - 8.0 = 76.0 mm (fits 50..74 mm spools!)
cradle_bot_z     = 20.2;          // 2.50 mm air gap above load cell fixed end (17.7 mm)
cradle_spacer_t  = cradle_bot_z - lc_top_z; // 2.50 mm rigid M4 mounting spacer block
cradle_y_front   = axle_front_y - 6.5; // 39.0 mm
cradle_y_rear    = axle_rear_y + 16.0; // 176.5 mm (includes rear tie-bar behind rear bearings)
cradle_l         = cradle_y_rear - cradle_y_front; // 137.5 mm (<= 180 mm bed!)
cradle_base_t    = 3.0;           // Flat crossbar thickness (top at Z = 23.2 mm)
cradle_rail_h    = 10.2;          // Rail top at Z = 30.4 mm (4.4 mm above axle center)

// Roller Axle Pins (stationary flat-bottomed 7.85 mm shafts for 608ZZ bearings)
pin_od           = 7.85;          // Smooth slip-fit for 8.0 mm 608ZZ bore
pin_flat_cut     = 0.35;          // Crisp flat bottom for support-free horizontal printing
pin_len          = cradle_w - 2.8; // 81.2 mm (seats 2.6 mm into each blind saddle with 0.2 mm/side play)
saddle_d         = 8.15;          // Fits printed pins (7.85 mm) AND 8 mm metal smooth rods
saddle_slot_w    = 7.45;          // Light snap-in retention mouth

// Angled Front 0.96" SSD1306 OLED Bezel (30 deg upward tilt from vertical)
bezel_angle      = 30.0;          // Tilts 30 deg upward toward viewer
bezel_foot_h     = 2.5;           // Crisp vertical bottom edge on build plate
bezel_wall       = 2.6;           // Front faceplate thickness
bezel_slope_dz   = puck_h - bezel_foot_h; // 33.5 mm
bezel_slope_dy   = bezel_slope_dz * tan(bezel_angle); // 19.341 mm
bezel_slant_len  = bezel_slope_dz / cos(bezel_angle); // 38.682 mm
bezel_back_y     = 24.5;          // Top hood depth (10.0 mm clear of front bearing at Y = 34.5)
oled_pcb_w       = 27.3 + 0.4;    // 27.7 mm pocket for 27.3 mm PCB
oled_pcb_h       = 27.8 + 0.4;    // 28.2 mm pocket for 27.8 mm PCB
oled_pcb_t       = 1.8;
oled_win_w       = 23.0;          // Exact 23 x 13 mm viewing cutout
oled_win_h       = 13.0;
oled_center_s    = 22.5;          // Position along 38.68 mm slant face

// Parametric RFID Reader Pocket (centered under spool nadir Y = 103.0 mm)
pn5180_pcb_w     = 25.0;
pn5180_pcb_l     = 25.0;
pn532_pcb_w      = 42.7;
pn532_pcb_l      = 40.4;
rfid_tol         = 0.35;
rfid_w           = ((rfid_type == "pn5180") ? pn5180_pcb_w : pn532_pcb_w) + 2 * rfid_tol;
rfid_l           = ((rfid_type == "pn5180") ? pn5180_pcb_l : pn532_pcb_l) + 2 * rfid_tol;
rfid_pcb_t       = 1.8;
rfid_pcb_bot_z   = 10.7;          // Antenna top = 12.5 mm -> 8.45 mm to 200 mm spool (<= 12 mm!)
rfid_deck_z      = 14.2;          // Base deck height -> 6.75 mm to 200 mm spool (>= 4 mm!)

// Electronics Mounting Bay (bearing-free center corridor X = 27 .. 65, Y = 22 .. 78)
// Mode 1: SpoolCentral Carrier PCB v1.0 (54 x 38 mm, oriented 38 mm X x 54 mm Y)
carrier_w        = 38.0;
carrier_l        = 54.0;
carrier_inset    = 3.5;           // Standard M2.5 corner hole inset
carrier_y0       = 23.5;          // Y = 23.5 .. 77.5 mm (4.5 mm clear of PN532 pocket!)
carrier_stand_h  = 4.5;           // Standoff height above 2.5 mm floor (PCB bottom Z = 7.0 mm)
carrier_boss_od  = 6.2;

// Mode 2: Discrete Modules (calibrated dimensions matched to SpoolCentral-Node v9.22)
circuit_clear_h  = 3.68;          // 0.145" solder-joint underside clearance
esp_w = 18.60; esp_l = 23.10; esp_t = 1.4;
hx_w  = 21.10; hx_l  = 34.60; hx_t  = 1.8;
aht_w = 10.77; aht_l = 15.29; aht_t = 1.8;
pwr_w = 28.80; pwr_l = 8.75;  pwr_t = 1.6;

// Rear Power Pass-Through (Low-Profile USB-C / JST-SM 2-Pin Bulkhead)
pwr_port_z       = 9.0;
pwr_in_x         = 28.0;
pwr_out_x        = 64.0;
pwr_slot_w       = 12.8;          // Fits JST-SM keyed male (12.7 mm) OR USB-C strain boot
pwr_slot_h       = 6.6;           // Clears JST-SM latch (6.32 mm) AND USB-C connector
pwr_recess_w     = 16.4;
pwr_recess_h     = 10.8;
pwr_bulkhead_t   = 1.4;           // Inner snap bulkhead thickness (matches v9.22 JST-SM)

// ============================================================================
// UTILITY MODULES (CGAL-SAFE, MANIFOLD, SUPPORT-FREE)
// ============================================================================

// CGAL-safe 3D rounded box using 4-cylinder hull (zero offset() artifacts)
module rounded_box(w, l, h, r) {
    rr = max(r, 0.2);
    hull() {
        for (x = [rr, w - rr])
            for (y = [rr, l - rr])
                translate([x, y, 0])
                    cylinder(r = rr, h = h);
    }
}

// Debossed label helper (cuts cleanly downward from Z = 0 into -Z or upward from Z = 0)
module debossed_label(txt, size = 3.0, depth = 0.5, font = "Liberation Sans:style=Bold") {
    linear_extrude(height = depth + 0.1)
        text(txt, size = size, font = font, halign = "center", valign = "center");
}

// Calibrated snap-in PCB floor mount (ported from SpoolCentral-Node v9.22)
module pcb_snap_mount(w, l, pcb_t, standoff_h = circuit_clear_h, hook_lip = 0.65) {
    clip_w = 3.6;
    arm_t  = 1.25;
    blob_headroom = 0.35;
    total_h = standoff_h + pcb_t + blob_headroom;
    post_w = 2.0;
    post_l = 2.8;
    post_inset = 0.4;

    // Corner support standoffs
    for (side = [0, 1]) {
        px = (side == 0) ? post_inset : w - post_inset - post_w;
        for (frac = [0.22, 0.78]) {
            translate([px, l * frac - post_l / 2, -eps])
                cube([post_w, post_l, standoff_h + eps]);
        }
    }

    // End-stop alignment posts
    for (x = [0, w - 2.6]) {
        translate([x, -1.2, -eps]) cube([2.6, 1.2, total_h + 0.4 + eps]);
        translate([x, l, -eps])    cube([2.6, 1.2, total_h + 0.4 + eps]);
    }

    // Flexible side snap-retention clips
    for (side = [0, 1]) {
        x_arm = (side == 0) ? -arm_t : w;
        x_lip = (side == 0) ? 0 : w - hook_lip;
        translate([x_arm, l / 2 - clip_w / 2, -eps])
            cube([arm_t, clip_w, total_h + 1.1 + eps]);
        hull() {
            translate([x_lip, l / 2 - clip_w / 2, total_h])
                cube([hook_lip, clip_w, 0.6]);
            translate([x_arm, l / 2 - clip_w / 2, total_h + 0.6])
                cube([arm_t, clip_w, 0.55]);
        }
    }
}

// Snap-in floor wire management channel along Y (runs past fixed end of load cell)
module floor_wire_channel_y(x_left, y_start, y_end, z_base) {
    ch_w  = 3.4;
    ch_h  = 3.0;
    wall_t = 0.9;
    lip_w = 0.75;
    lip_h = 0.8;
    ch_l  = y_end - y_start;

    translate([x_left, y_start, z_base - eps]) {
        cube([wall_t, ch_l, ch_h + eps]);
        translate([ch_w - wall_t, 0, 0])
            cube([wall_t, ch_l, ch_h + eps]);
        translate([wall_t - eps, 0, ch_h + eps - lip_h])
            cube([lip_w + eps, ch_l, lip_h]);
        translate([ch_w - wall_t - lip_w, 0, ch_h + eps - lip_h])
            cube([lip_w + eps, ch_l, lip_h]);
    }
}

// 45-degree self-supporting parallelogram vent louver slot through a side wall
module vent_louver_slot(x_cut, y_pos, z_bot, slot_w = 2.0, slot_h = 7.0, depth = 4.0) {
    translate([x_cut, y_pos, z_bot])
        hull() {
            cube([depth, slot_w, 0.2]);
            translate([0, slot_h * 0.75, slot_h - 0.2])
                cube([depth, slot_w, 0.2]);
        }
}

// Rear USB-C / JST-SM 2-pin bulkhead cutout (open or with 0.6 mm breakaway knockout)
module rear_power_port_cutout(is_open = true) {
    if (is_open) {
        // Through-slot for JST-SM male / USB-C pigtail
        translate([-pwr_slot_w / 2, -0.5, -pwr_slot_h / 2])
            cube([pwr_slot_w, pwr_bulkhead_t + 1.0, pwr_slot_h]);
        // Keyed JST-SM latch notch on top center
        translate([-2.0, -0.5, pwr_slot_h / 2 - 0.2])
            cube([4.0, pwr_bulkhead_t + 1.0, 1.1]);
        // Outer recessed female/boot pocket
        translate([-pwr_recess_w / 2, pwr_bulkhead_t, -pwr_recess_h / 2])
            cube([pwr_recess_w, wall - pwr_bulkhead_t + 0.6, pwr_recess_h]);
    } else {
        // Recessed pocket leaving a clean 0.6 mm breakaway knockout membrane on inner bulkhead
        translate([-pwr_recess_w / 2, pwr_bulkhead_t, -pwr_recess_h / 2])
            cube([pwr_recess_w, wall - pwr_bulkhead_t + 0.6, pwr_recess_h]);
        // Perimeter score groove (0.8 mm deep) around inner cutout for effortless snap-out
        translate([-pwr_slot_w / 2, 0.6, -pwr_slot_h / 2])
            difference() {
                cube([pwr_slot_w, pwr_bulkhead_t, pwr_slot_h]);
                translate([0.7, -0.2, 0.7])
                    cube([pwr_slot_w - 1.4, pwr_bulkhead_t + 0.4, pwr_slot_h - 1.4]);
            }
    }
}

// ============================================================================
// 1. BASE CHASSIS [PART: "base"] — 92.0 x 176.0 x 16.0 mm (FITS 180 mm BED!)
//    Local Y = 0 corresponds to assembled Y = base_y0 (14.0 mm)
// ============================================================================
module puck_base() {
    // Shift assembled Y coordinates into base-local Y (0 .. 176.0 mm)
    y_off = -base_y0;

    // RFID pedestal geometry (centered at spool_center_y)
    rfid_ped_w = rfid_w + 4.4;
    rfid_ped_l = rfid_l + 4.4;
    rfid_ped_x = cx - rfid_ped_w / 2;
    rfid_ped_y = spool_center_y + y_off - rfid_ped_l / 2;

    // Load cell fixed-end boss (left end: X = 5.5 .. 31.0, Y_asm = 133.2 .. 147.8)
    lc_boss_x0 = lc_x0 - 0.5;
    lc_boss_w  = 25.5;
    lc_boss_y0 = lc_cy + y_off - (lc_w / 2 + 1.0);
    lc_boss_l  = lc_w + 2.0;

    difference() {
        union() {
            // Outer rounded-back base tub (flat front edge at Y_local = 0 to mate flush with bezel_cover)
            difference() {
                union() {
                    // Front straight-corner section (mates flush with bezel_cover at Y = 0)
                    cube([puck_w, 20.0, base_wall_h]);
                    // Main rounded body extending cleanly to rear
                    translate([0, 8.0, 0])
                        rounded_box(puck_w, base_l - 8.0, base_wall_h, puck_r);
                }

                // Interior hollow cavity (open at front Y_local = -0.5 for bezel_cover slip-in)
                translate([wall, -0.5, base_floor_t])
                    cube([puck_w - 2 * wall, 22.0, base_wall_h + 2.0]);
                translate([wall, 10.0, base_floor_t])
                    rounded_box(puck_w - 2 * wall, base_l - 10.0 - wall, base_wall_h + 2.0, inner_r);
            }

            // Internal front alignment guide ribs on floor (align bezel_cover side tabs)
            for (side = [0, 1]) {
                gx = (side == 0) ? wall + 2.6 : puck_w - wall - 2.6 - 1.6;
                translate([gx, 0, base_floor_t - eps])
                    cube([1.6, 8.0, 6.0 + eps]);
            }

            // ----------------------------------------------------------------
            // ELECTRONICS MOUNTING BAY (Y_asm = 23.5 .. 77.5 mm)
            // ----------------------------------------------------------------
            if (mounting_mode == "carrier_pcb") {
                // 4x M2.5 standoffs for SpoolCentral Carrier PCB v1.0 (38 mm X x 54 mm Y)
                for (dx = [-(carrier_w / 2 - carrier_inset), (carrier_w / 2 - carrier_inset)]) {
                    for (dy = [carrier_inset, carrier_l - carrier_inset]) {
                        translate([cx + dx, carrier_y0 + y_off + dy, base_floor_t - eps])
                            cylinder(d = carrier_boss_od, h = carrier_stand_h + eps);
                    }
                }
                // Subtle perimeter locator corner nibs (0.8 mm tall) for quick PCB seating
                for (sx = [-1, 1]) {
                    translate([cx + sx * (carrier_w / 2 + 0.9) - 0.7, carrier_y0 + y_off + carrier_l / 2 - 4.0, base_floor_t - eps])
                        cube([1.4, 8.0, carrier_stand_h + 1.2 + eps]);
                }
            } else {
                // Discrete electronics snap-in mounts (exact v9.22 calibrated footprints)
                // 1) ESP32-C3 SuperMini (X = 27.0 .. 45.6, Y_asm = 25.0 .. 48.1, USB-C forward)
                translate([27.0, 25.0 + y_off, base_floor_t])
                    pcb_snap_mount(esp_w, esp_l, esp_t);

                // 2) Compact 5V Power Perfboard (rotated 90 deg: X = 52.0 .. 60.75, Y_asm = 23.0 .. 51.8)
                translate([52.0 + pwr_l, 23.0 + y_off, base_floor_t])
                    rotate([0, 0, 90])
                        pcb_snap_mount(pwr_w, pwr_l, pwr_t);

                // 3) HX711 24-bit ADC (rotated 90 deg: X = 28.7 .. 63.3, Y_asm = 55.5 .. 76.6)
                translate([28.7 + hx_l, 55.5 + y_off, base_floor_t])
                    rotate([0, 0, 90])
                        pcb_snap_mount(hx_w, hx_l, hx_t);
            }

            // Ventilated AHT20 side-wall snap mount (available in BOTH modes so sensor stays
            // isolated from ESP32 heat right next to the right-side drybox vent louvers!)
            translate([puck_w - wall - 2.2 - aht_w, 88.0 + y_off, base_floor_t])
                pcb_snap_mount(aht_w, aht_l, aht_t, standoff_h = circuit_clear_h, hook_lip = 0.65);

            // ----------------------------------------------------------------
            // PARAMETRIC RFID READER PEDESTAL (Centered at spool nadir Y = 103 mm)
            // ----------------------------------------------------------------
            difference() {
                translate([rfid_ped_x, rfid_ped_y, base_floor_t - eps])
                    rounded_box(rfid_ped_w, rfid_ped_l, rfid_deck_z - base_floor_t + eps, 2.0);

                // Recessed PCB pocket (PCB rests on 4 corner ledges at Z = rfid_pcb_bot_z)
                translate([cx - rfid_w / 2, spool_center_y + y_off - rfid_l / 2, rfid_pcb_bot_z])
                    cube([rfid_w, rfid_l, rfid_deck_z - rfid_pcb_bot_z + 1.0]);

                // Under-PCB solder/component relief cavity (leaves 2.0 mm perimeter seating ledge)
                translate([cx - (rfid_w - 4.0) / 2, spool_center_y + y_off - (rfid_l - 4.0) / 2, base_floor_t + 0.5])
                    cube([rfid_w - 4.0, rfid_l - 4.0, rfid_pcb_bot_z - base_floor_t + 0.5]);

                // Forward wiring channel straight out of RFID pedestal into electronics bay
                translate([cx - 6.0, rfid_ped_y - 1.0, base_floor_t + 0.5])
                    cube([12.0, rfid_ped_l / 2 + 2.0, rfid_pcb_bot_z - base_floor_t + 1.2]);
            }

            // Gentle 45-deg self-supporting snap-in retention nubs inside RFID pocket (left & right walls)
            for (sx = [-1, 1]) {
                wx = cx + sx * (rfid_w / 2);
                hull() {
                    translate([wx - (sx == 1 ? eps : 0.1), spool_center_y + y_off - 3.0, rfid_pcb_bot_z + rfid_pcb_t - 0.1])
                        cube([0.1 + eps, 6.0, 1.3]);
                    translate([wx - (sx == 1 ? 0.55 : -0.45), spool_center_y + y_off - 3.0, rfid_pcb_bot_z + rfid_pcb_t + 0.45])
                        cube([0.1, 6.0, 0.35]);
                }
            }

            // ----------------------------------------------------------------
            // 5 KG LOAD CELL FIXED-END MOUNTING BOSS (Left end: M5 x 2 @ 15 mm)
            // ----------------------------------------------------------------
            translate([lc_boss_x0, lc_boss_y0, base_floor_t - eps])
                cube([lc_boss_w, lc_boss_l, lc_bot_z - base_floor_t + eps]);

            // Subtle alignment stop ridges on fixed end (keeps 12.7 mm bar square during assembly)
            translate([lc_x0 - 1.2, lc_cy + y_off - lc_w / 2, lc_bot_z - eps])
                cube([1.0, lc_w, 2.2 + eps]);

            // ----------------------------------------------------------------
            // INTERNAL WIRE CHANNEL & REAR CABLE STRAIN RELIEF
            //   Routed cleanly along the LEFT (fixed-end) wall — NEVER under free end!
            // ----------------------------------------------------------------
            floor_wire_channel_y(wall + 0.3, 62.0 + y_off, 130.0 + y_off, base_floor_t);
            floor_wire_channel_y(wall + 0.3, 150.0 + y_off, 178.0 + y_off, base_floor_t);

            // Rear S-bend cable strain-relief posts inside PWR IN & PWR OUT bays
            for (px = [pwr_in_x, pwr_out_x]) {
                translate([px - 5.5, base_l - wall - 7.5, base_floor_t - eps])
                    cylinder(d = 3.2, h = 7.5 + eps);
                translate([px + 5.5, base_l - wall - 5.0, base_floor_t - eps])
                    cylinder(d = 3.2, h = 7.5 + eps);
            }
        }

        // ====================================================================
        // SUBTRACTIONS (HOLES, DEFLECTION WELL, LOUVERS, PORTS, LABELS)
        // ====================================================================

        // 1) Shallow 0.3 mm deflection relief well under load cell free end (X = 32.0 .. 87.5)
        //    Ensures full 2.80 mm clearance underneath the deflecting bar (>= 2.5 mm target!)
        translate([32.0, lc_cy + y_off - (lc_w / 2 + 2.0), free_floor_t])
            cube([55.5, lc_w + 4.0, base_floor_t - free_floor_t + 0.5]);

        // 2) Load cell fixed-end M5 countersunk mounting holes (15.0 mm spacing)
        for (mx = lc_m5_x) {
            translate([mx, lc_cy + y_off, -0.5])
                cylinder(d = lc_m5_hole_d, h = lc_bot_z + 1.0);
            // Flush/0.2 mm recessed bottom countersink (leaves 2.4 mm solid clamping thickness)
            translate([mx, lc_cy + y_off, -0.1])
                cylinder(d = lc_m5_csink_d, h = 0.35);
            translate([mx, lc_cy + y_off, 0.2])
                cylinder(d1 = lc_m5_csink_d, d2 = lc_m5_hole_d, h = 2.45);
        }

        // 3) Carrier PCB M2.5 standoff bores
        if (mounting_mode == "carrier_pcb") {
            for (dx = [-(carrier_w / 2 - carrier_inset), (carrier_w / 2 - carrier_inset)]) {
                for (dy = [carrier_inset, carrier_l - carrier_inset]) {
                    translate([cx + dx, carrier_y0 + y_off + dy, base_floor_t + 0.6])
                        cylinder(d = carrier_boss_bore, h = carrier_stand_h + 1.0);
                }
            }
        }

        // 4) Front bezel side-wall snap detents + optional M2.5 locking screw holes
        for (side = [0, 1]) {
            sx_det = (side == 0) ? wall - 0.85 : puck_w - wall - 0.15;
            translate([sx_det, 4.0, 5.5])
                cube([1.0, 3.0, 6.0]);
            // Optional M2.5 through-hole from outside for commercial kit screw-locking
            sx_scr = (side == 0) ? -0.5 : puck_w - wall - 0.5;
            translate([sx_scr, 4.5, 8.5])
                rotate([0, 90, 0])
                    cylinder(d = 2.7, h = wall + 1.0);
        }

        // 5) 45-degree self-supporting drybox ventilation louvers on BOTH side walls
        //    (Direct airflow to AHT20 + passive cooling for electronics bay)
        for (ly = [28.0, 34.0, 40.0, 46.0, 82.0, 88.0, 94.0, 100.0, 106.0]) {
            vent_louver_slot(-0.5, ly + y_off, 4.8, slot_w = 2.0, slot_h = 7.2, depth = wall + 1.0);
            vent_louver_slot(puck_w - wall - 0.5, ly + y_off, 4.8, slot_w = 2.0, slot_h = 7.2, depth = wall + 1.0);
        }

        // 6) Rear power pass-throughs: PWR IN (open) + optional PWR OUT (knockout or open)
        translate([pwr_in_x, base_l - wall, pwr_port_z])
            rear_power_port_cutout(is_open = true);
        translate([pwr_out_x, base_l - wall, pwr_port_z])
            rear_power_port_cutout(is_open = pwr_out_open);

        // Rear exterior labels
        translate([pwr_in_x, base_l - 0.45, rear_wall_h - 1.9])
            rotate([90, 0, 180])
                debossed_label("5V IN", size = 2.3, depth = 0.45);
        translate([pwr_out_x, base_l - 0.45, rear_wall_h - 1.9])
            rotate([90, 0, 180])
                debossed_label("5V OUT", size = 2.3, depth = 0.45);

        // 7) Clean interior component silkscreen-style floor labels
        if (mounting_mode == "carrier_pcb") {
            translate([cx, 50.5 + y_off, base_floor_t - 0.45])
                debossed_label("CARRIER PCB v1.0", size = 2.6, depth = 0.45);
        } else {
            translate([36.3, 21.0 + y_off, base_floor_t - 0.45])
                debossed_label("ESP32", size = 2.3, depth = 0.45);
            translate([56.4, 20.0 + y_off, base_floor_t - 0.45])
                debossed_label("5V PWR", size = 2.1, depth = 0.45);
            translate([cx, 51.8 + y_off, base_floor_t - 0.45])
                debossed_label("HX711", size = 2.3, depth = 0.45);
        }
        translate([puck_w - wall - 7.6, 83.5 + y_off, base_floor_t - 0.45])
            debossed_label("AHT20", size = 2.2, depth = 0.45);
        translate([cx, rfid_ped_y + rfid_ped_l + 3.8, base_floor_t - 0.45])
            debossed_label(rfid_type == "pn5180" ? "PN5180 NFC" : "PN532 NFC", size = 2.5, depth = 0.45);
        translate([lc_x0 + 12.5, lc_cy + y_off - lc_w / 2 - 3.6, base_floor_t - 0.45])
            debossed_label("LC FIXED M5", size = 2.1, depth = 0.45);

        // 8) Discreet underside part identifier (consistent with v9.22)
        translate([cx, 155.0 + y_off, -0.1])
            mirror([0, 1, 0])
                debossed_label("SPOOLCENTRAL PUCK BASE v1.0", size = 3.0, depth = 0.45);
    }
}

// ============================================================================
// 2A. ISOLATED UPPER ROLLER CRADLE [PART: "cradle"] — 84.0 x 137.5 x 10.2 mm
//     Prints 100% flat right-side up with ZERO supports and ZERO bridges!
//     Local Z = 0 corresponds to assembled Z = cradle_bot_z (20.2 mm)
// ============================================================================
module puck_cradle() {
    y_off      = -cradle_y_front;     // Maps assembled Y -> cradle-local Y (0 .. 137.5 mm)
    axle_z_loc = axle_z - cradle_bot_z; // 5.80 mm above cradle flat bottom
    end_cap_t  = 1.2;                 // Outer blind backing wall traps 8 mm axle pins axially

    // Crossbar Y positions (in cradle-local Y)
    cb_lc_y0    = (lc_cy - lc_w / 2) + y_off;    // 95.15 mm (rear load cell mount crossbar)
    cb_lc_l     = lc_w;                           // 12.7 mm
    cb_front_y0 = 58.0 + y_off;                   // 19.0 mm (front stiffening tie-bar)
    cb_front_l  = 6.0;
    cb_rear_y0  = 173.0 + y_off;                  // 134.0 mm (rear end boxed tie-bar)
    cb_rear_l   = 3.5;

    difference() {
        union() {
            // Left & right longitudinal side rails (84.0 mm outer, 76.0 mm inner clear width)
            // Fits 50 to 74 mm wide 1 kg spools with >= 1.0 mm per-side clearance!
            for (side = [0, 1]) {
                rx = (side == 0) ? 0 : cradle_w - cradle_rail_w;
                translate([rx, 0, 0])
                    cube([cradle_rail_w, cradle_l, cradle_rail_h]);
            }

            // 1) Main Load-Cell Crossbar (Y_asm = 134.15 .. 146.85 mm, top Z_asm = 23.2 mm)
            //    Spool clearance at closest edge (Y = 134.15) = 2.73 mm!
            translate([cradle_rail_w - eps, cb_lc_y0, 0])
                cube([cradle_w - 2 * cradle_rail_w + 2 * eps, cb_lc_l, cradle_base_t]);

            // Transverse stiffening rib along rear edge of load-cell crossbar (top Z_asm = 26.4 mm,
            // stops at X_local = 56.0 mm to keep M4 countersink pad at X = 62 & 77 mm 100% open!)
            translate([cradle_rail_w - eps, cb_lc_y0 + cb_lc_l - 3.0, cradle_base_t - eps])
                cube([56.0 - cradle_rail_w + eps, 3.0, 3.2 + eps]);

            // 2) Front Stiffening Crossbar (Y_asm = 58.0 .. 64.0 mm, top Z_asm = 25.2 mm)
            //    Clears front 608ZZ bearings by 1.5 mm, electronics by 4+ mm, spool by 3.67 mm!
            translate([cradle_rail_w - eps, cb_front_y0, 0])
                cube([cradle_w - 2 * cradle_rail_w + 2 * eps, cb_front_l, 5.0]);

            // 3) Rear End Boxed Tie-Bar (Y_asm = 173.0 .. 176.5 mm, behind rear bearings)
            translate([cradle_rail_w - eps, cb_rear_y0, 0])
                cube([cradle_w - 2 * cradle_rail_w + 2 * eps, cb_rear_l, 7.0]);
        }

        // 1) Blind snap-in roller axle saddles (front Y = 45.5 & rear Y = 160.5 mm)
        //    Open on the inside, backed by 1.2 mm solid outer wall so axles cannot walk out!
        for (ay = [axle_front_y + y_off, axle_rear_y + y_off]) {
            // Left saddle (open from X = end_cap_t inward to cradle_rail_w)
            translate([end_cap_t, ay, axle_z_loc])
                rotate([0, 90, 0])
                    cylinder(d = saddle_d, h = cradle_rail_w - end_cap_t + 0.5);
            translate([end_cap_t, ay - saddle_slot_w / 2, axle_z_loc])
                cube([cradle_rail_w - end_cap_t + 0.5, saddle_slot_w, cradle_rail_h - axle_z_loc + 0.5]);
            // Flared 45-deg top entry funnel for effortless pin snap-in
            hull() {
                translate([end_cap_t, ay - saddle_slot_w / 2, cradle_rail_h - 1.4])
                    cube([cradle_rail_w - end_cap_t + 0.5, saddle_slot_w, 0.1]);
                translate([end_cap_t, ay - (saddle_slot_w / 2 + 1.4), cradle_rail_h + 0.1])
                    cube([cradle_rail_w - end_cap_t + 0.5, saddle_slot_w + 2.8, 0.1]);
            }

            // Right saddle (open from X = cradle_w - cradle_rail_w outward to cradle_w - end_cap_t)
            translate([cradle_w - cradle_rail_w - 0.5, ay, axle_z_loc])
                rotate([0, 90, 0])
                    cylinder(d = saddle_d, h = cradle_rail_w - end_cap_t + 0.5);
            translate([cradle_w - cradle_rail_w - 0.5, ay - saddle_slot_w / 2, axle_z_loc])
                cube([cradle_rail_w - end_cap_t + 0.5, saddle_slot_w, cradle_rail_h - axle_z_loc + 0.5]);
            hull() {
                translate([cradle_w - cradle_rail_w - 0.5, ay - saddle_slot_w / 2, cradle_rail_h - 1.4])
                    cube([cradle_rail_w - end_cap_t + 0.5, saddle_slot_w, 0.1]);
                translate([cradle_w - cradle_rail_w - 0.5, ay - (saddle_slot_w / 2 + 1.4), cradle_rail_h + 0.1])
                    cube([cradle_rail_w - end_cap_t + 0.5, saddle_slot_w + 2.8, 0.1]);
            }
        }

        // 2) M4 countersunk mounting holes for load cell free end (right side: X_asm = 66 & 81 mm)
        //    Countersunk from TOP so M4 x 12 mm flat-head screws sit flush below the spool!
        for (mx = lc_m4_x) {
            lx = mx - cradle_x0; // [62.0, 77.0] mm in cradle-local X
            translate([lx, lc_cy + y_off, -0.5])
                cylinder(d = lc_m4_hole_d, h = cradle_base_t + 1.0);
            translate([lx, lc_cy + y_off, cradle_base_t - 2.15])
                cylinder(d1 = lc_m4_hole_d, d2 = lc_m4_csink_d, h = 2.25);
        }

        // 3) Debossed part identifier on top of load-cell crossbar
        translate([28.0, cb_lc_y0 + 4.8, cradle_base_t - 0.45])
            debossed_label("CRADLE v1.0", size = 2.4, depth = 0.45);
    }
}

// ============================================================================
// 2B. LOAD CELL FREE-END ISOLATION SPACER (24.0 x 12.7 x 2.5 mm)
//     Bolts between load cell free end (Z = 17.7) and cradle underside (Z = 20.2)
//     Maintains exact 2.50 mm isolation gap above load cell fixed end!
// ============================================================================
module load_cell_spacer() {
    sp_w = 24.0;
    sp_l = lc_w;
    sp_h = cradle_spacer_t; // 2.50 mm
    // Hole positions centered in spacer (15.0 mm spacing, matching lc_m4_x = 66 & 81)
    h1_x = (sp_w - lc_hole_pitch) / 2; // 4.5 mm
    h2_x = (sp_w + lc_hole_pitch) / 2; // 19.5 mm

    difference() {
        rounded_box(sp_w, sp_l, sp_h, 1.2);
        for (hx = [h1_x, h2_x]) {
            translate([hx, sp_l / 2, -0.5])
                cylinder(d = lc_m4_hole_d, h = sp_h + 1.0);
        }
        translate([sp_w / 2, sp_l / 2, sp_h - 0.4])
            debossed_label("2.5", size = 2.2, depth = 0.4);
    }
}

// ============================================================================
// 3. ROLLER AXLE PINS & WIDTH-CENTERING COLLARS [PART: "roller_pins"]
//    2x full-width flat-bottomed 7.85 mm 608ZZ axles + 4x snap-on centering collars
//    Supports 50..74 mm wide 1 kg spools without touching base or cradle walls!
// ============================================================================
module roller_pin() {
    cz = pin_od / 2 - pin_flat_cut; // 3.575 mm center height (0.35 mm bottom flat on Z = 0)
    cham = 0.6;

    difference() {
        translate([0, 0, cz])
            rotate([0, 90, 0])
                union() {
                    cylinder(d1 = pin_od - 2 * cham, d2 = pin_od, h = cham + eps);
                    translate([0, 0, cham])
                        cylinder(d = pin_od, h = pin_len - 2 * cham);
                    translate([0, 0, pin_len - cham - eps])
                        cylinder(d1 = pin_od, d2 = pin_od - 2 * cham, h = cham + eps);
                }

        // Trim bottom flat at Z = 0 for rock-solid support-free printing & anti-rotation
        translate([-1.0, -pin_od, -5.0])
            cube([pin_len + 2.0, 2 * pin_od, 5.0]);
    }
}

// Snap-on C-clip centering collar (slips onto 7.85 mm pin outside/inside bearings
// to keep 608ZZ bearings aligned to 50..74 mm spool flanges without dragging!)
module bearing_collar(width = 5.5) {
    id = pin_od + 0.15; // 8.00 mm snug grip on axle
    od = 11.4;          // Clears 608ZZ outer race (contacts inner race only!)
    slot = 5.4;

    difference() {
        cylinder(d = od, h = width);
        translate([0, 0, -0.5])
            cylinder(d = id, h = width + 1.0);
        // Split C-clip mouth so it snaps straight over the axle without disassembling
        translate([-slot / 2, 0, -0.5])
            cube([slot, od, width + 1.0]);
    }
}

module roller_pins_plate() {
    // 2x full-width 608ZZ axle pins (front & rear)
    translate([0, 6.0, 0])  roller_pin();
    translate([0, 20.0, 0]) roller_pin();

    // 4x snap-on bearing width-centering collars (2 per axle, repositionable for 50..74 mm spools)
    for (i = [0 : 3]) {
        translate([10.0 + i * 18.0, 36.0, 0])
            bearing_collar(width = 5.5);
    }
}

// ============================================================================
// 4. ANGLED FRONT OLED BEZEL COVER [PART: "bezel_cover"] — 92.0 x 24.5 x 36.0 mm
//    30 deg upward tilt for clear readability through 4L cereal drybox walls!
//    Prints upright flat on Z = 0 with ZERO supports!
// ============================================================================
module puck_bezel_cover() {
    // OLED pocket rail parameters (in local sloped-face coordinates)
    pocket_d = 3.4;  // Depth behind front faceplate (fits 1.8 mm PCB + header clearance)
    lip_w    = 1.8;
    rail_t   = 2.0;

    // 2D side silhouette of the bezel hood in the Y-Z plane (extruded across X)
    // Y = 0..24.5, Z = 0..36.0, 30 deg front slope + 45 deg support-free side cheek ramp!
    module bezel_outer_prism() {
        cheek_top_z = base_wall_h + (bezel_back_y - base_y0); // 16.0 + 10.5 = 26.5 mm (exact 45 deg!)
        intersection() {
            // Rounded front corners (matches base chassis radius puck_r = 5.0 mm)
            union() {
                rounded_box(puck_w, 16.0, puck_h, puck_r);
                translate([0, 8.0, 0])
                    cube([puck_w, bezel_back_y - 8.0, puck_h]);
            }
            // 30-degree front slope + 45-degree rear side-cheek transition in Y-Z
            rotate([90, 0, 90])
                linear_extrude(height = puck_w)
                    polygon(points = [
                        [0, 0],
                        [base_y0, 0],
                        [base_y0, base_wall_h],
                        [bezel_back_y, cheek_top_z],
                        [bezel_back_y, puck_h],
                        [bezel_slope_dy, puck_h],
                        [0, bezel_foot_h]
                    ]);
        }
    }

    // Hollow interior cavity of the bezel hood (exact 2.6 mm uniform front wall thickness,
    // 2.8 mm side walls, 2.8 mm top roof with only a 3.77 mm bridge — 100% support-free!)
    module bezel_inner_cavity() {
        dy_wall    = bezel_wall / cos(bezel_angle); // Horizontal wall thickness = 3.002 mm
        roof_in_z  = puck_h - 2.8;                  // 33.2 mm inner roof ceiling
        roof_in_y  = (roof_in_z - bezel_foot_h) * tan(bezel_angle) + dy_wall; // 20.727 mm
        translate([wall, 0, 0])
            rotate([90, 0, 90])
                linear_extrude(height = puck_w - 2 * wall)
                    polygon(points = [
                        [dy_wall, base_floor_t],
                        [bezel_back_y + 1.0, base_floor_t],
                        [bezel_back_y + 1.0, roof_in_z],
                        [roof_in_y, roof_in_z]
                    ]);
    }

    difference() {
        union() {
            // Main angled hood shell
            difference() {
                bezel_outer_prism();
                bezel_inner_cavity();
            }

            // Side slip-fit alignment tabs (slide into base chassis Y = 14.0 .. 21.0 mm)
            // Root anchors solidly into bezel side wall (Y = 10..14), steps inward by tol at Y = 14,
            // with 45 deg bottom ramp from Z = 0 to Z = 2.5 -> 100% manifold & support-free!
            for (side = [0, 1]) {
                tx      = (side == 0) ? wall + tol : puck_w - wall - tol - 2.1;
                root_x  = (side == 0) ? wall - eps : puck_w - wall - tol - 2.1;
                root_w  = 2.1 + tol + eps;
                // Solid anchor gusset inside bezel side wall
                translate([root_x, base_y0 - 4.0, base_floor_t - eps])
                    cube([root_w, 4.0 + eps, base_wall_h - base_floor_t - 1.0 + eps]);
                // Slip-fit tongue extending into base chassis (45 deg bottom bevel)
                hull() {
                    translate([tx, base_y0 - 0.5, 0])
                        cube([2.1, 0.5 + eps, base_wall_h - 1.0]);
                    translate([tx, base_y0 + 2.5, base_floor_t + 0.1])
                        cube([2.1, 4.5, base_wall_h - base_floor_t - 1.1]);
                }
                // Snap detent nub engaging base inner side wall pocket
                nx = (side == 0) ? tx - 0.6 : tx + 2.1 - eps;
                translate([nx, base_y0 + 4.3, 6.2])
                    hull() {
                        translate([side == 0 ? 0.6 : 0, 0, 0])
                            cube([0.1, 2.4, 4.6]);
                        translate([side == 0 ? 0 : 0.6, 0.5, 0.7])
                            cube([0.1, 1.4, 3.2]);
                    }
            }

            // Solid build-plate-supported base plinth directly under the OLED C-channel
            // (Supports underside of tilted OLED rest ledge at Z = 4.29..6.74 without entering PCB slot!)
            translate([cx - (oled_pcb_w / 2 + rail_t), 5.0, base_floor_t - eps])
                cube([oled_pcb_w + 2 * rail_t, 5.7, 4.0 + eps]);

            // Support-free rear 0.96" SSD1306 OLED C-channel pocket on inside of 30 deg faceplate
            // Local frame: origin at (cx, 0, bezel_foot_h), rotated -30 deg around X
            //   local +Z = up along 30 deg slope, local +Y = perpendicularly inward into hood
            translate([cx, 0, bezel_foot_h])
                rotate([-bezel_angle, 0, 0]) {
                    s_bot = oled_center_s - oled_pcb_h / 2; // 8.40 mm along slant face
                    chan_d = pocket_d + 1.5;

                    // Bottom OLED rest ledge (anchored into the vertical plinth below)
                    translate([-(oled_pcb_w / 2 + rail_t), bezel_wall - eps, s_bot - 2.0])
                        cube([oled_pcb_w + 2 * rail_t, chan_d + eps, 2.0 + eps]);

                    // Left & right OLED C-channel side walls
                    translate([-(oled_pcb_w / 2 + rail_t), bezel_wall - eps, s_bot - eps])
                        cube([rail_t, chan_d + eps, oled_pcb_h + eps]);
                    translate([oled_pcb_w / 2, bezel_wall - eps, s_bot - eps])
                        cube([rail_t, chan_d + eps, oled_pcb_h + eps]);

                    // Rear retaining lips (hold 27.3 x 27.8 mm OLED PCB flush against faceplate)
                    translate([-(oled_pcb_w / 2 + rail_t), bezel_wall + pocket_d, s_bot - eps])
                        cube([rail_t + lip_w, 1.5, oled_pcb_h - 3.0]);
                    translate([oled_pcb_w / 2 - lip_w, bezel_wall + pocket_d, s_bot - eps])
                        cube([rail_t + lip_w, 1.5, oled_pcb_h - 3.0]);
                }
        }

        // ====================================================================
        // FRONT FACE SUBTRACTIONS (OLED WINDOW + SPOOLCENTRAL NAMEPLATE)
        // ====================================================================
        translate([cx, 0, bezel_foot_h])
            rotate([-bezel_angle, 0, 0]) {
                // 1) 23.0 x 13.0 mm SSD1306 OLED viewing cutout
                translate([-oled_win_w / 2, -1.5, oled_center_s - oled_win_h / 2])
                    cube([oled_win_w, bezel_wall + 3.0, oled_win_h]);

                // Clean 45-degree front bezel viewing chamfer (wide viewing angle!)
                hull() {
                    translate([-oled_win_w / 2, 0.9, oled_center_s - oled_win_h / 2])
                        cube([oled_win_w, 0.1, oled_win_h]);
                    translate([-(oled_win_w / 2 + 1.0), -0.1, oled_center_s - (oled_win_h / 2 + 1.0)])
                        cube([oled_win_w + 2.0, 0.1, oled_win_h + 2.0]);
                }

                // 2) Tasteful recessed "SpoolCentral" nameplate + subtle accent rule
                //    (Matches SpoolCentral-Node v9.22 branding style!)
                translate([0, 0.5, 6.4])
                    rotate([90, 0, 0])
                        linear_extrude(height = 0.7)
                            text("SpoolCentral", size = 5.0, font = "Liberation Sans:style=Bold",
                                 halign = "center", valign = "center");
                translate([-24.0, -0.2, 11.1])
                    cube([48.0, 0.7, 0.8]);
            }

        // Optional M2.5 self-tapping pilot holes in side alignment tabs (aligns with base side holes)
        for (side = [0, 1]) {
            px = (side == 0) ? wall : puck_w - wall - 3.2;
            translate([px, base_y0 + 4.5, 8.5])
                rotate([0, 90, 0])
                    cylinder(d = 2.2, h = 3.2);
        }

        // Discreet underside part label
        translate([cx, 7.0, -0.1])
            mirror([0, 1, 0])
                debossed_label("BEZEL v1.0", size = 2.6, depth = 0.45);
    }
}

// ============================================================================
// 5. OPTIONAL TRANSLUCENT HARDWARE PREVIEW (ONLY IN part = "assembled")
// ============================================================================
module hardware_preview() {
    // 5 kg straight-bar load cell (80 x 12.7 x 12.7 mm)
    %color([0.75, 0.78, 0.82, 0.75])
        translate([lc_x0, lc_cy - lc_w / 2, lc_bot_z])
            cube([lc_len, lc_w, lc_h]);

    // 4x 608ZZ ball bearings (positioned for standard 66 mm wide 1 kg spool)
    %color([0.65, 0.65, 0.70, 0.85])
        for (ay = [axle_front_y, axle_rear_y]) {
            for (bx = [cx - 32.5 - brg_w / 2, cx + 32.5 - brg_w / 2]) {
                translate([bx, ay, axle_z])
                    rotate([0, 90, 0])
                        difference() {
                            cylinder(d = brg_od, h = brg_w);
                            translate([0, 0, -0.5]) cylinder(d = brg_id, h = brg_w + 1.0);
                        }
            }
        }

    // 200 mm OD x 66 mm W standard 1 kg filament spool (at exact calculated tangency!)
    spool_r = 100.0;
    spool_h_c = sqrt(pow(spool_r + brg_od / 2, 2) - pow(roller_pitch / 2, 2)); // 94.946 mm
    %color([0.95, 0.45, 0.15, 0.20])
        translate([cx - 33.0, spool_center_y, axle_z + spool_h_c])
            rotate([0, 90, 0])
                difference() {
                    cylinder(r = spool_r, h = 66.0);
                    translate([0, 0, -1.0]) cylinder(d = 53.0, h = 68.0);
                }
}

// ============================================================================
// RENDER & EXPORT SELECTOR
//   Every individual part fits flat on a 180 x 180 mm Prusa MINI / A1 Mini bed!
// ============================================================================
if (part == "base") {
    // 92.0 x 176.0 x 16.0 mm
    puck_base();
} else if (part == "cradle") {
    // Cradle (84.0 x 137.5 mm) + 2.5 mm load-cell free-end isolation spacer
    puck_cradle();
    translate([cradle_w + 8.0, 0, 0])
        load_cell_spacer();
} else if (part == "roller_pins") {
    // 2x 7.85 mm flat-bottomed axle pins + 4x snap-on width-centering collars
    roller_pins_plate();
} else if (part == "bezel_cover") {
    // 92.0 x 24.5 x 36.0 mm
    puck_bezel_cover();
} else if (part == "assembled") {
    // Complete assembled 190.0 x 92.0 x 36.0 mm Scale Puck preview
    color("#2F3542") translate([0, base_y0, 0]) puck_base();
    color("#1E90FF") puck_bezel_cover();
    color("#FF6B35") translate([cradle_x0, cradle_y_front, cradle_bot_z]) puck_cradle();
    color("#FFA502") translate([(lc_m4_x[0] + lc_m4_x[1]) / 2 - 12.0, lc_cy - lc_w / 2, lc_top_z]) load_cell_spacer();
    color("#747D8C") {
        for (ay = [axle_front_y, axle_rear_y]) {
            translate([cradle_x0 + 1.4, ay, axle_z - (pin_od / 2 - pin_flat_cut)])
                roller_pin();
        }
    }
    if (show_hardware_preview) {
        hardware_preview();
    }
} else {
    // part == "all" — Complete print bed layout (zero overlap, ready for single .3mf export)
    translate([0, 0, 0])
        puck_base();
    translate([puck_w + 8.0, 0, 0])
        puck_cradle();
    translate([puck_w + 8.0, cradle_l + 8.0, 0])
        load_cell_spacer();
    translate([puck_w + cradle_w + 16.0, 0, 0])
        puck_bezel_cover();
    translate([puck_w + cradle_w + 16.0, 34.0, 0])
        roller_pins_plate();
}
