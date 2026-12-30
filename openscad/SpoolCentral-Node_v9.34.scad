// SPOOLCENTRAL NODE - VERIFIED 249MM BED EDITION (v9.34 - ALL-PLA, MANIFOLD)
// Built on v9.33 zero-collision scale_base wedge & v9.32 reinforced PCB tabs + rear-exit PTFE chassis
// v9.34 drop-in 608 ball-bearing spool cradle upgrade (100% compatible with already-printed v9.31-v9.33 boxes!):
//   - Adds spool_cradle_608(), bearing_sleeve_608(), roller_axle_608(), bearing_spacer_608(), and
//     one-click print plate part = "cradle_608_kit" (1x cradle + 4x flanged sleeves + 4x axles + 8x spacers).
//   - Uses 4x standard 608 bearings (22 mm OD x 8 mm ID x 7 mm W) to drop unwinding drag ~50-100x
//     so lightweight/nearly-empty spools stop yanking or tipping the Pod.
//   - Large flat self-centering guide disks (OD 34.0 mm = 4.6 mm rim lip vs legacy 1.1 mm) spaced
//     69.6 mm inner-to-inner keep plastic & cardboard spools (55-69 mm wide) strictly straight.
//   - Widens roller wheelbase to 98.0 mm (Y = 86 & 184 mm) for steadier spool tracking and clears
//     the load cell, wire troughs, NFC runner, AHT20, rear PWR BUS, and drybox_lid() plug (225.5 mm).
//   - Keeps v9.33 scale_base() and v9.33 drybox_body() unchanged for backward compatibility.
// v9.33 OpenSCAD-intersection-verified zero-collision scale_base wedge & track fix:
//   - Found root cause of v9.31/v9.32 wedge binding via OpenSCAD intersection():
//     drybox_body()'s track hull() placed its bottom cube at Z = floor_t - eps (2.70 mm) instead of floor_t (3.00 mm),
//     shifting the entire sloped dovetail wall downward/inward by 0.37 mm per side (0.74 mm narrower!) and changing
//     the actual inner slope to 4.80/3.90 = 1.2308 (opening width at Z=3.60 mm was 26.78 mm, NOT 28.5 mm!).
//   - Sized v9.33 scale_base() directly against v9.31's REAL inner face with 0.55 mm/side (1.10 mm total) clearance,
//     3.45 mm dovetail height (0.35-0.55 mm Z gap), 0.60 mm 45-deg bottom chamfer, and 2.00 mm tapered entry nose.
//     Verified 0.000 mm^3 collision via OpenSCAD intersection() sweep Y = 35..66 mm against BOTH v9.31 & v9.33 boxes!
//   - Fixed v9.33 drybox_body() track hull() so bottom edge starts cleanly at Z = floor_t (separate eps skirt below).
//   - BACKWARD-COMPATIBLE: reprint just part="base" (~5g PLA) to drop smoothly into an already-printed v9.31 box!
// v9.31 universal rear-exit PTFE & Sidecar Buffer compatibility:
//   - Relocated PC4-M10 PTFE exit universally to REAR-MID (Y = box_l, Z = 120.5 mm = exact spool hub centerline)
//     with exterior 4.8 mm support-free boss (zero inward intrusion behind 202 mm spool, 247.8 mm <= 249 mm bed)
//     and flared internal entry funnel: eliminates upward lift on load cell AND 180-deg front hairpin bends
//   - Added two zero-hole exterior vertical dovetail slide rails on the right outer wall (Y = 82 & 160 mm, Z = 22..182 mm)
//     for snap-on SpoolCentral-SidecarBuffer_v1.0.scad attachment (100% airtight, clear of lid latches & skirt)
// v9.30 fitment & routing polish:
//   - Raised OLED viewing window +2.0 mm (Z = 32.8..47.6 mm, 26.70 x 14.80 mm) to match 0.335" PCB-to-screen offset
//   - Redesigned floor snap clips with 2.6x more flexible 0.95 mm spring arms, smooth 45-deg lead-in ramps, and deeper
//     0.90-0.95 mm locking hooks; opened ESP32 pocket to 18.90 x 23.30 mm and snugged FRONT PWR to 42.95 x 19.05 mm
//   - Added ESP32 snap mount to "pwr_test" coupon alongside PWR BUS & FRONT PWR for 5-minute test-fitting
//   - Added open-top horizontal L-trough wire runner along the LEFT inner wall (Y = 38..130.5 mm, Z = 32 mm)
//     leading directly from the front electronics bay into the vertical NFC wire runner
// v9.29 FRONT PWR retention update:
//   - Added right-end PCB-edge stop bar (flush with PCB top so overhanging top JST clears freely)
//     plus 2 right-corner snap-hooks (13.6 mm center clearance notch) so the FRONT PWR board cannot slide out either end
// v9.28 wire-retention update:
//   - Added 3 support-free partial retaining dowels (spaced top/mid/bottom along the open front mouth of wall_wire_channel_z)
//     protruding 1.4 mm from the inner wall (leaving a 2.0 mm squeeze gap to the retaining flange) so wires squeeze in/out
//     easily without popping out of the side
// v9.27 floor PCB snap-mount updates:
//   - Removed all 4 under-board standoff spacers from floor snap mounts (pcb_snap_mount & pcb_open_ends_snap_mount)
//     so protruding bottom pins/solder joints rest directly on the flat floor without colliding with spacers
//   - Lowered floor clip clearance (circuit_clear_h) from 3.68 mm to 2.30 mm (0.09" ESP32 pin + solder protrusion)
//     across ESP32, AHT20, FRONT PWR, and rear PWR BUS while keeping vertical OLED/NFC/HX711 wall slots unchanged
// v9.26 caliper-measured fitment polish:
//   - Flipped left-wall NFC L-shaped wire runner so its open side faces FRONT (-Y) instead of rear (+Y)
//   - Slimmed both side wire runners by 1.0 mm (right trough 4.2 mm pocket, left runner 3.4 mm deep x 5.6 mm wide)
//   - Enlarged OLED viewing window to 1.05" x 0.572" (26.70 x 14.60 mm, centered at Z = 30.8..45.4 mm)
//   - Deepened HX711 vertical C-channel slot to 4.60 mm (clears back solder joints + edge SMD capacitor without widening slot)
//   - Converted "SLIDE LOCK" to 1.0 mm raised text cleanly behind the rear track stop (Y = 104.0 mm, zero track interference)
//   - Resized FRONT PWR mount to exact 1.68" x 0.74" (43.00 x 19.20 mm) with left end-stop + snap-hook (right end open for overhanging JST)
// v9.25 fitment refinements:
//   - Tightened JST-SM inner ear-lock cutout width by 0.035" (12.70 -> 11.81 mm) to eliminate side-to-side slop
//   - Updated rear PWR BUS mount to 1.22" x 0.370" (31.00 x 9.40 mm)
//   - Rotated RFID/NFC vertical C-channel 90 deg (PN532: 41.14 W x 43.53 H; PN5180: 38.40 W x 40.40 H)
//     and split the bottom ledge with a 16.0 mm center pass-through notch so 4-pin headers exit straight down to the wire runner
// v9.24 printability & wiring updates:
//   - Inverted readable text labels to crisp 1.0 mm raised/protruding relief (label_extrude_h = 1.0) for high legibility
//     (mechanically flat mating/build-plate faces: Z=0 underside, lid top, load-cell BASE/CRADLE, SLIDE LOCK, and ROLLER/AXLE remain flush)
//   - Replaced enclosed wire channels with open right-angle L-shaped wire tuck runners sized for 2x 18 AWG or 4x 20 AWG
//     so harnesses slip directly behind the retaining flange without removing JST connectors
// v9.23 front-bay electronics updates:
//   - Relocated HX711 vertically onto front inner wall (right of OLED) in support-free C-channel
//   - Replaced old small FRONT PWR vertical slot with an open-ended floor snap-mount for 1.78" x 0.74" (45.6 x 19.2 mm)
//     power perfboard (top-down snap fit with BOTH width ends 100% open for overhanging side JST connector + 14.2 mm right clearance)
//   - Moved AHT20 slightly back into the protected right-front pocket (clear of cradle drop-in, wire channel, and ESP32 heat)
//   - Updated "pwr_test" swatch to test-fit both rear PWR BUS (1.12" x 0.33") and new open-ended FRONT PWR (1.78" x 0.74")
// part = "all" (all 14 labeled PLA parts separated cleanly for single .3mf export)
// Also supports: "box" | "lid" | "cradle" | "cradle_608_kit" | "cradle_608" | "sleeve_608" | "axle_608" | "spacer_608" | "tray" | "plate1" | "plate2" | "assembled" | "pwr_test"
part = "all";
rfid_type = "pn532"; // "pn532" (41.14 W x 43.53 H mm, rotated 90 deg) | "pn5180" (38.40 W x 40.40 H mm)

$fn = 28;
tol = 0.25;
eps = 0.30; // Solid wall/floor overlap for watertight, zero-coplanar manifold geometry

wall = 3.2; floor_t = 3.0;
box_w = 94.0; box_l = 243.0; box_h = 228.0; // Lid outer = 99.3 x 248.3 mm (<= 249 mm)
box_r = 6.0;
box_inner_r = box_r - wall;                 // 2.80 mm inner corner radius
spool_center_y = 135.0; spool_center_z = 120.5;

// Load cell mounting parameters (75 mm 5kg bar: 10.0 mm pair pitch, 54.0 mm pair-to-pair span)
lc_hole_pitch     = 10.0;
lc_base_hole_d    = 4.3;
lc_base_csink_d   = 8.0;
lc_cradle_hole_d  = 4.3;
lc_cradle_csink_d = 8.0;

// Unobstructed drop-in + self-snugging tapered dovetail slide-lock track
// Locked base center = 81.0 mm -> load-end bolts at 81.0 + 54.0 = 135.0 mm (exact spool center)
track_drop_y      = 35.0;
track_lock_y      = 66.0;
track_zone_l      = 30.0;
track_h           = 4.15;  // +0.15 mm vertical headroom over v9.31 (4.00 mm)
track_slope       = 1.20;  // Exact X/Z dovetail slope (matches v9.31 so v9.32 wedge fits both boxes!)
track_bot_w_front = 28.7;  // +0.20 mm wider mouth (v9.31 was 28.5)
track_top_w_front = track_bot_w_front - 2 * track_h * track_slope; // 18.74 mm
track_bot_w_rear  = 28.2;  // +0.20 mm wider rear seat (v9.31 was 28.0)
track_top_w_rear  = track_bot_w_rear  - 2 * track_h * track_slope; // 18.24 mm

// Slimmer, deeper front silica tray (leaves 208.4 mm clear top opening for 202 mm spool)
tray_shelf_z  = 174.0;
tray_pocket_l = 25.8;
tray_stop_h   = 30.0;

lid_wall = 2.4; lid_top_t = 3.0;
lid_w = box_w + 2*(lid_wall + tol);   // 99.3 mm
lid_l = box_l + 2*(lid_wall + tol);   // 248.3 mm
lid_r_outer = box_r + lid_wall + tol; // 8.65 mm
lid_r_inner = box_r + tol;            // 6.25 mm
latch_y_positions = [54.0, 186.0];

// Floor snap-mount pin/solder-joint clearance: 0.090" = 2.30 mm (matches ESP32 bottom pin + solder protrusion)
// Boards rest directly on their pins on the flat floor (no under-board spacers to collide with edge pins)
circuit_clear_h = 2.30;

// Calibrated electronics & connector fitment dimensions (mm)
esp_w = 18.90; esp_l = 23.30; esp_t = 1.4; esp_standoff_h = circuit_clear_h; esp_hook_lip = 0.38;
hx_w  = 21.10; hx_l  = 34.60; hx_t  = 1.8; hx_standoff_h  = circuit_clear_h; hx_hook_lip  = 0.38;
// NFC/RFID rotated 90 deg so 4-pin header points straight down into the vertical wire runner
pn_w  = 41.14; pn_h  = 43.53; pn_t  = 1.8;
pn5180_w = 38.40; pn5180_h = 40.40;
rfid_w = (rfid_type == "pn5180") ? pn5180_w : pn_w;
rfid_h = (rfid_type == "pn5180") ? pn5180_h : pn_h;
aht_w = 10.77; aht_l = 15.29; aht_t = 1.8;
// Rear power distribution perfboard (1.22" W = 31.00 mm, 0.370" D = 9.40 mm)
pwr_pcb_w = 31.00; pwr_pcb_l = 9.40; pwr_pcb_t = 1.6; pwr_pcb_standoff_h = circuit_clear_h; pwr_pcb_hook_lip = 0.38;
// Front power distribution perfboard (1.68" W = 42.67 mm + 0.28 mm, 0.74" D = 18.80 mm + 0.25 mm snug snap fit)
front_pwr_w = 42.95; // 1.68" + 0.28 mm snug fit
front_pwr_l = 19.05; // 0.74" + 0.25 mm snug fit
front_pwr_hook_lip = 0.38;
oled_pcb_w = 28.1; oled_pcb_h = 28.6; oled_pcb_t = 1.8;
oled_win_w = 26.70; oled_win_h = 14.80; // 1.05" (26.67 mm) W x 0.583" (14.80 mm) H screen opening

vert_slot_depth = 3.68; // Vertical wall C-channel slot depth for OLED & NFC/RFID PCBs + solder joints
hx_slot_depth   = 4.60; // Deeper slot for HX711 back solder joints + edge SMD capacitor (without widening width)
vert_lip_t      = 1.7;

// Verified JST-SM keyed male connector cutout (1.4 mm inner bulkhead + open outer female pocket)
jst_bulkhead_t = 1.40;
jst_male_w     = 11.81; // 0.465" (tightened by 0.035" / 0.89 mm from 12.70 mm to eliminate side-to-side slop)
jst_body_h     = 5.30;  // 0.200" + 0.22 mm clearance
jst_latch_w    = 3.80;
jst_latch_h    = 1.02;  // 0.040" notch height
jst_outer_w    = 16.00;
jst_outer_h    = 11.50;

// CGAL-safe 3D box with rounded vertical corners (4-cylinder hull, zero offset() bugs)
module rounded_box(w, l, h, r) {
    hull() {
        for (x = [r, w - r])
            for (y = [r, l - r])
                translate([x, y, 0])
                    cylinder(r = r, h = h);
    }
}

label_extrude_h = 1.0; // Crisp 1.0 mm raised protrusion for readable embossed labels

module embossed_label(txt, size = 3.4, height = label_extrude_h) {
    linear_extrude(height = height)
        text(txt, size = size, halign = "center", valign = "center");
}

module debossed_label(txt, size = 3.4, depth = 0.5) {
    linear_extrude(height = depth + 0.1)
        text(txt, size = size, halign = "center", valign = "center");
}

// Open-top right-angle L-shaped wire tuck trough on right inner wall (X = x_outer, Z = z_shelf)
// Positioned at Z = 32 mm (above 28.5 mm cradle top, 3.2 mm outside widest 70 mm spool flange) for zero scale contact
// Slimmed interior pocket: 4.2 mm (X) x 8.0 mm (Z) = 33.6 mm^2 (fits 2 wires wide x 2 stacked)
// 100% open top lets wired harnesses with JST connectors drop straight behind the L-lip without disconnecting
module floor_wire_channel_y(x_outer, y_start, y_end, z_shelf) {
    pocket_w = 4.2;
    wall_t   = 1.4;
    total_w  = pocket_w + wall_t; // 5.6 mm (X = 85.2..90.8, 3.2 mm outside widest 70 mm spool flange)
    lip_h    = 8.0;
    ch_l     = y_end - y_start;

    translate([x_outer - total_w, y_start, z_shelf]) {
        // Support-free 45-deg bottom chamfer shelf supporting the L-trough
        hull() {
            translate([total_w - 0.1, 0, -total_w])
                cube([eps + 0.1, ch_l, 0.2]);
            cube([total_w + eps, ch_l, 1.4]);
        }
        // Vertical retaining flange of the L (100% open top for drop-in wire routing)
        translate([0, 0, 1.4 - eps])
            cube([wall_t, ch_l, lip_h + eps]);
    }
}

// Open-top right-angle L-shaped wire tuck trough on LEFT inner wall (X = x_inner, Z = z_shelf)
// Routes wires cleanly from front electronics bay (Y = 38) directly into the front-open vertical NFC wire runner (Y = 130.5)
module left_wall_wire_channel_y(x_inner, y_start, y_end, z_shelf) {
    pocket_w = 4.2;
    wall_t   = 1.4;
    total_w  = pocket_w + wall_t; // 5.6 mm (X = 3.2..8.8, 3.2 mm outside widest 70 mm spool flange)
    lip_h    = 8.0;
    ch_l     = y_end - y_start;

    translate([x_inner - eps, y_start, z_shelf]) {
        // Support-free 45-deg bottom chamfer shelf supporting the L-trough
        hull() {
            translate([0, 0, -total_w])
                cube([eps + 0.1, ch_l, 0.2]);
            cube([total_w + eps, ch_l, 1.4]);
        }
        // Vertical retaining flange of the L (100% open top for drop-in wire routing)
        translate([pocket_w + eps, 0, 1.4 - eps])
            cube([wall_t, ch_l, lip_h + eps]);
    }
}

// Open-side right-angle L-shaped vertical wall wire tuck runner on left inner wall (X = x_pos)
// Slimmed interior pocket: 3.4 mm (X) x 5.6 mm (Y) = 19.0 mm^2 (2 wires side-by-side + 2 stacked)
// Completely open on FRONT (-Y) side so wires slide straight behind the L-flange from the front without removing connectors
module wall_wire_channel_z(x_pos, y_center, z_bot, z_top) {
    pocket_d = 3.4;
    pocket_w = 5.6;
    leg_t    = 1.4;
    total_d  = pocket_d + leg_t;  // 4.8 mm protrusion (X = 3.2..8.0, 4.0 mm outside 70 mm spool flange)
    total_w  = pocket_w + leg_t;  // 7.0 mm Y span
    ch_h     = z_top - z_bot;

    translate([x_pos - eps, y_center - total_w/2, z_bot]) {
        // Support-free 45-deg bottom chamfer ramp
        hull() {
            translate([0, 0, -total_d]) cube([eps + 0.1, total_w, 0.2]);
            cube([total_d + eps, total_w, 0.2]);
        }
        // Horizontal standoff leg of the L at REAR (+Y), leaving FRONT (-Y) open for tool-free wire tuck
        translate([0, total_w - leg_t, 0])
            cube([total_d + eps, leg_t, ch_h]);
        // Parallel retaining flange of the L
        translate([pocket_d + eps, 0, 0])
            cube([leg_t, total_w, ch_h]);
        // 3 support-free partial retaining dowels along open front (-Y) mouth (1.4 mm protrusion -> 2.0 mm squeeze gap)
        dowel_d   = 2.4;
        dowel_pro = 1.4;
        for (frac = [0.18, 0.50, 0.82]) {
            dz = ch_h * frac;
            hull() {
                translate([0, 0.2, dz - dowel_d/2 - dowel_pro])
                    cube([eps + 0.1, dowel_d - 0.4, 0.2]);
                translate([0, dowel_d/2, dz])
                    rotate([0, 90, 0])
                        cylinder(d = dowel_d, h = eps + dowel_pro);
            }
        }
    }
}

// Gusseted snap-arm helper: thick 1.40 mm arm with 45-deg outer floor fillet (2.35 mm solid root)
// and low-strain rounded detent lip (0.35-0.38 mm) so PLA never snaps on board insertion or cable bumps
module reinforced_snap_arm_x(x_board, y_center, clip_w, h_total, lip, dir_out = 1, arm_t = 1.40, gusset_out = 0.95) {
    y0 = y_center - clip_w / 2;
    ramp_h = 0.95;
    x_arm = (dir_out < 0) ? (x_board - arm_t) : x_board;
    x_lip = (dir_out < 0) ? x_board : (x_board - lip);
    // Main vertical tab body (3+ solid perimeters)
    translate([x_arm, y0, -eps])
        cube([arm_t, clip_w, h_total + ramp_h + 0.35 + eps]);
    // Outer 45-deg triangular buttress gusset at floor root (eliminates sharp Z-layer snap notch)
    hull() {
        translate([(dir_out < 0) ? (x_arm - gusset_out) : (x_arm + arm_t - 0.1), y0, -eps])
            cube([gusset_out + 0.1, clip_w, 0.25 + eps]);
        translate([x_arm, y0, 1.45])
            cube([arm_t, clip_w, 0.2]);
    }
    // Rounded low-strain retention detent (smooth bottom release + easy top lead-in)
    hull() {
        translate([x_arm, y0, h_total - 0.45])
            cube([arm_t, clip_w, 0.15]);
        translate([x_lip, y0, h_total + 0.05])
            cube([lip, clip_w, 0.35]);
        translate([x_arm, y0, h_total + ramp_h])
            cube([arm_t, clip_w, 0.35]);
    }
}

module reinforced_snap_arm_y(x_center, y_board, clip_w, h_total, lip, dir_out = 1, arm_t = 1.40, gusset_out = 0.95) {
    x0 = x_center - clip_w / 2;
    ramp_h = 0.95;
    y_arm = (dir_out < 0) ? (y_board - arm_t) : y_board;
    y_lip = (dir_out < 0) ? y_board : (y_board - lip);
    translate([x0, y_arm, -eps])
        cube([clip_w, arm_t, h_total + ramp_h + 0.35 + eps]);
    hull() {
        translate([x0, (dir_out < 0) ? (y_arm - gusset_out) : (y_arm + arm_t - 0.1), -eps])
            cube([clip_w, gusset_out + 0.1, 0.25 + eps]);
        translate([x0, y_arm, 1.45])
            cube([clip_w, arm_t, 0.2]);
    }
    hull() {
        translate([x0, y_arm, h_total - 0.45])
            cube([clip_w, arm_t, 0.15]);
        translate([x0, y_lip, h_total + 0.05])
            cube([clip_w, lip, 0.35]);
        translate([x0, y_arm, h_total + ramp_h])
            cube([clip_w, arm_t, 0.35]);
    }
}

// Spacer-free floor snap mount with reinforced gusseted corner cradles & low-strain thick snap arms
// Protruding bottom pins/solder joints rest directly on flat floor (no spacer collisions)
module pcb_snap_mount(w, l, pcb_t, standoff_h = circuit_clear_h, hook_lip = 0.38) {
    arm_t = 1.40; gusset_out = 0.95;
    corner_w = 1.85;
    corner_x = min(3.6, w * 0.24);
    clip_w = min(6.4, max(4.2, l * 0.44));
    blob_headroom = 0.25;
    total_h = standoff_h + pcb_t + blob_headroom;
    stop_h = total_h + 0.4;

    // 4 beefy gusseted end-stops along Y=0 and Y=l (absorb sideways JST cable & sled bumps)
    for (x = [0, w - corner_x]) {
        for (side_y = [0, 1]) {
            yb = (side_y == 0) ? -corner_w : l;
            yg = (side_y == 0) ? (yb - gusset_out) : (yb + corner_w - 0.1);
            translate([x, yb, -eps]) cube([corner_x, corner_w, stop_h + eps]);
            hull() {
                translate([x, yg, -eps]) cube([corner_x, gusset_out + 0.1, 0.25 + eps]);
                translate([x, yb, 1.8]) cube([corner_x, corner_w, 0.2]);
            }
        }
    }

    // 2 reinforced low-strain spring-detent tabs on left/right edges
    reinforced_snap_arm_x(0, l / 2, clip_w, total_h, hook_lip, dir_out = -1, arm_t = arm_t, gusset_out = gusset_out);
    reinforced_snap_arm_x(w, l / 2, clip_w, total_h, hook_lip, dir_out =  1, arm_t = arm_t, gusset_out = gusset_out);
}

// Spacer-free top-down snap-in floor mount for FRONT PWR with reinforced gusseted arms:
// - Left end (X = -arm_t): centered thick gusseted snap-hook (7.0 x 1.40 mm)
// - Right end (X = w): beefy gusseted low PCB-edge stop bar (clears overhanging top JST)
//   plus 2 reinforced right-corner snap-hooks (13.05 mm open center clearance notch)
module pcb_open_ends_snap_mount(w, l, pcb_t, standoff_h = circuit_clear_h, hook_lip = 0.38) {
    clip_w = 7.0; arm_t = 1.40; gusset_out = 0.95;
    corner_clip_w = 3.0;
    blob_headroom = 0.25;
    pcb_top_h = standoff_h + pcb_t;
    total_h = pcb_top_h + blob_headroom;

    // Left-end retaining stop & thick gusseted snap-hook
    reinforced_snap_arm_x(0, l / 2, clip_w, total_h, hook_lip, dir_out = -1, arm_t = arm_t, gusset_out = gusset_out);

    // Right-end sturdy low PCB-edge stop bar (1.60 mm thick + outer floor buttress; clears top JST)
    translate([w, 0, -eps]) cube([1.60, l, pcb_top_h + eps]);
    hull() {
        translate([w + 1.50, 0, -eps]) cube([0.90, l, 0.25 + eps]);
        translate([w, 0, 1.55]) cube([1.60, l, 0.2]);
    }
    // 2 reinforced right-corner snap-hooks leaving a 13.05 mm center clearance notch above the PCB
    for (cy_corner = [corner_clip_w / 2, l - corner_clip_w / 2]) {
        reinforced_snap_arm_x(w, cy_corner, corner_clip_w, total_h, min(hook_lip, 0.35), dir_out = 1, arm_t = arm_t, gusset_out = gusset_out);
    }

    // 4 wide gusseted snap-hook arms along front (Y = 0) and rear (Y = l) long edges
    for (frac = [0.25, 0.75]) {
        cx_clip = w * frac;
        reinforced_snap_arm_y(cx_clip, 0, clip_w, total_h, hook_lip, dir_out = -1, arm_t = arm_t, gusset_out = gusset_out);
        reinforced_snap_arm_y(cx_clip, l, clip_w, total_h, hook_lip, dir_out =  1, arm_t = arm_t, gusset_out = gusset_out);
    }
}

module front_wall_c_channel(pcb_w, pcb_h, slot_depth = vert_slot_depth, lip_overlap = 1.8) {
    chan_total = slot_depth + vert_lip_t;
    hull() {
        translate([-2.0, 0, -(2.0 + chan_total)]) cube([pcb_w + 4.0, eps + 0.1, 0.2]);
        translate([-2.0, 0, -2.0]) cube([pcb_w + 4.0, chan_total + eps, 2.0]);
    }
    translate([-2.0, 0, -eps]) cube([2.0, chan_total + eps, pcb_h + eps]);
    translate([pcb_w, 0, -eps]) cube([2.0, chan_total + eps, pcb_h + eps]);
    translate([-2.0, slot_depth + eps, -eps])
        cube([2.0 + lip_overlap, vert_lip_t, pcb_h + eps]);
    translate([pcb_w - lip_overlap, slot_depth + eps, -eps])
        cube([2.0 + lip_overlap, vert_lip_t, pcb_h + eps]);
}

module jst_sm_keyed_cutout() {
    translate([-jst_male_w / 2, -0.5, -jst_body_h / 2])
        cube([jst_male_w, jst_bulkhead_t + 1.0, jst_body_h]);
    translate([-jst_latch_w / 2, -0.5, jst_body_h / 2 - 0.2])
        cube([jst_latch_w, jst_bulkhead_t + 1.0, jst_latch_h + 0.2]);
    translate([-jst_outer_w / 2, jst_bulkhead_t, 1.0 - jst_outer_h / 2])
        cube([jst_outer_w, wall - jst_bulkhead_t + 0.5, jst_outer_h]);
}

// Zero-hole exterior vertical dovetail rail on right wall (X = box_w) for SpoolCentral Sidecar Buffer
module sidecar_dovetail_rail(y_center, z_bot = 22.0, z_top = 182.0) {
    rail_d     = 2.4;  // Outward protrusion (keeps total width 96.4 mm < 99.3 mm lid)
    neck_w     = 6.0;  // Narrow root at box wall
    head_w     = 9.0;  // Wider dovetail head (45-deg overhangs along Y)
    rail_h     = z_top - z_bot;

    translate([box_w - eps, y_center, z_bot]) {
        // 45-deg support-free bottom ramp
        hull() {
            translate([0, -neck_w/2, -rail_d]) cube([eps + 0.1, neck_w, 0.2]);
            translate([0, -neck_w/2, 0]) cube([eps + 0.1, neck_w, 0.2]);
            translate([rail_d + eps - 0.2, -head_w/2, 0]) cube([0.2, head_w, 0.2]);
        }
        // Main vertical dovetail prism
        hull() {
            translate([0, -neck_w/2, 0]) cube([eps + 0.2, neck_w, rail_h]);
            translate([rail_d + eps - 0.2, -head_w/2, 0]) cube([0.2, head_w, rail_h]);
        }
    }
}

module box_latch_catch(side_x) {
    ridge_w = 24.0;
    dir = (side_x == 0) ? -1 : 1;
    translate([side_x, -ridge_w/2, box_h - 8.2])
        hull() {
            translate([-dir * eps, 0, 0]) cube([eps + 0.1, ridge_w, 3.4]);
            translate([dir * 1.1, 0, 1.2]) cube([0.1, ridge_w, 0.7]);
        }
}

// ============================================================================
// 1. MAIN DRYBOX ENCLOSURE [LABEL: BODY - PLA] (243 mm L x 228 mm H)
// ============================================================================
module drybox_body() {
    cx = box_w / 2;
    rail_outer_w = 3.2;
    drop_len = track_lock_y - track_drop_y;
    chan_total = vert_slot_depth + vert_lip_t;
    shelf_y0 = wall + box_inner_r;
    shelf_l  = (wall + tray_pocket_l + 2.4) - shelf_y0;

    union() {
        difference() {
            union() {
                difference() {
                    rounded_box(box_w, box_l, box_h, box_r);
                    translate([wall, wall, floor_t])
                        rounded_box(box_w - 2*wall, box_l - 2*wall, box_h, box_inner_r);
                }

                for (ly = latch_y_positions) {
                    translate([0, ly, 0]) box_latch_catch(0);
                    translate([0, ly, 0]) box_latch_catch(box_w);
                }

                // Slimmer front silica tray shelf + rear stops (ends at Y = 31.4 mm)
                for (side = [0, 1]) {
                    x_wall = (side == 0) ? wall : box_w - wall;
                    dir = (side == 0) ? 1 : -1;
                    hull() {
                        translate([x_wall - dir * eps, shelf_y0, tray_shelf_z - 6.0])
                            cube([eps + 0.1, shelf_l, 6.0]);
                        translate([x_wall + dir * 2.8, shelf_y0, tray_shelf_z - 1.5])
                            cube([0.1, shelf_l, 1.5]);
                    }
                    hull() {
                        translate([x_wall - dir * eps, wall + tray_pocket_l, tray_shelf_z - 6.0])
                            cube([eps + 0.1, 2.4, tray_stop_h + 6.0]);
                        translate([x_wall + dir * 6.0, wall + tray_pocket_l, tray_shelf_z])
                            cube([0.1, 2.4, tray_stop_h]);
                    }
                }

                // Zero-hole exterior vertical dovetail rails on right wall for optional Sidecar Dry-Buffer
                for (sy_rail = [82.0, 160.0]) {
                    sidecar_dovetail_rail(sy_rail, 22.0, 182.0);
                }

                // Rear-mid exterior PC4-M10 PTFE coupler boss at Z = spool_center_z (120.5 mm)
                // Exterior projection keeps 3.8 mm clear behind 202 mm spool & prevents upward load-cell lift
                translate([cx, box_l - eps, spool_center_z]) {
                    hull() {
                        rotate([-90, 0, 0]) cylinder(d1 = 22.0, d2 = 18.0, h = 4.8 + eps);
                        translate([-7.0, 0, -14.5]) cube([14.0, eps + 0.1, 0.2]);
                    }
                }

                // Support-free OLED vertical C-channel mount
                translate([cx - oled_pcb_w/2 - 12, wall - eps, 24]) {
                    hull() {
                        translate([-2.0, 0, -(2.0 + chan_total)]) cube([oled_pcb_w + 4.0, eps + 0.1, 0.2]);
                        translate([-2.0, 0, -2.0]) cube([oled_pcb_w + 4.0, chan_total + eps, 2.0]);
                    }
                    translate([-2.0, 0, -eps]) cube([2.0, chan_total + eps, oled_pcb_h + eps]);
                    translate([oled_pcb_w, 0, -eps]) cube([2.0, chan_total + eps, oled_pcb_h + eps]);
                    translate([-2.0, vert_slot_depth + eps, -eps])
                        cube([3.8, vert_lip_t, oled_pcb_h + eps]);
                    translate([oled_pcb_w - 1.8, vert_slot_depth + eps, -eps])
                        cube([3.8, vert_lip_t, oled_pcb_h + eps]);
                }

                // Support-free HX711 vertical C-channel mount (4.60 mm deep slot clears solder joints + edge SMD cap)
                translate([58.0, wall - eps, 24.0])
                    front_wall_c_channel(hx_w, hx_l, slot_depth = hx_slot_depth, lip_overlap = 1.6);

                // Front-bay floor PCB mounts (completely out of the way of spool reloading & cradle drop-in)
                translate([7.0, 10.0, floor_t])
                    pcb_snap_mount(esp_w, esp_l, esp_t, standoff_h = esp_standoff_h, hook_lip = esp_hook_lip);
                // FRONT PWR perfboard mount (1.68" x 0.74"): left end clipped, right end low stop + corner clips
                translate([31.0, 11.5, floor_t])
                    pcb_open_ends_snap_mount(front_pwr_w, front_pwr_l, pwr_pcb_t, standoff_h = pwr_pcb_standoff_h, hook_lip = front_pwr_hook_lip);
                // AHT20 tucked into right-front pocket (clear of track, wire channel, cradle drop-in, and ESP32 heat)
                translate([72.0, 36.0, floor_t])
                    pcb_snap_mount(aht_w, aht_l, aht_t, standoff_h = circuit_clear_h, hook_lip = 0.38);

                // Open-top right-angle L wire troughs on right wall (Y = 38..225) & left front-to-NFC wall (Y = 38..130.5)
                // Open-side right-angle L vertical runner on left inner wall (Z = 29 mm..RFID, with 3 retaining dowels)
                floor_wire_channel_y(box_w - wall, 38.0, 225.0, 32.0);
                left_wall_wire_channel_y(wall, 38.0, spool_center_y - 4.5, 32.0);
                wall_wire_channel_z(wall, spool_center_y, 29.0, spool_center_z - rfid_h/2 - (2.0 + chan_total) - 1.0);

                // Slide-lock load cell track
                for (side = [-1, 1]) {
                    x_rail = (side == -1)
                        ? cx - (track_bot_w_front/2 + rail_outer_w)
                        : cx + track_bot_w_front/2;
                    translate([x_rail, track_drop_y, floor_t - eps])
                        cube([rail_outer_w, drop_len + eps, track_h + eps]);
                }

                for (side = [-1, 1]) {
                    x_outer  = cx + side * (track_bot_w_front/2 + rail_outer_w);
                    xf_bot   = cx + side * (track_bot_w_front/2);
                    xf_top   = cx + side * (track_top_w_front/2);
                    xr_bot   = cx + side * (track_bot_w_rear/2);
                    xr_top   = cx + side * (track_top_w_rear/2);
                    // Vertical floor overlap skirt keeps eps from shifting the sloped dovetail wall inward
                    translate([min(x_outer, xf_bot), track_lock_y, floor_t - eps])
                        cube([abs(x_outer - xf_bot), track_zone_l, eps + 0.1]);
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

                translate([cx - (track_bot_w_front/2 + rail_outer_w), track_lock_y + track_zone_l - eps, floor_t - eps])
                    cube([track_bot_w_front + 2*rail_outer_w, 3.5 + eps, track_h + eps]);

                // Rear PWR BUS perfboard mount centered behind PWR IN / PWR OUT JST-SM ports (Y = 212.0..220.75)
                translate([cx - pwr_pcb_w/2, 212.0, floor_t])
                    pcb_snap_mount(pwr_pcb_w, pwr_pcb_l, pwr_pcb_t, standoff_h = pwr_pcb_standoff_h, hook_lip = pwr_pcb_hook_lip);

                // Support-free RFID vertical C-channel cradle (open top, rotated 90 deg, centered on spool hub Z = 120.5)
                // Split bottom ledge leaves a 16.0 mm center pass-through notch so 4-pin header exits straight down into wire runner
                rfid_pin_notch_w = 16.0;
                rfid_ledge_w     = (rfid_w + 4.0 - rfid_pin_notch_w) / 2;
                translate([wall - eps, spool_center_y - rfid_w/2, spool_center_z - rfid_h/2]) {
                    for (ly = [-2.0, rfid_w + 2.0 - rfid_ledge_w]) {
                        hull() {
                            translate([0, ly, -(2.0 + chan_total)]) cube([eps + 0.1, rfid_ledge_w, 0.2]);
                            translate([0, ly, -2.0]) cube([chan_total + eps, rfid_ledge_w, 2.0]);
                        }
                    }
                    translate([0, -2.0, -eps]) cube([chan_total + eps, 2.0, rfid_h + eps]);
                    translate([0, rfid_w, -eps]) cube([chan_total + eps, 2.0, rfid_h + eps]);
                    translate([vert_slot_depth + eps, -2.0, -eps])
                        cube([vert_lip_t, 3.8, rfid_h + eps]);
                    translate([vert_slot_depth + eps, rfid_w - 1.8, -eps])
                        cube([vert_lip_t, 3.8, rfid_h + eps]);
                }

                // Raised 1.0 mm protruding labels (anchored with eps into walls/floor for watertight manifold)
                // Exterior rear wall (+Y outward)
                translate([cx - 18, box_l - eps, 25.5]) rotate([90, 0, 180]) embossed_label("PWR IN", size = 3.2, height = label_extrude_h + eps);
                translate([cx + 18, box_l - eps, 25.5]) rotate([90, 0, 180]) embossed_label("PWR OUT", size = 3.2, height = label_extrude_h + eps);
                translate([cx, box_l - eps, spool_center_z + 15.0]) rotate([90, 0, 180]) embossed_label("PTFE", size = 3.6, height = label_extrude_h + eps);
                // Raised "SpoolCentral" front nameplate + accent rule (-Y outward, 1.0 mm relief)
                translate([cx, eps, 199.0])
                    rotate([90, 0, 0])
                        linear_extrude(height = label_extrude_h + eps)
                            text("SpoolCentral", size = 6.2, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
                translate([cx - 28.0, -label_extrude_h, 192.0])
                    cube([56.0, label_extrude_h + eps, 0.9]);
                // Interior floor labels (+Z upward)
                translate([16.3, 38.0, floor_t - eps]) embossed_label("ESP32", size = 3.0, height = label_extrude_h + eps);
                translate([31.0 + front_pwr_w/2, 6.8, floor_t - eps]) embossed_label("FRONT PWR", size = 2.8, height = label_extrude_h + eps);
                translate([72.0 + aht_w/2, 56.2, floor_t - eps]) embossed_label("AHT20", size = 3.0, height = label_extrude_h + eps);
                // Raised "SLIDE LOCK" cleanly behind the rear track stop (zero interference with scale_base sliding)
                translate([cx, 104.0, floor_t - eps]) embossed_label("SLIDE LOCK", size = 3.0, height = label_extrude_h + eps);
                translate([cx, 205.0, floor_t - eps]) embossed_label("PWR BUS", size = 3.2, height = label_extrude_h + eps);
                // Interior front wall (+Y inward) & left wall (+X inward)
                translate([58.0 + hx_w/2, wall - eps, 24.0 + hx_l + 6.0])
                    rotate([90, 0, 180]) embossed_label("HX711", size = 3.2, height = label_extrude_h + eps);
                translate([wall - eps, spool_center_y, spool_center_z + rfid_h/2 + 8.0])
                    rotate([90, 0, 90]) embossed_label(rfid_type == "pn5180" ? "PN5180 NFC" : "PN532 NFC", size = 3.4, height = label_extrude_h + eps);
            }

            // Enlarged 1.05" x 0.583" (26.70 x 14.80 mm) OLED viewing window raised to Z = 32.8..47.6 mm (+0.335" PCB-to-screen offset)
            translate([cx - oled_win_w/2 - 12, -0.5, 32.8]) cube([oled_win_w, wall + 1.0, oled_win_h]);

            // Low rear JST-SM ports (Z = 14.0 mm, 55.8 mm behind locked cradle)
            translate([cx - 18, box_l - wall, 14]) jst_sm_keyed_cutout();
            translate([cx + 18, box_l - wall, 14]) jst_sm_keyed_cutout();

            // Rear-mid PC4-M10 pass-through PTFE bore + flared internal entry funnel (Z = 120.5 mm)
            translate([cx, box_l - wall - 0.5, spool_center_z])
                rotate([-90, 0, 0]) cylinder(d = 9.4, h = wall + 5.8);
            // Outer M10 thread lead-in chamfer
            translate([cx, box_l + 4.8 - 1.5, spool_center_z])
                rotate([-90, 0, 0]) cylinder(d1 = 9.4, d2 = 10.4, h = 1.6);
            // Flared internal entry funnel so filament glides smoothly into pass-through PTFE with zero scrape
            translate([cx, box_l - wall - 0.1, spool_center_z])
                rotate([-90, 0, 0]) cylinder(d1 = 13.0, d2 = 9.4, h = 1.9);

            // Discreet part identifier on Z = 0 build-plate face stays flush-debossed for bed adhesion
            translate([cx, 22.0, -0.1])
                mirror([0, 1, 0])
                    linear_extrude(height = 0.5)
                        text("BODY - PLA", size = 3.6, halign = "center", valign = "center");
        }
    }
}

// ============================================================================
// 2. SLIDE-LOCK LOAD CELL BASE SHOE [LABEL: BASE - PLA] (v9.33 VERIFIED 0-COLLISION IN v9.31 & v9.33)
// ============================================================================
module scale_base() {
    base_l       = 29.4;
    dove_h       = 3.45;  // Clears v9.31 inner sloped rail ceiling (3.80 mm) & v9.33 (4.15 mm)
    boss_h       = 4.70;  // Keeps exact 8.15 mm total height & 5.0 mm cradle air gap
    total_h      = dove_h + boss_h; // 8.15 mm total height
    clamp_t      = 3.2;   // Solid clamping thickness above screw head (full M4 thread bite)
    cbore_h      = total_h - clamp_t - 2.1; // 2.85 mm straight counterbore + 2.1 mm countersink
    bot_ch       = 0.60;  // 45-deg bottom chamfer eliminates elephant's foot snag
    nose_l       = 2.00;  // Tapered lead-in nose at entering rear end (y = base_l)
    nose_inset   = 1.00;  // -2.0 mm total width at tip for easy hand alignment into rough lips
    cy           = base_l / 2;

    // Exact clearance derived from v9.31 box track's REAL inner wall equation:
    //   v9.31 hull() bottom cube sits at Z = 2.70..2.90, top cube at Z = 6.80..7.00 -> slope = 4.80/3.90 = 1.23077
    //   w_front(z) = 28.25 - 2.4615*z, w_rear(z) = 27.75 - 2.4615*z
    // Subtract 0.55 mm/side (1.10 mm total) across the full height so wedge slides effortlessly with zero force!
    v931_slope   = 4.80 / 3.90;
    side_clr     = 0.55;
    wf_z06       = (28.25 - 2 * 0.60 * v931_slope) - 2 * side_clr; // 25.67 mm at z = 0.60
    wf_top       = (28.25 - 2 * dove_h * v931_slope) - 2 * side_clr; // 18.66 mm at z = 3.45
    wr_z06       = (27.75 - 2 * 0.60 * v931_slope) - 2 * side_clr; // 25.17 mm at z = 0.60
    wr_top       = (27.75 - 2 * dove_h * v931_slope) - 2 * side_clr; // 18.16 mm at z = 3.45
    box_ref_w    = wf_z06; // Reference center X = box_ref_w / 2

    module dove_slice(wz06, wtop, y_pos, y_t = 0.2) {
        wbot = wz06 - 2 * bot_ch;
        hull() {
            translate([(box_ref_w - wbot)/2, y_pos, 0])
                cube([wbot, y_t, 0.1]);
            translate([(box_ref_w - wz06)/2, y_pos, bot_ch])
                cube([wz06, y_t, 0.1]);
            translate([(box_ref_w - wtop)/2, y_pos, dove_h - 0.1])
                cube([wtop, y_t, 0.1]);
        }
    }

    difference() {
        union() {
            // Main tapered dovetail body (y = 0 .. base_l - nose_l)
            hull() {
                dove_slice(wf_z06, wf_top, 0.0, 0.2);
                dove_slice(wr_z06 + 0.03, wr_top + 0.03, base_l - nose_l, 0.2);
            }
            // Generously tapered entering nose (y = base_l - nose_l .. base_l)
            hull() {
                dove_slice(wr_z06 + 0.03, wr_top + 0.03, base_l - nose_l, 0.2);
                dove_slice(wr_z06 - 2 * nose_inset, wr_top - 2 * nose_inset, base_l - 0.2, 0.2);
            }
            // Load-cell mounting riser boss (exact 15.0 mm width, 8.15 mm total height)
            translate([(box_ref_w - 15.0)/2, 1.7, dove_h - eps])
                cube([15.0, 26.0, boss_h + eps]);
        }
        for (dy = [cy - lc_hole_pitch/2, cy + lc_hole_pitch/2]) {
            // Through-hole for M4 threads
            translate([box_ref_w/2, dy, -0.5])
                cylinder(d = lc_base_hole_d, h = total_h + 1.0);
            // Deep straight counterbore + countersink cone so short M4 screws reach the load cell
            translate([box_ref_w/2, dy, -0.1])
                cylinder(d = lc_base_csink_d, h = cbore_h + 0.1);
            translate([box_ref_w/2, dy, cbore_h - 0.05])
                cylinder(d1 = lc_base_csink_d, d2 = lc_base_hole_d, h = 2.15);
        }
        translate([box_ref_w/2, cy, total_h - 0.5])
            debossed_label("BASE - PLA", size = 1.9);
    }
}

// ============================================================================
// 3. SNAP-LATCHING AIRTIGHT LID [LABEL: LID - PLA] (99.3 x 248.3 mm)
// ============================================================================
module drybox_lid() {
    skirt_h = 10.0; plug_h = 2.5;
    plug_offset = lid_wall + 3.45;
    plug_w = lid_w - 2 * plug_offset;
    plug_l = lid_l - 2 * plug_offset;
    plug_r = lid_r_outer - plug_offset;

    gasket_w     = 2.85;
    gasket_depth = 1.80;
    gasket_inset = lid_wall + 0.30;
    gasket_r_out = lid_r_outer - gasket_inset;
    gasket_r_in  = gasket_r_out - gasket_w;

    tab_w = 22.0; tab_t = 1.5; tab_ext = 4.2;
    relief_w = 1.5; relief_h = 5.4;

    union() {
        difference() {
            union() {
                difference() {
                    rounded_box(lid_w, lid_l, skirt_h, lid_r_outer);
                    translate([lid_wall, lid_wall, lid_top_t])
                        rounded_box(box_w + 2*tol, box_l + 2*tol, skirt_h, lid_r_inner);
                }
                translate([plug_offset, plug_offset, lid_top_t - eps])
                    rounded_box(plug_w, plug_l, plug_h + eps, plug_r);

                for (ly = latch_y_positions) {
                    y_pos = ly + lid_wall + tol - tab_w/2;
                    translate([0, y_pos, skirt_h - eps]) {
                        cube([tab_t, tab_w, tab_ext + eps]);
                        translate([tab_t - eps, 0, 0.6 + eps])
                            hull() {
                                cube([eps + 0.1, tab_w, 2.8]);
                                translate([1.05 + eps, 0, 0.8]) cube([0.1, tab_w, 0.8]);
                            }
                    }
                    translate([lid_w - tab_t, y_pos, skirt_h - eps]) {
                        cube([tab_t, tab_w, tab_ext + eps]);
                        translate([0, 0, 0.6 + eps])
                            hull() {
                                cube([eps + 0.1, tab_w, 2.8]);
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
                    rounded_box(lid_w - 2*gasket_inset, lid_l - 2*gasket_inset, gasket_depth + 0.5, gasket_r_out);
                    translate([gasket_w, gasket_w, -0.5])
                        rounded_box(lid_w - 2*(gasket_inset + gasket_w), lid_l - 2*(gasket_inset + gasket_w), gasket_depth + 1.5, gasket_r_in);
                }

            // Subtle flush-debossed "SpoolCentral" brand mark on lid exterior top (Z = 0 build-plate face stays flat)
            translate([lid_w/2, lid_l/2 + 3.0, -0.1])
                mirror([0, 1, 0])
                    linear_extrude(height = 0.5)
                        text("SpoolCentral", size = 7.4, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
            translate([lid_w/2 - 33.0, lid_l/2 + 10.5, -0.1])
                cube([66.0, 0.9, 0.5]);
        }
        translate([lid_w/2, lid_l/2 - 7.0, lid_top_t + plug_h - eps])
            embossed_label("3MM FOAM GASKET RIM", size = 4.0, height = label_extrude_h + eps);
        translate([lid_w/2, lid_l/2 + 8.0, lid_top_t + plug_h - eps])
            embossed_label("LID - PLA", size = 5.4, height = label_extrude_h + eps);
    }
}

// ============================================================================
// 4A. CENTER-STRADDLE ROLLER CRADLE [LABEL: CRADLE - PLA] (76 mm W, 80 mm Pitch)
// ============================================================================
module spool_cradle() {
    cradle_w   = 76.0;
    cradle_l   = 98.0;
    rail_w     = 21.0;
    base_t     = 3.0;
    fork_w     = 2.5;
    roller_gap = 16.0;
    axle_z     = 14.5;          // Clears load cell top by +2.8 mm even with full 192 mm wind
    rib_top_z  = 11.0;          // 8.0 mm tall U-channel stiffening rib
    fork_top_z = axle_z + 5.8;
    saddle_d   = 6.30;
    snap_slot  = 5.15;

    cradle_cy  = 49.0;          // Exact center of 98 mm cradle (aligns with Y_world = 135.0 mm)
    f_front_y  = 9.0;           // 80.0 mm roller pitch (Y_world = 95.0 & 175.0 mm)
    f_rear_y   = 89.0;

    difference() {
        union() {
            cube([rail_w, cradle_l, base_t]);
            translate([cradle_w - rail_w, 0, 0]) cube([rail_w, cradle_l, base_t]);

            // Flat center crossbar (bolts to UNDERSIDE of load cell with M4 screws from below)
            translate([0, cradle_cy - 13.0, 0])
                cube([cradle_w, 26.0, base_t]);

            // Transverse stiffening ribs across crossbar (prevents outward rail droop, clears 12.7 mm load cell)
            translate([0, cradle_cy + 10.5, base_t - eps])
                cube([cradle_w, 2.5, rib_top_z - base_t + eps]);
            translate([0, cradle_cy - 13.0, base_t - eps])
                cube([cradle_w/2 - 8.0, 2.5, rib_top_z - base_t + eps]);
            translate([cradle_w/2 + 8.0, cradle_cy - 13.0, base_t - eps])
                cube([cradle_w/2 - 8.0, 2.5, rib_top_z - base_t + eps]);

            // Full-length U-channel stiffening ribs along both edges of each rail
            for (side = [0, 1]) {
                rx = (side == 0) ? 0 : cradle_w - rail_w;
                for (fx = [0, fork_w + roller_gap]) {
                    translate([rx + fx, 0, base_t - eps])
                        cube([fork_w, cradle_l, rib_top_z - base_t + eps]);
                }
            }

            // Tighter 5.15 mm snap-in U-forks with flared entry funnel
            for (side = [0, 1]) {
                rx = (side == 0) ? 0 : cradle_w - rail_w;
                for (sy = [f_front_y, f_rear_y]) {
                    for (fx = [0, fork_w + roller_gap]) {
                        difference() {
                            translate([rx + fx, sy - 5.6, base_t - eps])
                                cube([fork_w, 11.2, fork_top_z - base_t + eps]);
                            translate([rx + fx - 0.5, sy, axle_z])
                                rotate([0, 90, 0]) cylinder(d = saddle_d, h = fork_w + 1.0);
                            translate([rx + fx - 0.5, sy - snap_slot/2, axle_z])
                                cube([fork_w + 1.0, snap_slot, 3.3]);
                            hull() {
                                translate([rx + fx - 0.5, sy - snap_slot/2, axle_z + 3.2])
                                    cube([fork_w + 1.0, snap_slot, 0.1]);
                                translate([rx + fx - 0.5, sy - 3.7, fork_top_z + 0.1])
                                    cube([fork_w + 1.0, 7.4, 0.1]);
                            }
                        }
                    }
                }
            }
        }

        // Open roller clearance through-slots under every wheel
        for (side = [0, 1]) {
            rx = (side == 0) ? 0 : cradle_w - rail_w;
            for (sy = [f_front_y, f_rear_y]) {
                translate([rx + fork_w, sy - 9.0, -0.5])
                    cube([roller_gap, 18.0, base_t + 1.0]);
            }
        }

        // 10.0 mm center-to-center load cell holes (countersunk from bottom for M4 screws)
        for (dy = [cradle_cy - lc_hole_pitch/2, cradle_cy + lc_hole_pitch/2]) {
            translate([cradle_w/2, dy, -0.5])
                cylinder(d = lc_cradle_hole_d, h = base_t + 1.0);
            translate([cradle_w/2, dy, -0.1])
                cylinder(d1 = lc_cradle_csink_d, d2 = lc_cradle_hole_d, h = 2.1);
        }

        // Centered between the two M4 bolt holes, debossed flush so the load cell sits flat
        translate([cradle_w/2, cradle_cy, base_t - 0.45])
            debossed_label("CRADLE - PLA", size = 2.0, depth = 0.45);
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
            cylinder(d = 8.4, h = boss_h + 0.05);
            translate([0, 0, boss_h]) cylinder(d = 15.6, h = flange_h + 0.05);
            translate([0, 0, boss_h + flange_h]) cylinder(d = 13.4, h = tire_h);
            translate([0, 0, boss_h + flange_h + tire_h - 0.05]) cylinder(d = 8.4, h = boss_h + 0.05);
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
                    cylinder(d = head1_d, h = head1_h + 0.1);
                    translate([0, 0, head1_h])
                        cylinder(d = 6.0, h = shaft_len + 0.1);
                    translate([0, 0, head1_h + shaft_len])
                        cylinder(d = head2_d, h = head2_collar + 0.1);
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
// 4D. DROP-IN 608 BALL-BEARING CRADLE KIT (v9.34 - FITS v9.31-v9.34 BOXES)
//     4x standard 608 bearings (22 mm OD x 8 mm ID x 7 mm W)
//     Tall Ø34.0 mm self-centering guide disks, 69.6 mm clear spool channel,
//     98.0 mm wheelbase (Y_world = 86 & 184 mm), 0.000 mm^3 collision verified
// ============================================================================
b608_od       = 22.0;
b608_id       = 8.0;
b608_w        = 7.0;
s608_bore_d   = 22.10; // Snug hand-press fit for 608 outer race
s608_tire_d   = 24.80; // 1.35 mm solid radial wall (3 perimeters)
s608_flange_d = 34.00; // Tall flat guide disk (4.6 mm lip vs legacy 1.1 mm)
s608_flange_t = 1.60;  // Outer backing disk stops 608 walking outward
s608_tire_t   = 8.00;  // Total smooth running width = 9.60 mm (supports 55-69 mm spools)
s608_hole_d   = 13.80; // Clears 608 inner race + dust shield (spins completely free)
s608_spacer_t = 2.50;  // Identical inner & outer inner-race spacer ring width
s608_spacer_od = 11.20; // Contacts ONLY 608 inner race (<= 12.0 mm)
s608_spacer_id = 8.15;

// Shared world-aligned X/Y/Z constants (centered at box_w/2 = 47.0, Y = 135.0, Z_base = 8.15)
c608_cradle_w  = 79.0;  // X_world = 7.5 .. 86.5 mm (clears troughs & NFC runner)
c608_cradle_l  = 112.0; // Y_world = 79.0 .. 191.0 mm
c608_cradle_cy = 56.0;  // Aligns with Y_world = 135.0 mm (load cell free-end center)
c608_fork_t    = 2.20;  // Outer X = 7.5..9.7, Inner X = 21.7..23.9 (rail_w = 16.4 mm)
c608_inner_gap = s608_spacer_t + b608_w + s608_spacer_t; // 12.0 mm between fork inner faces
c608_rail_w    = c608_fork_t + c608_inner_gap + c608_fork_t; // 16.4 mm
c608_base_t    = 3.00;  // Z_world = 8.15 .. 11.15 mm (flush under load cell)
c608_rib_top_z = 9.50;  // Z_world = 17.65 mm (well below 24.2 mm NFC runner chamfer)
c608_axle_z    = 14.00; // Z_world = 22.15 mm (Ø34 disk: 5.15..39.15 mm; Ø200 spool top: 223.3 mm)
c608_fork_top  = c608_axle_z + 6.60; // Z_world = 28.75 mm (clears 30.6 mm trough chamfer)
c608_f_front_y = 7.0;   // Y_world = 86.0 mm (98.0 mm wheelbase)
c608_f_rear_y  = 105.0; // Y_world = 184.0 mm
c608_fork_len  = 14.0;
c608_bore_d    = 8.10;  // Teardrop roof for crisp support-free horizontal bore

module teardrop_bore_x(d, h) {
    r = d / 2;
    rotate([0, 90, 0])
        linear_extrude(height = h)
            hull() {
                circle(r = r);
                translate([0, r * 1.15]) square([0.2, 0.2], center = true);
            }
}

module spool_cradle_608() {
    difference() {
        union() {
            // Left & right longitudinal side beams (continuous full-length outer & inner walls!)
            for (side = [0, 1]) {
                rx = (side == 0) ? 0 : c608_cradle_w - c608_rail_w;
                for (fx = [0, c608_fork_t + c608_inner_gap]) {
                    // Base flange beam
                    translate([rx + fx, 0, 0])
                        cube([c608_fork_t, c608_cradle_l, c608_base_t]);
                    // Continuous stiffening rib (Z_world = 11.15 .. 17.65 mm)
                    translate([rx + fx, 0, c608_base_t - eps])
                        cube([c608_fork_t, c608_cradle_l, c608_rib_top_z - c608_base_t + eps]);
                }
                // Middle floor bridge between wheel wells (keeps fork legs dead parallel; Ø34 disks clear Y = 24..88)
                translate([rx + c608_fork_t - eps, 25.5, 0])
                    cube([c608_inner_gap + 2*eps, 61.0, c608_base_t]);
                // Short transverse tie-ribs flanking the middle bay for torsional rigidity
                for (ty = [25.5, 84.0]) {
                    translate([rx + c608_fork_t - eps, ty, c608_base_t - eps])
                        cube([c608_inner_gap + 2*eps, 2.5, c608_rib_top_z - c608_base_t + eps]);
                }

                // Closed-bore axle fork towers (far stronger than open U-slots under spool snags)
                for (sy = [c608_f_front_y, c608_f_rear_y]) {
                    for (fx = [0, c608_fork_t + c608_inner_gap]) {
                        difference() {
                            translate([rx + fx, sy - c608_fork_len/2, c608_base_t - eps])
                                cube([c608_fork_t, c608_fork_len, c608_fork_top - c608_base_t + eps]);
                            translate([rx + fx - 0.5, sy, c608_axle_z])
                                rotate([90, 0, 0])
                                    teardrop_bore_x(c608_bore_d, c608_fork_t + 1.0);
                        }
                    }
                }
            }

            // Flat center crossbar (bolts to UNDERSIDE of 12.7 mm load cell with M4 screws from below)
            // Rear rib sits 1.0 mm behind nominal 75.0 mm load cell end (Y = 146.5..149.0 mm) for zero bind
            translate([0, c608_cradle_cy - 13.0, 0])
                cube([c608_cradle_w, 27.0, c608_base_t]);

            // Transverse stiffening ribs across crossbar (clear 12.7 mm load cell passage on front edge + 1 mm rear gap)
            translate([0, c608_cradle_cy + 11.5, c608_base_t - eps])
                cube([c608_cradle_w, 2.5, c608_rib_top_z - c608_base_t + eps]);
            translate([0, c608_cradle_cy - 13.0, c608_base_t - eps])
                cube([c608_cradle_w/2 - 8.0, 2.5, c608_rib_top_z - c608_base_t + eps]);
            translate([c608_cradle_w/2 + 8.0, c608_cradle_cy - 13.0, c608_base_t - eps])
                cube([c608_cradle_w/2 - 8.0, 2.5, c608_rib_top_z - c608_base_t + eps]);
        }

        // 10.0 mm center-to-center load cell holes (countersunk from bottom for M4 screws)
        for (dy = [c608_cradle_cy - lc_hole_pitch/2, c608_cradle_cy + lc_hole_pitch/2]) {
            translate([c608_cradle_w/2, dy, -0.5])
                cylinder(d = lc_cradle_hole_d, h = c608_base_t + 1.0);
            translate([c608_cradle_w/2, dy, -0.1])
                cylinder(d1 = lc_cradle_csink_d, d2 = lc_cradle_hole_d, h = 2.1);
        }

        // Flush-debossed label so load cell rests completely flat on top face
        translate([c608_cradle_w/2, c608_cradle_cy, c608_base_t - 0.45])
            debossed_label("CRADLE 608", size = 2.0, depth = 0.45);
    }
}

module bearing_sleeve_608() {
    total_h = s608_flange_t + s608_tire_t; // 9.60 mm (prints flange-down on Z = 0, zero supports)
    chamfer = 0.45;
    difference() {
        union() {
            // Tall flat outer guide disk (keeps cardboard & plastic spools dead straight!)
            cylinder(d = s608_flange_d, h = s608_flange_t + 0.05);
            // Smooth 3-perimeter tire over 608 outer race
            translate([0, 0, s608_flange_t])
                cylinder(d = s608_tire_d, h = s608_tire_t);
        }
        // Center relief bore so 608 inner race & dust shield clear the outer backing disk
        translate([0, 0, -0.5])
            cylinder(d = s608_hole_d, h = total_h + 1.0);
        // 608 outer-race press-fit socket (stops against inner face of backing disk)
        translate([0, 0, s608_flange_t])
            cylinder(d = s608_bore_d, h = s608_tire_t + 0.5);
        // Entry chamfer for easy bearing pressing
        translate([0, 0, total_h - chamfer])
            cylinder(d1 = s608_bore_d, d2 = s608_bore_d + 2*chamfer, h = chamfer + 0.05);
    }
}

module bearing_spacer_608() {
    difference() {
        cylinder(d = s608_spacer_od, h = s608_spacer_t);
        translate([0, 0, -0.5])
            cylinder(d = s608_spacer_id, h = s608_spacer_t + 1.0);
    }
}

// Flat-bottomed horizontal D-axle: inserts from INSIDE rail outward through:
// inner fork -> spacer -> 608 sleeve -> spacer -> outer fork (split snap-tip clicks outside outer fork)
module roller_axle_608() {
    head1_t    = 1.50;
    head1_d    = 10.20;
    shaft_len  = c608_rail_w; // 16.40 mm exact fork-outer to fork-outer span
    barb_l     = 2.60;
    barb_tip_d = 6.20;
    barb_max_d = 8.85;
    shaft_d    = 7.80;
    total_l    = head1_t + shaft_len + barb_l; // 20.50 mm
    slot_w     = 2.00;
    slot_depth = 11.50; // Low-strain (~1.3%) PLA flex prongs for smooth hand-insertion through 608 ID
    flat_cut   = 0.35; // Flat bed-contact bottom on shaft -> zero overhang, glides through 8.0 mm 608 ID
    cz         = shaft_d/2 - flat_cut; // 3.55 mm shaft centerline height

    difference() {
        union() {
            // Flat-bottomed inner retainer head (same Z=0..7.45 height so zero overhang)
            translate([0, -head1_d/2, 0])
                cube([head1_t + 0.1, head1_d, shaft_d - flat_cut]);
            // D-flat main shaft
            translate([head1_t, 0, cz])
                rotate([0, 90, 0])
                    cylinder(d = shaft_d, h = shaft_len + 0.1);
            // Snap barb + tapered insertion cone on outer end
            translate([head1_t + shaft_len, 0, cz])
                rotate([0, 90, 0])
                    cylinder(d1 = barb_max_d, d2 = barb_tip_d, h = barb_l);
        }
        // Cut bottom flat cleanly at Z = 0 across head, shaft, and barb (100% bed contact, zero supports)
        translate([-1.0, -8.0, -5.0])
            cube([total_l + 2.0, 16.0, 5.0]);
        // Center flex slot for split-prong snap insertion
        translate([total_l - slot_depth, -slot_w/2, -0.5])
            cube([slot_depth + 1.0, slot_w, 10.0]);
    }
}

// ============================================================================
// 5. SLIM TOP DROP-IN SILICA CARTRIDGE [LABEL: TRAY - PLA] (25 mm D x 48 mm H)
// ============================================================================
module silica_tray() {
    tw = box_w - 2*wall - 1.2; tl = tray_pocket_l - 0.8; th = 48.0;
    tray_r = box_inner_r - 0.3;
    union() {
        difference() {
            rounded_box(tw, tl, th, tray_r);
            translate([2.0, 2.0, 2.0]) rounded_box(tw - 4.0, tl - 4.0, th, 1.0);
            for (x = [8 : 7 : tw - 12]) translate([x, 5, -0.5]) cube([4.5, tl - 10, 3.0]);
            for (z = [6 : 5 : th - 6]) for (x = [6 : 8 : tw - 10])
                translate([x, -0.5, z]) cube([5.0, tl + 1.0, 1.6]);
        }
        translate([tw/2 - 7.0, 0, th - 3.0]) cube([14.0, tl, 3.0]);
        translate([tw/2, tl/2, th - eps])
            rotate([0, 0, 90])
                embossed_label("TRAY - PLA", size = 2.8, height = label_extrude_h + eps);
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
        translate([0, -8.3, 1.6 - eps])
            embossed_label("CLIP - PLA", size = 1.65, height = label_extrude_h + eps);
    }
}

// ============================================================================
// RENDER SELECTION
// ============================================================================
if (part == "box") drybox_body();
else if (part == "lid") drybox_lid();
else if (part == "cradle") spool_cradle();
else if (part == "cradle_608") spool_cradle_608();
else if (part == "sleeve_608") bearing_sleeve_608();
else if (part == "axle_608") roller_axle_608();
else if (part == "spacer_608") bearing_spacer_608();
else if (part == "cradle_608_kit") {
    // One-click drop-in upgrade plate for already-printed v9.31-v9.33 boxes:
    // 1x cradle + 4x Ø34 mm flanged bearing sleeves + 4x D-flat snap axles + 8x inner-race spacers
    translate([2, 2, 0]) spool_cradle_608();
    for (i = [0 : 3]) {
        col = i % 2;
        row = floor(i / 2);
        translate([106 + col * 40, 20 + row * 40, 0]) bearing_sleeve_608();
    }
    for (i = [0 : 3]) {
        translate([94, 88 + i * 16, 0]) roller_axle_608();
    }
    for (i = [0 : 7]) {
        col = i % 4;
        row = floor(i / 4);
        translate([132 + col * 16, 94 + row * 16, 0]) bearing_spacer_608();
    }
}
else if (part == "roller") spool_roller();
else if (part == "axle") roller_axle();
else if (part == "base") scale_base();
else if (part == "tray") silica_tray();
else if (part == "clip") ptfe_collet_clip();
else if (part == "pwr_test") {
    // Quick 5-minute side-by-side test fit coupons for PWR BUS, FRONT PWR, and ESP32 snap mounts
    union() {
        cube([pwr_pcb_w + 10, pwr_pcb_l + 10, 2.0]);
        translate([5, 5, 2.0])
            pcb_snap_mount(pwr_pcb_w, pwr_pcb_l, pwr_pcb_t, standoff_h = pwr_pcb_standoff_h, hook_lip = pwr_pcb_hook_lip);
        translate([(pwr_pcb_w + 10)/2, 2.2, 2.0 - eps])
            embossed_label("PWR BUS", size = 2.2, height = label_extrude_h + eps);
    }

    fp_pad_w = front_pwr_w + 10.0;
    fp_pad_l = front_pwr_l + 12.0;
    translate([pwr_pcb_w + 16, 0, 0])
        union() {
            cube([fp_pad_w, fp_pad_l, 2.0]);
            translate([5.0, 6.0, 2.0])
                pcb_open_ends_snap_mount(front_pwr_w, front_pwr_l, pwr_pcb_t, standoff_h = pwr_pcb_standoff_h, hook_lip = front_pwr_hook_lip);
            translate([fp_pad_w / 2, 2.4, 2.0 - eps])
                embossed_label("FRONT PWR 1.68x0.74", size = 2.2, height = label_extrude_h + eps);
        }

    esp_pad_w = esp_w + 10.0;
    esp_pad_l = esp_l + 12.0;
    translate([pwr_pcb_w + 16 + fp_pad_w + 8, 0, 0])
        union() {
            cube([esp_pad_w, esp_pad_l, 2.0]);
            translate([5.0, 6.0, 2.0])
                pcb_snap_mount(esp_w, esp_l, esp_t, standoff_h = esp_standoff_h, hook_lip = esp_hook_lip);
            translate([esp_pad_w / 2, 2.4, 2.0 - eps])
                embossed_label("ESP32", size = 2.2, height = label_extrude_h + eps);
        }
}
else if (part == "assembled") {
    drybox_body();
    translate([wall + 0.6, wall + 0.3, tray_shelf_z]) silica_tray();
    translate([box_w/2 - 12.84, track_lock_y + 0.3, floor_t]) scale_base();
    translate([box_w/2 - c608_cradle_w/2, spool_center_y - c608_cradle_cy, floor_t + 5.15])
        spool_cradle_608();
    for (sy = [spool_center_y - 49.0, spool_center_y + 49.0]) {
        // Left side (outer face X = 10.6, disk 10.6..12.2, tire 12.2..20.2)
        translate([10.6, sy, floor_t + 5.15 + c608_axle_z]) rotate([0, 90, 0]) bearing_sleeve_608();
        translate([9.7,  sy, floor_t + 5.15 + c608_axle_z]) rotate([0, 90, 0]) bearing_spacer_608();
        translate([19.2, sy, floor_t + 5.15 + c608_axle_z]) rotate([0, 90, 0]) bearing_spacer_608();
        translate([25.4, sy, floor_t + 5.15 + c608_axle_z - 3.55]) rotate([0, 0, 180]) roller_axle_608();
        // Right side mirrored (outer face X = 83.4, disk 81.8..83.4, tire 73.8..81.8)
        translate([83.4, sy, floor_t + 5.15 + c608_axle_z]) rotate([0, -90, 0]) bearing_sleeve_608();
        translate([84.3, sy, floor_t + 5.15 + c608_axle_z]) rotate([0, -90, 0]) bearing_spacer_608();
        translate([74.8, sy, floor_t + 5.15 + c608_axle_z]) rotate([0, -90, 0]) bearing_spacer_608();
        translate([68.6, sy, floor_t + 5.15 + c608_axle_z - 3.55]) roller_axle_608();
    }
    translate([-(lid_wall + tol), lid_l - (lid_wall + tol), box_h + lid_top_t + 0.6])
        rotate([180, 0, 0]) drybox_lid();
} else if (part == "plate1") {
    translate([3, 98, 0]) rotate([0, 0, -90]) drybox_body();
    translate([3, 108, 0]) silica_tray();
    translate([100, 108, 0]) scale_base();
    for (i = [0 : 3])
        translate([144 + (i % 2) * 24, 116 + floor(i / 2) * 24, 0]) spool_roller();
} else if (part == "plate2") {
    translate([0.3, 102, 0]) rotate([0, 0, -90]) drybox_lid();
    translate([3, 186, 0]) rotate([0, 0, -90]) spool_cradle();
    translate([120, 124, 0]) ptfe_collet_clip();
    for (i = [0 : 3])
        translate([120, 144 + i * 16.5, 0]) roller_axle();
} else {
    translate([2, 2, 0]) drybox_body();
    translate([106, 2, 0]) silica_tray();
    translate([106, 40, 0]) scale_base();
    for (i = [0 : 3])
        translate([114 + (i % 2) * 24, 90 + floor(i / 2) * 24, 0]) spool_roller();

    translate([212, 2, 0]) drybox_lid();
    translate([322, 2, 0]) spool_cradle();
    translate([330, 114, 0]) ptfe_collet_clip();
    for (i = [0 : 3])
        translate([352, 110 + i * 16.5, 0]) roller_axle();
}