// Enumerate out of process without opening streams or loading drivers into Pi.
import { devices as inputs } from '@audio/mic';
import { devices as outputs } from '@audio/speaker';

const backend = { backend: 'miniaudio' };
const outputDevices = process.platform === 'win32' ? (await import('./windows-output.mjs')).devices : outputs;
const [input, output] = await Promise.all([inputs(backend), outputDevices(backend)]);
// ALSA's null sink/source discards playback and generates unpaced silence.
// It is not hardware and would overrun the capture ring immediately.
function selectable(list) {
  return list.filter(d => d.id && !(process.platform === 'linux' && d.id === 'null'));
}
process.stdout.write(JSON.stringify({ input: selectable(input), output: selectable(output) }));
