// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v3.0 - AUTO-FEED LOOP + SINGLE 608 WHEEL)
// ============================================================================
// Ultra-low-complexity, zero-disassembly, ~460 mm capacity airtight MMU buffer!
// Zero springs, zero magnets, zero sliding shuttles — just 1x standard 608
// skateboard bearing (the same bearing already used on the Node cradle!).
//
// End-to-End Workflow:
//   1. BLIND AUTO-FEED LOAD (Never Open the Lid!):
//      - Both PC4-M10 ports sit on the REAR wall (IN at Y = 122 mm dead-level
//        with Node v9.31's rear PTFE exit; OUT at Y = 188 mm directly above).
//      - Feed new filament out of your drybox Node into IN: forward push forces
//        the filament smoothly around the continuous R = 91 mm teardrop outer
//        perimeter wall (zero sharp corners or dead-ends!), straight along the
//        flat top ceiling, through the narrow chute over the top of the 608
//        wheel, and directly out OUT into the PTFE tube to your MMU3!
//   2. PRINTING (Taut on 608 Ball-Bearing Wheel — Zero Lockup!):
//      - When the printer pulls slack taut, the filament settles into the
//        V-groove of the 56 mm wheel spinning on 1x 608 ball bearing.
//      - 0.4 mm side clearance to back wall & lid makes it physically impossible
//        for 1.75 mm filament to slip behind the wheel.
//   3. MMU3 RETRACTION (~460 mm Net Buffer Stroke):
//      - Because filament is pre-curved 180 deg around the 608 wheel, backward
//        MMU3 unloads (~430 mm on MK3.9S + MMU3) expand effortlessly outward
//        into the ~595 mm perimeter loop (< 0.15 N force) — never pushing back
//        into your drybox Node!
//
// Hardware BOM (per Sidecar):
//   - 1x 608-2RS skateboard bearing (22 mm OD x 8 mm ID x 7 mm W)
//   - 2x PC4-M10 pass-through pneumatic couplers + 4mm OD x 2.5-3.0mm ID PTFE
//   - 3 mm foam gasket cord (same as SpoolCentral Node lid)
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 3 perimeters | 15-20% infill
//   - Supports: NONE (Body, Lid, and Wheel all print flat on Z = 0!)
//   - Fits flat on a standard 250 x 210 mm Prusa MK4S / MK3.9S / CORE One bed!
// ============================================================================

part         = "all";      // "all" | "body" | "lid" | "wheel" | "assembled"
mount_type   = "dovetail"; // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)
preview_mode = "load";     // For part="assembled": "load" | "print" | "buffer"

// Overall slim sidecar envelope (fits 250 x 210 mm Prusa bed, clears Node 218 mm lid)
sc_l          = 234.0; // X: front-to-back along Node (X = 0 front, X = 234 flush with Node rear!)
sc_h          = 204.0; // Y: bottom-to-top
sc_r_top      = 10.0;
sc_r_bot      = 22.0;

back_t        = 4.8;   // Back plate thickness (holds 2.65 mm dovetail receiver)
chamber_d     = 7.8;   // 7.0 mm 608 bearing + 0.4 mm inner-race standoff on both back & lid!
lid_t         = 2.6;   // Snap-fit side cover thickness

// Dovetail receiver matching SpoolCentral-Node_v9.31.scad rails (78 mm spacing: Y = 82 & 160 mm)
rail_x_positions = [77.0, 155.0];
rail_z_stop      = 183.5;
dt_depth         = 2.65;
dt_neck_w        = 6.45;
dt_head_w        = 9.45;

// Rear-Wall PC4-M10 PTFE Ports (X = sc_l = 234.0 mm)
pc4_bore_d    = 9.4;
out_port_y    = 188.0; // Rear-Top OUT (tangent to flat ceiling Y = 190.5 mm)
in_port_y     = 122.0; // Rear-Mid IN  (dead-level with Node v9.31 rear exit Z = 120.5 mm!)

// Single 608 Ball-Bearing V-Groove Wheel (22 mm OD x 8 mm ID x 7 mm W)
w_cx          = 196.0;
w_cy          = (out_port_y + in_port_y) / 2; // 155.0 mm (exact midpoint between IN & OUT)
w_od          = 56.0;  // 28.0 mm outer rim radius (leaves 7.5 mm top chute into OUT!)
w_groove_d    = 50.0;  // 25.0 mm V-groove root radius (silky smooth curve on ball bearings)
w_thick       = 7.0;   // Matches 608 bearing width exactly (0.4 mm anti-slip wall gap!)
b608_od       = 22.15; // Snug press-fit bore inside printed wheel tire
b608_id       = 7.85;  // Slip/snug axle post on body back wall

// Foam gasket groove (3 mm foam cord)
gasket_w      = 2.6;
gasket_depth  = 1.4;

// Flex-snap latch parameters (easy-snap cantilever tabs from v1.1)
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

// Smooth, 100% convex 3-circle teardrop/D-loop chamber (zero corners, zero dead-ends!)
// Top flat at Y = 190.5 -> Front R = 91.25 semicircle -> Tangent lower-right ramp to IN (Y = 122)
module teardrop_chamber_2d() {
    hull() {
        translate([99.25, 99.25]) circle(r = 91.25); // X = 8.0..190.5, Y = 8.0..190.5
        translate([sc_l - 12.0, 186.5]) circle(r = 4.0); // Rear-top corner (X = 226, Y = 190.5)
        translate([sc_l - 12.0, in_port_y]) circle(r = 4.0); // Rear-mid IN corner (X = 226, Y = 122)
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
// 1. SIDECAR BUFFER BODY (Prints flat on Z = 0, zero supports)
// ============================================================================
module sidecar_body() {
    total_z  = back_t + chamber_d;
    ch_inset = 8.0;

    union() {
        difference() {
            union() {
                // Solid outer body shell
                linear_extrude(height = total_z)
                    asym_rounded_rect_2d(sc_l, sc_h, sc_r_bot, sc_r_top);

                // Rear-Top OUT PC4-M10 boss (X = sc_l, Y = 188.0, flat-bottomed on Z = 0)
                intersection() {
                    translate([sc_l - eps, out_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0])
                            cylinder(d = 15.0, h = 7.5 + eps);
                    translate([sc_l - 1.0, out_port_y - 10.0, 0])
                        cube([10.0, 20.0, 18.0]);
                }

                // Rear-Mid IN PC4-M10 boss (X = sc_l, Y = 122.0, flat-bottomed on Z = 0)
                intersection() {
                    translate([sc_l - eps, in_port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0])
                            cylinder(d = 15.0, h = 7.5 + eps);
                    translate([sc_l - 1.0, in_port_y - 10.0, 0])
                        cube([10.0, 20.0, 18.0]);
                }

                // 4 chamfered exterior snap-catch ridges (0.65 mm gentle ramped overlap)
                for (sx = snap_x_positions) {
                    translate([sx, 0, total_z - 2.6])
                        ramped_catch_ridge(snap_w, snap_overlap, 1.8, -1);
                    translate([sx, sc_h, total_z - 2.6])
                        ramped_catch_ridge(snap_w, snap_overlap, 1.8, +1);
                }
            }

            // Hollow out the smooth teardrop/D-loop filament chamber
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    teardrop_chamber_2d();

            // Vented 5 g silica packet pocket tucked into unused bottom-right corner!
            difference() {
                translate([sc_l - 54.0, 10.0, back_t])
                    linear_extrude(height = chamber_d + 1.0)
                        asym_rounded_rect_2d(44.0, 44.0, 12.0, 4.0);
                translate([0, 0, back_t - 0.5])
                    linear_extrude(height = chamber_d + 2.0)
                        offset(r = 2.6)
                            teardrop_chamber_2d();
            }
            // 3 narrow 1.4 mm air-exchange vents through the silica baffle wall
            for (vx = [sc_l - 42.0, sc_l - 33.0, sc_l - 24.0]) {
                translate([vx, 34.0, back_t + 1.0])
                    rotate([0, 0, -40])
                        cube([1.4, 24.0, chamber_d]);
            }

            // Perimeter 3 mm foam gasket groove on top rim
            translate([2.2, 2.2, total_z - gasket_depth])
                linear_extrude(height = gasket_depth + 0.5)
                    difference() {
                        asym_rounded_rect_2d(sc_l - 4.4, sc_h - 4.4, sc_r_bot - 2.2, sc_r_top - 2.2);
                        translate([gasket_w, gasket_w])
                            asym_rounded_rect_2d(sc_l - 4.4 - 2*gasket_w, sc_h - 4.4 - 2*gasket_w, sc_r_bot - 2.2 - gasket_w, sc_r_top - 2.2 - gasket_w);
                    }

            // Rear-Top OUT PC4-M10 threaded bore + 4.4 mm through-bore + wide top-chute funnel
            translate([sc_l - 0.5, out_port_y, back_t + chamber_d/2])
                rotate([0, 90, 0]) cylinder(d = pc4_bore_d, h = 9.0);
            translate([sc_l - ch_inset - 2.0, out_port_y, back_t + chamber_d/2])
                rotate([0, 90, 0]) cylinder(d = 4.4, h = ch_inset + 4.0);
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    polygon([
                        [sc_l - ch_inset - 1.0, out_port_y - 4.8],
                        [sc_l - ch_inset - 1.0, out_port_y + 2.6],
                        [sc_l - 3.0,            out_port_y + 2.2],
                        [sc_l - 3.0,            out_port_y - 2.2]
                    ]);

            // Rear-Mid IN PC4-M10 threaded bore + 4.4 mm through-bore + smooth entry flare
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

            // Mounting interface on back face (Z = 0)
            if (mount_type == "dovetail") {
                for (rx = rail_x_positions) {
                    sidecar_dovetail_slot(rx);
                }
            } else {
                keyhole_slot(55.0, 155.0);
                keyhole_slot(175.0, 155.0);
                keyhole_slot(115.0, 42.0);
            }
        }

        // 608 Bearing Axle Post + 0.4 mm Inner-Race Standoff Washer (zero outer-race rub!)
        translate([w_cx, w_cy, back_t - eps]) {
            cylinder(d = 11.4, h = 0.4 + eps); // Contacts ONLY the stationary 608 inner race
            cylinder(d = b608_id, h = chamber_d - 0.3 + eps); // Full-height axle pin supported by lid!
        }
    }
}

// ============================================================================
// 2. 56 mm V-GROOVE WHEEL TIRE FOR 1x 608 BEARING (Prints flat on Z = 0!)
// ============================================================================
module sidecar_wheel() {
    // 7.0 mm tall V-groove rim press-fits around a standard 22x8x7 mm 608 bearing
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
        // Subtle 0.4 mm top/bottom entry chamfer on bearing bore for easy press-fit
        translate([0, 0, -0.1]) cylinder(d1 = b608_od + 0.6, d2 = b608_od, h = 0.5);
        translate([0, 0, w_thick - 0.4]) cylinder(d1 = b608_od, d2 = b608_od + 0.6, h = 0.5);
    }
}

// ============================================================================
// 3. FLEX-TAB SNAP-FIT SIDE COVER (Prints flat on Z = 0, zero supports!)
// ============================================================================
module sidecar_lid() {
    skirt_h = 5.0;
    tol     = 0.55;
    wall_t  = 1.8;
    lw      = sc_l + 2 * (wall_t + tol);
    lh      = sc_h + 2 * (wall_t + tol);
    kerf_w  = 1.4;

    // Mirrored X coordinate of 608 axle on lid inner face
    lid_w_cx = lw - (w_cx + wall_t + tol);

    union() {
        difference() {
            linear_extrude(height = lid_t + skirt_h)
                asym_rounded_rect_2d(lw, lh, sc_r_bot + wall_t + tol, sc_r_top + wall_t + tol);
            translate([wall_t, wall_t, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    asym_rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, sc_r_bot + tol, sc_r_top + tol);

            // Clearances on LEFT skirt of lid (maps to REAR wall X = sc_l when flipped onto body!)
            for (py = [out_port_y, in_port_y]) {
                translate([-2.0, py + wall_t + tol - 8.5, lid_t - 0.5])
                    cube([6.5, 17.0, skirt_h + 2.0]);
            }

            // Vertical flex-relief kerf slots flanking all 4 snap-latch tabs
            for (sx = snap_x_positions) {
                tab_x0 = lw - (sx + snap_w + wall_t + tol);
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6]) {
                    translate([kx, -1.0, lid_t + 0.4])
                        cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                    translate([kx, lh - wall_t - 1.0, lid_t + 0.4])
                        cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                }
            }

            // Right-side-up flush-debossed branding on Z = 0 exterior face (mirror([1,0,0])!)
            translate([lw * 0.55, lh * 0.55, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 7.4, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lw * 0.55, lh * 0.46, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SIDECAR BUFFER v3.0", size = 4.0, halign = "center", valign = "center");
        }

        // 0.4 mm Inner-Race Standoff Washer on lid inner face (keeps 608 wheel spinning freely!)
        translate([lid_w_cx, w_cy + wall_t + tol, lid_t - eps])
            difference() {
                cylinder(d = 11.4, h = 0.4 + eps);
                translate([0, 0, -0.1]) cylinder(d = b608_id + 0.4, h = 0.7);
            }

        // 4 mating chamfered snap-catch beads on flex-relieved cantilever tabs
        for (sx = snap_x_positions) {
            tab_x0 = lw - (sx + snap_w + wall_t + tol);
            translate([tab_x0, wall_t, lid_t + skirt_h - 2.0])
                ramped_catch_ridge(snap_w, snap_overlap, 1.6, +1);
            translate([tab_x0, lh - wall_t, lid_t + skirt_h - 2.0])
                ramped_catch_ridge(snap_w, snap_overlap, 1.6, -1);
        }
    }
}

// ============================================================================
// 4. ASSEMBLED CUTAWAY PREVIEW (part="assembled", preview_mode="load"|"print"|"buffer")
// ============================================================================
module sidecar_assembled() {
    total_z = back_t + chamber_d;
    wall_t  = 1.8;
    tol     = 0.55;
    lw      = sc_l + 2 * (wall_t + tol);

    // 1. Body (dark charcoal)
    color([0.26, 0.30, 0.34]) sidecar_body();

    // 2. Standard 608 Ball Bearing (metallic silver)
    color([0.78, 0.80, 0.84])
        translate([w_cx, w_cy, back_t + 0.4])
            difference() {
                cylinder(d = 22.0, h = 7.0);
                translate([0, 0, -0.5]) cylinder(d = 8.0, h = 8.0);
            }

    // 3. 56 mm V-Groove Printed Wheel Tire (teal)
    color([0.12, 0.72, 0.65])
        translate([w_cx, w_cy, back_t + 0.4])
            sidecar_wheel();

    // 4. Simulated 1.75 mm Filament Path (bright orange)
    color([1.0, 0.42, 0.05])
        translate([0, 0, back_t + chamber_d / 2]) {
            if (preview_mode == "print") {
                // TAUT PRINTING PATH: rolls effortlessly around 608 wheel (R = 25 mm)!
                translate([w_cx, w_cy + 25.0, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = sc_l - w_cx + 16.0);
                translate([w_cx, w_cy - 25.0, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = sc_l - w_cx + 16.0);
                translate([w_cx, w_cy, 0])
                    rotate([0, 0, 90])
                        rotate_extrude(angle = 180)
                            translate([25.0, 0, 0]) circle(d = 2.0);
            } else {
                // LOAD & BUFFER PATH: sweeps smoothly around the ~595 mm teardrop perimeter!
                translate([99.25, 188.0, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = sc_l - 99.25 + 16.0);
                translate([99.25, 99.25, 0])
                    rotate([0, 0, 90])
                        rotate_extrude(angle = 180)
                            translate([88.5, 0, 0]) circle(d = 2.0);
                hull() {
                    translate([99.25, 10.75, 0]) sphere(d = 2.0);
                    translate([sc_l - 10.0, in_port_y, 0]) sphere(d = 2.0);
                }
                translate([sc_l - 10.0, in_port_y, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = 26.0);
            }
        }

    // 5. Translucent Snapped-On Lid
    color([0.85, 0.92, 0.96, 0.28])
        translate([lw - (wall_t + tol), -(wall_t + tol), total_z + lid_t])
            rotate([0, 180, 0])
                sidecar_lid();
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
} else if (part == "assembled") {
    sidecar_assembled();
} else {
    sidecar_body();
    translate([0, sc_h + 20.0, 0]) sidecar_lid();
    translate([sc_l + 42.0, 42.0, 0]) sidecar_wheel();
}
