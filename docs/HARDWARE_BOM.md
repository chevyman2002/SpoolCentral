# SpoolCentral Smart Drybox Node — Hardware Bill of Materials (BOM)

**Target Enclosures:**
- **Flagship Smart Drybox Node:** [`openscad/SpoolCentral-Node_v9.31.scad`](../openscad/SpoolCentral-Node_v9.31.scad) *(complete airtight drybox with integrated roller cradle, desiccant cartridge & side-wall RFID)*
- **Universal Drop-In Scale Puck:** [`openscad/SpoolCentral-ScalePuck_v1.0.scad`](../openscad/SpoolCentral-ScalePuck_v1.0.scad) *(low-profile drop-in scale & telemetry puck for 4L cereal dryboxes, IKEA Samla, PolyDryer, and open shelf racks)*
**Optional Solderless Carrier PCB:** [`hardware/carrier-pcb/README.md`](../hardware/carrier-pcb/README.md) (`SpoolCentral Carrier PCB v1.0` — `54 × 38 mm`, JLCPCB-ready KiCad 8 schematic & [`bom_jlcpcb.csv`](../hardware/carrier-pcb/bom_jlcpcb.csv))
**Target Firmware:** [`esp32-C3-SuperMini/SpoolCentral-Node.ino`](../esp32-C3-SuperMini/SpoolCentral-Node.ino) (`v8.8` — Unified Hub/Node, Auto-Detect PN5180/PN532)

This BOM covers everything needed to build either a full **Flagship Smart Drybox Node** (`v9.31`) or a compact **Universal Drop-In Scale Puck** (`v1.0`), using either the **Solderless SpoolCentral Carrier PCB v1.0** (recommended for kits/fleets) or hand-wired **DIY perfboards**.

> Looking for pinouts, wiring diagrams, Carrier PCB connectors, print settings, and calibration steps? See **[WIRING_AND_ASSEMBLY.md](WIRING_AND_ASSEMBLY.md)**.

---

## 1. Core Electronics (Per Node)

| Qty | Component | Key Specification / Fitment | Notes |
|---:|---|---|---|
| 1 | **ESP32-C3 SuperMini** | USB-C, 4 MB Flash, `~18.6 × 23.1 mm` PCB | Snaps into front-left `ESP32` floor mount (`3.68 mm` solder clearance underneath). |
| 1 | **5 kg Straight-Bar Load Cell + HX711 24-bit ADC** | 75 mm aluminum bar (`10.0 mm` hole pair pitch, `54.0 mm` pair-to-pair span, M4 tapped holes); HX711 PCB `~21.1 × 34.6 mm` | HX711 snaps into protected front-center `HX711` floor mount (rotated 90° under OLED). |
| 1 | **SSD1306 0.96" I2C OLED Display** | `128 × 64 px`, 4-pin I2C (`0x3C`), `~28.1 × 28.6 mm` PCB | Drops top-down into front vertical C-channel (`23.2 × 12.2 mm` viewing window). |
| 1 | **AHT20 Temp / Humidity Sensor** | I2C (`0x38`), `~10.8 × 15.3 mm` breakout PCB | Snaps into front-right `AHT20` floor mount. |
| 1 | **RFID Reader Module** *(pick one — auto-detected at boot)* | See comparison table below | Firmware v8.8 automatically probes SPI **PN5180** and I2C **PN532** at startup with zero code changes. |
| 0–1 | **6 × 6 mm Tactile Push-Button** *(Optional)* | 2-pin momentary switch | Not required in `v9.31` (front `RST` mount was replaced by `FRONT PWR`; use Web UI **Remote Tare**). Plugs directly into `J8` on the Carrier PCB v1.0 (`GPIO 10` -> `GND`) if desired. |

### RFID Reader Selection (Pick One per Node)

| Feature | **PN5180 (Recommended / Commercial Kit Standard)** | **PN532 (Budget / DIY Option)** |
|---|---|---|
| **Bus / Interface** | **SPI** (`GPIO 0, 1, 2, 3, 20, 21`) | **I2C** (shared `GPIO 6 / 7`, DIP switches `SEL0=1, SEL1=0`) |
| **Voltage Required** | **Both `5V` (RF driver) AND `3.3V` (SPI logic)** | **`3.3V` only** (logic + RF) |
| **Supported Tag Standards** | **NTAG213/215/216**, **OpenSpool**, **Bambu Lab MIFARE Classic 1K**, **Prusa OpenPrintTag (ISO15693 / NFC-V)** | **NTAG213/215/216**, **OpenSpool**, **Bambu Lab MIFARE Classic 1K** |
| **OpenSCAD Parameter** | `rfid_type = "pn5180"` (`40.0 × 38.0 mm` PCB) | `rfid_type = "pn532"` (`43.2 × 40.8 mm` PCB) |
| **Best For** | Commercial kits, Prusa fleet users, mixed-brand print farms | Lowest-cost DIY builds using NTAG215 stickers / Bambu spools |

> **Important PN5180 Note:** Standard blue/red PN5180 breakouts require **both** the `5V` pin (to drive the RF field) and the `3.3V` pin (for SPI logic level compatibility with the ESP32-C3). Leaving `5V` unconnected results in silent tag-read failures.

---

## 2. Power Bus, Carrier PCB & Interconnects

Choose **Option A (Solderless Carrier PCB v1.0)** for plug-and-play kit / print-farm builds, or **Option B (DIY Dual Perfboards)** if building from off-the-shelf stripboard.

### Option A: SpoolCentral Carrier PCB v1.0 (Solderless JLCPCB Edition — Recommended)

The custom **SpoolCentral Carrier PCB v1.0** ([`hardware/carrier-pcb/`](../hardware/carrier-pcb/README.md)) eliminates all manual soldering for end-user assembly and drops directly onto the `4 × M2.5` (`48 × 32 mm` pitch) bosses in both the Flagship Drybox Node `v9.31` and the Universal Drop-In Scale Puck `v1.0`.

| Qty | Component | Specification / LCSC Ref | Purpose |
|---:|---|---|---|
| 1 | **SpoolCentral Carrier PCB v1.0 (Assembled)** | `54 × 38 mm`, 2-layer `1.6 mm` FR-4, `4 × M2.5` @ `48 × 32 mm` pitch ([`bom_jlcpcb.csv`](../hardware/carrier-pcb/bom_jlcpcb.csv)) | Integrates `D1` (`SMBJ5.0A` TVS), `C1` (`470 µF / 16V` bulk cap), `C2/C3` (`100 nF` 5V & 3.3V decoupling), `R1/R2` (`4.7 kΩ` optional I2C pull-ups), `U1A/U1B` dual 8-pin ESP32-C3 sockets, and keyed `JST-XH` headers `J1`–`J8` (`>= 4 A` 5V bus). Est. **`~$2.80–$3.50/board`** in qty 50 at JLCPCB. |
| 4 | **M2.5 × 5–6 mm Pan-Head Screws** | M2.5 machine or plastite screws | Secures Carrier PCB v1.0 onto the `48 × 32 mm` mounting standoffs. |
| 1 set | **Pre-Crimped JST-XH Module Harnesses** | 2-pin (`J1`, `J2`, `J8`), 4-pin (`J3` HX711, `J4` OLED, `J5` AHT20, `J7` PN532), 9-pin (`J6` PN5180) | Tool-free polarized module connections matching [`SpoolCentral-Carrier-v1.0.kicad_sch`](../hardware/carrier-pcb/SpoolCentral-Carrier-v1.0.kicad_sch). |
| 2 | **2-Pin JST-SM Panel Pigtails** *(Flagship Drybox)* | Keyed male panel housings (`12.70 mm` ear-lock) wired to 2-pin JST-XH (`J1` / `J2`) | Bridges rear external `PWR IN` / `PWR OUT` daisy-chain bulkheads cleanly to `J1` / `J2`. |

### Option B: DIY Rear `PWR BUS` + Front `FRONT PWR` Perfboards

SpoolCentral Nodes can also be hand-wired with two small perfboards: `5V` power enters via rear keyed JST-SM bulkheads, filters across a bulk capacitor on the rear `PWR BUS` strip, and feeds forward along the right-hand floor wire channel to a front `FRONT PWR` distribution strip.

| Qty | Component | Specification | Purpose |
|---:|---|---|---|
| 1 | **Rear `PWR BUS` Stripboard / Perfboard** | `~1.12" × 0.33"` (`28.45 × 8.38 mm`, 1.6 mm thick, 2.54 mm pitch) | Snaps into rear `PWR BUS` mount behind `PWR IN`/`PWR OUT`; ties power jacks, bulk cap, and internal power jumper together. |
| 1 | **Front `FRONT PWR` Stripboard / Perfboard** | `~1.12" × 0.33"–0.59"` (`28.45 × 8.38–15.0 mm`, 1.6 mm thick) | Distributes `5V`, `3.3V` (from ESP32 regulator), `GND`, and optional shared `I2C` header in the front bay. |
| 1 | **Electrolytic Bulk Filter Capacitor** | **`220 µF – 470 µF`**, `10V` or `16V` radial electrolytic | Soldered across `5V` & `GND` on the rear `PWR BUS` perfboard. **Critical:** absorbs Wi-Fi TX and PN5180 RF current spikes to prevent ESP32 brownouts and HX711 weight jitter. |
| 2 | **2-Pin JST-SM Male Panel Connectors** | Keyed male housings (`12.70 mm` ear-lock width) + crimp pins | Snap into rear `PWR IN` (left) and `PWR OUT` (right) keyed wall cutouts. |
| 1–2 | **2-Pin JST-SM Female Mating Pigtails** | Mating 2-pin JST-SM female connectors | 1× per inter-node daisy-chain cable (plus 1× PSU input adapter for the first node in the chain). |
| ~0.5 m | **18 AWG 2-Conductor Power Wire** | Stranded copper, red/black jacketed or zip cord | External `PWR OUT -> PWR IN` daisy-chain harnesses between nodes (minimizes voltage drop across multi-node chains). |
| 1 | **4-Pin Internal Power Jumper** | 4-pin JST-XH (or JST-SM) harness, **`2× 5V + 2× GND`**, `22 AWG`, ~`220 mm` long | Runs from Rear `PWR BUS` along the right floor wire channel (`X = 86.4–90.8 mm`, clear of the 76 mm cradle) to Front `FRONT PWR`. |
| 1 set | **2-Pin & 4-Pin JST-XH Jumpers + Pin Headers** | `2.54 mm` pitch, `22–26 AWG` silicone or PVC wire | Plug-and-play front bay interconnects (`5V`, `3.3V`, `GND`, `I2C`, `HX711`, `RFID`) for tool-free module swaps and kit assembly. |

---

## 3. Mechanical, Sealing & Consumables

| Qty | Component | Specification | Purpose & Fitment Notes |
|---:|---|---|---|
| 4 | **M4 Countersunk Screws** | **M4 × 8 mm to 12 mm** flat-head countersunk (verify exact length against your load cell's thread depth) | 2× bolt the fixed end of the 5 kg load cell to `BASE - PLA` (`3.2 mm` clamp thickness under deep counterbore); 2× bolt the free end to `CRADLE - PLA` (`3.0 mm` base plate with `2.1 mm` countersink). Recommended starting size: **M4 × 10 mm** (check that tips do not protrude past the load cell bar or collide with the floor). |
| 1 | **PTFE Push-Fit Pneumatic Coupler** | **PC4-M10** (standard; threads directly into the `9.4 mm` front `PTFE` boss with `10.3 mm` lead-in) or PC4-M6 with adapter | Feeds filament smoothly out of the airtight front wall. Lock the collet with the printed `CLIP - PLA`. |
| 0.3–1.0 m | **PTFE Bowden Tubing** | `4 mm OD × 2 mm ID` | Routes filament from the drybox coupler to the printer / MMU / INDX toolhead. |
| ~680 mm | **3 mm Closed-Cell Foam Gasket Strip** | `3 mm` wide × `2–3 mm` thick adhesive-backed EVA or neoprene foam | Presses into the lid's `2.85 mm` wide × `1.80 mm` deep perimeter gasket groove (`99.3 × 248.3 mm` lid) for an airtight seal. |
| 60–100 g | **Indicating Silica Gel Desiccant Beads** | `2–4 mm` bead diameter (orange-to-green recommended; cobalt-free) | Fills the top drop-in `TRAY - PLA` cartridge (`1.6 mm` vent slots retain `>= 2 mm` beads). Rechargeable in a dehydrator/oven. |
| 1 / spool | **25 mm NTAG215 Adhesive NFC Stickers** | Round `25 mm` NTAG215 (504 bytes, immutable 7-byte UID) | Applied to each spool sidewall at hub height (`Z = 120.5 mm`). Not needed for spools that already carry OpenSpool, Bambu Lab, or Prusa OpenPrintTag RFID tags. |
| 450–550 g | **3D Printer Filament (Flagship Drybox Enclosure)** | **PLA** or **PETG** (all 14 parts, zero supports) | Prints the complete `SpoolCentral-Node_v9.31.scad` enclosure (`BODY`, `LID`, `BASE`, `CRADLE`, `4× ROLLER`, `4× AXLE`, `TRAY`, `CLIP`). |

### 3.1 Universal Drop-In Scale Puck BOM Delta (`openscad/SpoolCentral-ScalePuck_v1.0.scad`)

Already own **4L cereal dryboxes**, **IKEA Samla 22L/45L bins**, **Polymaker PolyDryer boxes**, or **open filament shelf racks**? Print the **Universal Drop-In Scale Puck** (`openscad/SpoolCentral-ScalePuck_v1.0.scad`) instead of the full 500 g drybox body:

| Qty | Component | Specification | Notes |
|---:|---|---|---|
| 1 | **3D Printed Scale Puck Chassis** | `~90–140 g` **PLA** or **PETG** (support-free) | Drops straight into 4L cereal boxes, IKEA Samla tubs, PolyDryer docks, or shelf racks; includes `4 × M2.5` (`48 × 32 mm`) bosses for the Carrier PCB v1.0. |
| 1 | **Core Electronics + 5 kg Load Cell** | Same ESP32-C3 SuperMini, HX711 + 5 kg bar, AHT20, optional OLED & PN5180/PN532 | Identical `SpoolCentral-Node.ino` (`v8.8`) firmware & 2-point calibration. |
| 4 | **M4 × 10 mm Countersunk Screws** | Flat-head M4 screws | Bolts the 5 kg load cell between puck base and roller/platen top. |
| 4 | **M2.5 × 5–6 mm Screws** *(if using Carrier PCB v1.0)* | M2.5 pan-head | Secures `54 × 38 mm` Carrier PCB v1.0 cleanly inside the puck bay. |
| 0 | *Omitted vs. Flagship Box* | No foam lid gasket, no desiccant tray, no PC4-M10 coupler required | Reuses your existing cereal container / Samla / PolyDryer enclosure & Bowden pass-through! |

---

## 4. 5V Power Supply Sizing Table

Each SpoolCentral Node draws ~`80–120 mA` at idle and peaks at **`~250–350 mA`** during simultaneous Wi-Fi / ESP-NOW transmit bursts and PN5180 RF polling. Always size your `5V` DC supply with headroom so voltage at the last node in a daisy chain never dips below `4.75V`.

| Fleet Size | Typical Idle Draw | Peak Combined Draw | Recommended 5V PSU | Daisy-Chain Harness Notes |
|---:|---:|---:|---|---|
| **1 Node** | ~0.10 A | ~0.35 A | **5V 2A** (10 W) | Single USB-C or 5.5×2.1 mm DC barrel-to-JST-SM pigtail |
| **2 Nodes** | ~0.20 A | ~0.70 A | **5V 2A** (10 W) | 18 AWG JST-SM jumper between nodes |
| **3–4 Nodes** | ~0.40 A | ~1.40 A | **5V 3A** (15 W) | 18 AWG JST-SM daisy chain; `220–470 µF` cap on every node |
| **5 Nodes** | ~0.55 A | ~1.75 A | **5V 3A** (15 W) | Ideal for Prusa MMU3 5-spool setups on one 5V 3A brick |
| **6–8 Nodes** | ~0.90 A | ~2.80 A | **5V 5A** (25 W) | Ideal for 8-node Bondtech INDX toolchanger rigs; keep total 18 AWG run short (`<= 3 m`) or feed power from the center of the chain (T-split) |

> **Power Safety Tip:** Never power more than **1 Node** from a computer USB port (`500 mA` limit). When powering a daisy-chained fleet via the rear `PWR IN` jack, disconnect `PWR IN` before plugging USB-C into an ESP32-C3 for serial flashing — or use a data-only USB cable / power-blocker adapter so the PC USB rail does not back-feed the entire 5V chain.

---

## 5. Estimated DIY Unit Cost Breakdown (Per Node)

Prices reflect typical single-unit vs. bulk (10+ node / print-farm kit) sourcing from standard electronics suppliers (AliExpress / LCSC / Amazon / DigiKey).

| Category / Item | DIY Single-Unit Est. | Bulk / Kit (10+ Nodes) Est. |
|---|---:|---:|
| ESP32-C3 SuperMini (USB-C) | $3.50 | $2.20 |
| 5 kg Load Cell + HX711 ADC Module | $4.50 | $2.80 |
| SSD1306 0.96" I2C OLED Display | $3.00 | $1.75 |
| AHT20 Temp / Humidity Breakout | $2.00 | $1.10 |
| **RFID Reader:** PN532 (I2C) **or** PN5180 (SPI) | $4.00 *(PN532)* / $8.50 *(PN5180)* | $2.60 *(PN532)* / $6.50 *(PN5180)* |
| Perfboards (`PWR BUS` + `FRONT PWR`) **or** SpoolCentral Carrier PCB v1.0 + JST Harnesses | $3.50 *(perfboard)* / $5.40 *(5-pk PCB)* | $1.80 *(perfboard)* / $2.80–$3.50 *(50-pk PCB)* |
| M4 Countersunk Bolts (4×), PC4-M10 Coupler, Foam Gasket, Silica Gel Share | $3.00 | $1.50 |
| 3D Printed Enclosure: Flagship Drybox (~500 g) **or** Universal Scale Puck (~120 g) | $8.00 *(Flagship)* / $2.20 *(Puck)* | $5.50 *(Flagship)* / $1.50 *(Puck)* |
| **Estimated Total per Flagship Node (PN532 / PN5180)** | **~$31.50 / $36.00** | **~$19.25 / $23.15** *(+$1.00–$1.70 w/ Carrier PCB)* |
| **Estimated Total per Universal Scale Puck (PN532 / PN5180)** | **~$23.70 / $28.20** | **~$14.25 / $18.15** *(+$1.00–$1.70 w/ Carrier PCB)* |

*Summary range in bulk: **`~$15 – $20` per Universal Scale Puck** or **`~$19 – $26` per complete Flagship Drybox Node** (excluding shared 5V power supply brick and per-spool NTAG215 stickers at `~$0.15–$0.25` each).*

---

## 6. Commercial Kit & Pre-Assembly QA Checklist

When kitting or assembling nodes for production print farms:

1. **Test-fit boards first:** Print `part = "pwr_test"` (~5 minutes) from `openscad/SpoolCentral-Node_v9.31.scad` whenever changing DIY perfboard suppliers, or verify the `4 × M2.5` (`48 × 32 mm`) Carrier PCB v1.0 standoffs and complete the [Carrier PCB Electrical Validation Checklist](../hardware/carrier-pcb/README.md#6-electrical-validation--bring-up-checklist).
2. **Pre-verify RFID config:**
   - **PN5180 kits:** Confirm both `5V` and `3.3V` leads are crimped into the RFID harness and test-read both an NTAG215 sticker (ISO14443A) and a Prusa OpenPrintTag (ISO15693).
   - **PN532 kits:** Confirm DIP switches are locked to `SEL0 = ON (1)`, `SEL1 = OFF (0)` (I2C mode) and optionally tack-glue switches with a tiny drop of hot glue so they cannot shift in shipping.
3. **Check capacitor polarity & load-cell arrow:** Verify the negative stripe on the `220–470 µF` capacitor connects to `GND`, and verify the load-cell weight arrow points **downward** on the cradle end.
4. **Verify drybox seal & free spin:** Confirm all 4 rollers spin freely without rubbing the cradle ribs and all 4 lid latches click shut evenly against the 3 mm foam gasket.
