// ============================================================================
// SPOOLCENTRAL PRUSA MK4S / MK4 / MK3.9S OVERHEAD REVERSE-BOWDEN PTFE GUIDE (v1.0)
// ============================================================================
// Purpose:
//   Lets you place your SpoolCentral Smart Drybox Node cleanly on the workbench
//   BESIDE your Prusa MK4S (zero top-heavy frame mass, zero Input Shaper ringing,
//   zero load-cell vibration, eye-level OLED, effortless spool swaps) while
//   routing a continuous 4 mm OD (2.5 mm ID recommended) reverse-Bowden PTFE tube
//   from the Node's PC4-M10 coupler up over the MK4S frame and down into the
//   Nextruder — keeping filament airtight all the way to the extruder!
//
// Features:
//   - Snap-on saddle fits the standard 6.0 mm Prusa MK3S+/MK3.9S/MK4/MK4S
//     aluminum Z-frame top bar (no screws, no permanent modification).
//   - Tool-free snap-in C-clip holds a 4.0 mm OD PTFE tube securely while
//     allowing you to pop the tube in/out without unloading filament.
//   - Also supports optional `guide_mode = "pc4_m10"` if you prefer a threaded
//     PC4-M10 pass-through coupler instead of the snap-in PTFE clip.
//   - Prints flat on its side in ~15 minutes (~12 g PETG or PLA), 100% support-free.
// ============================================================================

guide_mode      = "snap_ptfe"; // "snap_ptfe" (tool-free 4mm OD C-clip) | "pc4_m10" (M10 coupler bore)
frame_t         = 6.25;        // Prusa 6.0 mm aluminum frame + 0.25 mm print fit clearance
saddle_depth    = 24.0;        // Vertical engagement down the front & rear of the 40 mm frame bar
cheek_t         = 3.4;         // Front & rear saddle wall thickness
top_bridge_t    = 4.2;
guide_w         = 18.0;        // Width along the MK4S X-axis (Z height when printed flat on side)

// PTFE guide arm positioning (positions PTFE smoothly above & slightly forward of frame for Nextruder)
arm_reach_fwd   = 26.0;        // Forward offset from frame center toward Nextruder plane
arm_height_up   = 32.0;        // Height above top of aluminum frame for a gentle kink-free PTFE arc
arm_t           = 5.2;

// 4.0 mm OD PTFE snap-in C-clip parameters
ptfe_od         = 4.25;        // 4.0 mm PTFE tube + 0.25 mm snug grip clearance
ptfe_slit_w     = 3.25;        // Snap-in entry mouth (tube presses in cleanly and stays locked)
clip_outer_d    = 11.4;

// Optional PC4-M10 pass-through coupler hole (self-tapping M10x1)
pc4_bore_d      = 9.4;

$fn = 48;
eps = 0.05;

// Printed flat on its side (guide_w along +Z) so EVERY overhang & clip prints 100% support-free!
// Local coordinates in XY plane:
//   X = front (+X) / rear (-X) relative to MK4S aluminum frame center
//   Y = up (+Y) / down (-Y) relative to top of MK4S aluminum frame (Y = 0 is top edge of frame)
//   Z = width along MK4S X-axis (0 .. guide_w)
module mk4s_ptfe_guide_2d() {
    half_f = frame_t / 2;
    outer_x = half_f + cheek_t;

    difference() {
        union() {
            // 1. Frame saddle straddling the 6.0 mm aluminum top bar
            hull() {
                translate([-outer_x, -saddle_depth]) square([outer_x * 2, saddle_depth + top_bridge_t]);
            }

            // 2. Swept gusseted arm rising gently up and forward toward the Nextruder plane
            hull() {
                translate([-outer_x + 1.0, 0]) circle(r = top_bridge_t / 2);
                translate([outer_x - 1.5, 0])  circle(r = top_bridge_t / 2);
                translate([arm_reach_fwd, arm_height_up]) circle(r = clip_outer_d / 2);
            }
            // Extra triangular stiffening rib from front cheek up to arm
            hull() {
                translate([outer_x - 1.5, -10.0]) circle(r = 2.0);
                translate([outer_x - 1.5, 0])     circle(r = 2.0);
                translate([arm_reach_fwd * 0.55, arm_height_up * 0.55]) circle(r = 2.4);
            }

            // 3. Outer PTFE ring / coupler boss at arm tip
            translate([arm_reach_fwd, arm_height_up])
                circle(d = (guide_mode == "pc4_m10") ? 15.6 : clip_outer_d);
        }

        // Cut out 6.25 mm aluminum frame slot with slight flared bottom entry lead-in
        translate([-half_f, -saddle_depth - 1.0])
            square([frame_t, saddle_depth + 1.0]);
        // Subtle 45-deg bottom entry chamfers so it clips smoothly onto the aluminum frame
        polygon([
            [-half_f - 1.2, -saddle_depth - 0.1],
            [-half_f,       -saddle_depth - 0.1],
            [-half_f,       -saddle_depth + 1.4]
        ]);
        polygon([
            [ half_f + 1.2, -saddle_depth - 0.1],
            [ half_f,       -saddle_depth - 0.1],
            [ half_f,       -saddle_depth + 1.4]
        ]);

        // Weight-relief cutout inside the swept arm triangle (saves filament & looks clean)
        hull() {
            translate([outer_x + 4.5, 5.5])  circle(r = 2.2);
            translate([arm_reach_fwd * 0.62, arm_height_up * 0.62 - 4.0]) circle(r = 2.0);
            translate([outer_x + 4.5, 13.5]) circle(r = 2.0);
        }

        // PTFE tube bore + snap-in front slit (or PC4-M10 threaded bore)
        translate([arm_reach_fwd, arm_height_up]) {
            if (guide_mode == "pc4_m10") {
                circle(d = pc4_bore_d);
            } else {
                circle(d = ptfe_od);
                // Front-facing (+X) snap-in entry slit with flared mouth
                translate([0, -ptfe_slit_w / 2])
                    square([clip_outer_d, ptfe_slit_w]);
                polygon([
                    [clip_outer_d/2 - 1.2, -ptfe_slit_w/2],
                    [clip_outer_d/2 + 1.0, -ptfe_slit_w/2 - 1.4],
                    [clip_outer_d/2 + 1.0,  ptfe_slit_w/2 + 1.4],
                    [clip_outer_d/2 - 1.2,  ptfe_slit_w/2]
                ]);
            }
        }
    }
}

// Extrude flat on Z = 0 with subtle raised "SpoolCentral" text on the top side face
union() {
    linear_extrude(height = guide_w)
        mk4s_ptfe_guide_2d();

    // Subtle 0.6 mm raised brand mark centered squarely on the solid top bridge
    translate([0, 1.8, guide_w - eps])
        linear_extrude(height = 0.6 + eps)
            text("SC", size = 2.8, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
}
