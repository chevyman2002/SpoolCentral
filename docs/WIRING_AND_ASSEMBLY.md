# SpoolCentral Smart Drybox Node — Wiring Diagrams & Assembly Guide

**Enclosure CAD:**
- **Flagship Smart Drybox Node:** [`openscad/SpoolCentral-Node_v9.22.scad`](../openscad/SpoolCentral-Node_v9.22.scad)
- **Universal Drop-In Scale Puck:** [`openscad/SpoolCentral-ScalePuck_v1.0.scad`](../openscad/SpoolCentral-ScalePuck_v1.0.scad) *(fits 4L cereal dryboxes, IKEA Samla, PolyDryer, and shelf racks)*
**Solderless Carrier PCB:** [`hardware/carrier-pcb/README.md`](../hardware/carrier-pcb/README.md) (`SpoolCentral Carrier PCB v1.0` — `54 × 38 mm`, KiCad 8 schematic & JLCPCB BOM)
**Node Firmware:** [`esp32-C3-SuperMini/SpoolCentral-Node.ino`](../esp32-C3-SuperMini/SpoolCentral-Node.ino) (`v8.8`)
**Bill of Materials:** [`docs/HARDWARE_BOM.md`](HARDWARE_BOM.md)

This guide walks you from bare parts to a calibrated, network-connected **SpoolCentral Smart Drybox Node** or **Universal Drop-In Scale Puck** — covering both the **Solderless Carrier PCB v1.0** assembly path and the **DIY Dual-Perfboard** wiring path, complete ESP32-C3 SuperMini GPIO pinouts, 3D printing parameters, mechanical assembly, firmware flashing, captive portal onboarding, and 2-point load-cell calibration.

---

## 1. Exact ESP32-C3 SuperMini GPIO Pinout (`SpoolCentral-Node.ino` v8.8)

All pins below are chosen to avoid ESP32-C3 boot-strapping conflicts while supporting **automatic boot-time detection** of either a **PN5180 (SPI)** or **PN532 (I2C)** RFID reader using the exact same compiled firmware binary.

| ESP32-C3 Pin | Firmware Constant | Connected Peripheral | Peripheral Pin | Notes |
|---|---|---|---|---|
| **`GPIO 4`** | `PIN_HX_DOUT` | HX711 24-bit ADC | `DOUT` (`DT`) | Load-cell data line |
| **`GPIO 5`** | `PIN_HX_SCK` | HX711 24-bit ADC | `SCK` (`PD_SCK`) | Load-cell clock line |
| **`GPIO 6`** | `PIN_I2C_SDA` | Shared I2C Bus | `SDA` | SSD1306 OLED (`0x3C`) + AHT20 (`0x38`) + optional PN532 (`0x24`) |
| **`GPIO 7`** | `PIN_I2C_SCL` | Shared I2C Bus | `SCL` | Shared with OLED, AHT20, and optional PN532 |
| **`GPIO 8`** | `PIN_LED` | Onboard Status LED | — | Built-in active-low blue LED on ESP32-C3 SuperMini (blinks during Identify / alerts) |
| **`GPIO 10`** | `PIN_BTN_RST` | Tare / Reset Button | `SW1` (other leg to `GND`) | `INPUT_PULLUP` — short press = Tare scale; **5 s hold** = launch `SpoolCentral-Setup` AP |
| **`GPIO 0`** | `PIN_PN5180_BUSY` | **PN5180** RFID (SPI) | `BUSY` | Required only when using PN5180 |
| **`GPIO 1`** | `PIN_PN5180_RST` | **PN5180** RFID (SPI) | `RST` | Required only when using PN5180 |
| **`GPIO 2`** | `PIN_PN5180_NSS` | **PN5180** RFID (SPI) | `NSS` (`CS`) | Required only when using PN5180 |
| **`GPIO 3`** | `PIN_PN5180_MOSI` | **PN5180** RFID (SPI) | `MOSI` | Required only when using PN5180 |
| **`GPIO 20`** | `PIN_PN5180_MISO` | **PN5180** RFID (SPI) | `MISO` | Required only when using PN5180 |
| **`GPIO 21`** | `PIN_PN5180_SCK` | **PN5180** RFID (SPI) | `SCK` | Required only when using PN5180 |
| **`5V`** | — | Front `FRONT PWR` 5V rail | `5V` | Powers ESP32-C3 onboard 3.3V LDO regulator |
| **`3V3`** | — | Front `FRONT PWR` 3.3V rail | `3.3V` | Feeds OLED, AHT20, HX711, and PN532 or PN5180 logic (`3.3V`) |
| **`GND`** | — | Front `FRONT PWR` GND rail | `GND` | Common ground across all modules |

### Critical RFID & Load-Cell Wiring Notes

> **PN532 (I2C Mode) DIP Switch Setting:**
> Before closing the box, verify the 2-position DIP switch on your PN532 board is set to **I2C mode**:
> - **`SEL0 = ON (1)`**
> - **`SEL1 = OFF (0)`**
>
> *(Leaving it on HSU or SPI will prevent the ESP32-C3 from detecting the PN532 on `0x24`.)*

> **PN5180 (SPI Mode) Dual-Voltage Requirement:**
> The PN5180 breakout **MUST** have **both power pins connected**:
> - **`5V` pin** -> Front `FRONT PWR` **`5V` rail** (drives the high-output RF field required for ISO15693 / Prusa OpenPrintTag & NTAG215 through spool sidewalls)
> - **`3.3V` pin** -> Front `FRONT PWR` **`3.3V` rail** (sets SPI logic level to `3.3V` for the ESP32-C3)
>
> **Do not** omit `5V` (tags will not read), and **do not** tie `5V` to the `3.3V` pin (risks damaging ESP32-C3 GPIOs).

> **5 kg Load Cell -> HX711 Wire Colors (Standard 4-Wire Bar):**
> - **Red** -> `E+` (Excitation +)
> - **Black** -> `E-` (Excitation −)
> - **White** -> `A-` (Channel A −)
> - **Green** -> `A+` (Channel A +)
>
> *(If weight decreases when pressing down on the cradle, either flip the load cell so its arrow points **downward**, or swap `A+` and `A-` — though keeping the mechanical arrow pointing downward is strongly recommended.)*

---

## 2. Power Distribution Architecture

Power enters the rear `PWR IN` JST-SM jack, passes through the rear `PWR BUS` perfboard (where the `220–470 µF` bulk capacitor stabilizes transient Wi-Fi and RF spikes), daisy-chains straight out `PWR OUT` to the next drybox node, and sends a dual-conductor internal jumper (`2× 5V + 2× GND`, 22 AWG) forward along the right floor wire channel to the front `FRONT PWR` distribution strip.

```mermaid
flowchart LR
    PSU["5V DC Power Supply (2A: 1-2 nodes | 3A: 3-5 | 5A: 6-8)"]
    PWRIN["Rear PWR IN (2-pin JST-SM Male)"]
    REARBUS["Rear PWR BUS Perfboard (1.12 x 0.33 in, 5V & GND Bus)"]
    CAP["220uF-470uF Bulk Cap (10V/16V across 5V & GND)"]
    PWROUT["Rear PWR OUT (2-pin JST-SM Male)"]
    NEXTNODE["Next Drybox Node (18 AWG Daisy-Chain)"]
    JUMPER["4-Pin Internal Jumper (2x 5V + 2x GND, 22 AWG, Right Floor Channel)"]
    FRONTPWR["Front FRONT PWR Perfboard (5V, 3.3V & GND Rails)"]
    ESP["ESP32-C3 SuperMini (5V In -> Onboard 3.3V LDO)"]
    PN5180RF["PN5180 5V Pin (RF Driver Only)"]
    RAIL33["3.3V Rail (OLED + AHT20 + HX711 + PN532 or PN5180 Logic)"]

    PSU -->|"18 AWG 5V / GND"| PWRIN
    PWRIN --> REARBUS
    CAP --- REARBUS
    REARBUS -->|"18 AWG Parallel Pass-Through"| PWROUT
    PWROUT --> NEXTNODE
    REARBUS --> JUMPER
    JUMPER --> FRONTPWR
    FRONTPWR -->|"5V & GND"| ESP
    FRONTPWR -.->|"5V (if PN5180)"| PN5180RF
    ESP -->|"3V3 Out"| FRONTPWR
    FRONTPWR -->|"3.3V & GND"| RAIL33
```

---

## 3. Signal Wiring Diagram (I2C, SPI, HX711 & Controls)

```mermaid
flowchart TD
    ESP["ESP32-C3 SuperMini (SpoolCentral-Node.ino v8.8)"]

    subgraph I2C["Shared I2C Bus (GPIO 6 SDA / GPIO 7 SCL)"]
        OLED["SSD1306 0.96 in OLED (I2C 0x3C | 3.3V)"]
        AHT["AHT20 Temp & Humidity (I2C 0x38 | 3.3V)"]
        PN532["Option B: PN532 NFC (I2C 0x24 | 3.3V | DIP: SEL0=1, SEL1=0)"]
    end

    subgraph SPI["Dedicated SPI Bus (Option A - Recommended)"]
        PN5180["Option A: PN5180 RFID (ISO14443A + ISO15693 OpenPrintTag | 5V RF + 3.3V Logic)"]
    end

    subgraph SCALE["Load-Cell Subsystem"]
        HX["HX711 24-bit ADC (3.3V)"]
        LC["5 kg Straight-Bar Load Cell (Red=E+, Blk=E-, Wht=A-, Grn=A+)"]
    end

    subgraph CTRL["Local Controls & Status"]
        BTN["Tare / Reset Button (Short=Tare, 5s=Setup AP)"]
        LED["Onboard Status LED (GPIO 8)"]
    end

    ESP -->|"GPIO 6 (SDA) / GPIO 7 (SCL)"| OLED
    ESP -->|"GPIO 6 (SDA) / GPIO 7 (SCL)"| AHT
    ESP -.->|"GPIO 6 / GPIO 7 (if PN532)"| PN532

    ESP -.->|"GPIO 0 BUSY, 1 RST, 2 NSS, 3 MOSI, 20 MISO, 21 SCK"| PN5180

    ESP -->|"GPIO 4 (DOUT) / GPIO 5 (SCK)"| HX
    HX -->|"4-Wire Bridge"| LC

    ESP -->|"GPIO 10 (INPUT_PULLUP) to GND"| BTN
    ESP -->|"GPIO 8"| LED
```

---

## 3.5 Solderless Assembly Path: SpoolCentral Carrier PCB v1.0 (`hardware/carrier-pcb/`)

If you ordered the **SpoolCentral Carrier PCB v1.0** ([`hardware/carrier-pcb/README.md`](../hardware/carrier-pcb/README.md) | [`bom_jlcpcb.csv`](../hardware/carrier-pcb/bom_jlcpcb.csv) | [`SpoolCentral-Carrier-v1.0.kicad_sch`](../hardware/carrier-pcb/SpoolCentral-Carrier-v1.0.kicad_sch)), **skip all perfboard soldering** (`PWR BUS` & `FRONT PWR`) and plug every module directly into its keyed `JST-XH 2.54 mm` header:

| Carrier Header | Pins | Plugs Directly Into | Pinout / Firmware Signals (`v8.8`) |
|---|---|---|---|
| **`U1A` / `U1B`** | 2 × 8-Pin Female Socket | **ESP32-C3 SuperMini** | Tool-free drop-in socket (align `5V / GND / 3V3` with `U1B` silkscreen) |
| **`J1` / `J2`** | 2-Pin `JST-XH` | **5V PWR IN** / **PWR OUT** | `1: +5V`, `2: GND` (`>= 4 A` bus with onboard `D1` `SMBJ5.0A` TVS + `C1` `470 µF / 16V` + `C2` `100 nF`) |
| **`J3`** | 4-Pin `JST-XH` | **HX711 Load Cell Amp** | `1: +3.3V`, `2: GND`, `3: DOUT (GPIO 4)`, `4: SCK (GPIO 5)` |
| **`J4`** | 4-Pin `JST-XH` | **SSD1306 0.96" OLED** | `1: +3.3V`, `2: GND`, `3: SDA (GPIO 6)`, `4: SCL (GPIO 7)` |
| **`J5`** | 4-Pin `JST-XH` | **AHT20 Temp / Humidity** | `1: +3.3V`, `2: GND`, `3: SDA (GPIO 6)`, `4: SCL (GPIO 7)` *(optional `R1/R2` `4.7 kΩ` I2C pull-ups on PCB)* |
| **`J6`** | 9-Pin `JST-XH` | **PN5180 SPI RFID** *(Opt A)* | `1: +5V`, `2: +3.3V`, `3: GND`, `4: BUSY (GPIO 0)`, `5: RST (GPIO 1)`, `6: NSS (GPIO 2)`, `7: MOSI (GPIO 3)`, `8: MISO (GPIO 20)`, `9: SCK (GPIO 21)` |
| **`J7`** | 4-Pin `JST-XH` | **PN532 I2C NFC** *(Opt B)* | `1: +3.3V`, `2: GND`, `3: SDA (GPIO 6)`, `4: SCL (GPIO 7)` *(mutually exclusive with `J6`; auto-detected at boot)* |
| **`J8`** | 2-Pin `JST-XH` | **External Tare / Setup Button** | `1: GPIO 10 (INPUT_PULLUP)`, `2: GND` |

Mount the `54 × 38 mm` PCB onto the `4 × M2.5` standoffs (`48 × 32 mm` pitch) inside either the Flagship Drybox Node `v9.22` or the Universal Drop-In Scale Puck `v1.0` using 4× `M2.5 × 5–6 mm` screws.

---

## 4. Step-by-Step 3D Printing (`SpoolCentral-Node_v9.22.scad` & `SpoolCentral-ScalePuck_v1.0.scad`)

Both enclosures are **100% support-free** and print cleanly in **PLA** or **PETG** at `0.20 mm` layer height (`3` perimeters, `15–20%` gyroid/grid infill). The Flagship Drybox (`openscad/SpoolCentral-Node_v9.22.scad`) fits standard 250 × 210 mm and 256 × 256 mm beds (`LID` outer dimensions = `99.3 × 248.3 mm <= 249 mm`).

### 4.1 Flagship Drybox OpenSCAD Parameters (`SpoolCentral-Node_v9.22.scad`)

Open `openscad/SpoolCentral-Node_v9.22.scad` in OpenSCAD (Customizer or top of file):

1. **Choose your RFID reader pocket:**
   - `rfid_type = "pn5180";` *(Recommended — `40.0 × 38.0 mm` PCB, supports Prusa OpenPrintTag + NTAG215 + Bambu)*
   - `rfid_type = "pn532";` *(Budget DIY — `43.2 × 40.8 mm` PCB)*
2. **Choose your export plate (`part`):**
   - `part = "pwr_test";` — **Print this first (~5 minutes)!** Test-fit coupon for your `1.12" × 0.33"` rear `PWR BUS` perfboard strip before committing to the full body print.
   - `part = "plate1";` — Bed 1: `BODY - PLA`, `TRAY - PLA`, `BASE - PLA`, `4× ROLLER / PLA`.
   - `part = "plate2";` — Bed 2: `LID - PLA`, `CRADLE - PLA`, `CLIP - PLA`, `4× AXLE / PLA`.
   - `part = "all";` — Exports all **14 labeled parts** cleanly separated into a single `.3mf` or `.stl` (split into objects in PrusaSlicer / OrcaSlicer).
   - Individual parts also supported: `"box"`, `"lid"`, `"cradle"`, `"roller"`, `"axle"`, `"base"`, `"tray"`, `"clip"`, or `"assembled"` (preview only).

### 4.2 Recommended Slicer Settings

| Setting | Recommended Value | Notes |
|---|---|---|
| **Material** | **PLA** or **PETG** | PLA gives crispest snap-mounts and stiffest roller cradle; PETG is fine if drybox sits near an actively heated printer chamber. |
| **Layer Height** | **`0.20 mm`** | Matches all snap-hook lips (`0.65 mm`) and `0.25 mm` tolerances. |
| **Perimeters / Walls** | **`3` perimeters** | Ensures airtight outer walls (`3.2 mm` body wall) and strong dovetail/latch flex. |
| **Infill** | **`15–20%` Gyroid or Grid** | Higher infill (`25–30%`) optional on `BASE - PLA` and `CRADLE - PLA` for maximum stiffness. |
| **Supports** | **NONE (Off)** | All C-channels, wire channels, button bevels, and dovetails are designed with 45° self-supporting geometry. |
| **Brim** | Optional (`3–5 mm` outer brim on `BODY` if prone to corner lifting) | Keep inner slots clean of brim residue. |

### 4.3 Universal Drop-In Scale Puck (`openscad/SpoolCentral-ScalePuck_v1.0.scad`)

To retrofit existing **4L cereal dryboxes**, **IKEA Samla 22L/45L bins**, **Polymaker PolyDryer boxes**, or **open filament shelf racks** without printing a full 500 g drybox:

1. Open `openscad/SpoolCentral-ScalePuck_v1.0.scad` in OpenSCAD and export the support-free puck parts (`~90–140 g` PLA/PETG, `0.20 mm` layers, `3` perimeters, `20%` gyroid infill).
2. Bolt the 5 kg straight-bar load cell between the puck's base and top roller/platen assembly using **4× M4 × 10 mm countersunk screws** (weight arrow pointing **downward** on the moving top end, keeping a clean air gap around the perimeter so nothing rubs).
3. Mount the **SpoolCentral Carrier PCB v1.0** (`54 × 38 mm`) onto the puck's `4 × M2.5` (`48 × 32 mm` pitch) bosses, drop in the **ESP32-C3 SuperMini**, and plug in `J1` (`5V` power), `J3` (HX711), `J5` (AHT20), plus optional `J4` (OLED) and `J6` (PN5180) or `J7` (PN532).
4. Route the `5V` power lead cleanly out through your container's grommet or cord notch (or daisy-chain multiple pucks inside a multi-spool IKEA Samla tub via `J1`/`J2`), then proceed directly to **Section 6 (Firmware Flashing)** and **Section 8 (2-Point Scale Calibration)**.

---

## 5. Step-by-Step Mechanical & Electronics Assembly

Follow this exact sequence so wires stay routed cleanly and the load cell remains completely unobstructed.

### Step 1: Assemble the Scale Module (Base Shoe + Load Cell + Cradle + Rollers)
1. Inspect the 5 kg load cell bar and locate the **weight-direction arrow** stamped on the side. Orient the bar so the arrow points **downward** at the free (cradle) end, with the 4 sensor wires exiting from the fixed (base) end.
2. Bolt the fixed end of the load cell onto the top boss of **`BASE - PLA`** using **2× M4 countersunk screws** inserted from underneath into the deep counterbored holes. Verify the screw heads sit recessed below the bottom dovetail face so the base slides smoothly.
3. Bolt **`CRADLE - PLA`** to the **underside** of the load end of the load cell using **2× M4 countersunk screws** from below. Confirm the cradle clears the floor with a `~5.0 mm` air gap when mounted so nothing can touch or shunt weight away from the load cell.
4. Slide each of the **4× `ROLLER / PLA`** wheels onto its **`AXLE / PLA`** shaft and snap each axle straight down into the flared `5.15 mm` U-forks on `CRADLE - PLA`. Spin every roller with your finger to verify smooth, low-friction rotation.
5. **Dry-fit check:** Drop `BASE - PLA` straight down into the floor `SLIDE LOCK` drop-in zone (`Y = 35 mm`) and push it rearward into the tapered dovetail track (`Y = 66 mm`) until it seats firmly against the rear stop. Pull it back out and set the module aside while wiring the front and rear bays.

### Step 2: Install Rear Power Jacks & Rear `PWR BUS` Perfboard
1. Snap the two **2-pin JST-SM male connectors** into the rear keyed wall cutouts (`PWR IN` on the left, `PWR OUT` on the right) until their locking ears engage the `1.4 mm` bulkhead.
2. Prepare the **rear `PWR BUS` perfboard** (`1.12" × 0.33"`):
   - Bridge two parallel bus rails along the board (`5V` rail and `GND` rail).
   - Solder the **`220 µF – 470 µF` electrolytic capacitor** directly across `5V` and `GND` (**check polarity:** stripe / shorter lead = `GND`!).
   - Solder the `PWR IN` and `PWR OUT` leads (`18 AWG`) in parallel onto the `5V` and `GND` buses.
   - Solder a **4-pin JST-XH header** (`2× 5V`, `2× GND`) onto the board for the internal forward power jumper.
3. Snap the completed `PWR BUS` perfboard into the rear floor snap mount (`Y = 212 mm`, behind the `PWR BUS` label).
4. Plug in the **4-pin internal power jumper** (`22 AWG`, `2× 5V + 2× GND`) and press it neatly into the **right-side floor wire channel** (`X = 86.4–90.8 mm`) running forward to the front electronics bay. Double-check that no wire pokes out toward the center where the 76 mm roller cradle sits.

### Step 3: Populate the Front Electronics Bay (`FRONT PWR`, OLED, ESP32, HX711, AHT20)
1. Prepare the **front `FRONT PWR` perfboard** (`1.12" × 0.33"–0.59"`) with three distinct rails: **`5V`**, **`3.3V`**, and **`GND`** (plus optional grouped `SDA`/`SCL` pads for clean I2C fan-out). Slide it straight down into the support-free vertical **`FRONT PWR`** C-channel right next to the OLED, and plug in the 4-pin internal power jumper coming from the rear `PWR BUS`.
2. **OLED Display:** Slide the SSD1306 0.96" OLED PCB straight down into the front vertical C-channel behind the `OLED` cutout. Connect `3.3V`, `GND`, `SDA (GPIO 6)`, and `SCL (GPIO 7)`.
3. **ESP32-C3 SuperMini:** Wire `5V` and `GND` from `FRONT PWR` to the ESP32 `5V`/`GND` pins, and wire the ESP32 `3V3` output back to the `FRONT PWR` `3.3V` rail. Connect `I2C` (`GPIO 6/7`), `HX711` (`GPIO 4/5`), and your RFID harness (`I2C` for PN532 or `SPI` `GPIO 0, 1, 2, 3, 20, 21` for PN5180). Snap the ESP32 into the front-left `ESP32` floor mount.
4. **HX711 ADC:** Snap the HX711 into the center `HX711` floor mount (rotated 90° under the OLED). Connect `VCC` -> `3.3V`, `GND` -> `GND`, `DT` -> `GPIO 4`, `SCK` -> `GPIO 5`.
5. **AHT20 Sensor:** Snap the AHT20 into the front-right `AHT20` floor mount and connect `VCC` -> `3.3V`, `GND` -> `GND`, `SDA` -> `GPIO 6`, `SCL` -> `GPIO 7`.
6. **Final Load-Cell Installation:** Solder the 4 load-cell wires (`Red=E+`, `Black=E-`, `White=A-`, `Green=A+`) to the HX711, leaving a gentle, tension-free service loop. Drop the assembled load-cell module into `SLIDE LOCK` and slide it rearward until fully locked. Verify the load-cell cable does not rub the rollers or pull against the moving cradle.

### Step 4: Drop-In Side-Wall RFID Reader (`PN5180` or `PN532`)
1. **Final pre-insert check:**
   - **PN5180:** Confirm all 6 SPI lines (`GPIO 0, 1, 2, 3, 20, 21`) plus **`5V`**, **`3.3V`**, and **`GND`** are firmly attached.
   - **PN532:** Confirm DIP switches are **`SEL0 = ON (1), SEL1 = OFF (0)`** and `3.3V`, `GND`, `SDA`, `SCL` are attached.
2. Route the RFID ribbon/harness down the left vertical wall wire channel (`wall_wire_channel_z` at `Y = 135 mm`) and forward to the front bay.
3. Slide the RFID PCB straight down from the top into the open-top side-wall C-channel (centered at spool hub height `Z = 120.5 mm`).

### Step 5: Gasket, PTFE Coupler & Silica Cartridge
1. **Lid Gasket:** Clean dust from the `LID - PLA` perimeter groove (`2.85 mm` wide × `1.80 mm` deep). Peel and press `~680 mm` of **3 mm adhesive closed-cell EVA/neoprene foam** neatly into the groove all the way around, trimming a clean square butt joint where the ends meet.
2. **PTFE Coupler:** Thread the **PC4-M10** pneumatic coupler clockwise into the front `PTFE` boss until snug (do not over-torque plastic threads). Push in your 4 mm OD PTFE tubing and snap **`CLIP - PLA`** under the coupler collet collar to lock it in place.
3. **Silica Cartridge:** Fill **`TRAY - PLA`** with `60–100 g` of fresh indicating silica gel beads (2–4 mm) and drop it onto the front upper shelf (`Z = 174 mm`).
4. Close **`LID - PLA`** firmly until all four side snap-latches click over the body catches.

---

## 6. Flashing Firmware (`SpoolCentral-Node.ino` v8.8)

> **Power Reminder:** Before connecting USB-C to flash, **unplug the rear `PWR IN` 5V cable** so your computer's USB port does not attempt to power a daisy-chained fleet.

### Option A: Flash with Arduino IDE (Source Build)
1. Install **Arduino IDE 2.x** and add the Espressif ESP32 Board Manager URL (`https://espressif.github.io/arduino-esp32/package_esp32_index.json`), then install **esp32 by Espressif Systems (3.x)**.
2. Select Board: **`ESP32C3 Dev Module`**
   - Set **`USB CDC On Boot: "Enabled"`** *(required for Serial Monitor output over USB-C)*.
   - Keep default 4 MB Flash / Default 4MB with spiffs partition scheme.
3. Install required libraries via Library Manager:
   - `Adafruit GFX Library`
   - `Adafruit SSD1306`
   - `Adafruit AHTX0`
   - `Adafruit PN532`
   - `HX711 Arduino Library`
   - `ArduinoJson` (v7.x)
   *(PN5180 SPI support is integrated directly into `SpoolCentral-Node.ino` v8.8.)*
4. Open `esp32-C3-SuperMini/SpoolCentral-Node.ino`, select your ESP32-C3 COM port, and click **Upload**.
   *(If the board does not enter download mode automatically, hold the tiny **BOOT** button on the ESP32-C3, tap **RESET**, release **BOOT**, and click Upload.)*

### Option B: Flash Pre-Compiled GitHub Release `.bin`
1. Download `firmware.bin` from the latest GitHub Release (`fw-v8.8` or newer).
2. Flash to the ESP32-C3 via `esptool.py` (or an ESP Web Flasher tool):
   ```bash
   esptool.py --chip esp32c3 --port COMx --baud 460800 write_flash 0x10000 firmware.bin
   ```
   *(If flashing a brand-new blank chip for the first time without an existing bootloader/partition table, use Arduino IDE once so the bootloader and NVS partitions are initialized, or flash a merged binary.)*
3. Once online, all future firmware updates can be pushed over local LAN directly from the SpoolCentral **Settings -> Firmware / OTA** panel!

### Verify Boot Diagnostics over Serial Monitor
Open Serial Monitor at **`115200` baud** and verify the startup banner shows your OLED, AHT20, HX711, and auto-detected RFID reader (`PN5180` or `PN532`). Useful interactive commands:
- Send `status` — prints role (`HUB`/`NODE`), Wi-Fi IP/channel, sync URL, last HTTP status, and detected hardware.
- Send `d` (or `debug`) — toggles live network & sensor debug output.

---

## 7. Captive Portal Setup & Hub vs. Node Role Selection

1. On first boot (or anytime you hold the front `RST` button for **5 seconds**), the ESP32-C3 starts its captive setup Wi-Fi Access Point:
   - **SSID:** `SpoolCentral-Setup`
   - **Password:** `spoolcentral`
2. Join `SpoolCentral-Setup` from a phone or laptop and open **`http://192.168.4.1`** in your browser.
3. **Choose the Device Role:**
   - **Hub Node (Wi-Fi + ESP-NOW Bridge):** Pick **Hub** for your primary drybox (or if you only have 1 node). The Hub connects to your 2.4 GHz LAN Wi-Fi, serves as the ESP-NOW receiver for all sibling Nodes, and posts combined fleet telemetry to `http://<server-ip>:3000/api/nodes/telemetry`.
   - **ESP-NOW Node (Sibling Dryboxes #2–#8+):** Pick **Node** for additional dryboxes in the same room/rack. Nodes transmit telemetry over ultra-low-latency ESP-NOW directly to the Hub on the same Wi-Fi channel — keeping router DHCP clutter zero while still supporting remote **Identify**, **Tare**, and **Firmware Update** indicators.
4. Select your **2.4 GHz Wi-Fi network** from the signal-sorted scan dropdown (or type a hidden SSID manually), enter your Wi-Fi password, give the node a friendly **Display Name** / **Bay Number**, enter your **SpoolCentral Telemetry URL** (`http://<your-server-ip>:3000/api/nodes/telemetry` on Hub nodes), and click **Save & Reboot**.
5. Open your SpoolCentral Web UI (`http://<your-server-ip>:3000`). Within ~15 seconds the new node appears automatically! Click **🔦 Identify** on its card to flash the node's OLED and LED for 10 seconds and confirm which physical box is which.

> **Mesh & Auto-Recovery Note:** On boot, a Hub retries Wi-Fi for 60 seconds (`4 × 15 s`) before falling back to `SpoolCentral-Setup`. If a router reboots while you are away, the fallback AP automatically reboots and retries Wi-Fi after 2 minutes with zero connected clients.

---

## 8. 2-Point Scale Calibration Wizard (SpoolCentral Web UI)

Every 5 kg load cell has a slightly different calibration factor. Run the built-in 2-point wizard once per newly assembled node:

1. Place the assembled drybox on a flat, rigid surface with the **cradle completely empty** (no spool on the rollers). Confirm the load-cell wires are relaxed and not touching the rollers.
2. In the SpoolCentral Dashboard, locate the node card and click **🔧 Calibrate** to open the **2-Point Scale Calibration** modal.
3. **Step 1 — Zero (Empty Cradle):** Click the **Zero / Tare** button in the wizard (or short-press the front `RST` button) and wait for confirmation (`Zeroed! Proceed to Step 2.`).
4. **Step 2 — Known Reference Weight:**
   - Place a known weight on the center of the rollers — a **`500 g` or `1000 g` calibration weight**, or a full filament spool whose exact gross weight you just measured on an accurate kitchen scale (`500–1200 g` provides best accuracy across the 5 kg range).
   - Enter the exact mass in grams into the wizard and click **Calibrate Scale**.
5. **Verify:** Confirm the OLED and web dashboard now report the exact known weight within `±1–2 g`. Remove the weight and verify the reading returns cleanly to `0.0 g`.
6. **Set Spool Tare Profile:** When you load a filament spool, choose its matching **Tare Profile** in the web UI (e.g., `140 g` Cardboard, `201 g` Prusament, `250 g` Bambu Lab Reusable) so the OLED immediately displays **true net filament remaining** (`gross - empty_spool_tare`). When any spool finally runs empty, click **⚖️ Calibrate Empty Spool** on the dashboard to record its exact empty tare forever.

---

## 9. Quick Hardware Troubleshooting

| Symptom | Most Likely Cause | Fix |
|---|---|---|
| **Weight reads negative when pressing down** | Load-cell arrow is pointing UP or `A+`/`A-` swapped | Flip load cell so arrow points **downward** on the cradle end (or swap Green `A+` & White `A-` on HX711). |
| **Weight drifts or jumps by ±5–20 g randomly** | Missing bulk capacitor, weak PSU, or wire dragging on cradle | Install **`220–470 µF` cap** on rear `PWR BUS`, verify 5V rail >= `4.85V` under load, and give load-cell wires a slack service loop clear of the cradle. |
| **Node randomly reboots during Wi-Fi connect** | Power brownout across daisy chain | Check PSU amperage (see [Power Supply Sizing](HARDWARE_BOM.md#4-5v-power-supply-sizing-table)), use 18 AWG external jumpers, and verify rear bulk cap polarity/solder joints. |
| **PN5180 detected at boot, but never reads tags** | Missing `5V` RF supply wire | Connect **`5V`** from `FRONT PWR` to the PN5180 **`5V`** pin while keeping **`3.3V`** connected to the PN5180 `3.3V` logic pin. |
| **PN532 not detected at boot** | DIP switches set to HSU/SPI instead of I2C | Set PN532 switches to **`SEL0 = ON (1), SEL1 = OFF (0)`** and verify `SDA = GPIO 6`, `SCL = GPIO 7`. |
| **OLED stays completely blank** | Swapped `SDA`/`SCL` or `3.3V` rail not fed from ESP32 | Verify `ESP32 3V3 -> FRONT PWR 3.3V -> OLED VCC` and check `GPIO 6 = SDA`, `GPIO 7 = SCL`. |
| **No Serial Monitor output over USB-C** | `USB CDC On Boot` disabled in Arduino IDE | Set **Tools -> USB CDC On Boot -> Enabled** and re-upload. |
