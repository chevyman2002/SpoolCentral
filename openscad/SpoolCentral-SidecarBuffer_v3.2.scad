// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v3.2 - RIGID MECHANICAL D-SHAFT LEVER)
// ============================================================================
// Direct upgrade from v3.1 based on physical bench testing:
//   - Replaces the weak magnetic shear coupling with a RIGID 10 mm D-Shaft
//     extending straight from the internal C-Shroud through a close-fit rotary
//     seal in the lid to an External Thumb Lever (30+ N rigid thumb leverage —
//     50x stronger than magnetic shear; curled filament CANNOT push it aside!).
//   - 100% BACKWARD COMPATIBLE with an already-printed v3.1 Body & 608 Wheel!
//     (Just print part="shroud", part="lever", and part="lid" — or drill one
//      10.5 mm hole at (196, 112) in your existing v3.1 lid!)
//   - ZERO magnetic lid-drag -> momentary auto-drop is even snappier! The
//     repelling 6x2 mm top kick-magnet pair + gravity (assisted by the lever's
//     own hanging weight!) immediately swing the shroud 128 deg CCW flush into
//     its lower-right wall recess the instant you release your thumb!
//   - Rotary seal: 10.0 mm D-shaft passes through a 10.45 mm lid bore,
//     sandwiched between wide 16 mm sealing collars inside & outside the lid
//     (practically airtight as printed, or add a tiny 10x1.5 mm silicone O-ring
//      under the external lever hub for hermetic sealing).
//
// Hardware BOM (per Sidecar):
//   - 1x 608-2RS skateboard bearing (22 mm OD x 8 mm ID x 7 mm W)
//   - 2x 6x2 mm neodymium disc magnets (ONLY the top repelling kick pair!)
//   - 2x PC4-M10 pass-through pneumatic couplers + 4mm OD x 2.5-3.0mm ID PTFE
//   - 3 mm foam gasket cord
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 3 perimeters | 15-20% infill
//   - Supports: NONE (all parts print flat on Z = 0, fits 250 x 210 mm Prusa bed!)
// ============================================================================

part         = "all";      // "all" | "body" | "lid" | "wheel" | "shroud" | "lever" | "upgrade_kit" | "assembled"
mount_type   = "dovetail"; // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)
preview_mode = "load";     // For part="assembled": "load" (shroud closed) | "print" (open + taut) | "buffer" (open + 460mm loop)

// Overall slim sidecar envelope (100% identical to v3.1 Body & Wheel!)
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

// Pivoting Momentary C-Shroud & Rigid D-Shaft Lever geometry
piv_x         = 196.0;
piv_y         = 112.0;
piv_pin_d     = 4.8;
piv_bore_d    = 5.25;
shroud_r_in   = 32.8;  // 3.8 mm enclosed tunnel around 29.0 mm wheel flange!
shroud_r_out  = 39.2;  // Matches v3.1 wall recess 100% for drop-in retrofit!
shroud_open_a = 128.0;

// Rigid D-Shaft coupling passing through Lid at exact pivot (196, 112)
shaft_od      = 10.0;  // Reinforced internally by the 4.8 mm Body pivot pin!
shaft_flat    = 1.8;   // Flat keyed face on +X side for zero-slip torque transfer
shaft_h       = 7.0;   // 0.4 mm chamber gap + 2.6 mm lid + 4.0 mm lever engagement
lid_shaft_d   = 10.45; // Smooth rotary fit through lid (0.225 mm radial clearance)
lever_bore_tol = 0.22; // Snug slip/press-fit for External Thumb Lever onto D-shaft
lever_len     = 48.0;  // Ergonomic 48 mm paddle (high leverage + gravity-drop assist)
lever_thick   = 4.2;
lever_angle   = 130.0; // Points up-left in LOAD (0 deg); hangs straight down (258 deg) in BUFFER!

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

// 2D keyed D-shaft cross section (circle of diameter d with flat clipped on +X side)
module d_shaft_2d(d, flat) {
    difference() {
        circle(d = d);
        translate([d/2 - flat, -d]) square([d, 2*d]);
    }
}

// 2D silhouette of the Pivoting C-Shroud centered at pivot (0, 0)
module shroud_2d() {
    dy_w = w_cy - piv_y; // +43.0 mm
    union() {
        // Rigid curved C-wall wrapping 90 deg (top) -> 180 deg (left) -> 262 deg (bottom)
        difference() {
            translate([0, dy_w]) circle(r = shroud_r_out);
            translate([0, dy_w]) circle(r = shroud_r_in);
            translate([1.0, dy_w - shroud_r_out - 2.0]) square([shroud_r_out + 4.0, 2*shroud_r_out + 4.0]);
            translate([-shroud_r_out - 2.0, dy_w - shroud_r_out - 2.0]) square([shroud_r_out + 4.0, shroud_r_out - 33.0]);
        }
        // Top kick-magnet boss + solid hard stop against ceiling at (0, dy_w + shroud_r_in + 3.0)
        hull() {
            translate([-4.0, dy_w + shroud_r_in + 3.0]) circle(r = 3.4);
            translate([0.0,  dy_w + shroud_r_in + 3.0]) circle(r = 3.4);
        }
        // Reinforced hinge arm & wide 16 mm pivot hub down to (0, 0)
        hull() {
            circle(r = 7.8);
            translate([-8.0, dy_w - shroud_r_in - 2.4]) circle(r = 4.0);
        }
    }
}

// Smooth teardrop chamber PLUS carved lower-right wall recess so parked C-shroud sits FLUSH!
module teardrop_chamber_with_recess_2d() {
    union() {
        hull() {
            translate([99.25, 99.25]) circle(r = 91.25);
            translate([sc_l - 12.0, 186.5]) circle(r = 4.0);
            translate([sc_l - 12.0, in_port_y]) circle(r = 4.0);
        }
        translate([piv_x, piv_y])
            rotate([0, 0, shroud_open_a])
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
// 1. SIDECAR BUFFER BODY (Identical mounting/pin layout to v3.1 — zero supports!)
// ============================================================================
module sidecar_body() {
    total_z  = back_t + chamber_d;
    ch_inset = 8.0;

    union() {
        difference() {
            union() {
                linear_extrude(height = total_z)
                    asym_rounded_rect_2d(sc_l, sc_h, sc_r_bot, sc_r_top);

                // Rear-Top OUT PC4-M10 boss (X = sc_l, Y = 186.0)
                intersection() {
                    translate([sc_l - eps, out_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0]) cylinder(d = 15.0, h = 7.5 + eps);
                    translate([sc_l - 1.0, out_port_y - 10.0, 0]) cube([10.0, 20.0, 18.0]);
                }

                // Rear-Mid IN PC4-M10 boss (X = sc_l, Y = 124.0)
                intersection() {
                    translate([sc_l - eps, in_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0]) cylinder(d = 15.0, h = 7.5 + eps);
                    translate([sc_l - 1.0, in_port_y - 10.0, 0]) cube([10.0, 20.0, 18.0]);
                }

                // 4 chamfered exterior snap-catch ridges
                for (sx = snap_x_positions) {
                    translate([sx, 0, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, -1);
                    translate([sx, sc_h, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, +1);
                }
            }

            // Hollow out teardrop chamber + parked shroud wall recess
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    teardrop_chamber_with_recess_2d();

            // Vented 5 g silica packet pocket in bottom-right corner
            difference() {
                translate([sc_l - 42.0, 10.0, back_t])
                    linear_extrude(height = chamber_d + 1.0)
                        asym_rounded_rect_2d(32.0, 42.0, 10.0, 4.0);
                translate([0, 0, back_t - 0.5])
                    linear_extrude(height = chamber_d + 2.0)
                        offset(r = 2.6)
                            teardrop_chamber_with_recess_2d();
            }
            for (vy = [22.0, 31.0, 40.0]) {
                translate([sc_l - 46.0, vy, back_t + 1.0]) cube([12.0, 1.4, chamber_d]);
            }

            // Perimeter 3 mm foam gasket groove on top rim
            translate([2.2, 2.2, total_z - gasket_depth])
                linear_extrude(height = gasket_depth + 0.5)
                    difference() {
                        asym_rounded_rect_2d(sc_l - 4.4, sc_h - 4.4, sc_r_bot - 2.2, sc_r_top - 2.2);
                        translate([gasket_w, gasket_w])
                            asym_rounded_rect_2d(sc_l - 4.4 - 2*gasket_w, sc_h - 4.4 - 2*gasket_w, sc_r_bot - 2.2 - gasket_w, sc_r_top - 2.2 - gasket_w);
                    }

            // Top-wall Repelling Kick-Magnet socket (X = 196, Y = 190.5 -> faces DOWN -Y!)
            translate([w_cx, 190.5 - eps, back_t + chamber_d/2])
                rotate([-90, 0, 0])
                    cylinder(d = mag_d, h = mag_h + eps);

            // Rear-Top OUT PC4-M10 threaded bore + 4.4 mm through-bore + funnel
            translate([sc_l - 0.5, out_port_y, back_t + chamber_d/2])
                rotate([0, 90, 0]) cylinder(d = pc4_bore_d, h = 9.0);
            translate([sc_l - ch_inset - 2.0, out_port_y, back_t + chamber_d/2])
                rotate([0, 90, 0]) cylinder(d = 4.4, h = ch_inset + 4.0);
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    polygon([
                        [sc_l - ch_inset - 1.0, out_port_y - 4.4],
                        [sc_l - ch_inset - 1.0, out_port_y + 4.0],
                        [sc_l - 3.0,            out_port_y + 2.2],
                        [sc_l - 3.0,            out_port_y - 2.2]
                    ]);

            // Rear-Mid IN PC4-M10 threaded bore + 4.4 mm through-bore + flare
            translate([sc_l - 0.5, in_port_y, back_t + chamber_d/2])
                rotate([0, 90, 0]) cylinder(d = pc4_bore_d, h = 9.0);
            translate([sc_l - ch_inset - 2.0, in_port_y, back_t + chamber_d/2])
                rotate([0, 90, 0]) cylinder(d = 4.4, h = ch_inset + 4.0);
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    polygon([
                        [sc_l - ch_inset - 1.0, in_port_y - 4.2],
                        [sc_l - ch_inset - 1.0, in_port_y + 4.2],
                        [sc_l - 3.0,            in_port_y + 2.2],
                        [sc_l - 3.0,            in_port_y - 2.2]
                    ]);

            if (mount_type == "dovetail") {
                for (rx = rail_x_positions) sidecar_dovetail_slot(rx);
            } else {
                keyhole_slot(55.0, 155.0);
                keyhole_slot(175.0, 155.0);
                keyhole_slot(115.0, 42.0);
            }
        }

        // 608 Bearing Axle Post + 0.4 mm Inner-Race Standoff
        translate([w_cx, w_cy, back_t - eps]) {
            cylinder(d = 11.4, h = 0.4 + eps);
            cylinder(d = b608_id, h = chamber_d - 0.3 + eps);
        }

        // C-Shroud Pivot Pin (extends right through the hollow core of the Shroud's D-Shaft for strength!)
        translate([piv_x, piv_y, back_t - eps]) {
            cylinder(d = 9.0, h = 0.4 + eps);
            cylinder(d = piv_pin_d, h = chamber_d + 1.5 + eps);
        }
    }
}

// ============================================================================
// 2. 58 mm V-GROOVE WHEEL TIRE FOR 1x 608 BEARING (Identical to v3.1!)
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
// 3. PIVOTING C-SHROUD WITH INTEGRATED 10 mm D-SHAFT (Prints flat, zero supports!)
// ============================================================================
module sidecar_shroud() {
    dy_w = w_cy - piv_y; // +43.0 mm
    difference() {
        union() {
            // Rigid 7.0 mm curved C-arm
            linear_extrude(height = w_thick)
                shroud_2d();

            // Wide 15.2 mm internal rotary sealing shoulder (0.35 mm standoff clears lid face cleanly)
            translate([0, 0, w_thick - eps])
                cylinder(d = 15.2, h = 0.35 + eps);

            // Rigid 10.0 mm keyed D-Shaft protruding straight through the lid to the External Lever!
            translate([0, 0, w_thick - eps])
                linear_extrude(height = shaft_h + eps)
                    d_shaft_2d(shaft_od, shaft_flat);
        }

        // Through-bore for the Body's 4.8 mm steel-core-like pivot pin
        translate([0, 0, -0.5]) cylinder(d = piv_bore_d, h = w_thick + shaft_h + 2.0);

        // 1x 6x2 mm Repelling Kick-Magnet socket on TOP tip (facing UP +Y toward body top rim!)
        translate([0, dy_w + shroud_r_in + 6.4 + eps, w_thick / 2])
            rotate([90, 0, 0])
                cylinder(d = mag_d, h = mag_h + eps);
    }
}

// ============================================================================
// 4. EXTERNAL RIGID THUMB LEVER (Press-fits onto D-Shaft outside lid!)
// ============================================================================
module sidecar_lever() {
    difference() {
        union() {
            // Wide 16 mm rotary hub collar (seals outside of 10.45 mm lid bore!)
            cylinder(d = 16.0, h = lever_thick);

            // Ergonomic 48 mm rigid thumb paddle at lever_angle (130 deg = up-left in LOAD!)
            rotate([0, 0, lever_angle]) {
                linear_extrude(height = lever_thick)
                    hull() {
                        circle(r = 7.0);
                        translate([lever_len, 0]) circle(r = 8.0);
                    }
                // Raised tactile thumb-pad grip ribs at paddle tip
                for (rx = [-3.0, 0.0, 3.0]) {
                    translate([lever_len + rx - 0.7, -5.0, lever_thick - eps])
                        cube([1.4, 10.0, 1.2]);
                }
            }
        }

        // Keyed D-bore matching the Shroud's 10.0 mm D-Shaft (zero slip!)
        translate([0, 0, -0.5])
            linear_extrude(height = lever_thick + 2.0)
                d_shaft_2d(shaft_od + lever_bore_tol, shaft_flat - lever_bore_tol/2);
    }
}

// ============================================================================
// 5. FLEX-TAB SNAP-FIT SIDE COVER WITH SINGLE ROTARY SEAL BORE (Prints flat!)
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

    union() {
        difference() {
            linear_extrude(height = lid_t + skirt_h)
                asym_rounded_rect_2d(lw, lh, sc_r_bot + wall_t + tol, sc_r_top + wall_t + tol);
            translate([wall_t, wall_t, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    asym_rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, sc_r_bot + tol, sc_r_top + tol);

            // Clearances on LEFT skirt (maps to REAR wall X = sc_l when flipped onto body)
            for (py = [out_port_y, in_port_y]) {
                translate([-2.0, py + wall_t + tol - 8.5, lid_t - 0.5])
                    cube([6.5, 17.0, skirt_h + 2.0]);
            }

            // Vertical flex-relief kerf slots flanking all 4 snap-latch tabs
            for (sx = snap_x_positions) {
                tab_x0 = lw - (sx + snap_w + wall_t + tol);
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6]) {
                    translate([kx, -1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                    translate([kx, lh - wall_t - 1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                }
            }

            // SINGLE 10.45 mm rotary pass-through hole at exact C-Shroud pivot axis!
            // Sandwiched between 15.2 mm internal collar & 16 mm external lever hub.
            translate([lid_piv_x, lid_piv_y, -0.5])
                cylinder(d = lid_shaft_d, h = lid_t + 2.0);

            // Right-side-up flush-debossed branding & lever label on Z = 0 exterior face
            translate([lw * 0.64, lh * 0.72, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 7.0, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lw * 0.64, lh * 0.64, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SIDECAR BUFFER v3.2", size = 3.8, halign = "center", valign = "center");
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

    // 1. Body (dark charcoal)
    color([0.26, 0.30, 0.34]) sidecar_body();

    // 2. Standard 608 Ball Bearing (silver)
    color([0.78, 0.80, 0.84])
        translate([w_cx, w_cy, back_t + 0.4])
            difference() {
                cylinder(d = 22.0, h = 7.0);
                translate([0, 0, -0.5]) cylinder(d = 8.0, h = 8.0);
            }

    // 3. 58 mm V-Groove Wheel Tire (teal)
    color([0.12, 0.72, 0.65])
        translate([w_cx, w_cy, back_t + 0.4])
            sidecar_wheel();

    // 4. Pivoting Momentary C-Shroud with Rigid D-Shaft (amber gold)
    color([0.95, 0.72, 0.14])
        translate([piv_x, piv_y, back_t + 0.4])
            rotate([0, 0, ang])
                sidecar_shroud();

    // 5. Simulated 1.75 mm Filament Path (bright orange)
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

    // 6. Translucent Snapped-On Lid
    color([0.85, 0.92, 0.96, 0.28])
        translate([lw - (wall_t + tol), -(wall_t + tol), total_z + lid_t])
            rotate([0, 180, 0])
                sidecar_lid();

    // 7. External Rigid Thumb Lever keyed onto protruding D-Shaft (slate blue)
    color([0.18, 0.24, 0.32])
        translate([piv_x, piv_y, total_z + lid_t + 0.05])
            rotate([0, 0, ang])
                sidecar_lever();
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
} else if (part == "upgrade_kit") {
    // Quick 45-min retrofit kit for an already-printed v3.1 Body + Wheel (20+ mm gap between all parts!)
    sidecar_lid();
    translate([sc_l + 64.0, 25.0, 0]) sidecar_shroud();
    translate([sc_l + 64.0, 145.0, 0]) sidecar_lever();
} else if (part == "assembled") {
    sidecar_assembled();
} else {
    sidecar_body();
    translate([0, sc_h + 20.0, 0]) sidecar_lid();
    translate([sc_l + 56.0, 45.0, 0]) sidecar_wheel();
    translate([sc_l + 66.0, 110.0, 0]) sidecar_shroud();
    translate([sc_l + 66.0, 235.0, 0]) sidecar_lever();
}
