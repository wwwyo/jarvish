// The voice in the panel: the panel's own microphone and speaker, joined to the voice bot (voice/bot.py) on
// this Mac over WebRTC, in place of the bot's browser tab. The microphone asks the web view for echo
// cancelling, and Jarvis's voice plays in the same web view, so its own voice is taken out of what the
// microphone hears. What is said and answered goes through the wrapper's conversation like typed words, so the
// panel shows it as the last exchange.
import { type LevelSource, loudness, pick, smooth } from './voice-level.ts';

/** The voice bot's own server (Pipecat's runner, `uv run bot.py`). */
export const VOICE_URL = 'http://localhost:7860';

/** How long to wait for the network addresses before the offer is sent without the rest. */
const GATHER_MS = 2_000;

/** How long the bot may take to answer the offer, body and all, while the microphone is held for it. */
const ANSWER_MS = 15_000;

export interface VoiceLink {
  /** True when the web view says it cancels echo on the microphone. */
  echoCancelled: boolean;
  /** The level the assistant shows now, from 0 to 1. */
  level(): number;
  /** Hangs up and lets go of the microphone. */
  stop(): void;
}

export async function startVoice(follows: LevelSource, onEnd: () => void): Promise<VoiceLink> {
  const microphone = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const { peer, context } = line(microphone);
  const audio = new Audio();
  audio.autoplay = true;
  let ended = false;

  const stop = () => {
    if (ended) return;
    ended = true;
    for (const track of microphone.getTracks()) track.stop();
    peer.close();
    audio.srcObject = null;
    void context.close();
    onEnd();
  };
  // Permission taken back or the microphone unplugged: the peer may stay connected while nothing is heard,
  // so it is let go of like a failure.
  for (const track of microphone.getAudioTracks()) track.addEventListener('ended', stop);

  try {
    const owner = meter(context, microphone);
    let jarvis: (() => number) | null = null;
    // One audio line, both ways: the bot takes the first line as the microphone and answers on it.
    for (const track of microphone.getAudioTracks()) peer.addTrack(track, microphone);
    peer.addEventListener('track', (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      audio.srcObject = stream;
      void audio.play().catch(() => undefined);
      jarvis = meter(context, stream);
    });
    peer.addEventListener('connectionstatechange', () => {
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') stop();
    });

    await peer.setLocalDescription(await peer.createOffer());
    await gathered(peer);
    const offer = peer.localDescription;
    if (!offer) throw new Error('no offer');
    // The microphone is held while the bot is asked, so the wait is bounded: past the deadline the catch lets
    // it go rather than leaving the owner holding a microphone with no way to hang up.
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), ANSWER_MS);
    let answer: { sdp?: unknown; type?: unknown };
    try {
      const response = await fetch(`${VOICE_URL}/api/offer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: offer.sdp, type: offer.type }),
        signal: abort.signal,
      });
      if (!response.ok) throw new Error(`the voice bot answered ${response.status}`);
      answer = (await response.json()) as { sdp?: unknown; type?: unknown };
    } finally {
      clearTimeout(deadline);
    }
    if (typeof answer.sdp !== 'string' || answer.type !== 'answer') throw new Error('the voice bot sent no answer');
    await peer.setRemoteDescription({ sdp: answer.sdp, type: 'answer' });
    if (context.state === 'suspended') await context.resume();
    // The microphone may have gone while the bot was answering: nothing to hand back.
    if (ended) throw new Error('the microphone ended before the voice answered');

    let shown = 0;
    return {
      echoCancelled: microphone.getAudioTracks().every((track) => track.getSettings().echoCancellation === true),
      level: () => {
        shown = smooth(shown, pick({ owner: owner(), jarvis: jarvis?.() ?? 0 }, follows));
        return shown;
      },
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}

/** The connection and the audio graph. If the web view cannot make them, the microphone is let go of. */
function line(microphone: MediaStream): { peer: RTCPeerConnection; context: AudioContext } {
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    return { context, peer: new RTCPeerConnection() };
  } catch (error) {
    void context?.close();
    for (const track of microphone.getTracks()) track.stop();
    throw error;
  }
}

/** A reader of how loud a stream is now. It is not connected to the speakers, so nothing is played twice. */
function meter(context: AudioContext, stream: MediaStream): () => number {
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  return () => {
    analyser.getByteTimeDomainData(samples);
    return loudness(samples);
  };
}

/** Waits until the offer holds this Mac's addresses, so it can be sent once without trickling the rest. */
function gathered(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      if (peer.iceGatheringState !== 'complete') return;
      peer.removeEventListener('icegatheringstatechange', done);
      resolve();
    };
    peer.addEventListener('icegatheringstatechange', done);
    setTimeout(resolve, GATHER_MS);
  });
}
