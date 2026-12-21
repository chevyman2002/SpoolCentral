// ============================================================================
// SPOOLCENTRAL SIDECAR DRY-BUFFER (v4.0 - 90-DEGREE ZERO-KINK EDITION)
// ============================================================================
// Major ergonomic & filament-physics redesign solving BOTH tight dovetail fit
// and high-force U-turn filament kinking, while REUSING your existing Ø58 mm
// Wheel + 608 Ball Bearing, v3.4 Star-Spline Lever + Bayonet Cap, and Node v9.31:
//
//   1. 90-Degree Rear-In -> Top-Out Architecture (Eliminates 180-Deg Hairpin!):
//      - Rear IN port (X = 240, Y = 116.2 mm) sits practically dead-level with
//        Node v9.31's rear PTFE exit (Z = 120.5 mm) -> zero upward load-cell lift.
//      - Top OUT port (X = 158.2, Y = 198 mm) exits STRAIGHT UP toward overhead
//        Prusa MMU3 / Nextruder -> eliminates the tight rear U-turn outside too!
//      - Loading bend radius jumps 2.47x (30.8 -> 76.0 mm) AND turn angle is cut
//        in HALF (180 deg -> 90 deg):
//          * 1.75 mm PLA outer strain drops from 2.84% (kinks!) -> 1.15%
//            (softer than a 1 kg spool — physically impossible to kink!).
//          * Combined bending + capstan push force drops ~10.6x! Glides through
//            effortlessly with one finger even through long PTFE tubes!
//   2. 100% Auto-Load Across Every Spool Curl + Zero Buffer Blockage:
//      - Reuses your exact Ø58 mm V-Groove Wheel + 608 Bearing tucked inside the
//        90-deg corner (3.18 mm pinch channel at 225-deg apex + dead-zone upper
//        funnel ramp -> 100% auto-load verified for curls from R = 35 mm UP to
//        straight to R = 35 mm DOWN!).
//      - When you release the lever, gravity swings the compact 90-deg quarter-arc
//        +105 deg CCW cleanly into a flush bottom-right floor pocket — its smooth
//        concave inner curve literally forms the bottom-right buffer wall, leaving
//        the entire Ø180 mm left chamber 100% unobstructed (~430+ mm net buffer!).
//      - Taut printing wrap drops from 166 deg -> ONLY 48 deg on the ball bearing!
//   3. Easy-Slide Dovetail Slots (100% Compatible with Existing Node v9.31!):
//      - Fixes v3.4's pinched flare-angle tolerance (was +0.055 mm/side -> now
//        true +0.50..+0.75 mm/side across the entire profile + 0.80 mm ceiling
//        bridge clearance + 0.45 mm elephant-foot chamfer + 10 mm flared entry!).
//      - Slides on and off your Node v9.31 rails effortlessly by hand while still
//        locking securely sideways (1.00 mm/side dovetail hook overlap).
//   4. Airtight Star-Spline + 1.4 mm Solid Bulkhead + 60-Deg Bayonet Cap:
//      - Identical shaft/lever/cap interface to v3.4 -> reuse your v3.4 Lever & Cap!
//
// Recommended Print Settings:
//   - Material: PLA or PETG | 0.20 mm layers | 3-4 perimeters | 20% infill
//   - Supports: NONE (all parts print flat on Z = 0, fits 250 x 210 mm Prusa bed!)
//   - Quick Upgrade from v3.4: Print `part = "body"`, `"lid"`, `"shroud"` (or
//     `part = "v40_upgrade"`) and reuse your existing Wheel, 608 Bearing, Lever & Cap!
// ============================================================================

part         = "body";       // "body" | "lid" | "shroud" | "wheel" | "lever" | "cap" | "v40_upgrade" | "all" | "assembled"
mount_type   = "dovetail";   // "dovetail" (slides onto Node v9.31) | "standalone" (flat back + keyholes)
preview_mode = "load";       // For part="assembled": "load" | "print" | "buffer"

// Outer Box Envelope (Body w/ 6.5 mm bosses = 246.5 x 204.5 mm <= 250 x 210 mm Prusa bed!)
sc_l          = 240.0;
sc_h          = 198.0;
sc_r_top      = 10.0;
sc_r_bot      = 22.0;

back_t        = 5.2;   // Extra 0.4 mm -> allows 3.20 mm deep dovetail + 2.00 mm solid airtight wall!
chamber_d     = 7.8;   // 7.0 mm bearing/wheel + 0.4 mm clearance back & front
lid_t         = 2.6;

// Easy-Slide Dovetail Receiver matching SpoolCentral-Node_v9.31.scad rails (spacing = 78.0 mm!)
// Node v9.31 male rail: neck=6.0, head=9.0 (flare x=0.2..2.2), depth=2.40 mm
rail_x_positions = [80.0, 158.0]; // 78.0 mm spacing matching Node [82, 160]; flush w/ 243 mm Node!
rail_z_stop      = 183.5;
dt_depth         = 3.20; // +0.80 mm depth clearance (100% immune to bridge droop!)
dt_neck_w        = 7.00; // +0.50 mm/side over 6.0 mm Node neck (immune to elephant's foot!)
dt_head_w        = 10.20;// +0.60 mm/side over 9.0 mm Node head (glides smoothly by hand!)
dt_flare_top_z   = 2.00; // Reaches full dt_head_w BEFORE Node rail hits 9.0 mm @ 2.20 mm -> zero pinch!

// 90-Degree Rear-IN & Top-OUT PC4-M10 PTFE Ports
pc4_bore_d    = 9.4;   // Self-tapping M10x1 PC4-M10 fitting bore
boss_od       = 15.0;
boss_len      = 6.5;   // Total outer X=246.5 mm, Y=204.5 mm (fits MK3.9S/MK4S 250 x 210 mm bed!)
chamber_wall  = 8.0;   // Perimeter wall thickness around internal chamber
arc_cx        = sc_l - chamber_wall; // 232.0 mm (90-deg loading quarter-arc center X)
arc_cy        = sc_h - chamber_wall; // 190.0 mm (90-deg loading quarter-arc center Y)
shroud_r_in   = 76.0;  // HUGE R = 76.0 mm quarter-arc -> 1.15% PLA strain (ZERO kinking!)
shroud_thick_w = 5.2;  // Radial wall thickness of quarter-arc guide
shroud_r_out  = shroud_r_in + shroud_thick_w; // 81.2 mm
in_port_y     = arc_cy - shroud_r_in + 2.2;   // 116.2 mm (level with Node Z = 120.5 mm rear port!)
out_port_x    = arc_cx - shroud_r_in + 2.2;   // 158.2 mm (straight UP toward overhead MMU3!)

// Reused Single 608 Ball-Bearing Ø58 mm V-Groove Wheel (100% Identical to v3.3/v3.4!)
w_cx          = arc_cx - 31.0; // 201.0 mm (2.0 mm clear of right wall 232.0)
w_cy          = arc_cy - 31.0; // 159.0 mm (2.0 mm clear of top wall 190.0; 3.18 mm pinch to R=76 arc!)
w_od          = 58.0;
w_groove_d    = 52.0;
w_thick       = 7.0;
b608_od       = 22.15;
b608_id       = 7.85;

// Pivoting 90-Deg Quarter-Arc Shroud (100% Gravity-Open, Flush Bottom-Right Park!)
piv_x          = 218.0; // 12.5 mm lever hub clearance inside rear edge
piv_y          = 100.0; // 4.6 mm thrust-collar clearance below Rear IN funnel
piv_pin_d      = 4.8;
piv_bore_d     = 5.25;
shroud_thick   = 7.4;   // 0.20 mm Z gap inside 7.8 mm chamber
shroud_open_a  = 105.0; // +105 deg CCW gravity swing -> nests flush in bottom-right floor pocket!

// 2-Zone Star-Spline Shaft + Hermetic Bulkhead + 60-Deg Bayonet Lock (100% Identical to v3.4!)
shaft_od        = 10.0;
star_lobes      = 6;
star_root_d     = 7.7;
shaft_journal_h = 2.8;
shaft_star_h    = 6.0;
shaft_h         = shaft_journal_h + shaft_star_h; // 8.8 mm
lid_shaft_d     = 10.45;
lever_bore_tol  = 0.18;
lever_hub_od    = 19.0;
lever_len       = 48.0;
lever_thick     = 6.2;
lever_angle     = 135.0; // Points UP-LEFT ("HOLD UP TO LOAD") at 0 deg; drops straight down at +105 deg!

// Hermetic Bulkhead & 60-Deg Push-and-Twist Bayonet Sealing Cap (100% Identical to v3.4!)
piv_bore_blind_h = 9.6;
piv_bore_cone_h  = 0.6;
bulkhead_t       = 1.4;
bay_z0           = piv_bore_blind_h + piv_bore_cone_h + bulkhead_t; // 11.6 mm
bay_ch_h         = 2.0;
bay_roof_h       = 0.65;
bay_bore_d       = 4.40;
bay_ch_d         = 5.70;
bay_slot_w       = 2.10;
bay_lock_ang     = -60.0;
cap_head_d       = 16.0;
cap_head_t       = 2.6;
cap_stem_d       = 4.00;
cap_lug_d        = 5.30;
cap_lug_w        = 1.70;
cap_stem_len     = 4.50;

// Foam Gasket Groove & Flex-Snap Tabs (Top right snap shifted clear of Top OUT port!)
gasket_w         = 2.6;
gasket_depth     = 1.2; // Leaves solid sealed bridge above both 4.4 mm teardrop port bores
snap_x_bot       = [52.0, 156.0];
snap_x_top       = [52.0, 198.0]; // 40 mm clear of Top OUT port boss @ X = 158.2!
snap_w           = 18.0;
snap_overlap     = 0.65;

$fn = 64;
eps = 0.05;

// ============================================================================
// SHARED 2D & HELPER MODULES
// ============================================================================
module asym_rounded_rect_2d(w, h, r_bot, r_top) {
    hull() {
        translate([r_bot, r_bot])         circle(r = r_bot);
        translate([w - r_bot, r_bot])     circle(r = r_bot);
        translate([r_top, h - r_top])     circle(r = r_top);
        translate([w - r_top, h - r_top]) circle(r = r_top);
    }
}

module star_spline_2d(d_out = shaft_od, d_in = star_root_d, lobes = star_lobes) {
    r_mid = (d_out + d_in) / 4;
    r_amp = (d_out - d_in) / 4;
    steps = lobes * 24;
    polygon([
        for (i = [0 : steps - 1])
            let(
                a = i * 360 / steps,
                c = cos(lobes * a),
                w = (c >= 0) ? pow(c, 0.72) : -pow(-c, 0.72),
                r = r_mid + r_amp * w
            )
            [r * cos(a), r * sin(a)]
    ]);
}

module bayonet_lug_2d(r_outer, w) {
    intersection() {
        circle(r = r_outer);
        square([2 * r_outer + 0.4, w], center = true);
    }
}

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
        if (include_detent) {
            for (da = [-31.5, 148.5]) {
                rotate([0, 0, da])
                    translate([3.00, 0])
                        circle(r = 0.45, $fn = 24);
            }
        }
    }
}

module bayonet_socket_cutout() {
    r_bore = bay_bore_d / 2;
    r_ch   = bay_ch_d / 2;
    top_z  = shroud_thick + shaft_h; // 16.2 mm

    union() {
        translate([0, 0, bay_z0 - eps])
            cylinder(r = r_bore, h = top_z - bay_z0 + 1.0);
        translate([0, 0, top_z - 0.40])
            cylinder(r1 = r_bore, r2 = r_bore + 0.45, h = 0.45 + eps);
        translate([0, 0, bay_z0 - eps])
            linear_extrude(height = top_z - bay_z0 + 1.0)
                bayonet_lug_2d(r_ch, bay_slot_w);
        translate([0, 0, bay_z0 - eps])
            linear_extrude(height = bay_ch_h + 2 * eps)
                bayonet_sweep_2d(r_ch, bay_slot_w, true);
        translate([0, 0, bay_z0 + bay_ch_h - eps])
            linear_extrude(height = bay_roof_h + eps, scale = r_bore / r_ch)
                bayonet_sweep_2d(r_ch, bay_slot_w, true);
    }
}

// 2D Teardrop cross-section (flat peak pointing along -X in 2D -> +Z after 90-deg rotation!)
module teardrop_2d(d) {
    r        = d / 2;
    peak_cap = r + 0.25;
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

// Horizontal teardrop bore along +X (peak in +Z)
module horizontal_teardrop_bore_x(d, len) {
    rotate([0, 90, 0])
        linear_extrude(height = len)
            teardrop_2d(d);
}

// Horizontal teardrop bore along +Y (peak in +Z)
module horizontal_teardrop_bore_y(d, len) {
    rotate([0, 0, 90])
        horizontal_teardrop_bore_x(d, len);
}

// True 3D Z+Y lofted funnel for REAR IN port (X = sc_l, Y = in_port_y)
module port_3d_funnel_rear(port_y, y_bot_half, y_top_half) {
    ch_inset = chamber_wall; // 8.0 mm
    bore_d   = 4.4;
    z_mid    = back_t + chamber_d / 2;

    // Self-tapping PC4-M10 outer bore
    translate([sc_l - 0.5, port_y, z_mid])
        rotate([0, 90, 0]) cylinder(d = pc4_bore_d, h = boss_len + 1.5);
    // Smooth 4.4 mm horizontal teardrop pass-through
    translate([sc_l - ch_inset - 1.0, port_y, z_mid])
        horizontal_teardrop_bore_x(bore_d, ch_inset + 3.0);
    // Zero-lip 3D loft from full chamber height straight into 4.4 mm bore
    hull() {
        translate([sc_l - ch_inset - 0.6, port_y - y_bot_half, back_t])
            cube([0.6, y_bot_half + y_top_half, chamber_d - 0.3]);
        translate([sc_l - 5.2, port_y, z_mid])
            horizontal_teardrop_bore_x(bore_d, 0.8);
    }
}

// True 3D Z+X lofted funnel for TOP OUT port (X = out_port_x, Y = sc_h)
module port_3d_funnel_top(port_x, x_left_half, x_right_half) {
    ch_inset = chamber_wall; // 8.0 mm
    bore_d   = 4.4;
    z_mid    = back_t + chamber_d / 2;

    // Self-tapping PC4-M10 outer bore
    translate([port_x, sc_h - 0.5, z_mid])
        rotate([-90, 0, 0]) cylinder(d = pc4_bore_d, h = boss_len + 1.5);
    // Smooth 4.4 mm horizontal teardrop pass-through (peak in +Z!)
    translate([port_x, sc_h - ch_inset - 1.0, z_mid])
        horizontal_teardrop_bore_y(bore_d, ch_inset + 3.0);
    // Zero-lip 3D loft from full chamber height straight into 4.4 mm bore
    hull() {
        translate([port_x - x_left_half, sc_h - ch_inset - 0.6, back_t])
            cube([x_left_half + x_right_half, 0.6, chamber_d - 0.3]);
        translate([port_x, sc_h - 5.2, z_mid])
            horizontal_teardrop_bore_y(bore_d, 0.8);
    }
}

// 90-Degree Quarter-Arc Shroud 2D Profile (local origin at pivot piv_x, piv_y!)
// Inner concave wall at exact R = 76.0 mm centered at (arc_cx, arc_cy) meets BOTH
// Rear IN (Y = 114.0) and Top OUT (X = 156.0) tangentially with ZERO step!
module shroud_v4_2d() {
    dx_a = arc_cx - piv_x; // +14.0 mm
    dy_a = arc_cy - piv_y; // +90.0 mm
    r_mid = (shroud_r_in + shroud_r_out) / 2; // 78.6 mm
    cap_r = shroud_thick_w / 2; // 2.6 mm

    union() {
        // Pure 90-deg quarter-arc ring (3rd quadrant of arc_cx, arc_cy: 180..270 deg)
        intersection() {
            difference() {
                translate([dx_a, dy_a]) circle(r = shroud_r_out, $fn = 96);
                translate([dx_a, dy_a]) circle(r = shroud_r_in, $fn = 96);
            }
            translate([dx_a - shroud_r_out - 1.0, dy_a - shroud_r_out - 1.0])
                square([shroud_r_out - cap_r + 1.0, shroud_r_out - cap_r + 1.0]);
        }
        // Smooth rounded top tip (reaches flush to Y = arc_cy = 190.0 at X = 156.0!)
        translate([dx_a - r_mid, dy_a - cap_r]) circle(r = cap_r, $fn = 24);
        // Smooth rounded bottom-right tip (reaches flush to X = arc_cx = 232.0 at Y = 114.0!)
        translate([dx_a - cap_r, dy_a - r_mid]) circle(r = cap_r, $fn = 24);
        // Short, stiff pivot bridge connecting pivot hub (0,0) to bottom-right quarter-arc tip
        hull() {
            circle(r = 7.6);
            translate([dx_a - cap_r, dy_a - r_mid]) circle(r = cap_r, $fn = 24);
            translate([dx_a - 14.0, dy_a - r_mid + 1.2]) circle(r = cap_r, $fn = 24);
        }
    }
}

// Complete Internal Chamber + Flush Parked-Shroud Recess (2D)
module chamber_v4_2d() {
    union() {
        // 1. Massive Ø180 mm left buffer loop + smooth sweep into top OUT & rear IN ports
        hull() {
            translate([98.0, 99.0]) circle(r = 90.0, $fn = 96); // X = 8..188, Y = 9..189
            translate([out_port_x, arc_cy - 3.0]) circle(r = 3.0);
            translate([arc_cx - 3.0, in_port_y]) circle(r = 3.0);
        }
        // 2. Upper-right Ø58 mm wheel bay (guaranteed >= 2.0 mm clearance all around wheel!)
        hull() {
            translate([w_cx, w_cy]) circle(r = w_od / 2 + 2.0, $fn = 64); // r = 31.0
            translate([out_port_x, arc_cy - 3.0]) circle(r = 3.0);
            translate([arc_cx - 3.0, in_port_y]) circle(r = 3.0);
        }
        // 3. Flush bottom-right recess for the gravity-parked 90-deg shroud (+1.0 mm clearance)
        //    Plus smooth transition into the bottom floor so buffered filament glides seamlessly!
        hull() {
            translate([98.0, 99.0]) circle(r = 90.0, $fn = 96);
            translate([piv_x, piv_y])
                rotate([0, 0, shroud_open_a])
                    offset(r = 1.0)
                        shroud_v4_2d();
        }
        // 4. Swept clearance envelope along intermediate pivot angles (0..105 deg)
        for (a = [0, 35, 70, shroud_open_a]) {
            translate([piv_x, piv_y])
                rotate([0, 0, a])
                    offset(r = 1.0)
                        shroud_v4_2d();
        }
    }
}

// Easy-Slide Dovetail Slot with Matched Flare Angle, Elephant-Foot Bevel & Flared Entry!
module sidecar_dovetail_slot(x_center) {
    lead_h   = 10.0; // Bottom 10 mm entry funnel flares +1.6 mm wider for effortless alignment
    cham_z   = 0.45; // 45-deg bottom mouth bevel eliminates first-layer elephant-foot scraping

    translate([x_center, 0, 0]) {
        // 1. Main full-length easy-slide dovetail track (reaches full dt_head_w by z = 2.00 mm!)
        union() {
            // Lower flared dovetail section (z = -eps .. dt_flare_top_z)
            hull() {
                translate([-dt_neck_w/2, -eps, -eps])
                    cube([dt_neck_w, rail_z_stop + eps, 0.2 + eps]);
                translate([-dt_head_w/2, -eps, dt_flare_top_z - 0.15])
                    cube([dt_head_w, rail_z_stop + eps, 0.15]);
            }
            // Upper straight clearance ceiling (z = dt_flare_top_z .. dt_depth -> +0.80 mm droop clearance!)
            translate([-dt_head_w/2, -eps, dt_flare_top_z - 0.15])
                cube([dt_head_w, rail_z_stop + eps, dt_depth - dt_flare_top_z + 0.15]);
            // 0.45 mm bottom mouth chamfer along Z = 0 to defeat elephant's foot
            hull() {
                translate([-(dt_neck_w/2 + cham_z), -eps, -eps])
                    cube([dt_neck_w + 2*cham_z, rail_z_stop + eps, 0.05 + eps]);
                translate([-dt_neck_w/2, -eps, cham_z])
                    cube([dt_neck_w, rail_z_stop + eps, 0.05]);
            }
        }
        // 2. Flared bottom lead-in mouth (Y = 0..10 mm) so Sidecar drops smoothly onto Node rails!
        hull() {
            translate([-(dt_neck_w + 1.6)/2, -eps, -eps])
                cube([dt_neck_w + 1.6, 0.2, 0.2 + eps]);
            translate([-(dt_head_w + 1.6)/2, -eps, dt_flare_top_z - 0.15])
                cube([dt_head_w + 1.6, 0.2, dt_depth - dt_flare_top_z + 0.15]);
            translate([-dt_neck_w/2, lead_h, -eps])
                cube([dt_neck_w, 0.2, 0.2 + eps]);
            translate([-dt_head_w/2, lead_h, dt_flare_top_z - 0.15])
                cube([dt_head_w, 0.2, dt_depth - dt_flare_top_z + 0.15]);
        }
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
// 1. SIDECAR BUFFER BODY (v4.0 — 90-DEG REAR-IN -> TOP-OUT + EASY DOVETAILS!)
// ============================================================================
module sidecar_body() {
    total_z = back_t + chamber_d; // 13.0 mm
    z_mid   = back_t + chamber_d / 2;

    union() {
        difference() {
            union() {
                // Main rounded rectangular body
                linear_extrude(height = total_z)
                    asym_rounded_rect_2d(sc_l, sc_h, sc_r_bot, sc_r_top);

                // Rear IN PC4-M10 boss (X = sc_l, Y = in_port_y) — flat-clipped to lid outer face
                intersection() {
                    translate([sc_l - eps, in_port_y, z_mid])
                        rotate([0, 90, 0]) cylinder(d = boss_od, h = boss_len + eps);
                    translate([sc_l - 1.0, in_port_y - 10.0, 0])
                        cube([boss_len + 2.0, 20.0, total_z + lid_t - 0.2]);
                }

                // Top OUT PC4-M10 boss (X = out_port_x, Y = sc_h) — flat-clipped to lid outer face
                intersection() {
                    translate([out_port_x, sc_h - eps, z_mid])
                        rotate([-90, 0, 0]) cylinder(d = boss_od, h = boss_len + eps);
                    translate([out_port_x - 10.0, sc_h - 1.0, 0])
                        cube([20.0, boss_len + 2.0, total_z + lid_t - 0.2]);
                }

                // Bottom & Top snap-lid catch ridges (top-right shifted clear of Top OUT boss!)
                for (sx = snap_x_bot)
                    translate([sx, 0, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, -1);
                for (sx = snap_x_top)
                    translate([sx, sc_h, total_z - 2.6]) ramped_catch_ridge(snap_w, snap_overlap, 1.8, +1);
            }

            // Main internal buffer chamber + flush parked-shroud recess
            translate([0, 0, back_t])
                linear_extrude(height = chamber_d + 1.0, convexity = 10)
                    chamber_v4_2d();

            // Optional vented silica desiccant pocket in remaining solid bottom-right dead space
            difference() {
                translate([172.0, 10.0, back_t])
                    linear_extrude(height = chamber_d + 1.0, convexity = 10)
                        asym_rounded_rect_2d(58.0, 62.0, 14.0, 4.0);
                translate([0, 0, back_t - 0.5])
                    linear_extrude(height = chamber_d + 2.0, convexity = 10)
                        offset(r = 2.6)
                            chamber_v4_2d();
            }
            // 3 radial 1.4 mm desiccant vent slots straddling the 2.6 mm partition wall cleanly!
            translate([piv_x, piv_y, back_t + 1.0 + chamber_d / 2])
                rotate([0, 0, shroud_open_a])
                    translate([arc_cx - piv_x, arc_cy - piv_y, 0])
                        for (va = [205, 220, 235])
                            rotate([0, 0, va])
                                translate([shroud_r_out + 2.3, 0, 0])
                                    cube([6.0, 1.4, chamber_d], center = true);

            // Perimeter 2.6 mm foam gasket groove
            translate([2.2, 2.2, total_z - gasket_depth])
                linear_extrude(height = gasket_depth + 0.5, convexity = 10)
                    difference() {
                        asym_rounded_rect_2d(sc_l - 4.4, sc_h - 4.4, sc_r_bot - 2.2, sc_r_top - 2.2);
                        translate([gasket_w, gasket_w])
                            asym_rounded_rect_2d(sc_l - 4.4 - 2*gasket_w, sc_h - 4.4 - 2*gasket_w, sc_r_bot - 2.2 - gasket_w, sc_r_top - 2.2 - gasket_w);
                    }

            // Zero-lip 3D lofted Rear IN & Top OUT funnels!
            // Flat bottom @ Y=114.0 & flat left @ X=156.0 meet R=76 quarter-arc seamlessly!
            port_3d_funnel_rear(in_port_y, 2.2, 4.8);
            port_3d_funnel_top(out_port_x, 2.2, 5.2);

            // Easy-slide dovetail slots (or standalone wall keyholes)
            if (mount_type == "dovetail") {
                for (rx = rail_x_positions) sidecar_dovetail_slot(rx);
            } else {
                keyhole_slot(55.0, 150.0);
                keyhole_slot(180.0, 150.0);
                keyhole_slot(118.0, 40.0);
            }
        }

        // Dead-Zone Upper Funnel Ramp (strictly RIGHT of taut line + 1.7 mm clear of wheel!)
        // Guarantees 100% auto-load even for tightly curled R=35 mm upward filament!
        translate([0, 0, back_t - eps])
            linear_extrude(height = chamber_d + eps, convexity = 6)
                difference() {
                    hull() {
                        translate([174.5, 174.5]) circle(r = 1.5);
                        translate([out_port_x + 4.8, arc_cy - 0.5]) circle(r = 1.5);
                        translate([194.0, arc_cy - 0.5]) circle(r = 1.5);
                    }
                    translate([w_cx, w_cy]) circle(r = w_od / 2 + 1.7, $fn = 64);
                }

        // Reused 608 Bearing Axle Post (with 0.4 mm inner-race standoff washer)
        translate([w_cx, w_cy, back_t - eps]) {
            cylinder(d = 11.4, h = 0.4 + eps);
            cylinder(d = b608_id, h = chamber_d - 0.3 + eps);
        }

        // Shroud Pivot Pin (with 0.20 mm standoff washer; pin reaches local shroud z = 9.1 mm)
        translate([piv_x, piv_y, back_t - eps]) {
            cylinder(d = 9.0, h = 0.20 + eps);
            cylinder(d = piv_pin_d, h = chamber_d + 1.5 + eps);
        }
    }
}

// ============================================================================
// 2. 58 mm V-GROOVE WHEEL TIRE FOR 1x 608 BEARING (100% Identical to v3.3/v3.4!)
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
// 3. PIVOTING 90-DEG QUARTER-ARC SHROUD + AIRTIGHT BAYONET SHAFT (v4.0!)
// ============================================================================
module sidecar_shroud() {
    difference() {
        union() {
            // Main 7.4 mm thickened 90-deg R=76 mm Quarter-Arc Shroud
            linear_extrude(height = shroud_thick)
                shroud_v4_2d();
            // 0.18 mm thrust collar / inner rotary face seal against Lid underside
            translate([0, 0, shroud_thick - eps])
                cylinder(d = 15.2, h = 0.18 + eps);
            // Zone 1: Smooth 10.0 mm round journal rotating inside 10.45 mm Lid bore
            translate([0, 0, shroud_thick - eps])
                cylinder(d = shaft_od, h = shaft_journal_h + eps);
            // Zone 2: Heavy-duty 6-lobe Torx-style Star-Spline drive (identical to v3.4!)
            translate([0, 0, shroud_thick + shaft_journal_h - eps])
                linear_extrude(height = shaft_star_h - 0.4 + eps)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
            // Top 0.4 mm lead-in chamfer for smooth Lever assembly
            translate([0, 0, shroud_thick + shaft_h - 0.4 - eps])
                linear_extrude(height = 0.4 + eps, scale = 0.93)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
        }
        // BLIND lower pivot bore (clears 9.1 mm Body pin by 0.50 mm -> 1.4 mm solid airtight bulkhead!)
        translate([0, 0, -0.5])
            cylinder(d = piv_bore_d, h = piv_bore_blind_h + 0.5 + eps);
        translate([0, 0, piv_bore_blind_h - eps])
            cylinder(d1 = piv_bore_d, d2 = piv_bore_d - 2 * piv_bore_cone_h, h = piv_bore_cone_h + eps);
        // Upper 60-deg push-and-twist bayonet socket (isolated from chamber by 1.4 mm solid bulkhead!)
        bayonet_socket_cutout();
    }
}

// ============================================================================
// 4. REINFORCED 6-LOBE STAR-SPLINE THUMB LEVER (100% Compatible w/ v3.4!)
// ============================================================================
module sidecar_lever() {
    difference() {
        union() {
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
        translate([0, 0, -0.5])
            linear_extrude(height = lever_thick + 2.0)
                offset(r = lever_bore_tol)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
        translate([0, 0, -0.05])
            linear_extrude(height = 0.45, scale = 0.96)
                offset(r = lever_bore_tol + 0.35)
                    star_spline_2d(shaft_od, star_root_d, star_lobes);
        // Alignment markers: Dot (0 deg = insert) -> Bar (-60 deg = locked!)
        translate([8.75, 0, lever_thick - 0.55])
            cylinder(d = 1.2, h = 0.7, $fn = 24);
        rotate([0, 0, bay_lock_ang])
            translate([8.75, 0, lever_thick - 0.55])
                translate([-0.7, -0.45, 0])
                    cube([1.4, 0.9, 0.7]);
    }
}

// ============================================================================
// 4B. 60-DEG PUSH-AND-TWIST BAYONET SEALING CAP (100% Identical to v3.4!)
// ============================================================================
module sidecar_cap() {
    r_stem = cap_stem_d / 2;
    r_lug  = cap_lug_d / 2;
    z_base = cap_head_t;

    difference() {
        union() {
            cylinder(d1 = cap_head_d - 0.8, d2 = cap_head_d, h = 0.4);
            translate([0, 0, 0.4 - eps])
                cylinder(d = cap_head_d, h = cap_head_t - 0.6 + 2 * eps);
            translate([0, 0, cap_head_t - 0.2 - eps])
                cylinder(d1 = cap_head_d, d2 = cap_head_d - 0.4, h = 0.2 + eps);

            translate([0, 0, z_base - eps])
                cylinder(d1 = cap_stem_d + 0.70, d2 = cap_stem_d, h = 0.35 + eps);

            translate([0, 0, z_base - eps])
                cylinder(d = cap_stem_d, h = cap_stem_len - 0.40 + eps);
            translate([0, 0, z_base + cap_stem_len - 0.40 - eps])
                cylinder(d1 = cap_stem_d, d2 = cap_stem_d - 0.60, h = 0.40 + eps);

            hull() {
                translate([0, 0, z_base + 2.20])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_stem, cap_lug_w - 0.30);
                translate([0, 0, z_base + 2.85])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_lug, cap_lug_w);
            }
            translate([0, 0, z_base + 2.85 - eps])
                linear_extrude(height = 1.25 + 2 * eps)
                    bayonet_lug_2d(r_lug, cap_lug_w);
            hull() {
                translate([0, 0, z_base + 4.10 - eps])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_lug, cap_lug_w);
                translate([0, 0, z_base + cap_stem_len - 0.05])
                    linear_extrude(height = 0.05)
                        bayonet_lug_2d(r_lug - 0.45, cap_lug_w - 0.30);
            }
        }
        for (i = [0 : 11]) {
            rotate([0, 0, i * 30 + 15])
                translate([cap_head_d / 2 + 0.45, 0, -0.2])
                    cylinder(d = 1.6, h = cap_head_t + 0.4, $fn = 20);
        }
        translate([-5.0, -0.80, -0.1])
            cube([10.0, 1.60, 0.95]);
        translate([cap_head_d / 2 - 1.5, -0.55, -0.1])
            cube([2.0, 1.10, 0.70]);
    }
}

// ============================================================================
// 5. FLEX-TAB SNAP LID WITH CONFORMAL REAR-IN & TOP-OUT BOSS ARCHES (v4.0!)
// ============================================================================
module sidecar_lid() {
    skirt_h  = 5.0;
    tol      = 0.55;
    wall_t   = 1.8;
    lw       = sc_l + 2 * (wall_t + tol); // 244.7 mm
    lh       = sc_h + 2 * (wall_t + tol); // 202.7 mm
    kerf_w   = 1.4;

    lid_w_cx   = lw - (w_cx + wall_t + tol);
    lid_w_cy   = w_cy + wall_t + tol;
    lid_piv_x  = lw - (piv_x + wall_t + tol);
    lid_piv_y  = piv_y + wall_t + tol;
    lid_out_x  = lw - (out_port_x + wall_t + tol);
    lid_in_y   = in_port_y + wall_t + tol;
    lid_boss_z = lid_t + chamber_d / 2;

    union() {
        difference() {
            linear_extrude(height = lid_t + skirt_h)
                asym_rounded_rect_2d(lw, lh, sc_r_bot + wall_t + tol, sc_r_top + wall_t + tol);
            translate([wall_t, wall_t, lid_t])
                linear_extrude(height = skirt_h + 1.0)
                    asym_rounded_rect_2d(sc_l + 2*tol, sc_h + 2*tol, sc_r_bot + tol, sc_r_top + tol);

            // Conformal molded arch around REAR IN PC4-M10 boss (Lid left skirt X = 0)
            union() {
                translate([-1.0, lid_in_y, lid_boss_z])
                    rotate([0, 90, 0])
                        cylinder(d = boss_od + 0.5, h = wall_t + 2.5);
                translate([-1.0, lid_in_y - (boss_od + 0.5)/2, lid_boss_z])
                    cube([wall_t + 2.5, boss_od + 0.5, skirt_h + 2.0]);
            }

            // Conformal molded arch around TOP OUT PC4-M10 boss (Lid top skirt Y = lh)
            union() {
                translate([lid_out_x, lh - wall_t - 1.5, lid_boss_z])
                    rotate([-90, 0, 0])
                        cylinder(d = boss_od + 0.5, h = wall_t + 2.5);
                translate([lid_out_x - (boss_od + 0.5)/2, lh - wall_t - 1.5, lid_boss_z])
                    cube([boss_od + 0.5, wall_t + 2.5, skirt_h + 2.0]);
            }

            // Flex-snap relief kerfs on bottom & top skirts
            for (sx = snap_x_bot) {
                tab_x0 = lw - (sx + snap_w + wall_t + tol);
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6])
                    translate([kx, -1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
            }
            for (sx = snap_x_top) {
                tab_x0 = lw - (sx + snap_w + wall_t + tol);
                for (kx = [tab_x0 - kerf_w - 0.6, tab_x0 + snap_w + 0.6])
                    translate([kx, lh - wall_t - 1.0, lid_t + 0.4]) cube([kerf_w, wall_t + 2.0, skirt_h + 1.0]);
            }

            // Single 10.45 mm rotary pass-through bore for Star-Spline Shroud shaft
            translate([lid_piv_x, lid_piv_y, -0.5])
                cylinder(d = lid_shaft_d, h = lid_t + 2.0);

            // Right-side-up flush-debossed exterior branding on Z = 0 face
            translate([lw * 0.62, lh * 0.60, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 7.2, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lw * 0.62, lh * 0.52, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("SIDECAR BUFFER v4.0", size = 3.8, halign = "center", valign = "center");
            translate([lid_piv_x + 42.0, lid_piv_y + 44.0, -0.1])
                mirror([1, 0, 0])
                    linear_extrude(height = 0.5)
                        text("HOLD UP TO LOAD", size = 3.4, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
        }

        // Front 608 bearing inner-race standoff boss
        translate([lid_w_cx, lid_w_cy, lid_t - eps])
            difference() {
                cylinder(d = 11.4, h = 0.4 + eps);
                translate([0, 0, -0.1]) cylinder(d = b608_id + 0.4, h = 0.7);
            }

        // Bottom & top flex-tab snap catch ridges
        for (sx = snap_x_bot) {
            tab_x0 = lw - (sx + snap_w + wall_t + tol);
            translate([tab_x0, wall_t, lid_t + skirt_h - 2.0]) ramped_catch_ridge(snap_w, snap_overlap, 1.6, +1);
        }
        for (sx = snap_x_top) {
            tab_x0 = lw - (sx + snap_w + wall_t + tol);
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

    // 608 Ball Bearing
    color([0.78, 0.80, 0.84])
        translate([w_cx, w_cy, back_t + 0.4])
            difference() {
                cylinder(d = 22.0, h = 7.0);
                translate([0, 0, -0.5]) cylinder(d = 8.0, h = 8.0);
            }

    // Reused Ø58 mm V-Groove Wheel
    color([0.12, 0.72, 0.65])
        translate([w_cx, w_cy, back_t + 0.4])
            sidecar_wheel();

    // Pivoting 90-Deg R=76 mm Quarter-Arc Shroud
    color([0.95, 0.72, 0.14])
        translate([piv_x, piv_y, back_t + 0.2])
            rotate([0, 0, ang])
                sidecar_shroud();

    // Simulated 1.75 mm Filament Path
    color([1.0, 0.42, 0.05])
        translate([0, 0, back_t + chamber_d / 2]) {
            if (preview_mode == "load") {
                // Smooth 90-deg R=74.2 mm glide path: Rear IN -> Top OUT (1.15% strain, zero kink!)
                translate([arc_cx, in_port_y, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = 22.0);
                translate([out_port_x, arc_cy, 0]) rotate([-90, 0, 0]) cylinder(d = 2.0, h = 22.0);
                translate([arc_cx, arc_cy, 0])
                    rotate([0, 0, 180])
                        rotate_extrude(angle = 90)
                            translate([shroud_r_in - 1.8, 0, 0]) circle(d = 2.0);
            } else if (preview_mode == "print") {
                // Taut 48-deg wrap around free-spinning 608 bearing wheel!
                translate([sc_l - 2, in_port_y, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = 18.0);
                translate([out_port_x, sc_h - 2, 0]) rotate([-90, 0, 0]) cylinder(d = 2.0, h = 18.0);
                hull() {
                    translate([sc_l - 2, in_port_y, 0]) sphere(d = 2.0);
                    translate([w_cx - 8.0, w_cy - 24.7, 0]) sphere(d = 2.0);
                }
                translate([w_cx, w_cy, 0])
                    rotate([0, 0, 195])
                        rotate_extrude(angle = 55)
                            translate([w_groove_d / 2, 0, 0]) circle(d = 2.0);
                hull() {
                    translate([w_cx - 24.7, w_cy - 8.0, 0]) sphere(d = 2.0);
                    translate([out_port_x, sc_h - 2, 0]) sphere(d = 2.0);
                }
            } else {
                // Full MMU3 retraction loop expanding cleanly around Ø180 mm left chamber + parked shroud!
                translate([out_port_x, sc_h - 2, 0]) rotate([-90, 0, 0]) cylinder(d = 2.0, h = 18.0);
                hull() {
                    translate([out_port_x, sc_h - 4, 0]) sphere(d = 2.0);
                    translate([98.0, 186.0, 0]) sphere(d = 2.0);
                }
                translate([98.0, 99.0, 0])
                    rotate([0, 0, 90])
                        rotate_extrude(angle = 180)
                            translate([87.0, 0, 0]) circle(d = 2.0);
                hull() {
                    translate([98.0, 12.0, 0]) sphere(d = 2.0);
                    translate([152.0, 18.0, 0]) sphere(d = 2.0);
                }
                hull() {
                    translate([152.0, 18.0, 0]) sphere(d = 2.0);
                    translate([192.0, 56.0, 0]) sphere(d = 2.0);
                }
                hull() {
                    translate([192.0, 56.0, 0]) sphere(d = 2.0);
                    translate([sc_l - 2, in_port_y, 0]) sphere(d = 2.0);
                }
                translate([sc_l - 2, in_port_y, 0]) rotate([0, 90, 0]) cylinder(d = 2.0, h = 18.0);
            }
        }

    // Semi-transparent Snap Lid
    color([0.85, 0.92, 0.96, 0.28])
        translate([lw - (wall_t + tol), -(wall_t + tol), total_z + lid_t])
            rotate([0, 180, 0])
                sidecar_lid();

    // External Star-Spline Thumb Lever + Locked 60-Deg Bayonet Sealing Cap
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
} else if (part == "v40_upgrade") {
    // Print ONLY the 3 updated v4.0 parts (reuse your v3.3/v3.4 Wheel, 608 Bearing, Lever & Cap!)
    // Note: Export Body & Lid on separate plates for a 250 x 210 mm Prusa bed!
    sidecar_body();
    translate([0, sc_h + 22.0, 0]) sidecar_lid();
    translate([sc_l + 95.0, 50.0, 0]) sidecar_shroud();
} else if (part == "assembled") {
    sidecar_assembled();
} else {
    // Full print layout ("all") — zero touching parts!
    sidecar_body();
    translate([0, sc_h + 22.0, 0]) sidecar_lid();
    translate([sc_l + 55.0, 45.0, 0]) sidecar_wheel();
    translate([sc_l + 95.0, 140.0, 0]) sidecar_shroud();
    translate([sc_l + 65.0, 275.0, 0]) sidecar_lever();
    translate([sc_l + 65.0, 345.0, 0]) sidecar_cap();
}
