// @audio/speaker-win32-x64 2.3.3 only opens the default endpoint. Use WinMM
// for explicit outputs. Loaded in the audio child only, on Windows x64.
import koffi from 'koffi';

const lib = koffi.load('winmm.dll');
const count = lib.func('uint32_t waveOutGetNumDevs()');
const caps = lib.func('uint32_t waveOutGetDevCapsW(uintptr_t, void *, uint32_t)');
const message = lib.func('uint32_t waveOutMessage(uintptr_t, uint32_t, void *, uintptr_t)');
const open = lib.func('uint32_t waveOutOpen(_Out_ uintptr_t *, uint32_t, void *, uintptr_t, uintptr_t, uint32_t)');
const reset = lib.func('uint32_t waveOutReset(uintptr_t)');
const close = lib.func('uint32_t waveOutClose(uintptr_t)');
const headerOp = name => lib.func(`uint32_t waveOut${name}(uintptr_t, void *, uint32_t)`);
const prepare = headerOp('PrepareHeader'), write = headerOp('Write'), release = headerOp('UnprepareHeader');

export function devices() {
  const outputs = [];
  const n = count();
  for (let index = 0; index < n; index++) {
    const info = Buffer.alloc(84); // WAVEOUTCAPSW
    if (caps(index, info, info.length)) continue;
    const name = info.toString('utf16le', 8, 72).split('\0')[0];
    // DRV_QUERYDEVICEINTERFACE: indices can change when a headset disconnects.
    const path = Buffer.alloc(8192);
    if (message(index, 0x080c, path, path.length)) continue;
    const id = path.toString('utf16le').split('\0')[0];
    if (id) outputs.push({ id, name, index });
  }
  return outputs;
}

export function windowsOutput(id) {
  const device = devices().find(d => d.id === id);
  if (!device) throw new Error('Selected Windows output is no longer available.');
  // WAVEFORMATEX: mono PCM16, 24 kHz. Let the Windows mixer resample.
  const format = Buffer.alloc(18);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(24000, 4);
  format.writeUInt32LE(48000, 8);
  format.writeUInt16LE(2, 12);
  format.writeUInt16LE(16, 14);
  const result = [0];
  const status = open(result, device.index, format, 0, 0, 0);
  if (status) throw new Error(`Cannot open ${device.name} (WinMM ${status}).`);
  const handle = result[0];
  // Retain both buffers until the driver returns each 64-bit WAVEHDR.
  const pending = [];
  let closed = false, timer;
  function drain() {
    while (pending.length && (pending[0].header.readUInt32LE(24) & 1)) {
      const { header } = pending.shift();
      release(handle, header, header.length);
    }
  }
  function play(pcm, callback) {
    drain();
    const header = Buffer.alloc(48);
    header.writeBigUInt64LE(koffi.address(pcm));
    header.writeUInt32LE(pcm.length, 8);
    if (prepare(handle, header, header.length)) return callback(new Error('Cannot prepare playback.'));
    pending.push({ header, pcm });
    if (write(handle, header, header.length)) return callback(new Error('Cannot queue playback.'));
    // Keep at most two 40 ms buffers queued, without gaps between blocks.
    function poll() {
      if (closed) return;
      drain();
      if (pending.length < 2) callback();
      else timer = setTimeout(poll, 4);
    }
    poll();
  }
  play.close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    reset(handle);
    for (const { header } of pending) release(handle, header, header.length);
    close(handle);
  };
  return play;
}
