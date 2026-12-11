# Bushub Firmware Update v0.2.6

Vendor-facing Bushub STM32G431CBU6 firmware updater.

## v0.2.6 UI updates
- Increased typography throughout the page, status area, progress display, and dialogs.
- Added more visual depth with layered dark gradients, subtle grid texture, elevated cards, inset status panel, and clearer button hierarchy.
- Improved spacing, borders, shadows, and mobile sizing for easier vendor operation.
- No DFU protocol or flashing behavior changes from v0.2.3.

## Firmware
- Target profile: STM32G431/G441 family, 128 KB flash, UFQFPN48; physical marking confirmation is required for exact STM32G431CBU6.
- DFU transfer size: 1024 bytes, matching the device descriptor observed during hardware testing.
- Firmware checksum is validated before connecting.
- Flash contents are read back and verified after programming.

## Hosting
Deploy the complete project directory to an HTTPS origin. Replace the previous deployment contents, then hard-refresh the browser. `index.html` references CSS and JavaScript with cache version `v=26`.

Use Chrome or Microsoft Edge with WebUSB support. Keep the BOOTLOADER jumper installed while entering ROM DFU mode and flashing. After successful update, power off Bushub, remove the BOOTLOADER jumper, and power it on again.


## v0.2.6 popup adjustments

- Reduced the Bootloader Mode guide popup height and spacing.
- Restored the simpler numbered step list without individual bordered cards.
- Disabled scrolling inside the guide popup and kept its action buttons compact.
- Kept the DFU implementation unchanged.


## v0.2.6 visual adjustments
- Reduced overall typography, spacing, card, button, and modal sizing to sit between the early UI and v0.2.5.
- Flattened the main update card: retained a subtle gradient while removing the heavy shadow and decorative glow.
- Restored a simpler progress presentation.
- Made the completion steps a consistently left-aligned list with normal full-width positioning, rather than a centered fit-content list.
- No DFU flashing behavior changes.
