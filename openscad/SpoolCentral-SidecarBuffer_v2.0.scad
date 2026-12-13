// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v2.0 - MOMENTARY MAGNETIC U-SHUTTLE)
// ============================================================================
// 100% Airtight, Zero-Disassembly, Momentary-Return Single-Channel MMU Buffer!
//
// Key v2.0 Innovations:
//   1. Top-Rear Ports (Zero Tubes on the Front!):
//      - IN  (from Node rear exit): Top-Rear at X = 186.0 mm, Y = 198.0 mm
//      - OUT (to Printer / MMU3):   Top-Mid  at X = 106.0 mm, Y = 198.0 mm
//      - Both PC4-M10 couplers sit below the Node's 218 mm lid height and keep
//        the front of the Node & OLED 100% tube-free!
//   2. Momentary Gravity + Repelling-Magnet "U-Shuttle" (Uses 8x 6x2 mm Magnets):
//      - Zero holes through the lid (100% airtight!).
//      - Internal R = 40.0 mm open-top U-cup shuttle glides vertically inside
//        the 6.0 mm chamber, coupled through the 1.8 mm lid wall to an external
//        magnetic Thumb Slider.
//      - LOAD: Slide external thumb-puck UP to the top stop (holding against
//        2x repelling 6x2 mm kick magnets). Push filament into IN -> glides
//        around the R = 40 mm U-cup -> pops straight out OUT in 3 seconds!
//      - BUFFER (Momentary!): Release the thumb-puck -> the repelling top
//        magnets + gravity immediately drop the open-top U-cup straight DOWN
//        to the bottom of the chamber, pulling cleanly away from the filament
//        with zero risk of pinching or forgetting to reset!
//   3. Flex-Tab Snap Lid & Right-Side-Up Branding:
//      - 0.55 mm slip-fit perimeter clearance, 1.4 mm vertical flex-relief slots
//        flanking all 4 snap tabs, 0.65 mm 45-deg chamfered catch ridges, and
//        right-side-up Z = 0 branding via mirror([1,0,0]).
//
// Hardware BOM (per Sidecar):
//   - 2x PC4-M10 pass-through pneumatic couplers + 4mm OD x 2.5-3.0mm ID PTFE
//   - 8x 6x2 mm Neodymium Magnets ($0.19 total!):
//       * 2x in Internal U-Shuttle (front face)  <-- ATTRACT -->  2x in External Thumb Slider
//       * 2x in Internal U-Shuttle (top arms)    <-- REPEL   -->  2x in Body Top Rim
//     (Optional: drop 2 extra 6x2 mm magnets into the U-Shuttle bottom weight
//      pockets for extra-snappy gravity drop!)
//   - 3 mm foam gasket cord (same as SpoolCentral Node lid)
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 3 perimeters | 15-20% infill
//   - Supports: NONE (all 4 parts print flat on Z = 0!)
// ============================================================================

part       = "all";      // "all" | "body" | "lid" | "shuttle" | "slider" | "assembled"
mount_type = "dovetail"; // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)
load_pos   = 1.0;        // For part="assembled": 1.0 = HOLD TO LOAD (top), 0.0 = BUFFER (dropped)

// Overall slim sidecar envelope (fits flat on 250 x 210 mm Prusa bed!)
sc_l          = 220.0; // X: front-to-back along Node (X = 0 front, X = 220 rear)
sc_h          = 198.0; // Y: bottom-to-top (clears Node lid skirt at Z = 218 mm)
sc_r_top      = 10.0;
sc_r_bot      = 22.0;

back_t        = 4.8;   // Back plate thickness (holds 2.65 mm dovetail receiver)
chamber_d     = 6.0;   // Internal chamber depth (5.0 mm shuttle + 0.5 mm glide clearance per side)
lid_t         = 2.4;   // Cover thickness (1.8 mm over recessed 0.6 mm magnetic slider track)

// Dovetail receiver matching SpoolCentral-Node_v9.31.scad rails (local X = 70 & 148 mm)
rail_x_positions = [70.0, 148.0];
rail_z_stop      = 183.5;
dt_depth         = 2.65;
dt_neck_w        = 6.45;
dt_head_w        = 9.45;

// Top-Rear PC4-M10 PTFE Ports (Y = sc_h = 198.0 mm, exiting straight UP)
pc4_bore_d    = 9.4;
in_port_x     = 186.0; // Rear-top IN (from Node rear exit)
out_port_x    = 106.0; // Top-mid OUT (to Printer / MMU3)
u_cx          = (in_port_x + out_port_x) / 2; // 146.0 mm (exact center of U-turn)
u_r           = (in_port_x - out_port_x) / 2; // 40.0 mm silky-smooth U-turn radius!

// Magnet socket dimensions (for 6.0 x 2.0 mm neodymium disc magnets, glue or press fit)
mag_d         = 6.25;
mag_h         = 2.25;

// Shuttle & vertical guide-rail coordinates
shuttle_t      = 5.0;   // Glides smoothly inside 6.0 mm chamber
shuttle_w      = 98.0;  // Spans X = 97.0 .. 195.0 mm (centered on u_cx = 146.0)
shuttle_x0     = u_cx - shuttle_w / 2; // 97.0 mm
shuttle_x1     = u_cx + shuttle_w / 2; // 195.0 mm
shuttle_rail_l = shuttle_x0 - 0.65;    // Left guide rail inner face (X = 96.35)
shuttle_rail_r = shuttle_x1 + 0.65;    // Right guide rail inner face (X = 195.65)
mag_kick_x     = [shuttle_x0 + 5.0, shuttle_x1 - 5.0]; // X = 102.0 & 190.0 (top repelling magnets)
mag_couple_x   = [u_cx - 10.0, u_cx + 10.0];           // X = 136.0 & 156.0 (lid coupling magnets)

// Foam gasket groove (3 mm foam cord)
gasket_w      = 2.6;
gasket_depth  = 1.4;

// Flex-snap latch parameters (proven easy-snap from v1.1)
snap_x_positions = [48.0, 146.0];
snap_w           = 18.0;
snap_overlap     = 0.65;

$fn = 48;
eps = 0.05;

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

                // Top-Rear IN PC4-M10 boss (X = 186, Y = 198, flat-bottomed on Z = 0)
                intersection() {
                    translate([in_port_x, sc_h - eps, back_t + chamber_d/2])
                        rotate([-90, 0, 0])
                            cylinder(d = 15.0, h = 7.5 + eps);
                    translate([in_port_x - 10.0, sc_h - 1.0, 0])
                        cube([20.0, 10.0, 16.0]);
                }

                // Top-Mid OUT PC4-M10 boss (X = 106, Y = 198, flat-bottomed on Z = 0)
                intersection() {
                    translate([out_port_x, sc_h - eps, back_t + chamber_d/2])
                        rotate([-90, 0, 0])
                            cylinder(d = 15.0, h = 7.5 + eps);
                    translate([out_port_x - 10.0, sc_h - 1.0, 0])
                        cube([20.0, 10.0, 16.0]);
                }

                // 4 chamfered exterior snap-catch ridges (0.65 mm gentle ramped overlap)
                for (sx = snap_x_positions) {
                    translate([sx, 0, total_z - 2.6])
                        ramped_catch_ridge(snap_w, snap_overlap, 1.8, -1);
                    translate([sx, sc_h, total_z - 2.6])
                        ramped_catch_ridge(snap_w, snap_overlap, 1.8, +1);
                }
            }

            // Hollow out the wide U-loop filament chamber (X = 8..212, Y = 8..190)
            translate([ch_inset, ch_inset, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    asym_rounded_rect_2d(ch_w, ch_h, ch_r_bot, ch_r_top);

            // Vented 5 g silica packet pocket tucked into bottom-left corner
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

            // Top-Rear IN PC4-M10 threaded bore + 4.4 mm through-bore + 10 mm internal entry flare
            translate([in_port_x, sc_h - 0.5, back_t + chamber_d/2])
                rotate([-90, 0, 0]) cylinder(d = pc4_bore_d, h = 9.0);
            translate([in_port_x, sc_h - ch_inset - 2.0, back_t + chamber_d/2])
                rotate([-90, 0, 0]) cylinder(d = 4.4, h = ch_inset + 4.0);
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    polygon([
                        [in_port_x - 2.2, sc_h - 3.0],
                        [in_port_x + 2.2, sc_h - 3.0],
                        [in_port_x + 4.6, sc_h - ch_inset - 0.5],
                        [in_port_x - 4.6, sc_h - ch_inset - 0.5]
                    ]);

            // Top-Mid OUT PC4-M10 threaded bore + 4.4 mm through-bore + 10 mm internal exit funnel
            translate([out_port_x, sc_h - 0.5, back_t + chamber_d/2])
                rotate([-90, 0, 0]) cylinder(d = pc4_bore_d, h = 9.0);
            translate([out_port_x, sc_h - ch_inset - 2.0, back_t + chamber_d/2])
                rotate([-90, 0, 0]) cylinder(d = 4.4, h = ch_inset + 4.0);
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0)
                    polygon([
                        [out_port_x - 2.2, sc_h - 3.0],
                        [out_port_x + 2.2, sc_h - 3.0],
                        [out_port_x + 5.2, sc_h - ch_inset - 0.5],
                        [out_port_x - 5.2, sc_h - ch_inset - 0.5]
                    ]);

            // 2x Repelling 6x2 mm Kick-Magnet sockets in the chamber top wall (facing DOWN -Y!)
            // Press magnets in so they REPEL the matching magnets on the top tips of the U-Shuttle!
            for (mx = mag_kick_x) {
                translate([mx, sc_h - ch_inset - eps, back_t + chamber_d/2])
                    rotate([-90, 0, 0])
                        cylinder(d = mag_d, h = mag_h + eps);
            }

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
        // SLIM VERTICAL GUIDE RIBS FOR THE U-SHUTTLE (Low-friction, zero snag!)
        // Keeps the U-Shuttle tracking dead-vertical while leaving the entire
        // bottom U-chamber open for retracted filament loops.
        // ====================================================================
        // Left & right low-profile back-wall guide strips (1.2 mm high on Z = back_t)
        // Shuttle rides smoothly between X = 96.35 and X = 195.65 without tilting!
        translate([shuttle_rail_l - 2.2, 62.0, back_t - eps])
            cube([2.2, sc_h - ch_inset - 62.0, 1.4]);
        translate([shuttle_rail_r, 62.0, back_t - eps])
            cube([2.2, sc_h - ch_inset - 62.0, 1.4]);

        // Gentle bottom rest bumper at Y = 18 mm so dropped U-Shuttle parks cleanly
        translate([u_cx - 18.0, 12.0, back_t - eps])
            cube([36.0, 3.0, 2.0]);
    }
}

// ============================================================================
// 2. INTERNAL MOMENTARY U-SHUTTLE (Prints flat on Z = 0, zero supports!)
// ============================================================================
// Pure open-top concave U-cradle (R = 40 mm centerline, R_inner = 42.2 mm).
// Zero inner island -> drops straight DOWN away from filament, can NEVER jam!
module sidecar_shuttle() {
    arm_top_y   = 52.0;  // Local Y of top arm tips (meets Y = 190 top wall when lifted)
    u_cy_local  = 52.0;  // Center of R = 42.2 mm semi-circle at top of shuttle
    r_inner     = u_r + 2.2; // 42.2 mm (matches outer edge of 4.4 mm IN & OUT bores!)
    r_outer     = r_inner + 4.4; // 46.6 mm outer U-cup wall
    w_half      = shuttle_w / 2; // 49.0 mm (local X = -49 .. +49)

    difference() {
        union() {
            // Concave U-cradle body (local X = -49..+49, Y = 0..52)
            linear_extrude(height = shuttle_t) {
                difference() {
                    // Outer rounded U-silhouette + vertical guide wings
                    union() {
                        hull() {
                            translate([0, u_cy_local]) circle(r = r_outer);
                            translate([-w_half + 4.0, 4.0]) circle(r = 4.0);
                            translate([w_half - 4.0, 4.0]) circle(r = 4.0);
                        }
                        // Upper guide ears reaching to local Y = arm_top_y
                        translate([-w_half, u_cy_local - 12.0]) square([10.0, 12.0]);
                        translate([w_half - 10.0, u_cy_local - 12.0]) square([10.0, 12.0]);
                    }
                    // Smooth R = 42.2 mm open-top semi-circular U-track cutout
                    translate([0, u_cy_local]) circle(r = r_inner);
                    translate([-r_inner, u_cy_local]) square([2 * r_inner, 20.0]);
                }
            }
        }

        // 2x 6x2 mm Coupling Magnet sockets on FRONT face (Z = shuttle_t, facing lid!)
        // Local X = -10, +10 (maps to body X = 136, 156)
        for (mx = [-10.0, 10.0]) {
            translate([mx, 5.2, shuttle_t - mag_h])
                cylinder(d = mag_d, h = mag_h + 0.5);
        }

        // 2x 6x2 mm Optional Bottom Gravity-Weight Magnet pockets on BACK face (Z = 0)
        for (mx = [-22.0, 22.0]) {
            translate([mx, 5.5, -0.2])
                cylinder(d = mag_d, h = mag_h + 0.2);
        }

        // 2x 6x2 mm Repelling Kick-Magnet sockets on TOP flat tips of left & right arms
        // (Local X = -44.0 & +44.0 -> matches body mag_kick_x = 102.0 & 190.0!)
        for (mx = [-(w_half - 5.0), (w_half - 5.0)]) {
            translate([mx, arm_top_y + eps, shuttle_t / 2])
                rotate([90, 0, 0])
                    cylinder(d = mag_d, h = mag_h + eps);
        }
    }
}

// ============================================================================
// 3. EXTERNAL MAGNETIC THUMB SLIDER (Prints flat on Z = 0, zero supports!)
// ============================================================================
module sidecar_slider() {
    sw = 34.0;
    sh = 20.0;
    st = 6.2;

    difference() {
        union() {
            // Rounded ergonomic thumb puck
            linear_extrude(height = st)
                hull() {
                    for (sx = [-sw/2 + 5.0, sw/2 - 5.0], sy = [-sh/2 + 5.0, sh/2 - 5.0])
                        translate([sx, sy]) circle(r = 5.0);
                }
            // 3 tactile horizontal thumb grip ribs on top face (Z = st)
            for (gy = [-4.5, 0, 4.5]) {
                translate([-10.0, gy - 0.7, st - eps])
                    cube([20.0, 1.4, 1.0]);
            }
        }
        // 2x 6x2 mm Coupling Magnet sockets on bottom face (Z = 0, facing lid!)
        // Exact same 20 mm spacing (-10, +10) as Internal U-Shuttle!
        for (mx = [-10.0, 10.0]) {
            translate([mx, 0, -0.2])
                cylinder(d = mag_d, h = mag_h + 0.2);
        }
    }
}

// ============================================================================
// 4. FLEX-TAB SNAP-FIT SIDE COVER (Prints flat on Z = 0, zero supports!)
// ============================================================================
module sidecar_lid() {
    skirt_h = 5.0;
    tol     = 0.55;
    wall_t  = 1.8;
    lw      = sc_l + 2 * (wall_t + tol);
    lh      = sc_h + 2 * (wall_t + tol);
    kerf_w  = 1.4;

    // Exterior recessed slider track on Z = 0 face (ZERO holes — 100% airtight!)
    // When lid flips 180 deg around Y onto body, body X = u_cx (146) maps to lid X = lw - (u_cx + wall_t + tol)!
    lid_track_x = lw - (u_cx + wall_t + tol);
    track_w     = 35.5;
    track_y0    = 14.0;
    track_y1    = 152.0;

    union() {
        difference() {
            linear_extrude(height = lid_t + skirt_h)
                asym_rounded_rect_2d(lw, lh, sc_r_bot + wall_t + tol, sc_r_top + wall_t + tol);
            translate([wall_t, wall_t, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    asym_rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, sc_r_bot + tol, sc_r_top + tol);

            // Clearances on TOP skirt for both top-rear PC4-M10 bosses (mirrored around Y when mounted!)
            for (px = [in_port_x, out_port_x]) {
                lid_px = lw - (px + wall_t + tol);
                translate([lid_px - 8.5, lh - wall_t - 2.0, lid_t - 0.5])
                    cube([17.0, wall_t + 4.0, skirt_h + 2.0]);
            }

            // Vertical flex-relief kerf slots flanking all 4 snap-latch tabs
            for (sx = snap_x_positions) {
                // Note: body snap_x_positions map to mirrored X on lid
                tab_x0 = lw - (sx + snap_w + wall_t + tol);
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6]) {
                    translate([kx, -1.0, lid_t + 0.4])
                        cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                    translate([kx, lh - wall_t - 1.0, lid_t + 0.4])
                        cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
                }
            }

            // Shallow 0.6 mm exterior guide track for Magnetic Thumb Slider (leaves 1.8 mm airtight wall!)
            translate([lid_track_x - track_w/2, track_y0, -0.1])
                linear_extrude(height = 0.7)
                    hull() {
                        translate([6.0, 6.0]) circle(r = 6.0);
                        translate([track_w - 6.0, 6.0]) circle(r = 6.0);
                        translate([6.0, track_y1 - track_y0 - 6.0]) circle(r = 6.0);
                        translate([track_w - 6.0, track_y1 - track_y0 - 6.0]) circle(r = 6.0);
                    }

            // Right-side-up flush-debossed labels on Z = 0 exterior face (mirror([1,0,0])!)
            translate([lw * 0.72, lh * 0.56, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 6.8, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lw * 0.72, lh * 0.48, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SIDECAR v2.0", size = 4.0, halign = "center", valign = "center");

            // Track direction labels ("LOAD" at top, "BUFFER" at bottom)
            translate([lid_track_x, track_y1 + 8.0, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("HOLD TO LOAD", size = 3.6, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lid_track_x, track_y0 - 6.5, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("BUFFER", size = 3.4, halign = "center", valign = "center");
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
// 5. ASSEMBLED CUTAWAY PREVIEW (Set part="assembled" & load_pos=1.0 or 0.0)
// ============================================================================
module sidecar_assembled() {
    total_z  = back_t + chamber_d;
    wall_t   = 1.8;
    tol      = 0.55;
    lw       = sc_l + 2 * (wall_t + tol);
    shuttle_y_min = 16.0;
    shuttle_y_max = sc_h - 8.0 - 52.0; // 138.0 mm (top tips meet Y = 190 top wall!)
    sy = shuttle_y_min + max(0, min(1, load_pos)) * (shuttle_y_max - shuttle_y_min);

    // 1. Body (dark charcoal)
    color([0.28, 0.32, 0.36]) sidecar_body();

    // 2. Internal U-Shuttle riding inside the 6.0 mm chamber (teal)
    color([0.12, 0.72, 0.65])
        translate([u_cx, sy, back_t + 0.5])
            sidecar_shuttle();

    // 3. Simulated 1.75 mm filament path (bright orange)
    color([1.0, 0.42, 0.05])
        translate([0, 0, back_t + chamber_d / 2]) {
            if (load_pos >= 0.7) {
                // LOAD PATH: glides smoothly around R = 40 mm U-Shuttle from IN to OUT!
                translate([in_port_x, sc_h - 8.0, 0]) rotate([-90, 0, 0]) cylinder(d = 2.0, h = 24.0);
                translate([out_port_x, sc_h - 8.0, 0]) rotate([-90, 0, 0]) cylinder(d = 2.0, h = 24.0);
                translate([u_cx, sc_h - 8.0, 0])
                    rotate([0, 0, 180])
                        rotate_extrude(angle = 180)
                            translate([u_r, 0, 0]) circle(d = 2.0);
            } else {
                // BUFFER PATH: giant 450 mm retraction loop down into the open chamber!
                translate([in_port_x, 65.0, 0]) rotate([-90, 0, 0]) cylinder(d = 2.0, h = sc_h - 65.0 + 16.0);
                translate([out_port_x, 65.0, 0]) rotate([-90, 0, 0]) cylinder(d = 2.0, h = sc_h - 65.0 + 16.0);
                translate([u_cx, 65.0, 0])
                    rotate([0, 0, 180])
                        rotate_extrude(angle = 180)
                            translate([u_r, 0, 0]) circle(d = 2.0);
            }
        }

    // 4. Translucent snapped-on Lid (flipped 180 deg around Y onto body)
    color([0.85, 0.92, 0.96, 0.30])
        translate([lw - (wall_t + tol), -(wall_t + tol), total_z + lid_t])
            rotate([0, 180, 0])
                sidecar_lid();

    // 5. External Magnetic Thumb Slider riding outside the lid (slate blue)
    color([0.20, 0.24, 0.30])
        translate([u_cx, sy + 5.2, total_z + lid_t - 0.6])
            sidecar_slider();
}

// ============================================================================
// PART SELECTOR
// ============================================================================
if (part == "body") {
    sidecar_body();
} else if (part == "lid") {
    sidecar_lid();
} else if (part == "shuttle") {
    sidecar_shuttle();
} else if (part == "slider") {
    sidecar_slider();
} else if (part == "assembled") {
    sidecar_assembled();
} else {
    sidecar_body();
    translate([0, sc_h + 22.0, 0]) sidecar_lid();
    translate([sc_l + 65.0, 10.0, 0]) sidecar_shuttle();
    translate([sc_l + 65.0, 95.0, 0]) sidecar_slider();
}
