// Plays the sounds of a 3D world (DH-2952) with the browser's Web Audio. sound-switch.mjs loads this once sound is on and
// says when the engine runs. The files lie in components/fun-worlds/sounds/ and are played as they are, only softer.

const FOLDER = '/hb-ui/fun/sounds/';
/** How loud each short sound is played: none reaches higher than a third of the full level, so three at once and a background stay below it. */
export const LOUD = { needs: 0.55, failed: 0.5, version: 1, landed: 0.7, landing: 0.95, done: 0.45, page: 0.5 };
const BACKGROUND = 0.7, REPLAY = 0.5, RISES = 1.5;
/**
 * So many seconds of a background's end lie over its beginning. That covers the silence an MP3 file begins and ends with. It is short, because
 * the water has a loud bubble a second before its end, which a longer one would lift out of the sound around it.
 */
const OVER = 0.3;

/** The background as one round: its end fades out over its beginning, so the last sample goes on into the first. */
function round(context, sound) {
  const over = Math.round(OVER * sound.sampleRate), length = sound.length - over, whole = context.createBuffer(sound.numberOfChannels, length, sound.sampleRate);
  for (let channel = 0; channel < sound.numberOfChannels; channel++) {
    const from = sound.getChannelData(channel), to = whole.getChannelData(channel);
    to.set(from.subarray(0, length));
    for (let i = 0; i < over; i++) { const turn = i / over * Math.PI / 2; to[i] = from[i] * Math.sin(turn) + from[length + i] * Math.cos(turn); }
  }
  return whole;
}

/** Loads the short sounds and the one background, null for none, which then goes round. `context` may be one that only calculates. */
export async function soundPlayer(context, background) {
  const load = async (name) => {
    const answer = await fetch(`${FOLDER}${name}.mp3`);
    if (!answer.ok) throw new Error(`the sound ${name} could not be loaded`);
    return context.decodeAudioData(await answer.arrayBuffer());
  };
  const [under, ...short] = await Promise.all([background && load(`background-${background}`), ...Object.keys(LOUD).map(load)]);
  const sounds = new Map(Object.keys(LOUD).map((name, i) => [name, short[i]])), playing = new Set();
  function start(buffer, level) {
    const source = new AudioBufferSourceNode(context, { buffer });
    source.connect(level).connect(context.destination);
    source.start();
    return source;
  }
  if (under) {
    const level = new GainNode(context, { gain: 0 });
    level.gain.setValueAtTime(0, context.currentTime);
    level.gain.linearRampToValueAtTime(BACKGROUND, context.currentTime + RISES);
    start(round(context, under), level).loop = true;
  }
  return {
    /** The sounds of these names begin now; `soft` while the last day is played. */
    play(names, soft) {
      for (const name of names) {
        const source = start(sounds.get(name), new GainNode(context, { gain: LOUD[name] * (soft ? REPLAY : 1) }));
        playing.add(source);
        source.onended = () => playing.delete(source);
      }
    },
    /** Ends the short sounds, so that none goes on when the engine runs again. */
    hush() { for (const source of playing) source.stop(); },
  };
}
