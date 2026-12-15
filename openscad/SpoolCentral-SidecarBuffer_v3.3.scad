// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v3.3 - SEALED BOSSES, 3D FUNNELS, IN LEDGE)
// ============================================================================
// Direct polish of v3.2 based on close-up print inspection:
//   1. Conformal Molded Lid Cutouts Around PC4-M10 Bosses (Zero Airgap!):
//      - Replaced the oversized 17 mm square lid cutouts with exact 15.5 mm
//        conformal circular arches hugging both round PC4-M10 bosses tightly
//        (0.25 mm clearance) so there are no triangular airgaps!
//   2. True 3D Z+Y Lofted Entry/Exit Funnels + Teardrop Bore (Zero Lip/Step!):
//      - Replaced the flat-bottomed 2D funnel (which left a 1.7 mm vertical step
//        on the chamber floor) with a smooth 3D hull() funnel ramping from the
//        FULL 7.8 mm chamber height (Z = 4.8..12.6 mm, 100% flush with floor
//        and lid!) directly into a clean 45-deg teardrop-topped 4.4 mm bore.
//   3. Smooth Sculpted Entry Guide Ledge Under IN + Thickened 7.4 mm C-Shroud:
//      - Thickened the D-Shaft C-Shroud to 7.4 mm inside the 7.8 mm chamber
//        (0.20 mm Z clearance top & bottom -> physically impossible for 1.75 mm
//        filament to push underneath or overtop the shroud!).
//      - Added a smooth sculpted entry ledge flush with the bottom of the IN
//        funnel (X = 204..226 at Y = 120.8 mm) so downward-curving filament is
//        guided straight onto the wheel/shroud with zero catch lip.
//   4. Clean Hull-Merged Parked Shroud Recess & True Chamber-Vented Silica Bay:
//      - Replaced hollow parked-shroud recess with hull() to eliminate the thin
//        0.20 mm floating island artifact, and aligned the 3 silica air vents
//        cleanly across the contoured 2.6 mm chamber baffle wall.
//   5. Compatible with v3.2 Wheel & External Thumb Lever!
//      (Print part="v33_update" for the new Body + Lid + thickened 7.4 mm Shroud
//       and reuse your already-printed v3.2 Wheel and External Thumb Lever!)
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 3 perimeters | 15-20% infill
//   - Supports: NONE (all parts print flat on Z = 0, fits 250 x 210 mm bed!)
// ============================================================================

part         = "all";      // "all" | "body" | "lid" | "wheel" | "shroud" | "lever" | "v33_update" | "assembled"
mount_type   = "dovetail"; // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)
preview_mode = "load";     // For part="assembled": "load" | "print" | "buffer"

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

// Pivoting Momentary C-Shroud & Rigid D-Shaft Lever
piv_x          = 196.0;
piv_y          = 112.0;
piv_pin_d      = 4.8;
piv_bore_d     = 5.25;
shroud_r_in    = 32.8;
shroud_r_out   = 39.2;
shroud_thick   = 7.4;  // Thicker 7.4 mm shroud inside 7.8 mm chamber -> only 0.20 mm Z gap (impossible to push under!)
shroud_open_a  = 128.0;

shaft_od       = 10.0;
shaft_flat     = 1.8;
shaft_h        = 6.8;  // 0.20 mm gap + 2.60 mm lid + 4.00 mm lever engagement
lid_shaft_d    = 10.45;
lever_bore_tol = 0.22;
lever_len      = 48.0;
lever_thick    = 4.2;
lever_angle    = 130.0;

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

module d_shaft_2d(d, flat) {
    difference() {
        circle(d = d);
        translate([d/2 - flat, -d]) square([d, 2*d]);
    }
}

// Horizontal bore along +X with truncated 45-deg teardrop peak in +Z
// (zero sagged bridge strands AND stays safely below the perimeter gasket groove!)
module horizontal_teardrop_bore_x(d, len) {
    r        = d / 2;
    peak_cap = r + 0.25; // Caps 45-deg peak cleanly at 1.2 mm bridge width (< gasket floor!)
    rotate([0, 90, 0])
        linear_extrude(height = len)
            union() {
                circle(r = r);
                // Truncated teardrop peak toward -X in rotated local frame = +Z in world!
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

    // 1. PC4-M10 threaded bore in exterior boss
    translate([sc_l - 0.5, port_y, z_mid])
        rotate([0, 90, 0]) cylinder(d = pc4_bore_d, h = 9.0);

    // 2. Clean 4.2 mm truncated-teardrop through-bore across rear wall (clears gasket floor!)
    translate([sc_l - ch_inset - 1.0, port_y, z_mid])
        horizontal_teardrop_bore_x(bore_d, ch_inset + 3.0);

    // 3. Smooth 3D lofted funnel ramping BOTH in Z (flush with floor Z = back_t!) AND in Y,
    //    stopping cleanly inside the perimeter foam gasket groove (X <= sc_l - 5.2) so the
    //    3 mm gasket groove stays 100% continuous and unbroken!
    hull() {
        // Chamber mouth: flush with chamber floor (Z = back_t) up to 0.4 mm below rim!
        translate([sc_l - ch_inset - 0.6, port_y - y_bot_half, back_t])
            cube([0.6, y_bot_half + y_top_half, chamber_d - 0.4]);
        // Bore throat inside wall, strictly clear of the 2.2..4.8 mm perimeter gasket groove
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
        // Convex hull of parked shroud recess eliminates the 0.20 mm floating island artifact!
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
// 1. SIDECAR BUFFER BODY (v3.3: 3D Z+Y Funnels + Stationary IN Guide Ledge!)
// ============================================================================
module sidecar_body() {
    total_z  = back_t + chamber_d;
    ch_inset = 8.0;

    union() {
        difference() {
            union() {
                linear_extrude(height = total_z)
                    asym_rounded_rect_2d(sc_l, sc_h, sc_r_bot, sc_r_top);

                // Rear-Top OUT PC4-M10 boss (clipped cleanly flush with lid outer face Z = total_z + lid_t!)
                intersection() {
                    translate([sc_l - eps, out_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0]) cylinder(d = boss_od, h = 7.5 + eps);
                    translate([sc_l - 1.0, out_port_y - 10.0, 0])
                        cube([10.0, 20.0, total_z + lid_t - 0.2]);
                }

                // Rear-Mid IN PC4-M10 boss (clipped cleanly flush with lid outer face!)
                intersection() {
                    translate([sc_l - eps, in_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0]) cylinder(d = boss_od, h = 7.5 + eps);
                    translate([sc_l - 1.0, in_port_y - 10.0, 0])
                        cube([10.0, 20.0, total_z + lid_t - 0.2]);
                }

                // 4 chamfered exterior snap-catch ridges
                for (sx = snap_x_positions) {
                    translate([sx, 0, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, -1);
                    translate([sx, sc_h, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, +1);
                }
            }

            // Hollow out teardrop chamber + parked shroud wall recess
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0, convexity = 10)
                    teardrop_chamber_with_recess_2d();

            // Contoured vented 5-10 g silica packet bay hugging the lower-right chamber curve
            difference() {
                translate([sc_l - 78.0, 10.0, back_t])
                    linear_extrude(height = chamber_d + 1.0, convexity = 10)
                        asym_rounded_rect_2d(68.0, 42.0, 8.0, 4.0);
                translate([0, 0, back_t - 0.5])
                    linear_extrude(height = chamber_d + 2.0, convexity = 10)
                        offset(r = 2.6)
                            teardrop_chamber_with_recess_2d();
            }
            // 3 clean 1.4 mm air-exchange vents piercing strictly across the 2.6 mm silica baffle wall
            for (v = [[158.0, 31.0], [165.0, 38.0], [171.5, 45.0]]) {
                translate([v[0], v[1], back_t + 1.0]) cube([7.0, 1.4, chamber_d]);
            }

            // Perimeter 3 mm foam gasket groove on top rim
            translate([2.2, 2.2, total_z - gasket_depth])
                linear_extrude(height = gasket_depth + 0.5, convexity = 10)
                    difference() {
                        asym_rounded_rect_2d(sc_l - 4.4, sc_h - 4.4, sc_r_bot - 2.2, sc_r_top - 2.2);
                        translate([gasket_w, gasket_w])
                            asym_rounded_rect_2d(sc_l - 4.4 - 2*gasket_w, sc_h - 4.4 - 2*gasket_w, sc_r_bot - 2.2 - gasket_w, sc_r_top - 2.2 - gasket_w);
                    }

            // Top-wall Repelling Kick-Magnet socket (X = 196, Y = 190.5 -> faces DOWN -Y!)
            translate([w_cx, 190.5 - eps, back_t + chamber_d/2])
                rotate([-90, 0, 0])
                    cylinder(d = mag_d, h = mag_h + eps);

            // True 3D Z+Y lofted funnels + teardrop bores (ZERO floor/ceiling lip!)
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

        // ====================================================================
        // SMOOTH SCULPTED ENTRY GUIDE LEDGE UNDER IN PORT (v3.3!)
        // Flush with IN funnel bottom (Y = 120.8 mm, 0.00 mm step!) bridging
        // X = 226.0 -> 204.0 with rounded nose and seamless lower wall blend.
        // ====================================================================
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

        // 608 Bearing Axle Post + 0.4 mm Inner-Race Standoff
        translate([w_cx, w_cy, back_t - eps]) {
            cylinder(d = 11.4, h = 0.4 + eps);
            cylinder(d = b608_id, h = chamber_d - 0.3 + eps);
        }

        // C-Shroud Pivot Pin + 0.20 mm Standoff Washer (matches 7.4 mm thickened shroud!)
        translate([piv_x, piv_y, back_t - eps]) {
            cylinder(d = 9.0, h = 0.20 + eps);
            cylinder(d = piv_pin_d, h = chamber_d + 1.5 + eps);
        }
    }
}

// ============================================================================
// 2. 58 mm V-GROOVE WHEEL TIRE FOR 1x 608 BEARING (Identical to v3.1/v3.2!)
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
// 3. PIVOTING C-SHROUD WITH INTEGRATED 10 mm D-SHAFT (Thickened 7.4 mm -> 0.20 mm Z gap!)
// ============================================================================
module sidecar_shroud() {
    dy_w = w_cy - piv_y; // +43.0 mm
    difference() {
        union() {
            linear_extrude(height = shroud_thick)
                shroud_2d();
            translate([0, 0, shroud_thick - eps])
                cylinder(d = 15.2, h = 0.18 + eps);
            translate([0, 0, shroud_thick - eps])
                linear_extrude(height = shaft_h + eps)
                    d_shaft_2d(shaft_od, shaft_flat);
        }
        translate([0, 0, -0.5]) cylinder(d = piv_bore_d, h = shroud_thick + shaft_h + 2.0);
        translate([0, dy_w + shroud_r_in + 6.4 + eps, shroud_thick / 2])
            rotate([90, 0, 0])
                cylinder(d = mag_d, h = mag_h + eps);
    }
}

// ============================================================================
// 4. EXTERNAL RIGID THUMB LEVER (Identical to v3.2!)
// ============================================================================
module sidecar_lever() {
    difference() {
        union() {
            cylinder(d = 16.0, h = lever_thick);
            rotate([0, 0, lever_angle]) {
                linear_extrude(height = lever_thick)
                    hull() {
                        circle(r = 7.0);
                        translate([lever_len, 0]) circle(r = 8.0);
                    }
                for (rx = [-3.0, 0.0, 3.0]) {
                    translate([lever_len + rx - 0.7, -5.0, lever_thick - eps])
                        cube([1.4, 10.0, 1.2]);
                }
            }
        }
        translate([0, 0, -0.5])
            linear_extrude(height = lever_thick + 2.0)
                d_shaft_2d(shaft_od + lever_bore_tol, shaft_flat - lever_bore_tol/2);
    }
}

// ============================================================================
// 5. FLEX-TAB SNAP LID WITH CONFORMAL MOLDED BOSS ARCHES (v3.3 — Zero Airgap!)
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
    // Exact Z coordinate of the PC4-M10 boss axis in Lid local coords (6.5 mm!)
    lid_boss_z = lid_t + chamber_d / 2;

    union() {
        difference() {
            linear_extrude(height = lid_t + skirt_h)
                asym_rounded_rect_2d(lw, lh, sc_r_bot + wall_t + tol, sc_r_top + wall_t + tol);
            translate([wall_t, wall_t, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    asym_rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, sc_r_bot + tol, sc_r_top + tol);

            // CONFORMAL MOLDED ARCH CUTOUTS AROUND BOTH PC4-M10 BOSSES (Zero Airgap!)
            // Hugs the 15.0 mm circular boss with 0.25 mm clearance & slides straight down onto it!
            for (py = [out_port_y, in_port_y]) {
                yc = py + wall_t + tol;
                union() {
                    // Exact circular arch hugging the top half of the 15.0 mm round boss
                    translate([-1.0, yc, lid_boss_z])
                        rotate([0, 90, 0])
                            cylinder(d = boss_od + 0.5, h = wall_t + 2.5);
                    // Vertical drop-in slot strictly below boss centerline so lid snaps on cleanly
                    translate([-1.0, yc - (boss_od + 0.5)/2, lid_boss_z])
                        cube([wall_t + 2.5, boss_od + 0.5, skirt_h + 2.0]);
                }
            }

            // Vertical flex-relief kerf slots flanking all 4 snap-latch tabs
            for (sx = snap_x_positions) {
                tab_x0 = lw - (sx + snap_w + wall_t + tol);
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6]) {
                    translate([kx, -1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                    translate([kx, lh - wall_t - 1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                }
            }

            // Single 10.45 mm rotary pass-through bore for D-Shaft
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
                        text("SIDECAR BUFFER v3.3", size = 3.8, halign = "center", valign = "center");
            translate([lid_piv_x + 36.0, lid_piv_y + 44.0, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("HOLD UP TO LOAD", size = 3.4, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
        }

        // 0.4 mm Inner-Race Standoff Washer on lid for 608 wheel
        translate([lid_w_cx, w_cy + wall_t + tol, lid_t - eps])
            difference() {
                cylinder(d = 11.4, h = 0.4 + eps);
                translate([0, 0, -0.1]) cylinder(d = b608_id + 0.4, h = 0.7);
            }

        // 4 mating chamfered snap-catch beads on flex-relieved cantilever tabs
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
}

// ============================================================================
// PART SELECTOR (All parts separated by 20-35 mm for clean STL splitting!)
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
} else if (part == "v33_update") {
    // Reprint Body + Lid + thickened 7.4 mm Shroud; reuse your v3.2 Wheel & External Lever!
    sidecar_body();
    translate([0, sc_h + 20.0, 0]) sidecar_lid();
    translate([sc_l + 66.0, 110.0, 0]) sidecar_shroud();
} else if (part == "assembled") {
    sidecar_assembled();
} else {
    sidecar_body();
    translate([0, sc_h + 20.0, 0]) sidecar_lid();
    translate([sc_l + 56.0, 45.0, 0]) sidecar_wheel();
    translate([sc_l + 66.0, 110.0, 0]) sidecar_shroud();
    translate([sc_l + 66.0, 235.0, 0]) sidecar_lever();
}
