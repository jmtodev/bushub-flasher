import { Stm32Dfu, findDfuInterface } from './dfu.js?v=27';

const TARGET = {
  vid: 0x0483, pid: 0xDF11,
  bootloaderIdAddress: 0x1FFF6FFE, bootloaderId: 0xD4,
  flashSizeAddress: 0x1FFF75E0, flashSizeKb: 128,
  packageAddress: 0x1FFF7500, packageCode: 0x0A,
  flashStart: 0x08000000, flashBytes: 128 * 1024,
  pageBytes: 2048, transferBytes: 1024
};

const BUILD_ID = '0.2.7';
const $ = id => document.getElementById(id);
console.info(`[Bushub DFU] Build v${BUILD_ID}; transfer size ${TARGET.transferBytes} bytes.`);

let device = null;
let dfu = null;
let targetVerified = false;
let firmware = null;
let busy = false;
let flashVerified = false;
let checks = { bootloader: false, flash: false, package: false, commands: false };

// Detail teknis hanya dikirim ke developer console, tidak ditampilkan kepada operator.
function log(message, type = '') {
  const method = type === 'error' ? 'error' : type === 'success' ? 'info' : 'debug';
  console[method](`[Bushub DFU] ${message}`);
}
function setPill(id, labelId, state, label) {
  const pill = $(id);
  const text = $(labelId);
  if (pill) pill.className = `status-pill ${state === 'ok' ? '' : state === 'error' ? 'status-error' : 'status-pending'}`;
  if (text) text.textContent = label;
}
function setCheck(name, pass, detail = pass ? 'Matched' : 'Not matched') {
  checks[name] = pass === true;
  const row = document.querySelector(`[data-check="${name}"]`);
  if (!row) return;
  row.classList.toggle('pass', pass === true);
  row.classList.toggle('fail', pass === false);
  row.classList.toggle('checking', pass === null);
  const symbol = row.querySelector('.check-symbol');
  const label = row.querySelector('em');
  if (symbol) symbol.textContent = pass === true ? '✓' : pass === false ? '×' : '…';
  if (label) label.textContent = detail;
}
function updateGuideButton() {
  $('startButton').disabled = busy || !firmware || flashVerified;
  $('connectAndFlashButton').disabled = busy || !firmware;
}
function setIndicator(state = '') {
  $('statusIndicator').className = `status-indicator${state ? ` is-${state}` : ''}`;
}
function readU16(bytes) { return bytes[0] | (bytes[1] << 8); }
function fmtBytes(n) { return `${(n / 1024).toFixed(1)} KB`; }
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function sha256(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function loadManifest() {
  try {
    const response = await fetch('./firmware/manifest.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Manifest HTTP ${response.status}`);
    const manifest = await response.json();
    if (manifest.device !== 'STM32G431CBU6' || manifest.firmware?.format !== 'bin') throw new Error('Target atau format firmware tidak didukung.');
    const f = manifest.firmware;
    if (!f.file || !f.version || !f.sha256 || !Number.isInteger(f.size)) throw new Error('Metadata firmware tidak lengkap.');
    const firmwareUrl = new URL(f.file, new URL('./firmware/manifest.json', location.href));
    const base = new URL('./firmware/', location.href);
    if (firmwareUrl.origin !== base.origin || !firmwareUrl.pathname.startsWith(base.pathname)) throw new Error('Lokasi firmware tidak valid.');
    const fileResponse = await fetch(firmwareUrl, { cache: 'no-store' });
    if (!fileResponse.ok) throw new Error(`Firmware HTTP ${fileResponse.status}`);
    const buffer = await fileResponse.arrayBuffer();
    if (buffer.byteLength !== f.size) throw new Error('Ukuran firmware tidak sesuai manifest.');
    const hash = await sha256(buffer);
    if (hash.toLowerCase() !== f.sha256.toLowerCase()) throw new Error('Checksum firmware tidak cocok.');
    const address = Number(f.flash_address);
    if (!Number.isInteger(address) || address !== TARGET.flashStart) throw new Error('Alamat firmware tidak valid.');
    if (buffer.byteLength < 8 || buffer.byteLength > TARGET.flashBytes || buffer.byteLength % 8 !== 0) throw new Error('Ukuran firmware tidak sesuai kapasitas flash.');
    firmware = { manifest, meta: f, bytes: new Uint8Array(buffer), hash };
    $('firmwareVersion').textContent = `Firmware v${f.version} · ${fmtBytes(f.size)}`;
    $('firmwareStatus').textContent = 'Firmware ready';
    $('firmwareStatus').classList.add('is-ready');
    log(`Firmware v${f.version} dimuat dan SHA-256 valid.`, 'success');
  } catch (error) {
    firmware = null;
    $('firmwareVersion').textContent = 'Firmware unavailable';
    $('firmwareStatus').textContent = 'Invalid firmware';
    $('firmwareStatus').classList.remove('is-ready');
    showError('Firmware tidak tersedia', 'Paket firmware tidak dapat diverifikasi. Hubungi administrator JMTO.');
    log(`Firmware loading failed: ${error.message}`, 'error');
  }
  updateGuideButton();
}

function showError(title, message) {
  $('errorTitle').textContent = title;
  $('errorMessage').textContent = message;
  if (!$('errorDialog').open) $('errorDialog').showModal();
}

async function selectUsbDevice() {
  if (device && device.opened && dfu) return;
  if (!('usb' in navigator)) throw new Error('WebUSB tidak tersedia pada browser ini.');
  let picked;
  try {
    // Harus dipanggil langsung dari klik operator agar izin WebUSB tetap aktif.
    picked = await navigator.usb.requestDevice({ filters: [{ vendorId: TARGET.vid }] });
  } catch (error) {
    if (error.name === 'NotFoundError') throw new Error('Perangkat tidak dipilih. Pastikan Bushub terhubung dalam mode bootloader.');
    throw error;
  }
  if (picked.vendorId !== TARGET.vid || picked.productId !== TARGET.pid) throw new Error('Perangkat USB bukan bootloader Bushub yang didukung.');
  if (device && device !== picked) await disconnect();
  device = picked;
  const iface = findDfuInterface(device);
  if (!iface) throw new Error('Antarmuka DFU tidak ditemukan.');
  dfu = new Stm32Dfu(device, iface, log);
  await dfu.open();
  // Beri ROM bootloader waktu singkat setelah interface diklaim sebelum transaksi DFU pertama.
  await delay(150);
  log(`Terhubung ke ${device.productName || 'STM32 DFU'}.`, 'success');
}

async function validateTarget() {
  targetVerified = false;
  for (const key of Object.keys(checks)) setCheck(key, null, 'Memeriksa');
  try {
    // readMemory() already performs DFU recovery; avoid a redundant GETSTATUS/ABORT pair here.
    const boot = await dfu.readMemory(TARGET.bootloaderIdAddress, 2);
    const bootId = boot[0];
    const bootOk = bootId === TARGET.bootloaderId;
    setCheck('bootloader', bootOk, bootOk ? 'Cocok' : 'Tidak cocok');
    log(`ROM bootloader ID: 0x${bootId.toString(16).toUpperCase()}.`, bootOk ? 'success' : 'error');

    const flashData = await dfu.readMemory(TARGET.flashSizeAddress, 2);
    const flashKb = readU16(flashData);
    const flashOk = flashKb === TARGET.flashSizeKb;
    setCheck('flash', flashOk, `${flashKb} KB`);
    log(`Flash size: ${flashKb} KB.`, flashOk ? 'success' : 'error');

    const packageData = await dfu.readMemory(TARGET.packageAddress, 2);
    const packageCode = readU16(packageData) & 0x1F;
    const packageNames = { 0x08: 'UFQFPN32', 0x09: 'LQFP32', 0x0A: 'UFQFPN48', 0x0B: 'LQFP48' };
    const packageOk = packageCode === TARGET.packageCode;
    setCheck('package', packageOk, packageNames[packageCode] || 'Tidak dikenal');
    log(`Package code: 0x${packageCode.toString(16).toUpperCase()}.`, packageOk ? 'success' : 'error');

    const commands = await dfu.in(0x02, 0, 16);
    const supported = [...commands];
    const commandsOk = supported.includes(0x21) && supported.includes(0x41);
    setCheck('commands', commandsOk, commandsOk ? 'Didukung' : 'Tidak tersedia');
    log(`DFU commands: ${supported.map(x => x.toString(16).padStart(2, '0')).join(' ').toUpperCase()}.`, commandsOk ? 'success' : 'error');
    await dfu.abort();

    targetVerified = bootOk && flashOk && packageOk && commandsOk;
    if (!targetVerified) throw new Error('Kontroler tidak sesuai dengan spesifikasi Bushub.');
    log('Seluruh pemeriksaan perangkat berhasil.', 'success');
    return true;
  } catch (error) {
    targetVerified = false;
    log(`Pemeriksaan perangkat gagal: ${error.message}`, 'error');
    throw error;
  }
}

function setProgress(stage, percent, detail) {
  $('progressWrap').hidden = false;
  $('progressStage').textContent = stage;
  $('progressPercent').textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
  $('progressBar').style.width = `${Math.max(0, Math.min(100, percent))}%`;
  $('progressDetail').textContent = detail;
}

async function flashFirmware() {
  if (busy || !dfu || !firmware || !targetVerified) return false;
  busy = true;
  $('startButton').disabled = true;
  $('connectAndFlashButton').disabled = true;
  $('deviceTitle').textContent = 'Updating firmware…';
  $('deviceSubtitle').textContent = 'Jangan cabut kabel USB atau matikan Bushub selama proses berlangsung.';
  setIndicator('working');
  const bytes = firmware.bytes;
  const pages = Math.ceil(bytes.length / TARGET.pageBytes);
  const blocks = Math.ceil(bytes.length / TARGET.transferBytes);
  try {
    log(`Mulai update firmware v${firmware.meta.version}: ${bytes.length} bytes, ${pages} pages.`);
    setProgress('Preparing controller', 0, 'Menghapus application flash…');
    for (let page = 0; page < pages; page++) {
      const address = TARGET.flashStart + page * TARGET.pageBytes;
      await dfu.erasePage(address);
      setProgress('Preparing controller', ((page + 1) / pages) * 25, `Menghapus flash (${page + 1}/${pages})…`);
    }

    await dfu.setAddress(TARGET.flashStart);
    setProgress('Flashing firmware', 25, 'Menulis firmware ke controller…');
    for (let block = 0; block < blocks; block++) {
      const start = block * TARGET.transferBytes;
      const chunk = bytes.slice(start, Math.min(start + TARGET.transferBytes, bytes.length));
      try {
        await dfu.writeBlock(block + 2, chunk);
      } catch (error) {
        throw new Error(`Penulisan blok ${block + 1}/${blocks} gagal pada alamat 0x${(TARGET.flashStart + start).toString(16).toUpperCase()}: ${error.message}`);
      }
      const done = Math.min(start + chunk.length, bytes.length);
      setProgress('Flashing firmware', 25 + (done / bytes.length) * 50, `Flashing firmware (${Math.round(done / bytes.length * 100)}%)…`);
    }

    log('Penulisan selesai. Memverifikasi isi flash.');
    await dfu.abort();
    await dfu.setAddress(TARGET.flashStart);
    let verified = 0;
    for (let block = 0; block < blocks; block++) {
      const start = block * TARGET.transferBytes;
      const length = Math.min(TARGET.transferBytes, bytes.length - start);
      const readback = await dfu.uploadBlock(block + 2, length);
      for (let i = 0; i < length; i++) {
        if (readback[i] !== bytes[start + i]) throw new Error(`Verifikasi gagal pada alamat 0x${(TARGET.flashStart + start + i).toString(16).toUpperCase()}.`);
      }
      verified += length;
      setProgress('Verifying firmware', 75 + (verified / bytes.length) * 23, `Verifying firmware (${Math.round(verified / bytes.length * 100)}%)…`);
    }
    await dfu.abort();
    flashVerified = true;
    setProgress('Update completed', 100, 'Firmware berhasil di-install dan diverifikasi.');
    $('deviceTitle').textContent = 'Firmware update berhasil';
    $('deviceSubtitle').textContent = 'Firmware sudah diverifikasi. Bushub siap dinyalakan kembali.';
    $('startButton').disabled = true;
    $('startButton').textContent = 'UPDATE COMPLETED';
    $('compatibilityNote').textContent = 'Matikan Bushub, lepaskan jumper BOOTLOADER, lalu nyalakan kembali Bushub.';
    setIndicator('ready');
    log(`Verifikasi flash berhasil (${verified} bytes).`, 'success');
    $('finishDialog').showModal();
    return true;
  } catch (error) {
    setIndicator('error');
    $('deviceTitle').textContent = 'Firmware update gagal';
    $('deviceSubtitle').textContent = 'Firmware belum berhasil di-install sepenuhnya.';
    $('compatibilityNote').textContent = 'Jangan matikan atau cabut kabel. Hubungi administrator JMTO.';
    log(`Flashing failed: ${error.message}`, 'error');
    showError('Firmware update gagal', 'Firmware tidak berhasil di-install atau diverifikasi. Biarkan Bushub tetap terhubung dan hubungi administrator JMTO.');
    return false;
  } finally {
    busy = false;
    $('startButton').disabled = false;
    updateGuideButton();
  }
}

async function connectAndFlash() {
  if (busy || !firmware) return;
  busy = true;
  $('connectAndFlashButton').disabled = true;
  $('connectAndFlashButton').textContent = 'CONNECTING…';
  $('guideHint').textContent = 'Pilih perangkat STM32 DFU pada dialog browser.';
  try {
    await selectUsbDevice();
    $('guideDialog').close();
    $('deviceTitle').textContent = 'Checking compatibility…';
    $('deviceSubtitle').textContent = 'Mohon tunggu, target validation sedang berjalan.';
    setIndicator('working');
    await validateTarget();
    // Lepaskan lock koneksi; flashFirmware mengelola lock proses flashing sendiri.
    busy = false;
    await flashFirmware();
  } catch (error) {
    log(`Koneksi atau validasi gagal: ${error.message}`, 'error');
    $('guideDialog').close();
    $('guideHint').textContent = 'Perangkat tidak dapat diverifikasi. Periksa mode bootloader dan koneksi USB, lalu coba lagi.';
    $('connectAndFlashButton').textContent = 'CONNECT & FLASH';
    showError('Controller tidak dapat diverifikasi', 'Pastikan Bushub berada dalam mode bootloader dan kabel USB terhubung dengan benar. Proses flashing tidak dilanjutkan.');
    if (device && (!dfu || !device.opened)) await disconnect();
  } finally {
    busy = false;
    $('connectAndFlashButton').textContent = 'CONNECT & FLASH';
    updateGuideButton();
  }
}

async function disconnect() {
  targetVerified = false;
  flashVerified = false;
  checks = { bootloader: false, flash: false, package: false, commands: false };
  if (dfu) await dfu.close();
  dfu = null;
  device = null;
}

$('startButton').addEventListener('click', () => {
  if (!firmware || busy || flashVerified) return;
  $('guideHint').textContent = 'Pastikan marking IC sudah diperiksa dan Bushub siap dihubungkan.';
  updateGuideButton();
  $('guideDialog').showModal();
});
$('cancelGuideButton').addEventListener('click', () => $('guideDialog').close());
$('connectAndFlashButton').addEventListener('click', connectAndFlash);
$('closeFinishButton').addEventListener('click', () => $('finishDialog').close());
$('closeErrorButton').addEventListener('click', () => $('errorDialog').close());

if (navigator.usb) navigator.usb.addEventListener('disconnect', event => {
  if (device && event.device === device) {
    log('USB device disconnected.', 'error');
    if (!flashVerified) {
      setIndicator('error');
      $('deviceTitle').textContent = 'Koneksi USB terputus';
      $('deviceSubtitle').textContent = 'Hubungkan kembali Bushub dan mulai ulang proses.';
      showError('Koneksi terputus', 'Kabel USB terlepas sebelum proses selesai. Hubungi administrator JMTO sebelum mencoba kembali.');
    }
    disconnect();
  }
});

log(`Aplikasi v${BUILD_ID} dimuat. Transfer DFU ${TARGET.transferBytes} bytes.`);

// Register offline support. The service worker precaches the complete app and
// the firmware package; updates are checked whenever the page is opened online.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./service-worker.js', { scope: './', updateViaCache: 'none' })
    .then(registration => {
      log('Offline cache service worker registered.', 'success');
      if (navigator.onLine) registration.update().catch(error => log(`Service worker update check: ${error.message}`));
      window.addEventListener('online', () => {
        registration.update().catch(error => log(`Service worker update check: ${error.message}`));
      });
    })
    .catch(error => log(`Offline support registration failed: ${error.message}`, 'error'));
}

loadManifest();
