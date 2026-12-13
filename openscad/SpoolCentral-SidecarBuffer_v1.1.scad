// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v1.1 - AUTO-FEED BRIDGE + FLEX-SNAP LID)
// ============================================================================
// Optional snap-on single-channel airtight filament buffer for MMU3 / ERCF /
// BoxTurtle / Tradrack multi-material printers. Keeps single-extruder and
// Bondtech INDX Nodes slim while adding only ~14 mm per MMU channel!
//
// v1.1 Real-World Print Upgrades:
//   1. Right-Side-Up Branding: Fixed Z=0 lid text orientation using mirror([1,0,0])
//      so "SpoolCentral / SIDECAR BUFFER" reads right-side up when mounted on body.
//   2. Effortless Flex-Tab Snap Lid: Increased lid perimeter clearance (0.30 -> 0.55 mm),
//      added 1.4 mm vertical flex-relief slots flanking all 4 snap tabs so each latch
//      flexes independently, and chamfered the catch ridges (0.65 mm ramped overlap).
//   3. Zero-Disassembly Auto-Feed Bridge + One-Way Buckling Drop-Slot:
//      - 130 mm closed 3.6 mm straight-feed guide tunnel from IN (X=212 -> 82)
//        eliminates coil droop during forward filament swaps.
//      - 58 mm Drop-Slot gap (X=82 -> 24) with a subtle 1.8 mm ceiling pre-bow
//        deflector ensures MMU3 retractions buckle downward into the R=68 mm
//        U-loop chamber immediately (never pushing backward into the Node!).
//      - Asymmetric deep-scoop OUT funnel (26 mm downward catch from Y=152 -> 178)
//        guides even tightly curved end-of-spool filament straight out the OUT
//        PC4-M10 coupler without ever removing the lid!
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 3 perimeters | 15-20% infill
//   - Supports: NONE (prints flat on Z = 0)
//   - Use 4 mm OD x 2.5 mm ID (or 3.0 mm ID) PTFE tubing + pass-through PC4-M10!
// ============================================================================

part       = "all";      // "all" | "body" | "lid"
mount_type = "dovetail"; // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)

// Overall slim sidecar envelope (fits flat on 250 x 210 mm Prusa bed!)
sc_l          = 220.0; // X: front-to-back along Node (maps to Node Y = 12..232 mm)
sc_h          = 198.0; // Y: bottom-to-top (sits on desk, clears Node lid skirt at Z = 218 mm)
sc_r_top      = 10.0;
sc_r_bot      = 22.0;

back_t        = 4.8;   // Back plate thickness (holds 2.65 mm dovetail receiver + keeps 4.4 mm PTFE bore inside chamber)
chamber_d     = 5.4;   // Internal filament channel width (tangle-free for 1.75 mm filament)
lid_t         = 2.6;   // Snap-fit cover thickness

// Dovetail receiver matching SpoolCentral-Node_v9.31.scad rails (Y = 82 & 160 mm -> local X = 70 & 148 mm)
rail_x_positions = [70.0, 148.0];
rail_z_stop      = 183.5;
dt_depth         = 2.65;
dt_neck_w        = 6.45;
dt_head_w        = 9.45;

// Collinear straight-through PC4-M10 PTFE ports at Y = 178.0 mm
pc4_bore_d    = 9.4;
port_y        = 178.0;

// Foam gasket groove (3 mm foam cord)
gasket_w      = 2.6;
gasket_depth  = 1.4;

// Auto-feed bridge & Drop-Slot parameters (X coordinates inside chamber X = 8..212)
tunnel_end_x   = 82.0;  // Closed IN guide tunnel runs X = 212 -> 82 (130 mm straight support)
funnel_start_x = 24.0;  // Asymmetric OUT catch funnel runs X = 24 -> 8 (58 mm Drop-Slot gap)
tunnel_half_h  = 2.15;  // 4.3 mm tall internal guide tunnel (flush with 4.4 mm PTFE bore, zero step!)

// Flex-snap latch parameters
snap_x_positions = [48.0, 146.0];
snap_w           = 18.0;
snap_overlap     = 0.65; // Gentle 0.65 mm ramped catch (was 1.0 mm rigid step in v1.0)

$fn = 48;
eps = 0.05;

// 2D rounded rectangle with independent top & bottom corner radii
module asym_rounded_rect_2d(w, h, r_bot, r_top) {
    hull() {
        translate([r_bot, r_bot])         circle(r = r_bot);
        translate([w - r_bot, r_bot])     circle(r = r_bot);
        translate([r_top, h - r_top])     circle(r = r_top);
        translate([w - r_top, h - r_top]) circle(r = r_top);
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

// 45-degree chamfered snap-catch ridge (glides smoothly on & off)
module ramped_catch_ridge(w, depth, h, dir_y) {
    // dir_y = -1 protrudes toward -Y; dir_y = +1 protrudes toward +Y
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
    ch_w     = sc_l - 2 * ch_inset; // 204 mm (X = 8..212 mm)
    ch_h     = sc_h - 2 * ch_inset; // 182 mm (Y = 8..190 mm)
    ch_r_top = 4.0;
    ch_r_bot = 68.0;

    union() {
        difference() {
            union() {
                // Solid outer body shell
                linear_extrude(height = total_z)
                    asym_rounded_rect_2d(sc_l, sc_h, sc_r_bot, sc_r_top);

                // Rear-top IN PC4-M10 boss (X = sc_l, Y = 178.0 mm, flat-bottomed on Z = 0)
                intersection() {
                    translate([sc_l - eps, port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0])
                            cylinder(d = 15.0, h = 7.5 + eps);
                    translate([sc_l - 1.0, port_y - 10.0, 0])
                        cube([10.0, 20.0, 16.0]);
                }

                // Front-top OUT PC4-M10 boss (X = 0, Y = 178.0 mm, flat-bottomed on Z = 0)
                intersection() {
                    translate([-7.5, port_y, back_t + chamber_d/2])
                        rotate([0, 90, 0])
                            cylinder(d = 15.0, h = 7.5 + eps);
                    translate([-9.0, port_y - 10.0, 0])
                        cube([10.0, 20.0, 16.0]);
                }

                // 4 chamfered exterior snap-catch ridges (0.65 mm gentle ramped overlap)
                for (sx = snap_x_positions) {
                    translate([sx, 0, total_z - 2.6])
                        ramped_catch_ridge(snap_w, snap_overlap, 1.8, -1);
                    translate([sx, sc_h, total_z - 2.6])
                        ramped_catch_ridge(snap_w, snap_overlap, 1.8, +1);
                }
            }

            // Hollow out the straight-top / R=68mm U-bottom filament chamber (X = 8..212, Y = 8..190)
            translate([ch_inset, ch_inset, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    asym_rounded_rect_2d(ch_w, ch_h, ch_r_bot, ch_r_top);

            // Vented 5 g silica packet pocket tucked into bottom-left corner outside R = 68 mm sweep
            difference() {
                translate([10.0, 10.0, back_t])
                    linear_extrude(height = chamber_d + 1.0)
                        asym_rounded_rect_2d(36.0, 36.0, 12.0, 4.0);
                translate([ch_inset, ch_inset, back_t - 0.5])
                    linear_extrude(height = chamber_d + 2.0)
                        offset(r = 2.4)
                            asym_rounded_rect_2d(ch_w, ch_h, ch_r_bot, ch_r_top);
            }
            for (ang = [215, 225, 235]) {
                translate([ch_inset + ch_r_bot, ch_inset + ch_r_bot, back_t + 0.8])
                    rotate([0, 0, ang])
                        translate([ch_r_bot - 1.5, -0.7, 0])
                            cube([6.0, 1.4, chamber_d]);
            }

            // Perimeter 3 mm foam gasket groove on top rim
            translate([2.2, 2.2, total_z - gasket_depth])
                linear_extrude(height = gasket_depth + 0.5)
                    difference() {
                        asym_rounded_rect_2d(sc_l - 4.4, sc_h - 4.4, sc_r_bot - 2.2, sc_r_top - 2.2);
                        translate([gasket_w, gasket_w])
                            asym_rounded_rect_2d(sc_l - 4.4 - 2*gasket_w, sc_h - 4.4 - 2*gasket_w, sc_r_bot - 2.2 - gasket_w, sc_r_top - 2.2 - gasket_w);
                    }

            // Rear-top IN PC4-M10 threaded bore + 4.4 mm through-bore into tunnel
            translate([sc_l - 0.5, port_y, back_t + chamber_d/2])
                rotate([0, 90, 0])
                    cylinder(d = pc4_bore_d, h = 9.0);
            translate([sc_l - ch_inset - 2.0, port_y, back_t + chamber_d/2])
                rotate([0, 90, 0])
                    cylinder(d = 4.4, h = ch_inset + 4.0);

            // Front-top OUT PC4-M10 threaded bore + 4.4 mm through-bore into funnel
            translate([-8.5, port_y, back_t + chamber_d/2])
                rotate([0, 90, 0])
                    cylinder(d = pc4_bore_d, h = 9.0);
            translate([-2.0, port_y, back_t + chamber_d/2])
                rotate([0, 90, 0])
                    cylinder(d = 4.4, h = ch_inset + 4.0);

            // Mounting interface on back face (Z = 0)
            if (mount_type == "dovetail") {
                for (rx = rail_x_positions) {
                    sidecar_dovetail_slot(rx);
                }
            } else {
                keyhole_slot(50.0, 150.0);
                keyhole_slot(170.0, 150.0);
                keyhole_slot(110.0, 42.0);
            }
        }

        // ====================================================================
        // INTERNAL AUTO-FEED BRIDGE & ONE-WAY BUCKLING DROP-SLOT (Support-Free!)
        // ====================================================================
        // 1) Upper guide wall above IN tunnel (X = 82..212, Y = 179.85..190.2)
        //    Keeps incoming filament dead-straight along Y = 178 mm.
        translate([0, 0, back_t - eps])
            linear_extrude(height = chamber_d + eps)
                polygon([
                    [tunnel_end_x, port_y + tunnel_half_h],
                    [sc_l - ch_inset + 0.5, port_y + tunnel_half_h],
                    [sc_l - ch_inset + 0.5, sc_h - ch_inset + 0.5],
                    [tunnel_end_x - 6.0, sc_h - ch_inset + 0.5]
                ]);

        // 2) Lower guide rail under IN tunnel (X = 82..212, Y = 170.5..176.15)
        //    with a smooth R = 5 mm rounded nose at X = 82 so descending MMU3 loops glide cleanly.
        translate([0, 0, back_t - eps])
            linear_extrude(height = chamber_d + eps)
                union() {
                    hull() {
                        translate([tunnel_end_x + 2.8, port_y - tunnel_half_h - 2.8]) circle(r = 2.8);
                        translate([sc_l - ch_inset - 1.0, port_y - tunnel_half_h - 2.8]) circle(r = 2.8);
                    }
                    // Smooth downward fillet into right wall so retracted loop can never snag behind tunnel
                    polygon([
                        [sc_l - ch_inset - 16.0, port_y - tunnel_half_h - 5.2],
                        [sc_l - ch_inset + 0.5,  port_y - tunnel_half_h - 5.2],
                        [sc_l - ch_inset + 0.5,  port_y - tunnel_half_h - 20.0]
                    ]);
                }

        // 3) Gentle 1.8 mm ceiling pre-bow deflector at center of 58 mm Drop-Slot (X = 53 mm)
        //    Forward filament glides smoothly under it into the deep OUT scoop;
        //    Backward MMU3 retraction is pre-bowed downward and immediately drops into the U-chamber!
        translate([0, 0, back_t - eps])
            linear_extrude(height = chamber_d + eps)
                polygon([
                    [funnel_start_x + 8.0,  sc_h - ch_inset + 0.5],
                    [tunnel_end_x - 6.0,    sc_h - ch_inset + 0.5],
                    [53.0,                  port_y + tunnel_half_h + 1.8]
                ]);

        // 4) Asymmetric Deep-Scoop OUT Catch Funnel (X = 8..24 mm)
        //    Upper lip (Y = 180.2..190) + Deep lower scoop ramp rising from Y = 152 at X = 24
        //    up to Y = 175.8 at X = 8 — catches even tightly curved end-of-spool filament!
        translate([0, 0, back_t - eps])
            linear_extrude(height = chamber_d + eps)
                union() {
                    // Upper OUT funnel bevel
                    polygon([
                        [ch_inset - 0.5,         port_y + 2.2],
                        [funnel_start_x,         port_y + 6.5],
                        [funnel_start_x + 4.0,   sc_h - ch_inset + 0.5],
                        [ch_inset - 0.5,         sc_h - ch_inset + 0.5]
                    ]);
                    // Deep lower OUT scoop ramp with smooth rounded bottom nose for retracted loops
                    hull() {
                        translate([ch_inset + 1.0, port_y - 2.2 - 1.5]) circle(r = 1.5);
                        translate([funnel_start_x, port_y - 24.0])      circle(r = 2.2);
                        translate([ch_inset + 1.0, port_y - 32.0])      circle(r = 1.5);
                    }
                }
    }
}

// ============================================================================
// 2. FLEX-TAB SNAP-FIT SIDE COVER (Prints flat on Z = 0, zero supports)
// ============================================================================
module sidecar_lid() {
    skirt_h = 5.0;
    tol     = 0.55; // Generous 0.55 mm slip-fit perimeter clearance (was 0.30 mm in v1.0)
    wall_t  = 1.8;
    lw      = sc_l + 2 * (wall_t + tol);
    lh      = sc_h + 2 * (wall_t + tol);
    kerf_w  = 1.4;  // Flex-relief slots flanking each snap tab so latches flex effortlessly!

    union() {
        difference() {
            // Outer cover shell + perimeter skirt
            linear_extrude(height = lid_t + skirt_h)
                asym_rounded_rect_2d(lw, lh, sc_r_bot + wall_t + tol, sc_r_top + wall_t + tol);
            translate([wall_t, wall_t, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    asym_rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, sc_r_bot + tol, sc_r_top + tol);

            // Clearances around both collinear exterior PC4-M10 coupler bosses
            translate([sc_l + wall_t - 0.5, port_y + wall_t + tol - 8.5, lid_t - 0.5])
                cube([6.5, 17.0, skirt_h + 2.0]);
            translate([-2.0, port_y + wall_t + tol - 8.5, lid_t - 0.5])
                cube([6.5, 17.0, skirt_h + 2.0]);

            // Vertical flex-relief kerf slots flanking all 4 snap-latch tabs
            for (sx = snap_x_positions) {
                tab_x0 = sx + wall_t + tol;
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6]) {
                    // Bottom skirt flex relief
                    translate([kx, -1.0, lid_t + 0.4])
                        cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                    // Top skirt flex relief
                    translate([kx, lh - wall_t - 1.0, lid_t + 0.4])
                        cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                }
            }

            // Right-side-up flush-debossed "SpoolCentral / SIDECAR BUFFER" mark on Z = 0 exterior face
            // (mirror([1,0,0]) reads left-to-right & right-side-up when lid flips 180 deg around Y onto body!)
            translate([lw/2, lh/2 + 8.0, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 7.2, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lw/2, lh/2 - 6.0, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SIDECAR BUFFER", size = 4.2, halign = "center", valign = "center");
        }

        // 4 mating chamfered snap-catch beads on the flex-relieved cantilever tabs
        for (sx = snap_x_positions) {
            tab_x0 = sx + wall_t + tol;
            translate([tab_x0, wall_t, lid_t + skirt_h - 2.0])
                ramped_catch_ridge(snap_w, snap_overlap, 1.6, +1);
            translate([tab_x0, lh - wall_t, lid_t + skirt_h - 2.0])
                ramped_catch_ridge(snap_w, snap_overlap, 1.6, -1);
        }
    }
}

// ============================================================================
// PART SELECTOR
// ============================================================================
if (part == "body") {
    sidecar_body();
} else if (part == "lid") {
    sidecar_lid();
} else {
    sidecar_body();
    translate([0, sc_h + 18.0, 0]) sidecar_lid();
}
