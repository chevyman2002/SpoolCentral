// SPOOLCENTRAL NODE - SMART PASSIVE DESICCANT DRYBOX ENCLOSURE (v9.18 - ALL-PLA)
// Non-Overlapping Labeled Edition | part = "chip_test_fit" -> Test swatches for ESP32, AHT20, HX711, PWR BUS, RFID, OLED & JST-SM snap mount
// Also supports: "all" | "plate1" | "plate2" | "test_fit" | "assembled" | single part names
// v9.18 changes:
//   - Removed upper wall_wire_channel_z above RFID pocket (unobstructed top-down RFID insertion)
//   - Relocated HX711 snap mount from rear floor to protected front floor center (rotated 90 deg between ESP32 & AHT20)
//   - Added rear power-distribution perfboard snap mount (1.12" W x 0.33" D + clearance) centered behind PWR IN / PWR OUT JST-SM ports
//   - Extended floor wire channel to reach rear PWR BUS perfboard cleanly
//   - Added parametric rfid_type ("pn532" | "pn5180") side-wall slot sizing
part = "chip_test_fit";
rfid_type = "pn532"; // "pn532" (43.2 x 40.8 mm) | "pn5180" (40.0 x 38.0 mm)

$fn = 28;
tol = 0.25;

wall = 3.2; floor_t = 3.0;
box_w = 94.0; box_l = 238.0; box_h = 220.0;
spool_center_y = 136.0; spool_center_z = 114.2;

// Load cell mounting parameters (calibrated to 0.532" outer-to-outer = 10.0 mm center-to-center)
lc_hole_pitch     = 10.0;
lc_base_hole_d    = 4.3;
lc_base_csink_d   = 8.0;
lc_cradle_hole_d  = 4.3;
lc_cradle_csink_d = 8.0;

// Unobstructed drop-in + self-snugging tapered dovetail slide-lock track
track_drop_y      = 34.5;
track_lock_y      = 66.0;
track_zone_l      = 30.0;
track_h           = 4.0;
track_bot_w_front = 28.5;
track_top_w_front = 18.9;
track_bot_w_rear  = 28.0;
track_top_w_rear  = 18.4;

tray_shelf_z = 168.0; tray_pocket_l = 40.5;
tray_stop_h  = 27.0;

lid_wall = 2.4; lid_top_t = 3.0;
lid_w = box_w + 2*(lid_wall + tol);
lid_l = box_l + 2*(lid_wall + tol);
latch_y_positions = [54.0, 182.0];

// Solder-joint clearance: 0.145" = 3.68 mm
circuit_clear_h = 3.68;

// Calibrated electronics & connector fitment dimensions (mm)
esp_w = 18.60; esp_l = 23.10; esp_t = 1.4; esp_standoff_h = circuit_clear_h; esp_hook_lip = 0.65;
hx_w  = 21.10; hx_l  = 34.60; hx_t  = 1.8; hx_standoff_h  = circuit_clear_h; hx_hook_lip  = 0.65;
pn_w  = 43.53; pn_h  = 41.14; pn_t  = 1.8; // PN532:  1.700" (43.18 mm) W x 1.606" (40.79 mm) H + 0.35 mm
pn5180_w = 40.40; pn5180_h = 38.40;        // PN5180: 40.0 mm W x 38.0 mm H + 0.40 mm
rfid_w = (rfid_type == "pn5180") ? pn5180_w : pn_w;
rfid_h = (rfid_type == "pn5180") ? pn5180_h : pn_h;
aht_w = 10.77; aht_l = 15.29; aht_t = 1.8; // 0.414" (10.52 mm) W x 0.592" (15.04 mm) L + 0.25 mm
// Rear power distribution perfboard (1.12" W = 28.45 mm, 0.33" D = 8.38 mm + 0.35 mm fit clearance)
pwr_pcb_w = 28.80; pwr_pcb_l = 8.75; pwr_pcb_t = 1.6; pwr_pcb_standoff_h = circuit_clear_h; pwr_pcb_hook_lip = 0.65;
oled_pcb_w = 28.1; oled_pcb_h = 28.6; oled_pcb_t = 1.8;
oled_win_w = 23.2; oled_win_h = 12.2;

// Vertical channel depths for RFID & OLED (3.68 mm / 0.145" pocket behind 1.7 mm lip)
vert_slot_depth = circuit_clear_h;
vert_lip_t      = 1.7;

// Male JST-SM connector & latch/flange clearance (v9.17)
// - Male body + clip height: 0.235" (5.97 mm) + clearance -> 6.35 mm
// - Exterior top release-latch notch: 1.94 mm (reduced 2.0 mm from 3.94 mm)
// - Exterior bottom female-clip notch: 0.04" (1.02 mm) O.D. + 0.25 mm clearance = 1.27 mm
// - Rear flange clearance: 0.300" (7.62 mm) + clearance -> 8.05 mm interior pocket
jst_male_w          = 13.46;
jst_male_h          = 6.35;
jst_latch_notch_h   = 1.94;
jst_bottom_notch_h  = 1.27;
jst_latch_notch_w   = 14.20;
jst_latch_notch_d   = 2.20;
jst_rear_flange_h   = 8.05;
jst_pot_w           = 16.80;
jst_pot_h           = 10.20;
jst_pot_d           = 6.80;

// Single-hole snap-in JST-SM test coupon parameters (mm)
jst_body_w          = 10.60;
jst_clip_h          = 5.97;
jst_tol_snap_w      = 0.70;
jst_tol_front_h     = 0.48;
jst_snap_hole_w     = jst_body_w + jst_tol_snap_w;   // 11.30 mm
jst_snap_hole_h     = jst_clip_h + jst_tol_front_h;  // 6.45 mm
jst_ext_top_h       = 1.94;
jst_ext_bot_h       = 1.27;
jst_ext_relief_w    = 14.20;
jst_ext_relief_d    = 2.20;
jst_rear_pocket_w   = 14.20;
jst_rear_pocket_h   = 8.10;
jst_flange_thick    = 1.20;
jst_coupon_d        = 8.00;
jst_taper_d         = 1.10;
jst_front_chamfer   = 0.35;
jst_wall_thick      = 3.50;

module embossed_label(txt, size = 3.4, height = 0.45) {
    linear_extrude(height = height)
        text(txt, size = size, halign = "center", valign = "center");
}

module debossed_label(txt, size = 3.4, depth = 0.5) {
    linear_extrude(height = depth + 0.1)
        text(txt, size = size, halign = "center", valign = "center");
}

module floor_wire_channel_y(x_outer, y_start, y_end, z_base) {
    ch_w = 4.4;
    ch_h = 3.2;
    lip_w = 1.0;
    lip_h = 0.9;
    ch_l = y_end - y_start;

    translate([x_outer - ch_w, y_start, z_base]) {
        cube([1.1, ch_l, ch_h]);
        translate([ch_w - 1.1, 0, 0]) cube([1.1, ch_l, ch_h]);
        translate([1.1, 0, ch_h - lip_h]) cube([lip_w, ch_l, lip_h]);
        translate([ch_w - 1.1 - lip_w, 0, ch_h - lip_h]) cube([lip_w, ch_l, lip_h]);
    }
}

module wall_wire_channel_z(x_pos, y_center, z_bot, z_top) {
    ch_w = 4.2;
    ch_d = 4.2;
    lip_d = 1.0;
    ch_h = z_top - z_bot;

    translate([x_pos, y_center - ch_w/2, z_bot]) {
        cube([ch_d, 1.1, ch_h]);
        translate([0, ch_w - 1.1, 0]) cube([ch_d, 1.1, ch_h]);
        translate([ch_d - lip_d, 1.1, 0]) cube([lip_d, 1.0, ch_h]);
        translate([ch_d - lip_d, ch_w - 2.1, 0]) cube([lip_d, 1.0, ch_h]);
    }
}

module pcb_snap_mount(w, l, pcb_t, standoff_h = circuit_clear_h, hook_lip = 0.65) {
    clip_w = 3.8; arm_t = 1.3;
    blob_headroom = 0.35;
    total_h = standoff_h + pcb_t + blob_headroom;
    post_w = 2.2;
    post_l = 3.2;
    post_inset = 0.5;

    for (side = [0, 1]) {
        px = (side == 0) ? post_inset : w - post_inset - post_w;
        for (frac = [0.25, 0.75]) {
            translate([px, l * frac - post_l / 2, 0])
                cube([post_w, post_l, standoff_h]);
        }
    }

    for (x = [0, w - 3.0]) {
        translate([x, -1.3, 0]) cube([3.0, 1.3, total_h + 0.5]);
        translate([x, l, 0])    cube([3.0, 1.3, total_h + 0.5]);
    }

    for (side = [0, 1]) {
        x_arm = (side == 0) ? -arm_t : w;
        x_lip = (side == 0) ? 0 : w - hook_lip;
        translate([x_arm, l/2 - clip_w/2, 0])
            cube([arm_t, clip_w, total_h + 1.2]);
        hull() {
            translate([x_lip, l/2 - clip_w/2, total_h])
                cube([hook_lip, clip_w, 0.65]);
            translate([x_arm, l/2 - clip_w/2, total_h + 0.65])
                cube([arm_t, clip_w, 0.65]);
        }
    }
}

module jst_sm_flange_cutout() {
    ext_total_h = jst_male_h + jst_latch_notch_h + jst_bottom_notch_h;
    ext_z_bot   = (-jst_male_h / 2) - jst_bottom_notch_h;
    translate([-jst_latch_notch_w/2, -1.0, ext_z_bot])
        cube([jst_latch_notch_w, jst_latch_notch_d + 1.0, ext_total_h]);

    translate([-jst_male_w/2, -1.0, -jst_male_h/2])
        cube([jst_male_w, wall + jst_pot_d + 2.0, jst_male_h]);

    translate([-jst_pot_w/2, 1.2, -jst_rear_flange_h/2])
        cube([jst_pot_w, wall + jst_pot_d - 0.2, jst_rear_flange_h]);

    translate([-jst_pot_w/2, wall - 0.2, -jst_pot_h/2])
        cube([jst_pot_w, jst_pot_d - 1.0, jst_pot_h]);
}

module jst_sm_snap_test_coupon_v4() {
    ext_total_h   = jst_snap_hole_h + jst_ext_top_h + jst_ext_bot_h;
    ext_center_z  = (jst_ext_top_h - jst_ext_bot_h) / 2;
    block_w       = max(jst_rear_pocket_w, jst_ext_relief_w) + (2 * jst_wall_thick);
    block_h       = max(jst_rear_pocket_h, ext_total_h) + (2 * jst_wall_thick);
    rear_pocket_d = jst_coupon_d - jst_flange_thick;

    difference() {
        cube([block_w, jst_coupon_d, block_h], center = true);

        cube([jst_snap_hole_w, jst_coupon_d + 2.0, jst_snap_hole_h], center = true);

        translate([0, -(jst_coupon_d / 2) + (jst_ext_relief_d / 2) - 0.01, ext_center_z])
            cube([jst_ext_relief_w, jst_ext_relief_d + 0.02, ext_total_h], center = true);

        translate([0, (jst_flange_thick / 2) + 0.01, 0])
            cube([jst_rear_pocket_w, rear_pocket_d + 0.02, jst_rear_pocket_h], center = true);

        translate([0, -(jst_coupon_d / 2) + jst_flange_thick, 0])
            hull() {
                translate([0, jst_taper_d, 0])
                    cube([jst_rear_pocket_w, 0.02, jst_rear_pocket_h], center = true);
                translate([0, -0.02, 0])
                    cube([jst_snap_hole_w, 0.02, jst_snap_hole_h], center = true);
            }

        translate([0, -(jst_coupon_d / 2) - 0.01, 0])
            hull() {
                translate([0, -jst_front_chamfer, 0])
                    cube([jst_snap_hole_w + (2 * jst_front_chamfer), 0.02, jst_snap_hole_h + (2 * jst_front_chamfer)], center = true);
                translate([0, 0.02, 0])
                    cube([jst_snap_hole_w, 0.02, jst_snap_hole_h], center = true);
            }
    }
}

module box_latch_catch(side_x) {
    ridge_w = 24.0;
    dir = (side_x == 0) ? -1 : 1;
    translate([side_x, -ridge_w/2, box_h - 8.2])
        hull() {
            cube([0.1, ridge_w, 3.4]);
            translate([dir * 1.1, 0, 1.2]) cube([0.1, ridge_w, 0.7]);
        }
}

// ============================================================================
// 1. MAIN DRYBOX ENCLOSURE [LABEL: BODY - PLA]
// ============================================================================
module drybox_body() {
    cx = box_w / 2;
    rail_outer_w = 3.2;
    drop_len = track_lock_y - track_drop_y;
    chan_total = vert_slot_depth + vert_lip_t;

    union() {
        difference() {
            union() {
                difference() {
                    cube([box_w, box_l, box_h]);
                    translate([wall, wall, floor_t]) cube([box_w - 2*wall, box_l - 2*wall, box_h]);
                }

                for (ly = latch_y_positions) {
                    translate([0, ly, 0]) box_latch_catch(0);
                    translate([0, ly, 0]) box_latch_catch(box_w);
                }

                for (side = [0, 1]) {
                    x_wall = (side == 0) ? wall : box_w - wall;
                    dir = (side == 0) ? 1 : -1;
                    hull() {
                        translate([x_wall, wall, tray_shelf_z - 6.0]) cube([0.1, tray_pocket_l + 2.5, 6.0]);
                        translate([x_wall + dir * 2.8, wall, tray_shelf_z - 1.5]) cube([0.1, tray_pocket_l + 2.5, 1.5]);
                    }
                    hull() {
                        translate([x_wall, wall + tray_pocket_l, tray_shelf_z - 6.0]) cube([0.1, 2.6, tray_stop_h + 6.0]);
                        translate([x_wall + dir * 6.0, wall + tray_pocket_l, tray_shelf_z]) cube([0.1, 2.6, tray_stop_h]);
                    }
                }

                translate([cx, wall, 158]) rotate([-90, 0, 0]) cylinder(d1 = 22.0, d2 = 18.0, h = 4.8);

                translate([cx - oled_pcb_w/2 - 12, wall, 24]) {
                    translate([-2.0, 0, -2.0]) cube([oled_pcb_w + 4.0, chan_total, 2.0]);
                    translate([-2.0, 0, 0]) cube([2.0, chan_total, oled_pcb_h]);
                    translate([oled_pcb_w, 0, 0]) cube([2.0, chan_total, oled_pcb_h]);
                    translate([-2.0, vert_slot_depth, oled_pcb_h]) cube([8.0, vert_lip_t, 2.0]);
                    translate([oled_pcb_w - 6.0, vert_slot_depth, oled_pcb_h]) cube([8.0, vert_lip_t, 2.0]);
                }

                translate([cx + 15.0, wall, 28.0])
                    difference() {
                        cube([10.2, 7.0, 10.2]);
                        translate([2.0, 2.0, -0.1]) cube([6.2, 5.1, 6.2]);
                    }

                translate([7.5, 10, floor_t])
                    pcb_snap_mount(esp_w, esp_l, esp_t, standoff_h = esp_standoff_h, hook_lip = esp_hook_lip);
                // HX711 relocated to protected front floor bay (rotated 90 deg between ESP32 & AHT20, under OLED)
                translate([32.0 + hx_l, 9.5, floor_t])
                    rotate([0, 0, 90])
                        pcb_snap_mount(hx_w, hx_l, hx_t, standoff_h = hx_standoff_h, hook_lip = hx_hook_lip);
                translate([box_w - 7.5 - aht_w, 12, floor_t])
                    pcb_snap_mount(aht_w, aht_l, aht_t, standoff_h = circuit_clear_h, hook_lip = 0.70);

                // Floor wire channel extended back to rear PWR BUS perfboard; upper RFID runner removed for clear insertion
                floor_wire_channel_y(box_w - wall - 3.2, 40.0, 212.0, floor_t);
                wall_wire_channel_z(wall, spool_center_y, 25.0, spool_center_z - rfid_h/2 - 2.0);

                for (side = [-1, 1]) {
                    x_rail = (side == -1)
                        ? cx - (track_bot_w_front/2 + rail_outer_w)
                        : cx + track_bot_w_front/2;
                    translate([x_rail, track_drop_y, floor_t])
                        cube([rail_outer_w, drop_len, track_h]);
                }

                for (side = [-1, 1]) {
                    x_outer  = cx + side * (track_bot_w_front/2 + rail_outer_w);
                    xf_bot   = cx + side * (track_bot_w_front/2);
                    xf_top   = cx + side * (track_top_w_front/2);
                    xr_bot   = cx + side * (track_bot_w_rear/2);
                    xr_top   = cx + side * (track_top_w_rear/2);
                    hull() {
                        translate([min(x_outer, xf_bot), track_lock_y, floor_t])
                            cube([abs(x_outer - xf_bot), 0.2, 0.2]);
                        translate([min(x_outer, xf_top), track_lock_y, floor_t + track_h - 0.2])
                            cube([abs(x_outer - xf_top), 0.2, 0.2]);
                        translate([min(x_outer, xr_bot), track_lock_y + track_zone_l - 0.2, floor_t])
                            cube([abs(x_outer - xr_bot), 0.2, 0.2]);
                        translate([min(x_outer, xr_top), track_lock_y + track_zone_l - 0.2, floor_t + track_h - 0.2])
                            cube([abs(x_outer - xr_top), 0.2, 0.2]);
                    }
                }

                translate([cx - (track_bot_w_front/2 + rail_outer_w), track_lock_y + track_zone_l, floor_t])
                    cube([track_bot_w_front + 2*rail_outer_w, 3.5, track_h]);

                // Rear power distribution perfboard mount centered behind PWR IN / PWR OUT JST-SM ports
                translate([cx - pwr_pcb_w/2, box_l - wall - pwr_pcb_l - 12.0, floor_t])
                    pcb_snap_mount(pwr_pcb_w, pwr_pcb_l, pwr_pcb_t, standoff_h = pwr_pcb_standoff_h, hook_lip = pwr_pcb_hook_lip);

                // Side-wall RFID vertical slot (open top for unobstructed PN532 / PN5180 drop-in installation)
                translate([wall, spool_center_y - rfid_w/2, spool_center_z - rfid_h/2]) {
                    translate([0, -2.0, -2.0]) cube([chan_total, rfid_w + 4.0, 2.0]);
                    translate([0, -2.0, 0]) cube([chan_total, 2.0, rfid_h]);
                    translate([0, rfid_w, 0]) cube([chan_total, 2.0, rfid_h]);
                    translate([vert_slot_depth, 2.0, rfid_h - 0.5]) cube([vert_lip_t, 9.0, 2.0]);
                }

                for (x_port = [cx - 18, cx + 18])
                    translate([x_port - (jst_pot_w + 3.0)/2, box_l - wall - 0.1, 22 - (jst_pot_h + 3.0)/2])
                        cube([jst_pot_w + 3.0, jst_pot_d + 0.1, jst_pot_h + 3.0]);
            }

            translate([cx - oled_win_w/2 - 12, -0.5, 32]) cube([oled_win_w, wall + 1.0, oled_win_h]);
            translate([cx - 18, box_l - wall, 22]) jst_sm_flange_cutout();
            translate([cx + 18, box_l - wall, 22]) jst_sm_flange_cutout();
            translate([cx - 18, box_l - 0.5, 34.5]) rotate([90, 0, 180]) debossed_label("PWR IN", size = 3.2);
            translate([cx + 18, box_l - 0.5, 34.5]) rotate([90, 0, 180]) debossed_label("PWR OUT", size = 3.2);

            translate([cx, -0.5, 158]) rotate([-90, 0, 0]) cylinder(d = 9.4, h = wall + 6.0);
            translate([cx, -0.1, 158]) rotate([-90, 0, 0]) cylinder(d1 = 10.3, d2 = 9.4, h = 1.6);
            translate([cx, 0.5, 143]) rotate([90, 0, 0]) debossed_label("PTFE", size = 3.6);

            translate([16.5, 37, floor_t - 0.5]) debossed_label("ESP32", size = 3.0);
            translate([49.3, 6.2, floor_t - 0.5]) debossed_label("HX711", size = 2.8);
            translate([box_w - 13.0, 31, floor_t - 0.5]) debossed_label("AHT20", size = 3.0);
            translate([68.5, 6.2, floor_t - 0.5]) debossed_label("RST", size = 2.6);
            translate([cx, 39.5, floor_t - 0.5]) debossed_label("SLIDE LOCK", size = 3.0);
            translate([cx, box_l - wall - pwr_pcb_l - 17.5, floor_t - 0.5]) debossed_label("PWR BUS", size = 3.2);
            translate([wall + 0.5, spool_center_y, spool_center_z + rfid_h/2 + 7])
                rotate([90, 0, 90]) debossed_label(rfid_type == "pn5180" ? "PN5180 NFC" : "PN532 NFC", size = 3.6);
        }

        translate([cx, 0.05, 194])
            rotate([90, 0, 0])
                embossed_label("BODY - PLA", size = 4.6, height = 0.5);
    }
}

// ============================================================================
// 2. SLIDE-LOCK LOAD CELL BASE SHOE [LABEL: BASE - PLA]
// ============================================================================
module scale_base() {
    base_l = 29.4; bot_w = 27.8; top_w = 18.2; dove_h = 3.8; boss_h = 2.2;
    cy = base_l / 2;
    difference() {
        union() {
            hull() {
                cube([bot_w, base_l, 0.2]);
                translate([(bot_w - top_w)/2, 0, dove_h - 0.2]) cube([top_w, base_l, 0.2]);
            }
            translate([(bot_w - 15.0)/2, 1.7, dove_h]) cube([15.0, 26.0, boss_h]);
        }
        for (dy = [cy - lc_hole_pitch/2, cy + lc_hole_pitch/2]) {
            translate([bot_w/2, dy, -0.5]) cylinder(d = lc_base_hole_d, h = dove_h + boss_h + 1.0);
            translate([bot_w/2, dy, -0.1]) cylinder(d1 = lc_base_csink_d, d2 = lc_base_hole_d, h = 2.2);
        }
        translate([bot_w/2, cy, dove_h + boss_h - 0.5])
            debossed_label("BASE - PLA", size = 1.9);
    }
}

// ============================================================================
// 3. SNAP-LATCHING AIRTIGHT LID [LABEL: LID - PLA]
// ============================================================================
module drybox_lid() {
    skirt_h = 10.0; plug_h = 2.5;
    plug_offset = lid_wall + 3.45;
    plug_w = lid_w - 2 * plug_offset;
    plug_l = lid_l - 2 * plug_offset;

    gasket_w     = 2.85;
    gasket_depth = 1.80;
    gasket_inset = lid_wall + 0.30;

    tab_w = 22.0; tab_t = 1.5; tab_ext = 4.2;
    relief_w = 1.5; relief_h = 5.4;

    union() {
        difference() {
            union() {
                difference() {
                    cube([lid_w, lid_l, skirt_h]);
                    translate([lid_wall, lid_wall, lid_top_t]) cube([box_w + 2*tol, box_l + 2*tol, skirt_h]);
                }
                translate([plug_offset, plug_offset, lid_top_t]) cube([plug_w, plug_l, plug_h]);

                for (ly = latch_y_positions) {
                    y_pos = ly + lid_wall + tol - tab_w/2;
                    translate([0, y_pos, skirt_h]) {
                        cube([tab_t, tab_w, tab_ext]);
                        translate([tab_t, 0, 0.6])
                            hull() {
                                cube([0.1, tab_w, 2.8]);
                                translate([1.05, 0, 0.8]) cube([0.1, tab_w, 0.8]);
                            }
                    }
                    translate([lid_w - tab_t, y_pos, skirt_h]) {
                        cube([tab_t, tab_w, tab_ext]);
                        translate([0, 0, 0.6])
                            hull() {
                                cube([0.1, tab_w, 2.8]);
                                translate([-1.05, 0, 0.8]) cube([0.1, tab_w, 0.8]);
                            }
                    }
                }
            }

            for (ly = latch_y_positions) {
                y_pos = ly + lid_wall + tol - tab_w/2;
                for (ry = [y_pos - relief_w, y_pos + tab_w]) {
                    translate([-0.5, ry, skirt_h - relief_h]) cube([lid_wall + 1.0, relief_w, relief_h + 0.5]);
                    translate([lid_w - lid_wall - 0.5, ry, skirt_h - relief_h]) cube([lid_wall + 1.0, relief_w, relief_h + 0.5]);
                }
            }

            translate([gasket_inset, gasket_inset, lid_top_t - gasket_depth])
                difference() {
                    cube([lid_w - 2*gasket_inset, lid_l - 2*gasket_inset, gasket_depth + 0.5]);
                    translate([gasket_w, gasket_w, -0.5])
                        cube([lid_w - 2*(gasket_inset + gasket_w), lid_l - 2*(gasket_inset + gasket_w), gasket_depth + 1.5]);
                }

            translate([lid_w/2, lid_l/2 - 7.0, lid_top_t + plug_h - 0.5])
                debossed_label("3MM FOAM GASKET RIM", size = 4.0);
        }
        translate([lid_w/2, lid_l/2 + 8.0, lid_top_t + plug_h - 0.05])
            embossed_label("LID - PLA", size = 5.4, height = 0.5);
    }
}

// ============================================================================
// 4A. ALL-PLA ROLLER CRADLE [LABEL: CRADLE - PLA] (144.0 mm for slide-lock fit)
// ============================================================================
module spool_cradle() {
    cradle_w = 82.0; cradle_l = 144.0; rail_w = 21.0;
    base_t = 3.0; fork_w = 2.5; roller_gap = 16.0;
    axle_z = 8.0; step_z = 12.7;
    fork_top_z = axle_z + 4.8;
    saddle_d   = 6.30;
    snap_slot  = 5.65;
    cradle_cy  = 12.2;
    f_front_y  = 68.0;
    f_rear_y   = 134.0;

    union() {
        difference() {
            union() {
                cube([rail_w, cradle_l, base_t]);
                translate([cradle_w - rail_w, 0, 0]) cube([rail_w, cradle_l, base_t]);
                for (side = [0, 1]) {
                    rx = (side == 0) ? 0 : cradle_w - rail_w;
                    hull() {
                        translate([rx, 25.8, step_z]) cube([rail_w, 0.2, base_t]);
                        translate([rx, 38.8, 0]) cube([rail_w, 0.2, base_t]);
                    }
                }
                translate([0, 0, step_z]) cube([cradle_w, 26.0, base_t]);

                for (side = [0, 1]) {
                    rx = (side == 0) ? 0 : cradle_w - rail_w;
                    for (sy = [f_front_y, f_rear_y]) {
                        for (fx = [0, fork_w + roller_gap]) {
                            difference() {
                                translate([rx + fx, sy - 5.6, base_t])
                                    cube([fork_w, 11.2, fork_top_z - base_t]);
                                translate([rx + fx - 0.5, sy, axle_z])
                                    rotate([0, 90, 0]) cylinder(d = saddle_d, h = fork_w + 1.0);
                                translate([rx + fx - 0.5, sy - snap_slot/2, axle_z])
                                    cube([fork_w + 1.0, snap_slot, 2.6]);
                                hull() {
                                    translate([rx + fx - 0.5, sy - snap_slot/2, axle_z + 2.5])
                                        cube([fork_w + 1.0, snap_slot, 0.1]);
                                    translate([rx + fx - 0.5, sy - 3.7, fork_top_z + 0.1])
                                        cube([fork_w + 1.0, 7.4, 0.1]);
                                }
                            }
                        }
                    }
                }
            }

            for (side = [0, 1]) {
                rx = (side == 0) ? 0 : cradle_w - rail_w;
                for (sy = [f_front_y, f_rear_y]) {
                    translate([rx + fork_w, sy - 9.0, -0.5])
                        cube([roller_gap, 18.0, base_t + 1.0]);
                }
            }

            for (side = [0, 1]) {
                rx = (side == 0) ? -0.5 : cradle_w - rail_w - 0.5;
                translate([rx, 82.0, base_t - 1.4]) cube([rail_w + 1.0, 40.0, 2.0]);
            }

            for (dy = [cradle_cy - lc_hole_pitch/2, cradle_cy + lc_hole_pitch/2]) {
                translate([cradle_w/2, dy, step_z - 0.5]) cylinder(d = lc_cradle_hole_d, h = base_t + 1.0);
                translate([cradle_w/2, dy, step_z + base_t - 2.0]) cylinder(d1 = lc_cradle_hole_d, d2 = lc_cradle_csink_d, h = 2.1);
            }
        }
        translate([cradle_w/2, cradle_cy, step_z + base_t - 0.05])
            embossed_label("CRADLE - PLA", size = 2.6, height = 0.5);
    }
}

// ============================================================================
// 4B. SPOOL ROLLER [LABEL: ROLLER / PLA] & 4C. DOUBLE-HEADED AXLE [AXLE / PLA]
// ============================================================================
module spool_roller() {
    boss_h = 0.3; flange_h = 2.0; tire_h = 12.2;
    total_h = boss_h + flange_h + tire_h + boss_h;
    bore_d  = 6.55;
    chamfer = 0.4;

    difference() {
        union() {
            cylinder(d = 8.4, h = boss_h + 0.01);
            translate([0, 0, boss_h]) cylinder(d = 15.6, h = flange_h);
            translate([0, 0, boss_h + flange_h]) cylinder(d = 13.4, h = tire_h);
            translate([0, 0, boss_h + flange_h + tire_h - 0.01]) cylinder(d = 8.4, h = boss_h + 0.01);
        }
        translate([0, 0, -0.5]) cylinder(d = bore_d, h = total_h + 1.0);
        translate([0, 0, -0.01]) cylinder(d1 = bore_d + 2*chamfer, d2 = bore_d, h = chamfer + 0.01);
        translate([0, 0, total_h - chamfer]) cylinder(d1 = bore_d, d2 = bore_d + 2*chamfer, h = chamfer + 0.01);

        translate([0, 5.1, boss_h + flange_h + tire_h - 0.45]) debossed_label("ROLLER", size = 1.25, depth = 0.45);
        translate([0, -5.1, boss_h + flange_h + tire_h - 0.45]) debossed_label("PLA",   size = 1.40, depth = 0.45);
    }
}

module roller_axle() {
    head1_h      = 1.6;
    head1_d      = 8.2;
    shaft_len    = 21.4;
    head2_collar = 2.2;
    head2_cone   = 3.0;
    head2_d      = 7.2;
    total_l      = head1_h + shaft_len + head2_collar + head2_cone;
    slot_w       = 1.8;
    slot_depth   = 12.0;
    flat_cut     = 0.35;
    cz           = 3.0 - flat_cut;

    difference() {
        translate([0, 0, cz])
            rotate([0, 90, 0])
                union() {
                    cylinder(d = head1_d, h = head1_h);
                    translate([0, 0, head1_h])
                        cylinder(d = 6.0, h = shaft_len);
                    translate([0, 0, head1_h + shaft_len])
                        cylinder(d = head2_d, h = head2_collar);
                    translate([0, 0, head1_h + shaft_len + head2_collar])
                        cylinder(d1 = head2_d, d2 = 4.6, h = head2_cone);
                }

        translate([-1.0, -6.0, -5.0])
            cube([total_l + 2.0, 12.0, 5.0]);

        translate([total_l - slot_depth, -slot_w/2, -0.5])
            cube([slot_depth + 1.0, slot_w, 10.0]);

        translate([0.45, 0, cz + 1.1])
            rotate([90, 0, -90]) debossed_label("AXLE", size = 1.35, depth = 0.5);
        translate([0.45, 0, cz - 0.9])
            rotate([90, 0, -90]) debossed_label("PLA",  size = 1.35, depth = 0.5);
    }
}

// ============================================================================
// 5. TOP DROP-IN SILICA DESICCANT CARTRIDGE [LABEL: TRAY - PLA]
// ============================================================================
module silica_tray() {
    tw = box_w - 2*wall - 1.2; tl = tray_pocket_l - 0.8; th = 41.0;
    union() {
        difference() {
            cube([tw, tl, th]);
            translate([2.0, 2.0, 2.0]) cube([tw - 4.0, tl - 4.0, th]);
            for (x = [8 : 7 : tw - 12]) translate([x, 6, -0.5]) cube([4.5, tl - 12, 3.0]);
            for (z = [6 : 5 : th - 6]) for (x = [6 : 8 : tw - 10])
                translate([x, -0.5, z]) cube([5.0, tl + 1.0, 1.6]);
        }
        translate([tw/2 - 7.0, 0, th - 3.0]) cube([14.0, tl, 3.0]);
        translate([tw/2, tl/2, th - 0.05])
            rotate([0, 0, 90])
                embossed_label("TRAY - PLA", size = 3.4, height = 0.5);
    }
}

// ============================================================================
// 6. PRINTABLE PTFE COLLET LOCKING CLIP [LABEL: CLIP - PLA]
// ============================================================================
module ptfe_collet_clip() {
    union() {
        difference() {
            cylinder(d = 12.0, h = 1.6);
            translate([0, 0, -0.5]) cylinder(d = 6.2, h = 2.6);
            translate([-2.1, 0, -0.5]) cube([4.2, 8.0, 2.6]);
        }
        translate([-7.2, -11.4, 0]) cube([14.4, 6.6, 1.6]);
        translate([0, -8.3, 1.55])
            embossed_label("CLIP - PLA", size = 1.65, height = 0.45);
    }
}

// ============================================================================
// 7. ELECTRONICS, OLED & SINGLE JST-SM SNAP TEST PLATE [part = "chip_test_fit"]
// ============================================================================
module chip_test_fit_plate() {
    chan_total  = vert_slot_depth + vert_lip_t;
    ext_total_h = jst_snap_hole_h + jst_ext_top_h + jst_ext_bot_h;
    coupon_w    = max(jst_rear_pocket_w, jst_ext_relief_w) + (2 * jst_wall_thick);
    coupon_h    = max(jst_rear_pocket_h, ext_total_h) + (2 * jst_wall_thick);

    translate([8, 12, 0]) {
        cube([esp_w + 10, esp_l + 10, 2.0]);
        translate([5, 5, 2.0]) pcb_snap_mount(esp_w, esp_l, esp_t, standoff_h = esp_standoff_h, hook_lip = esp_hook_lip);
        translate([(esp_w + 10)/2, 2.5, 2.0]) embossed_label("ESP32", size = 2.4, height = 0.45);
    }

    translate([56, 12, 0]) {
        cube([aht_w + 10, aht_l + 10, 2.0]);
        translate([5, 5, 2.0]) pcb_snap_mount(aht_w, aht_l, aht_t, standoff_h = circuit_clear_h, hook_lip = 0.70);
        translate([(aht_w + 10)/2, 2.5, 2.0]) embossed_label("AHT20", size = 2.4, height = 0.45);
    }

    translate([96, 12, 0]) {
        cube([hx_w + 10, hx_l + 10, 2.0]);
        translate([5, 5, 2.0]) pcb_snap_mount(hx_w, hx_l, hx_t, standoff_h = hx_standoff_h, hook_lip = hx_hook_lip);
        translate([(hx_w + 10)/2, 2.5, 2.0]) embossed_label("HX711", size = 2.4, height = 0.45);
    }

    translate([142, 12, 0]) {
        cube([chan_total + 4.0, rfid_w + 8.0, 2.0]);
        translate([0, 2.0, 2.0]) {
            cube([chan_total, rfid_w + 4.0, 2.0]);
            cube([chan_total, 2.0, rfid_h]);
            translate([0, rfid_w + 2.0, 0]) cube([chan_total, 2.0, rfid_h]);
            translate([vert_slot_depth, 5.5, 0]) cube([vert_lip_t, 6.0, rfid_h + 1.5]);
            translate([vert_slot_depth, 4.0, rfid_h - 0.5]) cube([vert_lip_t, 9.0, 2.0]);
        }
        translate([chan_total + 2.2, (rfid_w + 8.0)/2, 2.0])
            rotate([0, 0, 90]) embossed_label(rfid_type == "pn5180" ? "PN5180" : "PN532", size = 2.4, height = 0.45);
    }

    // Rear power distribution perfboard test swatch (1.12" x 0.33")
    translate([106, 92, 0]) {
        cube([pwr_pcb_w + 10, pwr_pcb_l + 10, 2.0]);
        translate([5, 5, 2.0]) pcb_snap_mount(pwr_pcb_w, pwr_pcb_l, pwr_pcb_t, standoff_h = pwr_pcb_standoff_h, hook_lip = pwr_pcb_hook_lip);
        translate([(pwr_pcb_w + 10)/2, 2.2, 2.0]) embossed_label("PWR BUS", size = 2.2, height = 0.45);
    }

    translate([12, 92, 0]) {
        cube([wall + chan_total + 4.0, oled_pcb_w + 12.0, 2.0]);
        translate([0, 0, 2.0]) {
            difference() {
                cube([wall, oled_pcb_w + 12.0, oled_pcb_h + 10.0]);
                translate([-0.5, (oled_pcb_w + 12.0)/2 - oled_win_w/2, 4.0 + (oled_pcb_h - oled_win_h)/2])
                    cube([wall + 1.0, oled_win_w, oled_win_h]);
            }
            translate([wall, (oled_pcb_w + 12.0)/2 - oled_pcb_w/2 - 2.0, 2.0]) {
                cube([chan_total, oled_pcb_w + 4.0, 2.0]);
                cube([chan_total, 2.0, oled_pcb_h]);
                translate([0, oled_pcb_w + 2.0, 0]) cube([chan_total, 2.0, oled_pcb_h]);
                translate([vert_slot_depth, 0, oled_pcb_h]) cube([vert_lip_t, 8.0, 2.0]);
                translate([vert_slot_depth, oled_pcb_w - 4.0, oled_pcb_h]) cube([vert_lip_t, 8.0, 2.0]);
            }
        }
    }

    // Single-hole snap-in JST-SM test coupon (replaces dual PWR IN / PWR OUT test block)
    translate([65 + coupon_w / 2, 92 + jst_coupon_d / 2, coupon_h / 2])
        jst_sm_snap_test_coupon_v4();
}

// ============================================================================
// RENDER SELECTION
// ============================================================================
if (part == "chip_test_fit") chip_test_fit_plate();
else if (part == "box") drybox_body();
else if (part == "lid") drybox_lid();
else if (part == "cradle") spool_cradle();
else if (part == "roller") spool_roller();
else if (part == "axle") roller_axle();
else if (part == "base") scale_base();
else if (part == "tray") silica_tray();
else if (part == "clip") ptfe_collet_clip();
else if (part == "test_fit") {
    translate([-26, -32, 0])
        intersection() {
            drybox_body();
            translate([26, 32, 0]) cube([42, 70, 8]);
        }
    translate([54, 4, 0]) scale_base();
    translate([0, -72, 0])
        intersection() {
            spool_cradle();
            translate([0, 152, 0]) cube([22, 22, 16]);
        }
    translate([38, 90, 0]) spool_roller();
    translate([56, 90, 0]) roller_axle();
    translate([94, 38, 0])
        intersection() {
            drybox_lid();
            translate([0, 42, 0]) cube([18, 28, 16]);
        }
    translate([86, 0, -146])
        intersection() {
            drybox_body();
            translate([35, -1, 146]) cube([24, 10, 24]);
        }
} else if (part == "assembled") {
    drybox_body();
    translate([wall + 0.6, wall + 0.3, tray_shelf_z]) silica_tray();
    translate([box_w/2 - 13.9, track_lock_y + 0.3, floor_t]) scale_base();
    translate([box_w/2 - 41.0, 24.0, floor_t + 6.0]) spool_cradle();
    for (sy = [92.0, 158.0]) {
        translate([6.0 + 3.1, sy, floor_t + 14.0]) rotate([0, 90, 0]) spool_roller();
        translate([6.0 - 1.6, sy, floor_t + 11.35]) roller_axle();
        translate([88.0 - 3.1, sy, floor_t + 14.0]) rotate([0, -90, 0]) spool_roller();
        translate([88.0 + 1.6, sy, floor_t + 11.35]) rotate([0, 0, 180]) roller_axle();
    }
    translate([-(lid_wall + tol), lid_l - (lid_wall + tol), box_h + lid_top_t + 0.6])
        rotate([180, 0, 0]) drybox_lid();
} else if (part == "plate1") {
    translate([4, 98, 0]) rotate([0, 0, -90]) drybox_body();
    translate([4, 108, 0]) silica_tray();
    translate([100, 108, 0]) scale_base();
    for (i = [0 : 3])
        translate([144 + (i % 2) * 24, 116 + floor(i / 2) * 24, 0]) spool_roller();
} else if (part == "plate2") {
    translate([3, 103, 0]) rotate([0, 0, -90]) drybox_lid();
    translate([3, 194, 0]) rotate([0, 0, -90]) spool_cradle();
    translate([196, 124, 0]) ptfe_collet_clip();
    for (i = [0 : 3])
        translate([192, 144 + i * 16.5, 0]) roller_axle();
} else {
    translate([2, 2, 0]) drybox_body();
    translate([106, 2, 0]) silica_tray();
    translate([106, 52, 0]) scale_base();
    for (i = [0 : 3])
        translate([114 + (i % 2) * 24, 100 + floor(i / 2) * 24, 0]) spool_roller();

    translate([212, 2, 0]) drybox_lid();
    translate([322, 2, 0]) spool_cradle();
    translate([330, 198, 0]) ptfe_collet_clip();
    for (i = [0 : 3])
        translate([352, 190 + i * 16.5, 0]) roller_axle();
}