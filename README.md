# Bushub Firmware Update v0.2.7

Vendor-facing Bushub STM32G431CBU6 firmware updater.

## v0.2.7 offline support
- Added a Service Worker for offline operation on GitHub Pages and other HTTPS hosting.
- The first online visit caches the application shell, CSS, JavaScript, firmware manifest, and the firmware binary referenced by that manifest.
- When online, the application uses network-first loading so newly deployed application files and firmware are picked up and cached.
- When offline, the last successfully cached application and firmware remain available.
- A new cache is installed only after all required resources have downloaded successfully. If an update is incomplete, the previous working cache is retained.
- The DFU protocol and flashing sequence are unchanged.

## Deployment
Deploy the complete project directory to the root of the GitHub Pages `main` branch. The Service Worker is registered relative to the deployed directory, so it supports project URLs such as `https://USERNAME.github.io/bushub-flasher/`.

The first visit must be online and must finish loading the application and firmware before offline use. Use Chrome or Microsoft Edge over HTTPS. WebUSB still requires a supported browser and user permission. Keep the BOOTLOADER jumper installed while entering ROM DFU mode and flashing. After a successful update, power off Bushub, remove the BOOTLOADER jumper, and power it on again.

## Firmware
- Target profile: STM32G431/G441 family, 128 KB flash, UFQFPN48; physical marking confirmation is required for exact STM32G431CBU6.
- DFU transfer size: 1024 bytes.
- Firmware checksum is validated before connecting.
- Flash contents are read back and verified after programming.

## Hosting
Serve the complete project over HTTPS. GitHub Pages provides HTTPS automatically. After publishing a new release, update the cache version in `service-worker.js`, the asset query strings in `index.html`, the `dfu.js` import query in `assets/js/app.js`, and `BUILD_ID` in `assets/js/app.js`.
