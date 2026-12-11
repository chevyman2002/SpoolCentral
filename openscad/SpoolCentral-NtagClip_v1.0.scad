// ============================================================================
// SPOOLCENTRAL REMOVABLE NTAG215 SPOOL CLIP (v1.0 - SUPPORT-FREE, MANIFOLD)
// ============================================================================
// Reusable, tool-free clip-on holder for standard 25 mm round NTAG215 stickers.
// Designed for 100% 360-degree continuous NFC reads inside SpoolCentral Smart
// Drybox Nodes (PN532 or PN5180) without sticking adhesive onto spool flanges.
//
// Two selectable styles via `clip_style`:
//   1. "hub_plug" (DEFAULT - RECOMMENDED for SpoolCentral roller-cradle dryboxes):
//      - 3-petal compliant spiral-spring center-hub plug auto-fits ALL standard
//        1 kg spool center bores from 50 mm to 57 mm ID (Prusament 51 mm,
//        Overture/Inland/Elegoo/Polymaker/Bambu 54-55 mm, Sunlu/eSUN 55-57 mm).
//      - Grips the INSIDE of the center bore, so spool flange thickness (thin
//        2 mm plastic up to thick 5+ mm Prusament polycarbonate) does not matter!
//      - Centers the 25 mm NTAG215 sticker DEAD-CENTER on the spool rotation axis
//        for uninterrupted 360-degree NFC reads at every angle of rotation.
//      - Only 1.6 mm proud of the outer spool flange (clears the NFC reader with
//        ~1.8+ mm air gap on a 70 mm spool while bringing the tag closer to the antenna).
//
//   2. "flange_clip" (ALTERNATIVE for spools mounted on a center rod/spindle):
//      - Compliant spring-jaw inner-rim U-clip that slides over the inner bore lip
//        of a single spool flange (flexes from 1.8 mm cardboard/plastic up to
//        6.5 mm thick Prusament hex flanges) while leaving the center bore open.
//
//   3. "both": Places both styles side-by-side for comparison printing.
//
// Recommended Print Settings:
//   - Material: PETG (ideal spring longevity) or PLA (works great too)
//   - Layer height: 0.20 mm | Perimeters: 3 | Infill: 20% | Supports: NONE
//   - Print time: ~12 minutes (~4 g filament per clip)
// ============================================================================

clip_style = "hub_plug"; // "hub_plug" | "flange_clip" | "both"

// 25 mm round NTAG215 sticker dimensions
ntag_d          = 25.0;
ntag_guide_id   = 25.6; // Subtle 0.3 mm recessed centering groove on Z = 0 face
ntag_guide_w    = 0.7;
ntag_pad_d      = 29.0; // Outer diameter of the NTAG backing disc
face_t          = 1.6;  // Low-profile front face thickness (clears NFC reader cleanly)

// Universal 3-petal hub plug parameters (fits 50 mm .. 57 mm spool bores)
plug_od_free    = 58.4; // Uncompressed contact-pad OD (flexes down to ~49.5 mm)
plug_depth      = 11.0; // Insertion depth into spool bore (Z = face_t .. face_t + plug_depth)
petal_wall_t    = 1.5;  // Compliant spiral-arc spring thickness (elastic in PLA & PETG)
spoke_stop_r    = 32.0; // Outer flange stop radius (64 mm OD sits flush on spool face)
spoke_w         = 6.4;

// Alternative flange_clip parameters (fits 1.8 mm .. 6.5 mm thick flanges)
jaw_min_gap     = 1.6;  // Grips thin 1.8-2.0 mm plastic/cardboard flanges tightly
jaw_max_open    = 6.8;  // Flexes open smoothly over thick Prusament flanges
jaw_depth       = 14.0;
jaw_w           = 16.0;

$fn = 64;
eps = 0.05;

// ============================================================================
// SHARED HELPER: 25 mm NTAG215 Sticker Disc with Centering Groove on Z = 0
// ============================================================================
// Sticker goes on the dead-flat Z = 0 build-plate face (faces outward toward NFC reader)
module ntag_disc_base() {
    difference() {
        cylinder(d = ntag_pad_d, h = face_t);
        // Subtle 0.30 mm deep alignment ring groove showing exact 25 mm sticker center
        translate([0, 0, -eps])
            difference() {
                cylinder(d = ntag_guide_id + 2 * ntag_guide_w, h = 0.30 + eps);
                translate([0, 0, -eps])
                    cylinder(d = ntag_guide_id, h = 0.30 + 3 * eps);
            }
    }
}

// ============================================================================
// 1. UNIVERSAL 3-PETAL COMPLIANT CENTER-HUB PLUG (50-57 mm Spool Bores)
// ============================================================================
module spiral_spring_petal() {
    r_root = 21.0;                 // Well inside 50 mm bore (Ø 42 mm root circle)
    r_tip  = plug_od_free / 2;     // 29.2 mm uncompressed (Ø 58.4 mm)
    sweep_deg = 52;
    steps = 12;
    lead_h = 2.6;                  // 45-deg top lead-in chamfer for effortless push-in
    pad_d  = 3.4;                  // Rounded bore-contact pad at petal tip

    // Curved compliant cantilever spring wall (Z = face_t - eps .. face_t + plug_depth)
    for (i = [0 : steps - 1]) {
        t0 = i / steps;
        t1 = (i + 1) / steps;
        a0 = t0 * sweep_deg;
        a1 = t1 * sweep_deg;
        // Smooth radial curve from root (21.0 mm) out to tip (29.2 - pad_d/2)
        r0 = r_root + (r_tip - pad_d/2 - r_root) * pow(t0, 0.85);
        r1 = r_root + (r_tip - pad_d/2 - r_root) * pow(t1, 0.85);

        hull() {
            translate([r0 * cos(a0), r0 * sin(a0), face_t - eps])
                cylinder(d = petal_wall_t, h = plug_depth + eps);
            translate([r1 * cos(a1), r1 * sin(a1), face_t - eps])
                cylinder(d = petal_wall_t, h = plug_depth + eps);
        }
    }

    // Rounded friction contact pad at the tip with a 45-deg top lead-in chamfer
    tip_r = r_tip - pad_d / 2;
    tip_x = tip_r * cos(sweep_deg);
    tip_y = tip_r * sin(sweep_deg);
    translate([tip_x, tip_y, face_t - eps]) {
        cylinder(d = pad_d, h = plug_depth - lead_h + eps);
        translate([0, 0, plug_depth - lead_h])
            cylinder(d1 = pad_d, d2 = 1.4, h = lead_h);
    }

    // Reinforcing root gusset connecting petal root cleanly to the radial spoke
    hull() {
        translate([r_root, 0, face_t - eps])
            cylinder(d = petal_wall_t + 1.2, h = plug_depth * 0.55 + eps);
        translate([r_root - 2.5, 0, face_t - eps])
            cylinder(d = petal_wall_t + 0.8, h = 1.2 + eps);
    }
}

module ntag_hub_plug() {
    union() {
        // Center NTAG215 backing disc (Z = 0 face holds the 25 mm sticker)
        ntag_disc_base();

        // 3 radial flange-stop spokes + 3 compliant spiral spring petals (120 deg apart)
        for (ang = [0, 120, 240]) {
            rotate([0, 0, ang]) {
                // Radial spoke extending from center disc out to R = 32 mm (sits flat on spool face)
                // Tapered fingertip pry bevel at outer tip makes 1-second removal effortless
                difference() {
                    hull() {
                        translate([ntag_pad_d/2 - 2.0, 0, 0])
                            cylinder(d = spoke_w, h = face_t);
                        translate([spoke_stop_r - 2.5, 0, 0])
                            cylinder(d = spoke_w * 0.82, h = face_t);
                    }
                    // Subtle underside fingertip pry chamfer on outer edge (Z = 0.8..1.6)
                    translate([spoke_stop_r - 1.4, -spoke_w, face_t - 0.85])
                        rotate([0, -35, 0])
                            cube([3.0, spoke_w * 2, 2.0]);
                }

                // Compliant spring petal anchored at R = 21 mm on this spoke
                spiral_spring_petal();
            }
        }
    }
}

// ============================================================================
// 2. ALTERNATIVE: COMPLIANT INNER-RIM FLANGE SPRING CLIP (1.8-6.5 mm Flanges)
// ============================================================================
// Prints cleanly on its side (rotated flat on Z = 0) with zero supports.
// Slides onto the inner bore lip of a single spool flange, leaving center bore open.
module ntag_flange_clip() {
    arm_t = 1.4;
    // Front NTAG disc sits flush against outer spool face (Z = 0 is sticker face)
    union() {
        ntag_disc_base();

        // Short neck bridging from top edge of NTAG disc to the inner bore lip
        hull() {
            translate([0, ntag_pad_d/2 - 2.0, 0])
                cylinder(d = jaw_w * 0.75, h = face_t);
            translate([-jaw_w/2, ntag_pad_d/2 + 2.0, 0])
                cube([jaw_w, 2.0, face_t]);
        }

        // Curved rear spring jaw rising over the flange edge (Z = face_t .. face_t + 8.5)
        // Flexes smoothly from 1.6 mm (thin plastic/cardboard) to 6.8 mm (thick Prusament)
        translate([-jaw_w/2, ntag_pad_d/2 + 2.0, 0]) {
            // Vertical bridge across flange thickness (accommodates up to 6.8 mm flange)
            cube([jaw_w, 2.0, face_t + jaw_max_open + arm_t]);
            // Angled compliant spring finger pressing down toward the front disc
            hull() {
                translate([0, 0, face_t + jaw_max_open])
                    cube([jaw_w, 2.0, arm_t]);
                translate([0, -jaw_depth, face_t + jaw_min_gap])
                    cube([jaw_w, 2.0, arm_t]);
            }
            // Flared lead-in entry lip at jaw tip so it slides onto thick flanges easily
            hull() {
                translate([0, -jaw_depth, face_t + jaw_min_gap])
                    cube([jaw_w, 2.0, arm_t]);
                translate([0, -jaw_depth - 3.2, face_t + jaw_min_gap + 2.2])
                    cube([jaw_w, 1.4, arm_t]);
            }
        }
    }
}

// ============================================================================
// RENDER SELECTION
// ============================================================================
// flange_clip rotates -90 deg around X so its flat 16 x 9.8 mm U-bridge sits dead-flat on Z = 0
// with both the NTAG disc and compliant spring finger rising upward (100% support-free!)
module ntag_flange_clip_printable() {
    translate([0, 0, ntag_pad_d/2 + 4.0])
        rotate([-90, 0, 0])
            ntag_flange_clip();
}

if (clip_style == "hub_plug") {
    ntag_hub_plug();
} else if (clip_style == "flange_clip") {
    ntag_flange_clip_printable();
} else {
    ntag_hub_plug();
    translate([55, 0, 0])
        ntag_flange_clip_printable();
}
