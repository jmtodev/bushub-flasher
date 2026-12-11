const DFU = Object.freeze({
  DETACH: 0x00, DNLOAD: 0x01, UPLOAD: 0x02, GETSTATUS: 0x03,
  CLRSTATUS: 0x04, GETSTATE: 0x05, ABORT: 0x06,
  STATE: { IDLE: 2, DNLOAD_SYNC: 3, DNBUSY: 4, DNLOAD_IDLE: 5, MANIFEST_SYNC: 6, MANIFEST: 7, MANIFEST_WAIT_RESET: 8, UPLOAD_IDLE: 9, ERROR: 10 }
});

export class Stm32Dfu {
  constructor(device, iface, log) {
    this.device = device;
    this.configurationValue = iface.configurationValue;
    this.interfaceNumber = iface.interfaceNumber;
    this.alternateSetting = iface.alternateSetting;
    // STM32 ROM DFU functional descriptor reports wTransferSize = 1024 bytes.
    this.transferSize = 1024;
    this.log = log;
    this.closed = false;
  }
  async open() {
    await this.device.open();
    if (!this.device.configuration || this.device.configuration.configurationValue !== this.configurationValue) await this.device.selectConfiguration(this.configurationValue);
    await this.device.claimInterface(this.interfaceNumber);
    if (this.alternateSetting !== 0) await this.device.selectAlternateInterface(this.interfaceNumber, this.alternateSetting);
    this.log(`Claimed DFU interface ${this.interfaceNumber}, alternate ${this.alternateSetting}.`);
    return this;
  }
  async out(request, value, data = new Uint8Array(0)) {
    const result = await this.device.controlTransferOut({ requestType: 'class', recipient: 'interface', request, value, index: this.interfaceNumber }, data);
    if (result.status !== 'ok') throw new Error(`USB DFU OUT request 0x${request.toString(16)} failed (${result.status}).`);
    return result;
  }
  async in(request, value, length) {
    const result = await this.device.controlTransferIn({ requestType: 'class', recipient: 'interface', request, value, index: this.interfaceNumber }, length);
    if (result.status !== 'ok' || !result.data) throw new Error(`USB DFU IN request 0x${request.toString(16)} failed (${result.status}).`);
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
  }
  async getStatus() {
    let bytes;
    try {
      bytes = await this.in(DFU.GETSTATUS, 0, 6);
    } catch (firstError) {
      // Some browser/USB-controller combinations can report a transient EP0
      // STALL immediately after claiming the interface. Query GETSTATE and
      // retry GETSTATUS once; persistent STALLs still fail closed.
      if (!String(firstError.message).includes('(stall)')) throw firstError;
      await new Promise(resolve => setTimeout(resolve, 120));
      let stateDetail = 'GETSTATE also failed';
      try {
        const state = await this.in(DFU.GETSTATE, 0, 1);
        stateDetail = `GETSTATE=${state[0]}`;
      } catch (stateError) {
        stateDetail = `GETSTATE failed: ${stateError.message}`;
      }
      this.log(`GETSTATUS stalled; ${stateDetail}; retrying once.`);
      await new Promise(resolve => setTimeout(resolve, 80));
      try {
        bytes = await this.in(DFU.GETSTATUS, 0, 6);
      } catch (retryError) {
        throw new Error(`GETSTATUS stalled twice (${stateDetail}). ${retryError.message}`);
      }
    }
    if (bytes.length !== 6) {
      throw new Error(`Invalid DFU GETSTATUS length: received ${bytes.length} bytes; expected 6.`);
    }
    return {
      status: bytes[0],
      pollTimeout: bytes[1] | (bytes[2] << 8) | (bytes[3] << 16),
      state: bytes[4],
      string: bytes[5],
      raw: [...bytes].map(x => x.toString(16).padStart(2, '0')).join(' ').toUpperCase()
    };
  }
  async waitIdle({ download = false, timeoutMs = 20000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const s = await this.getStatus();
      const validStates = Object.values(DFU.STATE);
      if (s.status > 0x0F || !validStates.includes(s.state)) {
        throw new Error(`Invalid USB DFU GETSTATUS response: [${s.raw}] (status=0x${s.status.toString(16).padStart(2, '0').toUpperCase()}, state=${s.state}/0x${s.state.toString(16).padStart(2, '0').toUpperCase()}). These values are outside the standard DFU ranges; this is not enough evidence to diagnose read/write protection. Check the USB control-transfer response and interface selection.`);
      }
      if (s.status !== 0 || s.state === DFU.STATE.ERROR) {
        const statusNames = ['OK', 'errTARGET', 'errFILE', 'errWRITE', 'errERASE', 'errCHECK_ERASED', 'errPROG', 'errVERIFY', 'errADDRESS', 'errNOTDONE', 'errFIRMWARE', 'errVENDOR', 'errUSBR', 'errPOR', 'errUNKNOWN', 'errSTALLEDPKT'];
        throw new Error(`STM32 DFU reported ${statusNames[s.status] || 'unknown status'}: status=0x${s.status.toString(16).padStart(2, '0').toUpperCase()}, state=${s.state}, raw=[${s.raw}].`);
      }
      if (s.state === (download ? DFU.STATE.DNLOAD_IDLE : DFU.STATE.IDLE) || s.state === DFU.STATE.UPLOAD_IDLE) return s;
      if (s.state === DFU.STATE.DNBUSY || s.state === DFU.STATE.DNLOAD_SYNC || s.state === DFU.STATE.MANIFEST_SYNC) {
        await new Promise(r => setTimeout(r, Math.max(2, s.pollTimeout)));
        continue;
      }
      if (s.state === DFU.STATE.MANIFEST || s.state === DFU.STATE.MANIFEST_WAIT_RESET) return s;
      throw new Error(`Unexpected DFU state ${s.state} while waiting for ${download ? 'download' : 'idle'}.`);
    }
    throw new Error('Timed out waiting for the STM32 DFU bootloader.');
  }
  async abort() {
    try { await this.out(DFU.ABORT, 0); } catch (_) { /* ABORT can stall if already idle on some bootloader revisions. */ }
  }
  async recover() {
    const s = await this.getStatus();
    if (s.state === DFU.STATE.ERROR || s.status !== 0) {
      await this.out(DFU.CLRSTATUS, 0);
      await this.getStatus();
    }
    await this.abort();
  }
  async command(bytes) {
    await this.out(DFU.DNLOAD, 0, bytes);
    await this.waitIdle({ download: true });
  }
  async setAddress(address) {
    const b = new Uint8Array([0x21, address & 255, (address >>> 8) & 255, (address >>> 16) & 255, (address >>> 24) & 255]);
    await this.command(b);
    await this.abort();
  }
  async readMemory(address, length) {
    if (length < 2 || length > this.transferSize) throw new Error('DFU read length must be 2–1024 bytes (device descriptor wTransferSize).');
    await this.recover();
    await this.setAddress(address);
    const data = await this.in(DFU.UPLOAD, 2, length);
    await this.abort();
    return data;
  }
  async erasePage(address) {
    const b = new Uint8Array([0x41, address & 255, (address >>> 8) & 255, (address >>> 16) & 255, (address >>> 24) & 255]);
    await this.command(b);
  }
  async writeBlock(blockNumber, bytes) {
    const before = await this.getStatus();
    const ready = before.status === 0 &&
      (before.state === DFU.STATE.IDLE || before.state === DFU.STATE.DNLOAD_IDLE);
    if (!ready) {
      throw new Error(`Bootloader not ready for DNLOAD block ${blockNumber}: status=0x${before.status.toString(16)}, state=${before.state}, raw=[${before.raw}]. Expected dfuIDLE (2) or dfuDNLOAD-IDLE (5).`);
    }
    this.log(`Before DNLOAD block ${blockNumber}: status=0x${before.status.toString(16).padStart(2, '0').toUpperCase()}, state=${before.state}, raw=[${before.raw}].`);
    const result = await this.out(DFU.DNLOAD, blockNumber, bytes);
    this.log(`DNLOAD block ${blockNumber}: requested ${bytes.length} bytes; USB control transfer wrote ${result.bytesWritten} bytes.`);
    await this.waitIdle({ download: true });
  }
  async uploadBlock(blockNumber, length) {
    return this.in(DFU.UPLOAD, blockNumber, length);
  }
  async leaveDfu(blockNumber) {
    await this.out(DFU.DNLOAD, 0, new Uint8Array(0));
    try { await this.getStatus(); } catch (_) { /* Expected: ROM bootloader may reset/disconnect immediately. */ }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    try { if (this.device.opened) { try { await this.device.releaseInterface(this.interfaceNumber); } catch (_) {} await this.device.close(); } } catch (_) {}
  }
}

export function findDfuInterface(device) {
  for (const config of device.configurations) {
    for (const iface of config.interfaces) {
      for (const alt of iface.alternates) {
        if (alt.interfaceClass === 0xFE && alt.interfaceSubclass === 0x01 && alt.interfaceProtocol === 0x02) {
          return { configurationValue: config.configurationValue, interfaceNumber: iface.interfaceNumber, alternateSetting: alt.alternateSetting, protocol: alt.interfaceProtocol };
        }
      }
    }
  }
  return null;
}
