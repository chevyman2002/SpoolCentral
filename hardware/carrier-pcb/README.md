# SpoolCentral Carrier PCB v1.0 (Solderless JLCPCB Edition)

**Board Dimensions:** `54.0 × 38.0 mm` | **Stackup:** 2-Layer `1.6 mm` FR-4 | **Mounting:** `4 × M2.5` (`48.0 × 32.0 mm` pitch)
**Target Firmware:** [`esp32-C3-SuperMini/SpoolCentral-Node.ino`](../../esp32-C3-SuperMini/SpoolCentral-Node.ino) (`v8.8` — Unified Hub/Node, Auto-Detect PN5180 / PN532)
**Compatible Enclosures:**
- **Flagship Smart Drybox Node** ([`openscad/SpoolCentral-Node_v9.29.scad`](../../openscad/SpoolCentral-Node_v9.29.scad))
- **Universal Drop-In Scale Puck** ([`openscad/SpoolCentral-ScalePuck_v1.0.scad`](../../openscad/SpoolCentral-ScalePuck_v1.0.scad))

The **SpoolCentral Carrier PCB v1.0** replaces the two hand-wired perfboards (`PWR BUS` + `FRONT PWR`) and all loose jumper splices with a single compact, plug-and-play carrier board. Kit buyers and print-farm operators simply drop an **ESP32-C3 SuperMini** into the dual 8-pin female sockets and plug in pre-crimped JST harnesses — **zero soldering required** for end-user assembly.

---

## 1. Design Highlights & Mechanical Specifications

| Parameter | Specification | Notes |
|---|---|---|
| **PCB Outline** | `54.0 × 38.0 mm` (2.0 mm corner radii) | Compact rectangular footprint |
| **Mounting Pattern** | `4 × M2.5` (`2.7 mm` holes) at `48.0 × 32.0 mm` pitch | `3.0 mm` edge inset; drop-in match for Flagship Node `v9.29` and Scale Puck `v1.0` |
| **Layer Stackup** | 2-Layer FR-4, `1.6 mm` thickness, Lead-Free HASL or ENIG | Matte black solder mask + crisp white silkscreen recommended |
| **Copper Weight** | `1 oz` standard (wide `2.5 mm` stitched `5V`/`GND` bus pours rated `>= 4 A`) or `2 oz` option | Supports **8+ daisy-chained nodes** on a single `5V 5A` PSU |
| **Power Protection** | `D1` `SMBJ5.0A` TVS diode + `C1` `470 µF / 16V` electrolytic + `C2/C3` `100 nF` ceramics | Suppresses surge transients, Wi-Fi TX brownouts, and HX711 load-cell jitter |
| **MCU Interface** | `U1` (`U1A`/`U1B`): Dual `1×8` `2.54 mm` female header sockets (`15.24 mm` spacing) | Tool-free drop-in socket for **ESP32-C3 SuperMini** (16 pins) |
| **Peripheral Connectors** | `J1`–`J8` keyed `JST-XH 2.54 mm` shrouded headers | Mistake-proof polarized connections for every module |
| **I2C Pull-Ups** | `R1` / `R2` `4.7 kΩ` (`0603`) optional pads on `GPIO 6` / `GPIO 7` | Pre-populated or DNP depending on OLED/AHT20 module pull-ups |

---

## 2. Circuit Block Diagram

```mermaid
flowchart LR
    subgraph PWR["5V Daisy-Chain Power Bus & Protection"]
        J1["J1: PWR IN (2-Pin JST-XH / JST-SM Adapter)"]
        J2["J2: PWR OUT (2-Pin Parallel Pass-Through, >= 4A)"]
        PROT["D1 SMBJ5.0A TVS + C1 470uF/16V Bulk + C2 100nF (5V)"]
    end

    subgraph MCU["Drop-In MCU Socket (U1A / U1B)"]
        ESP["U1: ESP32-C3 SuperMini (2x 8-Pin 2.54mm Female Headers)\n5V In -> Onboard 3.3V LDO + C3 100nF (3.3V)"]
    end

    subgraph I2C["Shared I2C Bus (GPIO 6 SDA / GPIO 7 SCL + R1/R2 4.7k)"]
        J4["J4: SSD1306 OLED (4-Pin JST-XH | 3.3V)"]
        J5["J5: AHT20 Temp/RH (4-Pin JST-XH | 3.3V)"]
        J7["J7: PN532 NFC Option B (4-Pin JST-XH | 3.3V)"]
    end

    subgraph SPI["Dedicated SPI RFID (Option A - Recommended)"]
        J6["J6: PN5180 RFID (9-Pin JST-XH | 5V RF + 3.3V Logic\nGPIO 0, 1, 2, 3, 20, 21)"]
    end

    subgraph IO["Load Cell & Local Control"]
        J3["J3: HX711 Load Cell Amp (4-Pin JST-XH | 3.3V\nDOUT=GPIO4, SCK=GPIO5)"]
        J8["J8: Tare / Setup Button (2-Pin JST-XH\nGPIO10 INPUT_PULLUP, GND)"]
    end

    J1 -->|"5V / GND (2.5mm Bus)"| PROT
    PROT -->|"5V / GND Pass-Through"| J2
    PROT -->|"Clean 5V / GND"| ESP
    PROT -.->|"5V RF Supply"| J6

    ESP -->|"3.3V + I2C (GPIO 6/7)"| J4
    ESP -->|"3.3V + I2C (GPIO 6/7)"| J5
    ESP -.->|"3.3V + I2C (if PN532)"| J7
    ESP -.->|"3.3V + SPI (GPIO 0,1,2,3,20,21)"| J6
    ESP -->|"3.3V + GPIO 4/5"| J3
    ESP -->|"GPIO 10 / GND"| J8
```

---

## 3. Complete Pin-to-Connector Mapping (`SpoolCentral-Node.ino` v8.8)

Every GPIO and power net on `SpoolCentral-Carrier-v1.0.kicad_sch` matches the live `SpoolCentral-Node.ino` (`v8.8`) pin definitions verbatim.

### 3.1 ESP32-C3 SuperMini Socket (`U1A` Left / `U1B` Right — USB-C at Top)

| Socket / Pin | ESP32-C3 Pin | Firmware Constant | Schematic Net Label | Routed Destination(s) |
|---|---|---|---|---|
| `U1A` Pin 1 | `GPIO 5` | `PIN_HX_SCK` | `GPIO5_HX711_SCK` | `J3` Pin 4 (HX711 `SCK`) |
| `U1A` Pin 2 | `GPIO 6` | `PIN_I2C_SDA` | `GPIO6_I2C_SDA` | `J4` Pin 3, `J5` Pin 3, `J7` Pin 3, `R1` (I2C `SDA`) |
| `U1A` Pin 3 | `GPIO 7` | `PIN_I2C_SCL` | `GPIO7_I2C_SCL` | `J4` Pin 4, `J5` Pin 4, `J7` Pin 4, `R2` (I2C `SCL`) |
| `U1A` Pin 4 | `GPIO 8` | `PIN_LED` | *(No Connect)* | Onboard SuperMini active-low status LED |
| `U1A` Pin 5 | `GPIO 9` | *(BOOT)* | *(No Connect)* | ESP32-C3 boot strapping pin (kept floating/safe) |
| `U1A` Pin 6 | `GPIO 10` | `PIN_BTN_RST` | `GPIO10_TARE_BTN` | `J8` Pin 1 (External Tare / 5s Setup AP Button) |
| `U1A` Pin 7 | `GPIO 20` | `PIN_PN5180_MISO` | `GPIO20_PN5180_MISO` | `J6` Pin 8 (PN5180 `MISO`) |
| `U1A` Pin 8 | `GPIO 21` | `PIN_PN5180_SCK` | `GPIO21_PN5180_SCK` | `J6` Pin 9 (PN5180 `SCK`) |
| `U1B` Pin 1 | `5V` | — | `+5V` | `J1`, `J2`, `J6` Pin 1, `D1`, `C1`, `C2` |
| `U1B` Pin 2 | `GND` | — | `GND` | Common ground plane (`J1`–`J8`, `D1`, `C1`–`C3`) |
| `U1B` Pin 3 | `3V3` | — | `+3.3V` | `J3`–`J7`, `C3`, `R1`, `R2` (onboard LDO output) |
| `U1B` Pin 4 | `GPIO 4` | `PIN_HX_DOUT` | `GPIO4_HX711_DOUT` | `J3` Pin 3 (HX711 `DOUT`) |
| `U1B` Pin 5 | `GPIO 3` | `PIN_PN5180_MOSI` | `GPIO3_PN5180_MOSI` | `J6` Pin 7 (PN5180 `MOSI`) |
| `U1B` Pin 6 | `GPIO 2` | `PIN_PN5180_NSS` | `GPIO2_PN5180_NSS` | `J6` Pin 6 (PN5180 `NSS` / `CS`) |
| `U1B` Pin 7 | `GPIO 1` | `PIN_PN5180_RST` | `GPIO1_PN5180_RST` | `J6` Pin 5 (PN5180 `RST`) |
| `U1B` Pin 8 | `GPIO 0` | `PIN_PN5180_BUSY` | `GPIO0_PN5180_BUSY` | `J6` Pin 4 (PN5180 `BUSY`) |

### 3.2 Peripheral Connector Pinouts (`J1` – `J8`)

| Designator | Connector Type | Function | Pinout (Pin 1 → Pin N) |
|---|---|---|---|
| **`J1`** | 2-Pin `JST-XH 2.54 mm` *(connects to rear JST-SM bulkhead)* | **5V PWR IN** | `1: +5V`, `2: GND` |
| **`J2`** | 2-Pin `JST-XH 2.54 mm` *(connects to rear JST-SM bulkhead)* | **5V PWR OUT** *(Daisy-Chain)* | `1: +5V`, `2: GND` |
| **`J3`** | 4-Pin `JST-XH 2.54 mm` | **HX711 Load Cell ADC** | `1: +3.3V`, `2: GND`, `3: DOUT (GPIO4)`, `4: SCK (GPIO5)` |
| **`J4`** | 4-Pin `JST-XH 2.54 mm` | **SSD1306 0.96" OLED (`0x3C`)** | `1: +3.3V`, `2: GND`, `3: SDA (GPIO6)`, `4: SCL (GPIO7)` |
| **`J5`** | 4-Pin `JST-XH 2.54 mm` | **AHT20 Temp/RH (`0x38`)** | `1: +3.3V`, `2: GND`, `3: SDA (GPIO6)`, `4: SCL (GPIO7)` |
| **`J6`** | 9-Pin `JST-XH 2.54 mm` | **PN5180 SPI RFID** *(Option A)* | `1: +5V (RF)`, `2: +3.3V (Logic)`, `3: GND`, `4: BUSY (GPIO0)`, `5: RST (GPIO1)`, `6: NSS (GPIO2)`, `7: MOSI (GPIO3)`, `8: MISO (GPIO20)`, `9: SCK (GPIO21)` |
| **`J7`** | 4-Pin `JST-XH 2.54 mm` | **PN532 I2C NFC** *(Option B)* | `1: +3.3V`, `2: GND`, `3: SDA (GPIO6)`, `4: SCL (GPIO7)` *(DIP: `SEL0=1, SEL1=0`)* |
| **`J8`** | 2-Pin `JST-XH 2.54 mm` | **External Tare / Setup Button** | `1: GPIO10 (INPUT_PULLUP)`, `2: GND` |

> **Mutual Exclusion Note (`J6` vs `J7`):** Connect **either** a PN5180 on `J6` **or** a PN532 on `J7` — never both simultaneously. Firmware `v8.8` automatically probes and configures whichever reader is plugged in at boot.

---

## 4. Power Bus & Layout Routing Rules (For KiCad PCB Layout)

1. **`5V` High-Current Daisy-Chain Bus (`J1` ↔ `J2`):**
   - Route `+5V` between `J1` and `J2` using a `>= 2.5 mm` wide copper pour on **F.Cu** stitched with `>= 4 × 0.4 mm` vias to a matching pour on **B.Cu** (rated `>= 4 A` at `10 °C` rise on `1 oz` copper, or `>= 6 A` on `2 oz` copper).
   - Place `D1` (`SMBJ5.0A`) directly adjacent to `J1` Pin 1/2 so transient surges clamp before reaching `U1` or `J6`.
   - Place `C1` (`470 µF / 16V`) and `C2` (`100 nF`) directly between `J1` and `U1B` Pin 1 (`5V`).
2. **`3.3V` Clean Sensor Rail:**
   - Place `C3` (`100 nF`) immediately beside `U1B` Pin 3 (`3V3`).
   - Route `GND` as a solid unbroken ground pour on **B.Cu** with low-impedance return paths under `J3` (HX711) and `J6` (PN5180 SPI).
3. **Signal Integrity:**
   - Keep `J3` (`GPIO 4/5` HX711) traces away from the high-current `J1`–`J2` 5V bus and `J6` SPI clock (`GPIO 21`) to minimize 24-bit ADC noise.
   - Keep `R1` and `R2` (`4.7 kΩ` I2C pull-ups) close to `U1A` Pins 2 & 3 (`GPIO 6/7`). If all attached OLED + AHT20 + PN532 breakouts already include `10 kΩ` pull-ups, `R1`/`R2` may be left unpopulated (DNP) or populated at `4.7 kΩ` for clean rise times on longer harnesses.

---

## 5. JLCPCB Fabrication & SMT Assembly Order Guide

### Files in This Folder
- **`SpoolCentral-Carrier-v1.0.kicad_sch`** — KiCad 8 schematic (`version 20231120`) with full library symbols, net labels, and LCSC references.
- **`bom_jlcpcb.csv`** — Ready-to-upload JLCPCB SMT/THT Bill of Materials with verified LCSC part numbers.

### Recommended JLCPCB Order Settings
1. **Export Gerbers + Drill + CPL** from KiCad 8 after routing `54 × 38 mm` board outline (`48 × 32 mm` `4× M2.5` mounting holes).
2. **PCB Specs:**
   - **Layers:** `2` | **Dimensions:** `54 × 38 mm` | **Thickness:** `1.6 mm`
   - **Copper Weight:** `1 oz` (standard, `2.5 mm` dual-layer bus) or `2 oz` (recommended for 8-node commercial farm kits)
   - **Surface Finish:** `LeadFree HASL` (budget) or `ENIG` (commercial kit durability)
   - **Solder Mask:** `Black` (matches SpoolCentral enclosure aesthetic) with `White` silkscreen
3. **PCBA Assembly:**
   - Enable **PCB Assembly** -> **Economic PCBA** (Top Side Only).
   - Upload **`bom_jlcpcb.csv`** and your exported Pick-and-Place (`CPL.csv`).
   - **SMT Passives & Protection (`D1`, `C1`, `C2`, `C3`, `R1`, `R2`):** Assembled automatically by JLCPCB SMT (`C14663` and `C23162` are JLCPCB **Basic** parts — zero extended feeder fee!).
   - **Through-Hole Connectors (`U1A/U1B`, `J1`–`J8`):** Select either **JLCPCB Standard PCBA (THT Assembly)** for turnkey kits, or uncheck THT connectors during Economic PCBA checkout and hand-solder them in ~3 minutes per board for small DIY batches.

### Estimated Unit Cost (JLCPCB Fabricated + SMT Assembled)

| Batch Quantity | Bare PCB / Unit | SMT Components + Assembly | THT Headers (JST-XH + 2×8 Sockets) | **Est. Total / Board** |
|---:|---:|---:|---:|---:|
| **5 Boards** *(Prototype)* | ~$0.80 | ~$3.40 *(incl. setup)* | ~$1.20 *(DIY solder)* | **~$5.40** |
| **25 Boards** *(Small Farm)* | ~$0.45 | ~$1.95 | ~$1.10 | **~$3.50** |
| **50 Boards** *(Kit Batch)* | ~$0.35 | ~$1.55 | ~$0.90 | **~$2.80 – $3.20** |
| **100+ Boards** *(Production)* | ~$0.25 | ~$1.25 | ~$0.75 | **~$2.25 – $2.60** |

---

## 6. Electrical Validation & Bring-Up Checklist

Run this 6-step check on every freshly assembled batch before installing an ESP32-C3 SuperMini:

1. **Continuity & Short Check (Unpowered):**
   - Measure resistance across `J1` Pin 1 (`+5V`) and Pin 2 (`GND`): must NOT be shorted (capacitor charges upward to `> 10 kΩ`).
   - Measure resistance across `U1B` Pin 3 (`+3.3V`) and `GND`: must read open / `> 10 kΩ`.
   - Verify `<= 0.1 Ω` continuity between `J1` Pin 1 and `J2` Pin 1 (`+5V` bus), and between `J1` Pin 2 and `J2` Pin 2 (`GND` bus).
2. **Diode & Bulk Cap Polarity Check:**
   - Verify `D1` (`SMBJ5.0A`) cathode bar faces `+5V`.
   - Verify `C1` (`470 µF / 16V`) negative stripe / chamfered side connects to `GND`.
3. **Power-On Rail Verification (No Peripherals Yet):**
   - Apply `5.0V` (`1 A` current-limited bench supply) to `J1`. Confirm idle draw `< 5 mA` without ESP32 installed.
   - Insert **ESP32-C3 SuperMini** (aligning `5V / GND / 3V3` with `U1B` silkscreen markers!).
   - Verify `+5V` rail reads `4.90–5.10V` at `J2` and `J6` Pin 1, and `+3.3V` rail reads `3.25–3.35V` at `J3`, `J4`, `J5`, `J6` Pin 2, and `J7`.
4. **I2C Bus Probe (`J4`, `J5`, optional `J7`):**
   - Connect OLED (`J4`) and AHT20 (`J5`); open Serial Monitor (`115200` baud) and confirm `SSD1306 (0x3C)` and `AHT20 (0x38)` initialize cleanly.
5. **HX711 & RFID Functional Test (`J3`, `J6` or `J7`):**
   - Connect HX711 + 5 kg load cell to `J3`; confirm raw readings settle within `±1.5 g` noise floor during Wi-Fi transmission.
   - Connect **PN5180** to `J6` (verify both `5V` and `3.3V` pins energized) **or** **PN532** to `J7`; verify boot auto-detection and tag UID read.
6. **Tare / Setup Button Test (`J8`):**
   - Short-press button on `J8` (`GPIO 10` -> `GND`) -> verify immediate scale tare.
   - Hold for `5 seconds` -> verify `SpoolCentral-Setup` AP starts cleanly.
