// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v3.4 - STAR-SPLINE + AIRTIGHT BAYONET CAP)
// ============================================================================
// Direct upgrade of v3.3 to eliminate D-shaft rounding/stripping, seal the
// center pivot bore against humid outside air, and positively lock the external
// thumb lever onto the shaft — 100% drop-in compatible with v3.3 Body/Lid/Wheel:
//   1. 6-Lobe Torx-Style Star-Spline Drive (Replaces Single D-Flat):
//      - Lower 2.8 mm through-lid journal stays a smooth 10.0 mm round cylinder
//        so it spins freely inside the existing 10.45 mm lid bore.
//      - Upper 6.0 mm drive section uses a 6-lobe hexalobular star spline
//        (10.0 mm outer tip OD -> slides right through the 10.45 mm lid hole;
//        7.7 mm root ID -> deep drive flanks that physically cannot strip).
//   2. Hermetic 1.4 mm Internal Air-Seal Bulkhead (Zero Through-Hole!):
//      - The bottom 5.25 mm pivot bore is now BLIND (stops cleanly at 10.2 mm,
//        giving 0.50 mm clearance above the Body's 9.1 mm pivot pin) followed by
//        a solid 1.4 mm airtight plastic diaphragm sealing the drybox chamber
//        from outside air even when the cap is removed!
//      - Clamping the Lever down against the Lid outer face while the Shroud's
//        15.2 mm thrust collar seats against the Lid inner face forms a double-
//        sided rotary labyrinth face seal around the 10.45 mm Lid bore.
//   3. Tool-Free 60-Deg Push-and-Twist Bayonet Locking Cap (`part = "cap"`):
//      - Prints flat face-down on Z = 0 with ZERO supports and solid vertical
//        lugs (no fragile Z-layer flexing prongs that snap off in PLA!).
//      - Align slot with the dot on the Lever hub, push straight in, and twist
//        60 deg clockwise (righty-tighty) past the tactile click detent to the
//        solid lock stop — holds the Lever firmly against the Lid and seals the
//        top of the star-spline bore; twist 60 deg CCW anytime to remove the Lid!
//   4. Drop-In v3.4 Quick Upgrade Plate:
//      - Print `part = "v34_update"` for ONLY the Star-Spline Shroud + Lever +
//        Bayonet Locking Cap (~30 min print) and drop straight into your
//        already-printed v3.3 Body, Lid, and Wheel!
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 4 perimeters (Shroud/Lever/Cap!) | 20% infill
//   - Supports: NONE (all parts print flat on Z = 0, fits 250 x 210 mm bed!)
// ============================================================================

part         = "v34_update"; // "v34_update" | "all" | "body" | "lid" | "wheel" | "shroud" | "lever" | "cap" | "assembled"
mount_type   = "dovetail";   // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)
preview_mode = "load";       // For part="assembled": "load" | "print" | "buffer"

sc_l          = 234.0;
sc_h          = 204.0;
sc_r_top      = 10.0;
sc_r_bot      = 22.0;

back_t        = 4.8;
chamber_d     = 7.8;   // 7.0 mm bearing/shroud + 0.4 mm clearance back & front
lid_t         = 2.6;

// Dovetail receiver matching SpoolCentral-Node_v9.31.scad rails
rail_x_positions = [77.0, 155.0];
rail_z_stop      = 183.5;
dt_depth         = 2.65;
dt_neck_w        = 6.45;
dt_head_w        = 9.45;

// Rear-Wall PC4-M10 PTFE Ports (X = sc_l = 234.0 mm)
pc4_bore_d    = 9.4;
boss_od       = 15.0;
out_port_y    = 186.0;
in_port_y     = 124.0;

// Single 608 Ball-Bearing V-Groove Wheel
w_cx          = 196.0;
w_cy          = (out_port_y + in_port_y) / 2; // 155.0 mm
w_od          = 58.0;
w_groove_d    = 52.0;
w_thick       = 7.0;
b608_od       = 22.15;
b608_id       = 7.85;

// Pivoting Momentary C-Shroud & 6-Lobe Star-Spline Lever (v3.4!)
piv_x          = 196.0;
piv_y          = 112.0;
piv_pin_d      = 4.8;
piv_bore_d     = 5.25;
shroud_r_in    = 32.8;
shroud_r_out   = 39.2;
shroud_thick   = 7.4;  // 0.20 mm Z gap inside 7.8 mm chamber
shroud_open_a  = 128.0;

// 2-Zone Star-Spline Shaft + Hermetic Bulkhead + 60-Deg Bayonet Lock (v3.4!)
// 100% compatible with v3.3 Body pivot pin (Z=4.8..14.1) & 10.45 mm round Lid bore!
shaft_od        = 10.0; // Outer tip OD of both round lid journal & 6-lobe star spline
star_lobes      = 6;    // 6-point Torx-style hexalobular star spline
star_root_d     = 7.7;  // Valley ID (leaves >= 1.00 mm wall at valleys, 2.15 mm at lobes!)
shaft_journal_h = 2.8;  // Smooth round journal through the 2.6 mm lid + 0.2 mm clearance
shaft_star_h    = 6.0;  // 6.0 mm external star-spline height (houses 1.4 mm bulkhead + 4.6 mm lock)
shaft_h         = shaft_journal_h + shaft_star_h; // 8.8 mm total (top @ local z=16.2, world Z=21.2)
lid_shaft_d     = 10.45;
lever_bore_tol  = 0.18; // Uniform radial clearance around every star flank (snug, zero-strip!)
lever_hub_od    = 19.0; // Beefed-up 19 mm hub -> 4.3+ mm solid radial wall!
lever_len       = 48.0;
lever_thick     = 6.2;  // 0.20 mm taller than shaft_star_h so Cap clamps Lever, never bottoms on shaft!
lever_angle     = 130.0;

// Hermetic Bulkhead & 60-Deg Push-and-Twist Bayonet Sealing Cap Parameters
piv_bore_blind_h = 9.6;  // Straight blind bore depth (clears 9.1 mm Body pin by 0.50 mm!)
piv_bore_cone_h  = 0.6;  // 45-deg self-supporting bridge step -> bore closes at local z = 10.2 mm
bulkhead_t       = 1.4;  // Solid airtight diaphragm (local z = 10.2..11.6 mm = 7 solid layers!)
bay_z0           = piv_bore_blind_h + piv_bore_cone_h + bulkhead_t; // 11.6 mm (world Z = 16.6 mm)
bay_ch_h         = 2.0;  // Locking chamber height (local z = 11.6..13.6 mm)
bay_roof_h       = 0.65; // 45-deg self-supporting lock ceiling (local z = 13.6..14.25 mm)
bay_bore_d       = 4.40; // Center stem bore (0.20 mm radial clearance around 4.0 mm stem)
bay_ch_d         = 5.70; // Swept locking chamber OD (0.20 mm radial clearance around 5.3 mm lugs)
bay_slot_w       = 2.10; // Axial lug entry slot width (0.20 mm clearance/side over 1.7 mm lug)
bay_lock_ang     = -60.0;// 60 deg CW (righty-tighty) moves lugs from Lobes 1&4 directly under Lobes 6&3!
cap_head_d       = 16.0; // Covers entire 10.36 mm Lever star bore with 2.82 mm radial sealing overlap
cap_head_t       = 2.6;  // Low-profile fluted finger-grip cap height
cap_stem_d       = 4.00; // Solid concentric-perimeter stem (12.57 mm^2, zero fragile flex slots!)
cap_lug_d        = 5.30; // Locking lug span (0.65 mm radial hook per side -> 45-deg printable ramp!)
cap_lug_w        = 1.70; // Chunky 4-perimeter solid lug width
cap_stem_len     = 4.50; // Total stem length below cap head (clears solid bulkhead by 0.35 mm!)

// Top Repelling Kick-Magnet socket (6.0 x 2.0 mm neodymium disc)
mag_d         = 6.25;
mag_h         = 2.25;

// Foam gasket groove & flex-snap tabs
gasket_w         = 2.6;
gasket_depth     = 1.4;
snap_x_positions = [52.0, 156.0];
snap_w           = 18.0;
snap_overlap     = 0.65;

$fn = 64;
eps = 0.05;

module asym_rounded_rect_2d(w, h, r_bot, r_top) {
    hull() {
        translate([r_bot, r_bot])         circle(r = r_bot);
        translate([w - r_bot, r_bot])     circle(r = r_bot);
        translate([r_top, h - r_top])     circle(r = r_top);
        translate([w - r_top, h - r_top]) circle(r = r_top);
    }
}

// 6-Lobe Torx-style Hexalobular Star-Spline 2D Profile
// Steep radial drive flanks resist stripping/rounding while rounded tips & valleys print cleanly!
module star_spline_2d(d_out = shaft_od, d_in = star_root_d, lobes = star_lobes) {
    r_mid = (d_out + d_in) / 4;
    r_amp = (d_out - d_in) / 4;
    steps = lobes * 24;
    polygon([
        for (i = [0 : steps - 1])
            let(
                a = i * 360 / steps,
                c = cos(lobes * a),
                // Sharpened Torx-style flank curve (exponent 0.72 steepens drive walls without sharp corners)
                w = (c >= 0) ? pow(c, 0.72) : -pow(-c, 0.72),
                r = r_mid + r_amp * w
            )
            [r * cos(a), r * sin(a)]
    ]);
}

// Pair of opposite bayonet lug arms along X (0 deg and 180 deg) with circular tips
module bayonet_lug_2d(r_outer, w) {
    intersection() {
        circle(r = r_outer);
        square([2 * r_outer + 0.4, w], center = true);
    }
}

// 60-deg CW swept bayonet locking chamber 2D footprint with tactile anti-backout detent nibs
module bayonet_sweep_2d(r_outer, w, include_detent = true) {
    difference() {
        union() {
            for (i = [0 : 5]) {
                a0 = i * (bay_lock_ang / 6);
                a1 = (i + 1) * (bay_lock_ang / 6);
                hull() {
                    rotate([0, 0, a0]) bayonet_lug_2d(r_outer, w);
                    rotate([0, 0, a1]) bayonet_lug_2d(r_outer, w);
                }
            }
        }
        // Subtle 0.10 mm radial detent nibs at -31.5 deg & 148.5 deg (between entry slot & locked lug!)
        if (include_detent) {
            for (da = [-31.5, 148.5]) {
                rotate([0, 0, da])
                    translate([3.00, 0])
                        circle(r = 0.45, $fn = 24);
            }
        }
    }
}

// Complete internal 60-deg Bayonet Lock Socket cutout for the upper Star-Spline Shaft
module bayonet_socket_cutout() {
    r_bore = bay_bore_d / 2;
    r_ch   = bay_ch_d / 2;
    top_z  = shroud_thick + shaft_h; // 16.2 mm

    union() {
        // Center stem bore from solid bulkhead floor to shaft top
        translate([0, 0, bay_z0 - eps])
            cylinder(r = r_bore, h = top_z - bay_z0 + 1.0);
        // Top lead-in chamfer for effortless stem alignment & root-fillet clearance
        translate([0, 0, top_z - 0.40])
            cylinder(r1 = r_bore, r2 = r_bore + 0.45, h = 0.45 + eps);
        // Vertical axial lug entry keyway slots (at 0 deg & 180 deg, centered inside thick Star Lobes!)
        translate([0, 0, bay_z0 - eps])
            linear_extrude(height = top_z - bay_z0 + 1.0)
                bayonet_lug_2d(r_ch, bay_slot_w);
        // 60-deg CW swept locking pocket (full height, with tactile detent nibs)
        translate([0, 0, bay_z0 - eps])
            linear_extrude(height = bay_ch_h + 2 * eps)
                bayonet_sweep_2d(r_ch, bay_slot_w, true);
        // 45-deg self-supporting conical locking ceiling (tapers cleanly back to r_bore -> zero supports!)
        translate([0, 0, bay_z0 + bay_ch_h - eps])
            linear_extrude(height = bay_roof_h + eps, scale = r_bore / r_ch)
                bayonet_sweep_2d(r_ch, bay_slot_w, true);
    }
}

// Horizontal bore along +X with truncated 45-deg teardrop peak in +Z
module horizontal_teardrop_bore_x(d, len) {
    r        = d / 2;
    peak_cap = r + 0.25;
    rotate([0, 90, 0])
        linear_extrude(height = len)
            union() {
                circle(r = r);
                intersection() {
                    polygon([
                        [0, -r * 0.707],
                        [-r * 1.414, 0],
                        [0,  r * 0.707]
                    ]);
                    translate([-peak_cap, -r]) square([peak_cap + 0.1, 2 * r]);
                }
            }
}

// True 3D Z+Y lofted funnel from full chamber height (Z=back_t..total_z) into 4.2 mm bore
module port_3d_funnel(port_y, y_bot_half, y_top_half) {
    ch_inset = 8.0;
    bore_d   = 4.2;
    z_mid    = back_t + chamber_d / 2;

    translate([sc_l - 0.5, port_y, z_mid])
        rotate([0, 90, 0]) cylinder(d = pc4_bore_d, h = 9.0);
    translate([sc_l - ch_inset - 1.0, port_y, z_mid])
        horizontal_teardrop_bore_x(bore_d, ch_inset + 3.0);

    hull() {
        translate([sc_l - ch_inset - 0.6, port_y - y_bot_half, back_t])
            cube([0.6, y_bot_half + y_top_half, chamber_d - 0.4]);
        translate([sc_l - 5.2, port_y, z_mid])
            horizontal_teardrop_bore_x(bore_d, 0.8);
    }
}

module shroud_2d() {
    dy_w = w_cy - piv_y; // +43.0 mm
    union() {
        difference() {
            translate([0, dy_w]) circle(r = shroud_r_out);
            translate([0, dy_w]) circle(r = shroud_r_in);
            translate([1.0, dy_w - shroud_r_out - 2.0]) square([shroud_r_out + 4.0, 2*shroud_r_out + 4.0]);
            translate([-shroud_r_out - 2.0, dy_w - shroud_r_out - 2.0]) square([shroud_r_out + 4.0, shroud_r_out - 33.0]);
        }
        hull() {
            translate([-4.0, dy_w + shroud_r_in + 3.0]) circle(r = 3.4);
            translate([0.0,  dy_w + shroud_r_in + 3.0]) circle(r = 3.4);
        }
        hull() {
            circle(r = 7.8);
            translate([-8.0, dy_w - shroud_r_in - 2.4]) circle(r = 4.0);
        }
    }
}

module teardrop_chamber_with_recess_2d() {
    union() {
        hull() {
            translate([99.25, 99.25]) circle(r = 91.25);
            translate([sc_l - 12.0, 186.5]) circle(r = 4.0);
            translate([sc_l - 12.0, in_port_y]) circle(r = 4.0);
        }
        translate([piv_x, piv_y])
            rotate([0, 0, shroud_open_a])
                hull()
                    offset(r = 1.0)
                        shroud_2d();
    }
}

module sidecar_dovetail_slot(x_center) {
    translate([x_center, -eps, -eps])
        hull() {
            translate([-dt_neck_w/2, 0, 0]) cube([dt_neck_w, rail_z_stop + eps, 0.2]);
            translate([-dt_head_w/2, 0, dt_depth + eps - 0.2]) cube([dt_head_w, rail_z_stop + eps, 0.2]);
        }
}

module keyhole_slot(x_c, y_c) {
    translate([x_c, y_c, -eps]) {
        cylinder(d = 8.4, h = back_t + 1.0);
        hull() {
            translate([0, 0, 0]) cylinder(d = 4.4, h = back_t + 1.0);
            translate([0, 10.0, 0]) cylinder(d = 4.4, h = back_t + 1.0);
        }
    }
}

module ramped_catch_ridge(w, depth, h, dir_y) {
    hull() {
        translate([0, 0, 0]) cube([w, eps, h]);
        translate([0.4, dir_y * depth, h * 0.28]) cube([w - 0.8, eps, h * 0.44]);
    }
}

// ============================================================================
// 1. SIDECAR BUFFER BODY (Identical to v3.3 — 100% compatible!)
// ============================================================================
module sidecar_body() {
    total_z  = back_t + chamber_d;
    ch_inset = 8.0;

    union() {
        difference() {
            union() {
                linear_extrude(height = total_z)
                    asym_rounded_rect_2d(sc_l, sc_h, sc_r_bot, sc_r_top);

                intersection() {
                    translate([sc_l - eps, out_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0]) cylinder(d = boss_od, h = 7.5 + eps);
                    translate([sc_l - 1.0, out_port_y - 10.0, 0])
                        cube([10.0, 20.0, total_z + lid_t - 0.2]);
                }

                intersection() {
                    translate([sc_l - eps, in_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0]) cylinder(d = boss_od, h = 7.5 + eps);
                    translate([sc_l - 1.0, in_port_y - 10.0, 0])
                        cube([10.0, 20.0, total_z + lid_t - 0.2]);
                }

                for (sx = snap_x_positions) {
                    translate([sx, 0, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, -1);
                    translate([sx, sc_h, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, +1);
                }
            }

            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0, convexity = 10)
                    teardrop_chamber_with_recess_2d();

            difference() {
                translate([sc_l - 78.0, 10.0, back_t])
                    linear_extrude(height = chamber_d + 1.0, convexity = 10)
                        asym_rounded_rect_2d(68.0, 42.0, 8.0, 4.0);
                translate([0, 0, back_t - 0.5])
                    linear_extrude(height = chamber_d + 2.0, convexity = 10)
                        offset(r = 2.6)
                            teardrop_chamber_with_recess_2d();
            }
            for (v = [[158.0, 31.0], [165.0, 38.0], [171.5, 45.0]]) {
                translate([v[0], v[1], back_t + 1.0]) cube([7.0, 1.4, chamber_d]);
            }

            translate([2.2, 2.2, total_z - gasket_depth])
                linear_extrude(height = gasket_depth + 0.5, convexity = 10)
                    difference() {
                        asym_rounded_rect_2d(sc_l - 4.4, sc_h - 4.4, sc_r_bot - 2.2, sc_r_top - 2.2);
                        translate([gasket_w, gasket_w])
                            asym_rounded_rect_2d(sc_l - 4.4 - 2*gasket_w, sc_h - 4.4 - 2*gasket_w, sc_r_bot - 2.2 - gasket_w, sc_r_top - 2.2 - gasket_w);
                    }

            translate([w_cx, 190.5 - eps, back_t + chamber_d/2])
                rotate([-90, 0, 0])
                    cylinder(d = mag_d, h = mag_h + eps);

            port_3d_funnel(out_port_y, 4.4, 4.0);
            port_3d_funnel(in_port_y,  3.2, 4.2);

            if (mount_type == "dovetail") {
                for (rx = rail_x_positions) sidecar_dovetail_slot(rx);
            } else {
                keyhole_slot(55.0, 155.0);
                keyhole_slot(175.0, 155.0);
                keyhole_slot(115.0, 42.0);
            }
        }

        translate([0, 0, back_t - eps])
            linear_extrude(height = chamber_d + eps, convexity = 6)
                difference() {
                    hull() {
                        translate([206.0, in_port_y - 5.2]) circle(r = 2.0);
                        translate([sc_l - ch_inset - 1.0, in_port_y - 5.2]) circle(r = 2.0);
                        translate([sc_l - ch_inset - 1.0, in_port_y - 16.0]) circle(r = 2.0);
                    }
                    translate([piv_x, piv_y]) circle(r = 9.2);
                }

        translate([w_cx, w_cy, back_t - eps]) {
            cylinder(d = 11.4, h = 0.4 + eps);
            cylinder(d = b608_id, h = chamber_d - 0.3 + eps);
        }

        translate([piv_x, piv_y, back_t - eps]) {
            cylinder(d = 9.0, h = 0.20 + eps);
            cylinder(d = piv_pin_d, h = chamber_d + 1.5 + eps);
        }
    }
}

// ============================================================================
// 2. 58 mm V-GROOVE WHEEL TIRE FOR 1x 608 BEARING (Identical to v3.3!)
// ============================================================================
module sidecar_wheel() {
    difference() {
        rotate_extrude(convexity = 4)
            polygon([
                [b608_od / 2,    0.0],
                [w_od / 2,       0.0],
                [w_od / 2,       1.3],
                [w_groove_d / 2, w_thick / 2],
                [w_od / 2,       w_thick - 1.3],
                [w_od / 2,       w_thick],
                [b608_od / 2,    w_thick]
            ]);
        translate([0, 0, -0.1]) cylinder(d1 = b608_od + 0.6, d2 = b608_od, h = 0.5);
        translate([0, 0, w_thick - 0.4]) cylinder(d1 = b608_od, d2 = b608_od + 0.6, h = 0.5);
    }
}

// ============================================================================
// 3. PIVOTING C-SHROUD WITH STAR-SPLINE, AIRTIGHT BULKHEAD & BAYONET SOCKET
// ============================================================================
module sidecar_shroud() {
    dy_w = w_cy - piv_y; // +43.0 mm
    difference() {
        union() {
            // Main 7.4 mm thickened C-Shroud body
            linear_extrude(height = shroud_thick)
                shroud_2d();
            // 0.18 mm friction-reducing thrust collar / inner rotary face seal against lid underside
            translate([0, 0, shroud_thick - eps])
                cylinder(d = 15.2, h = 0.18 + eps);
            // Zone 1: Smooth 10.0 mm round journal rotating inside the 10.45 mm lid hole
            translate([0, 0, shroud_thick - eps])
                cylinder(d = shaft_od, h = shaft_journal_h + eps);
            // Zone 2: Heavy-duty 6-lobe Torx-style Star-Spline drive (engages lever)
            translate([0, 0, shroud_thick + shaft_journal_h - eps])
                linear_extrude(height = shaft_star_h - 0.4 + eps)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
            // Top 0.4 mm lead-in chamfer for smooth lever slip-on assembly
            translate([0, 0, shroud_thick + shaft_h - 0.4 - eps])
                linear_extrude(height = 0.4 + eps, scale = 0.93)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
        }
        // BLIND lower pivot bore (stops at z=10.2 mm -> 1.4 mm solid airtight bulkhead seals drybox!)
        translate([0, 0, -0.5])
            cylinder(d = piv_bore_d, h = piv_bore_blind_h + 0.5 + eps);
        // 45-deg self-supporting top ceiling step for clean 4.05 mm internal bridge
        translate([0, 0, piv_bore_blind_h - eps])
            cylinder(d1 = piv_bore_d, d2 = piv_bore_d - 2 * piv_bore_cone_h, h = piv_bore_cone_h + eps);
        // Upper 60-deg push-and-twist bayonet socket (isolated from chamber by 1.4 mm solid bulkhead!)
        bayonet_socket_cutout();
        // Repelling kick-magnet socket (optional)
        translate([0, dy_w + shroud_r_in + 6.4 + eps, shroud_thick / 2])
            rotate([90, 0, 0])
                cylinder(d = mag_d, h = mag_h + eps);
    }
}

// ============================================================================
// 4. REINFORCED 6-LOBE STAR-SPLINE EXTERNAL THUMB LEVER (v3.4!)
// ============================================================================
module sidecar_lever() {
    difference() {
        union() {
            // Beefed-up 19 mm OD hub (4.3+ mm solid radial wall around star bore!)
            cylinder(d = lever_hub_od, h = lever_thick);
            rotate([0, 0, lever_angle]) {
                linear_extrude(height = lever_thick)
                    hull() {
                        circle(r = lever_hub_od / 2 - 1.0);
                        translate([lever_len, 0]) circle(r = 8.0);
                    }
                for (rx = [-3.0, 0.0, 3.0]) {
                    translate([lever_len + rx - 0.7, -5.0, lever_thick - eps])
                        cube([1.4, 10.0, 1.2]);
                }
            }
        }
        // Matching 6-lobe star-spline bore with uniform 0.18 mm radial clearance
        translate([0, 0, -0.5])
            linear_extrude(height = lever_thick + 2.0)
                offset(r = lever_bore_tol)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
        // Subtle bottom lead-in chamfer for easy slip-on onto the star shaft
        translate([0, 0, -0.05])
            linear_extrude(height = 0.45, scale = 0.96)
                offset(r = lever_bore_tol + 0.35)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
        // Subtle alignment markers on exposed outer hub bezel (outside 16.0 mm Cap rim):
        //   - Round dot at 0 deg = align Cap slot here & push in
        //   - Lock bar at -60 deg = twist 60 deg CW until slot lines up & clicks!
        translate([8.75, 0, lever_thick - 0.55])
            cylinder(d = 1.2, h = 0.7, $fn = 24);
        rotate([0, 0, bay_lock_ang])
            translate([8.75, 0, lever_thick - 0.55])
                translate([-0.7, -0.45, 0])
                    cube([1.4, 0.9, 0.7]);
    }
}

// ============================================================================
// 4B. 60-DEG PUSH-AND-TWIST BAYONET RETAINING & SEALING CAP (v3.4!)
// ============================================================================
// Prints flat face-down on Z = 0 with ZERO supports!
// Solid concentric-perimeter stem + 45-deg self-supporting locking lugs:
//   - Positively locks the Lever onto the Star-Spline Shaft against the Lid
//   - Seals the top of the Lever star-spline bore (2.82 mm radial flange overlap)
//   - Twist 60 deg CCW anytime to pop off and open the Sidecar Lid!
module sidecar_cap() {
    r_stem = cap_stem_d / 2; // 2.00 mm
    r_lug  = cap_lug_d / 2;  // 2.65 mm
    z_base = cap_head_t;     // 2.60 mm (underside face that clamps Lever top!)

    difference() {
        union() {
            // Low-profile chamfered circular sealing head (prints flat on Z = 0)
            cylinder(d1 = cap_head_d - 0.8, d2 = cap_head_d, h = 0.4);
            translate([0, 0, 0.4 - eps])
                cylinder(d = cap_head_d, h = cap_head_t - 0.6 + 2 * eps);
            translate([0, 0, cap_head_t - 0.2 - eps])
                cylinder(d1 = cap_head_d, d2 = cap_head_d - 0.4, h = 0.2 + eps);

            // Root reinforcement fillet (fits cleanly inside 0.25 mm Lever gap + Shroud chamfer!)
            translate([0, 0, z_base - eps])
                cylinder(d1 = cap_stem_d + 0.70, d2 = cap_stem_d, h = 0.35 + eps);

            // Solid vertical bayonet stem with tapered self-centering tip
            translate([0, 0, z_base - eps])
                cylinder(d = cap_stem_d, h = cap_stem_len - 0.40 + eps);
            translate([0, 0, z_base + cap_stem_len - 0.40 - eps])
                cylinder(d1 = cap_stem_d, d2 = cap_stem_d - 0.60, h = 0.40 + eps);

            // Pair of solid opposite locking lugs (along X = 0 deg & 180 deg)
            // 1) 45-deg self-supporting locking ramp (d_below = 2.20..2.85 mm -> 0.20 mm axial clearance!)
            hull() {
                translate([0, 0, z_base + 2.20])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_stem, cap_lug_w - 0.30);
                translate([0, 0, z_base + 2.85])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_lug, cap_lug_w);
            }
            // 2) Full-width solid locking lug body (d_below = 2.85..4.10 mm = 1.25 mm thick!)
            translate([0, 0, z_base + 2.85 - eps])
                linear_extrude(height = 1.25 + 2 * eps)
                    bayonet_lug_2d(r_lug, cap_lug_w);
            // 3) Tip lead-in bevel (d_below = 4.10..4.50 mm) for effortless insertion
            hull() {
                translate([0, 0, z_base + 4.10 - eps])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_lug, cap_lug_w);
                translate([0, 0, z_base + cap_stem_len - 0.05])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_lug - 0.45, cap_lug_w - 0.30);
            }
        }

        // 12 tactile finger-grip scallops around outer perimeter (easy bare-finger 60-deg twist!)
        for (i = [0 : 11]) {
            rotate([0, 0, i * 30 + 15])
                translate([cap_head_d / 2 + 0.45, 0, -0.2])
                    cylinder(d = 1.6, h = cap_head_t + 0.4, $fn = 20);
        }

        // Recessed coin/thumbnail alignment slot on flat Z = 0 outer face (aligned with lugs along X!)
        translate([-5.0, -0.80, -0.1])
            cube([10.0, 1.60, 0.95]);
        // Subtle pointer tick on +X edge of outer face showing alignment with Lever dot -> lock bar
        translate([cap_head_d / 2 - 1.5, -0.55, -0.1])
            cube([2.0, 1.10, 0.70]);
    }
}

// ============================================================================
// 5. FLEX-TAB SNAP LID WITH CONFORMAL MOLDED BOSS ARCHES (Identical to v3.3!)
// ============================================================================
module sidecar_lid() {
    skirt_h  = 5.0;
    tol      = 0.55;
    wall_t   = 1.8;
    lw       = sc_l + 2 * (wall_t + tol);
    lh       = sc_h + 2 * (wall_t + tol);
    kerf_w   = 1.4;

    lid_w_cx  = lw - (w_cx + wall_t + tol);
    lid_piv_x = lw - (piv_x + wall_t + tol);
    lid_piv_y = piv_y + wall_t + tol;
    lid_boss_z = lid_t + chamber_d / 2;

    union() {
        difference() {
            linear_extrude(height = lid_t + skirt_h)
                asym_rounded_rect_2d(lw, lh, sc_r_bot + wall_t + tol, sc_r_top + wall_t + tol);
            translate([wall_t, wall_t, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    asym_rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, sc_r_bot + tol, sc_r_top + tol);

            for (py = [out_port_y, in_port_y]) {
                yc = py + wall_t + tol;
                union() {
                    translate([-1.0, yc, lid_boss_z])
                        rotate([0, 90, 0])
                            cylinder(d = boss_od + 0.5, h = wall_t + 2.5);
                    translate([-1.0, yc - (boss_od + 0.5)/2, lid_boss_z])
                        cube([wall_t + 2.5, boss_od + 0.5, skirt_h + 2.0]);
                }
            }

            for (sx = snap_x_positions) {
                tab_x0 = lw - (sx + snap_w + wall_t + tol);
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6]) {
                    translate([kx, -1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                    translate([kx, lh - wall_t - 1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                }
            }

            // Single 10.45 mm rotary pass-through bore (fits both round journal & 10.0 mm star spline!)
            translate([lid_piv_x, lid_piv_y, -0.5])
                cylinder(d = lid_shaft_d, h = lid_t + 2.0);

            // Right-side-up flush-debossed branding on Z = 0 exterior face
            translate([lw * 0.64, lh * 0.72, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 7.0, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lw * 0.64, lh * 0.64, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SIDECAR BUFFER v3.4", size = 3.8, halign = "center", valign = "center");
            translate([lid_piv_x + 36.0, lid_piv_y + 44.0, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("HOLD UP TO LOAD", size = 3.4, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
        }

        translate([lid_w_cx, w_cy + wall_t + tol, lid_t - eps])
            difference() {
                cylinder(d = 11.4, h = 0.4 + eps);
                translate([0, 0, -0.1]) cylinder(d = b608_id + 0.4, h = 0.7);
            }

        for (sx = snap_x_positions) {
            tab_x0 = lw - (sx + snap_w + wall_t + tol);
            translate([tab_x0, wall_t, lid_t + skirt_h - 2.0]) ramped_catch_ridge(snap_w, snap_overlap, 1.6, +1);
            translate([tab_x0, lh - wall_t, lid_t + skirt_h - 2.0]) ramped_catch_ridge(snap_w, snap_overlap, 1.6, -1);
        }
    }
}

// ============================================================================
// 6. ASSEMBLED CUTAWAY PREVIEW (part="assembled", preview_mode="load"|"print"|"buffer")
// ============================================================================
module sidecar_assembled() {
    total_z = back_t + chamber_d;
    wall_t  = 1.8;
    tol     = 0.55;
    lw      = sc_l + 2 * (wall_t + tol);
    ang     = (preview_mode == "load") ? 0.0 : shroud_open_a;

    color([0.26, 0.30, 0.34]) sidecar_body();
    color([0.78, 0.80, 0.84])
        translate([w_cx, w_cy, back_t + 0.4])
            difference() {
                cylinder(d = 22.0, h = 7.0);
                translate([0, 0, -0.5]) cylinder(d = 8.0, h = 8.0);
            }
    color([0.12, 0.72, 0.65])
        translate([w_cx, w_cy, back_t + 0.4])
            sidecar_wheel();
    color([0.95, 0.72, 0.14])
        translate([piv_x, piv_y, back_t + 0.2])
            rotate([0, 0, ang])
                sidecar_shroud();
    color([1.0, 0.42, 0.05])
        translate([0, 0, back_t + chamber_d / 2]) {
            if (preview_mode == "buffer") {
                translate([99.25, 186.0, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = sc_l - 99.25 + 16.0);
                translate([99.25, 99.25, 0])
                    rotate([0, 0, 90])
                        rotate_extrude(angle = 180)
                            translate([86.5, 0, 0]) circle(d = 2.0);
                hull() {
                    translate([99.25, 12.75, 0]) sphere(d = 2.0);
                    translate([sc_l - 10.0, in_port_y, 0]) sphere(d = 2.0);
                }
                translate([sc_l - 10.0, in_port_y, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = 26.0);
            } else {
                r_fil = (preview_mode == "load") ? 30.8 : 26.0;
                translate([w_cx, w_cy + r_fil, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = sc_l - w_cx + 16.0);
                translate([w_cx, w_cy - r_fil, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = sc_l - w_cx + 16.0);
                translate([w_cx, w_cy, 0])
                    rotate([0, 0, 90])
                        rotate_extrude(angle = 180)
                            translate([r_fil, 0, 0]) circle(d = 2.0);
            }
        }
    color([0.85, 0.92, 0.96, 0.28])
        translate([lw - (wall_t + tol), -(wall_t + tol), total_z + lid_t])
            rotate([0, 180, 0])
                sidecar_lid();
    color([0.18, 0.24, 0.32])
        translate([piv_x, piv_y, total_z + lid_t + 0.05])
            rotate([0, 0, ang])
                sidecar_lever();
    color([0.12, 0.72, 0.65])
        translate([piv_x, piv_y, total_z + lid_t + 0.05 + lever_thick + cap_head_t])
            rotate([0, 0, ang + bay_lock_ang])
                rotate([180, 0, 0])
                    sidecar_cap();
}

// ============================================================================
// PART SELECTOR
// ============================================================================
if (part == "body") {
    sidecar_body();
} else if (part == "lid") {
    sidecar_lid();
} else if (part == "wheel") {
    sidecar_wheel();
} else if (part == "shroud") {
    sidecar_shroud();
} else if (part == "lever") {
    sidecar_lever();
} else if (part == "cap") {
    sidecar_cap();
} else if (part == "v34_update") {
    // Quick ~30 min reprint: Star-Spline Shroud + Reinforced Star Lever + Bayonet Sealing Cap!
    // 100% drop-in compatible with your already-printed v3.3 Body, Lid, and Wheel!
    sidecar_shroud();
    translate([0, -68.0, 0]) sidecar_lever();
    translate([24.0, -45.0, 0]) sidecar_cap();
} else if (part == "assembled") {
    sidecar_assembled();
} else {
    sidecar_body();
    translate([0, sc_h + 20.0, 0]) sidecar_lid();
    translate([sc_l + 56.0, 45.0, 0]) sidecar_wheel();
    translate([sc_l + 66.0, 110.0, 0]) sidecar_shroud();
    translate([sc_l + 66.0, 235.0, 0]) sidecar_lever();
    translate([sc_l + 66.0, 310.0, 0]) sidecar_cap();
}
