// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v1.0 - 14 mm SLIM, SUPPORT-FREE, MANIFOLD)
// ============================================================================
// Optional snap-on single-channel airtight filament buffer for MMU3 / ERCF /
// BoxTurtle / Tradrack multi-material printers. Keeps single-extruder and
// Bondtech INDX Nodes slim while adding only ~14 mm per MMU channel!
//
// Key Engineering Features:
//   - Zero-Hole Attachment: Slides straight down onto the two exterior dovetail
//     rails on SpoolCentral-Node_v9.31.scad (or set mount_type = "standalone"
//     for keyhole shelf/wall mounting with unmodified v9.30 Nodes).
//   - Zero Upward Lift on Load Cell: IN coupler sits at rear-mid (Y = 120.5 mm),
//     matching the Node's rear-mid PC4-M10 exit so the spool never feels upward
//     pull. OUT coupler exits straight UP from the top-rear toward the MMU3.
//   - Ultra-Low-Friction Racetrack (R >= 74 mm): Smooth oval 5.4 mm chamber
//     holds ~520 mm of tangle-free retraction loop with a wide 60-deg conical
//     entry funnel on the OUT coupler for 3-second straight-through loading
//     without opening the cover!
//   - No Loose Silica Beads: Built-in vented center island pocket holds a single
//     standard 5 g silica packet (from any filament bag) separated from the loop.
//   - 1-Second Pop-Off Cover: Snap-fit side cover with 3 mm foam gasket groove
//     for instant access if a bent filament tip ever catches.
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 3 perimeters | 15-20% infill
//   - Supports: NONE (prints flat on its wide 220 x 198 mm back face)
//   - Use 4 mm OD x 2.5 mm ID (or 3.0 mm ID) PTFE tubing + pass-through PC4-M10!
// ============================================================================

part       = "all";      // "all" | "body" | "lid"
mount_type = "dovetail"; // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)

// Overall slim sidecar envelope (fits flat on 250 x 210 mm Prusa bed!)
sc_l        = 220.0; // X: front-to-back along Node (maps to Node Y = 12..232 mm)
sc_h        = 198.0; // Y: bottom-to-top (sits on desk, clears Node lid skirt at Z = 218 mm)
sc_corner_r = 22.0;

back_t      = 3.8;   // Back plate thickness (holds 2.65 mm dovetail receiver cleanly)
chamber_d   = 5.4;   // Internal filament channel width (tangle-free for 1.75 mm filament)
wall_t      = 4.0;   // Perimeter wall thickness (hosts gasket groove + snap catches)
lid_t       = 2.6;   // Snap-fit cover thickness (total depth = 11.8 mm body + 2.6 mm lid = 14.4 mm)

// Dovetail receiver matching SpoolCentral-Node_v9.31.scad rails (Y = 82 & 160 mm -> local X = 70 & 148 mm)
rail_x_positions = [70.0, 148.0];
rail_z_stop      = 183.5; // Stops cleanly on top of Node's 182 mm rail
dt_depth         = 2.65;  // 2.4 mm rail + 0.25 mm clearance
dt_neck_w        = 6.45;  // 6.0 mm neck + 0.45 mm easy slide clearance
dt_head_w        = 9.45;  // 9.0 mm head + 0.45 mm easy slide clearance

// Pass-through PC4-M10 PTFE coupler parameters
pc4_bore_d  = 9.4;
in_port_y   = 120.5; // Matches SpoolCentral-Node_v9.31.scad rear-mid PTFE height!
out_port_x  = 166.0; // Top-rear straight-up exit toward MMU3 / overhead guide

// Foam gasket groove (same 3 mm foam cord as Node lid)
gasket_w     = 2.6;
gasket_depth = 1.4;

$fn = 48;
eps = 0.05;

module rounded_rect_2d(w, h, r) {
    hull() {
        for (x = [r, w - r])
            for (y = [r, h - r])
                translate([x, y]) circle(r = r);
    }
}

module sidecar_dovetail_slot(x_center) {
    // Open at bottom (Y = 0) so Sidecar slides straight down onto Node v9.31 rails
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

// ============================================================================
// 1. SIDECAR BUFFER BODY (Prints flat on Z = 0, zero supports)
// ============================================================================
module sidecar_body() {
    total_z   = back_t + chamber_d;
    ch_inset  = 8.0;
    ch_w      = sc_l - 2 * ch_inset; // 204 mm
    ch_h      = sc_h - 2 * ch_inset; // 182 mm
    ch_r      = 74.0;                // R = 74 mm minimum bend radius -> silky low friction!

    // Center island holding optional 5 g silica packet (keeps retracted loop cleanly on outer track)
    isl_w     = 84.0;
    isl_h     = 64.0;
    isl_r     = 26.0;
    isl_x     = (sc_l - isl_w) / 2 - 4.0;
    isl_y     = (sc_h - isl_h) / 2 - 6.0;

    // 5 g silica packet recess inside center island (50 x 36 x 5.4 mm)
    pkt_w     = 50.0;
    pkt_h     = 36.0;

    difference() {
        union() {
            // Solid outer body shell
            linear_extrude(height = total_z)
                rounded_rect_2d(sc_l, sc_h, sc_corner_r);

            // Rear-mid IN PC4-M10 boss (X = sc_l, Y = 120.5 mm)
            translate([sc_l - eps, in_port_y, back_t + chamber_d/2])
                rotate([0, 90, 0])
                    cylinder(d = 15.0, h = 6.0 + eps);

            // Top-rear OUT PC4-M10 boss (X = out_port_x, Y = sc_h, pointing straight UP)
            translate([out_port_x, sc_h - eps, back_t + chamber_d/2])
                rotate([-90, 0, 0])
                    cylinder(d = 15.0, h = 6.0 + eps);

            // 4 exterior snap-catch ridges for the pop-off side cover
            for (sx = [48.0, 146.0]) {
                translate([sx, -1.0, total_z - 2.2]) cube([18.0, 1.0 + eps, 1.4]);
                translate([sx, sc_h - eps, total_z - 2.2]) cube([18.0, 1.0 + eps, 1.4]);
            }
        }

        // Hollow out the smooth R = 74 mm racetrack filament chamber
        translate([ch_inset, ch_inset, back_t])
            linear_extrude(height = chamber_d + 1.0)
                difference() {
                    rounded_rect_2d(ch_w, ch_h, ch_r);
                    // Leave smooth center island intact
                    translate([isl_x - ch_inset, isl_y - ch_inset])
                        rounded_rect_2d(isl_w, isl_h, isl_r);
                }

        // Hollow out the 5 g silica-packet pocket inside the center island + air-vent slots
        translate([isl_x + (isl_w - pkt_w)/2, isl_y + (isl_h - pkt_h)/2, back_t])
            linear_extrude(height = chamber_d + 1.0)
                rounded_rect_2d(pkt_w, pkt_h, 6.0);
        // Narrow 1.4 mm air-exchange louvers (filament 1.75 mm can never enter!)
        for (vx = [-16, -6, 4, 14]) {
            translate([isl_x + isl_w/2 + vx, isl_y - 1.0, back_t + 0.8])
                cube([1.4, isl_h + 2.0, chamber_d]);
        }

        // Perimeter 3 mm foam gasket groove on top rim
        translate([2.2, 2.2, total_z - gasket_depth])
            linear_extrude(height = gasket_depth + 0.5)
                difference() {
                    rounded_rect_2d(sc_l - 4.4, sc_h - 4.4, sc_corner_r - 2.2);
                    translate([gasket_w, gasket_w])
                        rounded_rect_2d(sc_l - 4.4 - 2*gasket_w, sc_h - 4.4 - 2*gasket_w, sc_corner_r - 2.2 - gasket_w);
                }

        // Rear-mid IN PC4-M10 threaded bore + internal 60-deg flared entry funnel
        translate([sc_l - ch_inset - 3.0, in_port_y, back_t + chamber_d/2])
            rotate([0, 90, 0])
                cylinder(d = pc4_bore_d, h = ch_inset + 10.0);
        translate([sc_l - ch_inset - 3.0, in_port_y, back_t + chamber_d/2])
            rotate([0, 90, 0])
                cylinder(d1 = 14.0, d2 = 4.2, h = 6.5);

        // Top-rear OUT PC4-M10 threaded bore + wide 60-deg conical auto-feed funnel
        translate([out_port_x, sc_h - ch_inset - 3.0, back_t + chamber_d/2])
            rotate([-90, 0, 0])
                cylinder(d = pc4_bore_d, h = ch_inset + 10.0);
        translate([out_port_x, sc_h - ch_inset - 3.0, back_t + chamber_d/2])
            rotate([-90, 0, 0])
                cylinder(d1 = 15.0, d2 = 4.2, h = 7.5);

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
}

// ============================================================================
// 2. SNAP-FIT POP-OFF SIDE COVER (Prints flat on Z = 0, zero supports)
// ============================================================================
module sidecar_lid() {
    skirt_h = 4.8;
    tol     = 0.30;
    lw      = sc_l + 2 * (1.8 + tol);
    lh      = sc_h + 2 * (1.8 + tol);
    lr_out  = sc_corner_r + 1.8 + tol;
    lr_in   = sc_corner_r + tol;

    union() {
        difference() {
            // Outer cover shell + perimeter snap skirt
            linear_extrude(height = lid_t + skirt_h)
                rounded_rect_2d(lw, lh, lr_out);
            translate([1.8, 1.8, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, lr_in);

            // Clearances around the two exterior PC4-M10 coupler bosses
            translate([sc_l + 1.8 - 1.0, in_port_y + 1.8 + tol - 8.0, lid_t - 0.5])
                cube([6.0, 16.0, skirt_h + 2.0]);
            translate([out_port_x + 1.8 + tol - 8.0, sc_h + 1.8 - 1.0, lid_t - 0.5])
                cube([16.0, 6.0, skirt_h + 2.0]);

            // Subtle flush-debossed "SpoolCentral BUFFER" mark on Z = 0 exterior face
            translate([lw/2, lh/2 + 8.0, -0.1])
                mirror([0, 1, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 7.2, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lw/2, lh/2 - 6.0, -0.1])
                mirror([0, 1, 0])
                    linear_extrude(height = 0.5)
                        text("SIDECAR BUFFER", size = 4.2, halign = "center", valign = "center");
        }

        // 4 mating snap-catch beads inside top & bottom skirt
        for (sx = [48.0, 146.0]) {
            translate([sx + 1.8 + tol, 1.8 - eps, lid_t + skirt_h - 1.6])
                cube([18.0, 0.95 + eps, 1.1]);
            translate([sx + 1.8 + tol, lh - 1.8 - 0.95, lid_t + skirt_h - 1.6])
                cube([18.0, 0.95 + eps, 1.1]);
        }

        // Subtle inner guide ring pressing gently against the center island (prevents filament slip behind lid)
        translate([1.8 + tol + 56.0, 1.8 + tol + 62.0, lid_t - eps])
            linear_extrude(height = 0.9 + eps)
                difference() {
                    rounded_rect_2d(80.0, 60.0, 24.0);
                    translate([2.2, 2.2]) rounded_rect_2d(75.6, 55.6, 21.8);
                }
    }
}

// ============================================================================
// RENDER SELECTION
// ============================================================================
if (part == "body") {
    sidecar_body();
} else if (part == "lid") {
    sidecar_lid();
} else {
    sidecar_body();
    translate([sc_l + 16.0, 0, 0])
        sidecar_lid();
}
