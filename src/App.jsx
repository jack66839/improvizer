import { useEffect, useMemo, useRef, useState } from "react";
import * as Tone from "tone";

const KEYS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const ROOTS = { C:0, Db:1, D:2, Eb:3, E:4, F:5, Gb:6, G:7, Ab:8, A:9, Bb:10, B:11 };
const FLAT_NAMES = ["C","Db","D","Eb","E","F","Gb","G","Ab","A","Bb","B"];
const SHARP_NAMES = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
const preferSharps = (key) => ["G","D","A","E","B","F#","C#"].includes(key);
const noteNameFor = (pitch, key) => (preferSharps(key) ? SHARP_NAMES : FLAT_NAMES)[((pitch % 12) + 12) % 12];
const PRESETS = {
  spain: {
    title: "Spain", artist: "Chick Corea", style: "Latin Fusion",
    section: "Solo section · 12-bar cycle",
    note: "ソロセクションの12小節進行。Gmaj7から始まり、最後のB7から先頭のGmaj7へ戻ってループします。譜面・演奏によってテンション表記には差があります。",
    chords: ["Gmaj7", "Gmaj7", "F#7", "F#7", "Em9", "A7b9", "Dmaj7", "Gmaj7", "C#7#9", "F#7", "Bm7", "B7"]
  },
  lovely: {
    title: "Isn't She Lovely", artist: "Stevie Wonder", style: "Soul / Jazz Pop",
    section: "A section · 8-bar practice cycle",
    note: "EメジャーのAセクションを基にした8小節練習サイクル。原曲全体のフォームではありません。",
    chords: ["C#m7(9)", "F#7(9,13)", "F#m7/B", "E", "C#m7(9)", "F#7(9,13)", "F#m7/B", "E"]
  }
};
const SEMITONES = { C:0, Db:1, D:2, Eb:3, E:4, F:5, Gb:6, G:7, Ab:8, A:9, Bb:10, B:11 };
const ENHARMONIC = { "C#":"Db", "D#":"Eb", "E#":"F", "F#":"Gb", "G#":"Ab", "A#":"Bb", "B#":"C" };
const parseChord = (symbol, shift, displayKey) => {
  const match = symbol.match(/^([A-G](?:b|#)?)(.*)$/);
  if (!match) return { root: symbol, quality: "", bass: symbol };
  const sourceRoot = ENHARMONIC[match[1]] || match[1];
  const n = noteNameFor(SEMITONES[sourceRoot] + shift, displayKey);
  const parts = match[2].split("/");
  const quality = parts[0];
  const sourceBass = parts[1] ? (ENHARMONIC[parts[1]] || parts[1]) : sourceRoot;
  const bass = noteNameFor(SEMITONES[sourceBass] + shift, displayKey);
  return { root: n, quality, bass };
};
const DEGREE_NAMES = ["1", "b2", "2", "b3", "3", "4", "b5", "5", "b6", "6", "b7", "7"];
const pitchClass = (note) => SEMITONES[ENHARMONIC[note] || note];
const midi = (note, octave) => Tone.Frequency(note + octave).toMidi();
const chordIntervals = (quality) => {
  if (quality.includes("alt")) return [0, 4, 6, 10, 13];
  if (quality.includes("maj")) return quality.includes("#11") ? [0, 4, 7, 11, 18] : [0, 4, 7, 11];
  if (quality.includes("dim")) return [0, 3, 6, 9];
  if (quality.startsWith("m") || quality.includes("m7")) return quality.includes("9") ? [0, 3, 7, 10, 14] : [0, 3, 7, 10];
  if (quality.includes("7")) {
    const intervals = [0, 4, 7, 10];
    if (quality.includes("b13")) intervals.push(20);
    if (quality.includes("#11")) intervals.push(18);
    if (quality.includes("9")) intervals.push(14);
    if (quality.includes("13") && !quality.includes("b13")) intervals.push(21);
    if (quality.includes("b9")) intervals.push(13);
    if (quality.includes("#9")) intervals.push(15);
    return [...new Set(intervals)];
  }
  if (quality.includes("sus")) return [0, 5, 7, 10];
  return [0, 4, 7];
};

export default function App() {
  const [preset, setPreset] = useState("spain");
  const [key, setKey] = useState("B");
  const [bpm, setBpm] = useState(112);
  const [showDegrees, setShowDegrees] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [activeBar, setActiveBar] = useState(-1);
  const synths = useRef(null);
  const loop = useRef(null);
  const stepRef = useRef(0);
  const [soundReady, setSoundReady] = useState(false);
  const starting = useRef(false);
  const playToken = useRef(0);

  const song = PRESETS[preset];
  const shift = ((ROOTS[key] - ROOTS[preset === "spain" ? "B" : "E"]) + 12) % 12;
  const bars = useMemo(() => song.chords.map((chord, i) => {
    const parsed = parseChord(chord, shift, key);
    const degree = DEGREE_NAMES[(pitchClass(parsed.root) - ROOTS[key] + 12) % 12];
    return { original: chord, root: parsed.root, quality: parsed.quality, bass: parsed.bass, degree, index: i };
  }), [song, shift, key]);

  useEffect(() => {
    return () => {
      Tone.Transport.stop();
      Tone.Transport.cancel();
      loop.current?.dispose();
      if (synths.current) Object.values(synths.current).forEach(s => s.dispose());
    };
  }, []);

  const ensureAudio = async () => {
    if (!synths.current) {
      const context = Tone.getContext();
      context.lookAhead = 0.25;
      context.updateInterval = 0.05;
      const compressor = new Tone.Compressor({ threshold: -24, ratio: 4, attack: 0.02, release: 0.2 });
      const limiter = new Tone.Limiter(-6).toDestination();
      const hatFilter = new Tone.Filter(6500, "highpass").connect(compressor);
      compressor.connect(limiter);
      synths.current = {
        keys: new Tone.PolySynth(Tone.Synth, { maxPolyphony: 6, oscillator: { type: "sine" }, envelope: { attack: 0.06, decay: 0.2, sustain: 0.22, release: 0.3 } }).connect(compressor),
        bass: new Tone.MonoSynth({ oscillator: { type: "triangle" }, filter: { Q: 0.7, type: "lowpass", rolloff: -12 }, envelope: { attack: 0.06, decay: 0.18, sustain: 0.18, release: 0.18 } }).connect(compressor),
        kick: new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 3, envelope: { attack: 0.01, decay: 0.16, sustain: 0 } }).connect(compressor),
        hat: new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.002, decay: 0.025, sustain: 0, release: 0.01 } }).connect(hatFilter),
        compressor, limiter, hatFilter
      };
      synths.current.keys.volume.value = -14;
      synths.current.bass.volume.value = -16;
      synths.current.kick.volume.value = -15;
      synths.current.hat.volume.value = -32;
    }
    await Tone.start();
    setSoundReady(true);
  };

  const stop = () => {
    playToken.current += 1;
    starting.current = false;
    Tone.Transport.stop();
    Tone.Transport.position = 0;
    Tone.Transport.cancel();
    loop.current?.dispose();
    loop.current = null;
    if (synths.current) {
      synths.current.keys.releaseAll();
      synths.current.bass.triggerRelease();
    }
    setPlaying(false);
    setActiveBar(-1);
  };

  const play = async () => {
    if (starting.current) return;
    starting.current = true;
    const token = ++playToken.current;
    try {
      await ensureAudio();
      if (token !== playToken.current) return;
    } catch (error) {
      starting.current = false;
      console.error("Audio initialization failed", error);
      return;
    }
    Tone.Transport.stop();
    Tone.Transport.cancel();
    loop.current?.dispose();
    loop.current = null;
    Tone.Transport.bpm.value = bpm;
    Tone.Transport.swing = preset === "lovely" ? 0.12 : 0;
    Tone.Transport.swingSubdivision = "8n";
    stepRef.current = 0;
    loop.current = new Tone.Loop((time) => {
      const step = stepRef.current++;
      const bar = Math.floor(step / 8) % bars.length;
      const beat = step % 8;
      const item = bars[bar];
      const rootMidi = midi(item.root, 3);
      const bassMidi = midi(item.bass, 2);
      if (beat === 0) {
        const chordMidi = chordIntervals(item.quality).map(interval => rootMidi + interval);
        synths.current.keys.triggerAttackRelease(chordMidi.map(note => Tone.Frequency(note, "midi").toNote()), "1m", time, 0.38);
        Tone.Draw.schedule(() => setActiveBar(bar), time);
      }
      if (beat === 0 || beat === 4) {
        synths.current.bass.triggerAttackRelease(Tone.Frequency(bassMidi, "midi").toNote(), "8n", time, 0.7);
        synths.current.kick.triggerAttackRelease("C1", "8n", time, beat === 0 ? 0.55 : 0.32);
      }
      if (beat === 2 || beat === 6) {
        synths.current.hat.triggerAttackRelease("16n", time, 0.18);
      }
    }, "8n").start(0);
    Tone.Transport.start();
    setPlaying(true);
    starting.current = false;
  };

  return <main className="app-shell">
    <div className="ambient ambient-one" /><div className="ambient ambient-two" />
    <header className="topbar">
      <div className="brand"><span className="brand-bow">୨୧</span><span>improvizer</span></div>
      <div className="tagline">a little practice, a little magic</div>
    </header>

    <section className="hero">
      <div className="eyebrow"><span>✦</span> YOUR PRIVATE JAM ROOM <span>✦</span></div>
      <h1>Make room for <em>improvisation.</em></h1>
      <p>コードを聴いて、度数を見て、自由に弾こう。</p>
    </section>

    <section className="control-panel panel">
      <div className="control-heading"><span className="heart">♡</span><span>SESSION SETTINGS</span><span className="tiny-ornament">✧</span></div>
      <div className="controls-grid">
        <label className="control"><span>曲を選ぶ</span><select value={preset} onChange={e => { stop(); setPreset(e.target.value); setKey(e.target.value === "spain" ? "B" : "E"); }}><option value="spain">Spain · Chick Corea</option><option value="lovely">Isn't She Lovely · Stevie Wonder</option></select></label>
        <label className="control"><span>KEY / TONIC</span><select value={key} onChange={e => { stop(); setKey(e.target.value); }}>{KEYS.map(k => <option key={k}>{k}</option>)}</select></label>
        <label className="control bpm-control"><span>TEMPO <b>{bpm} BPM</b></span><input type="range" min="60" max="200" value={bpm} onChange={e => setBpm(Number(e.target.value))}/><span className="range-labels"><small>60</small><small>200</small></span></label>
        <label className="degree-toggle"><input type="checkbox" checked={showDegrees} onChange={e => setShowDegrees(e.target.checked)}/><span className="switch"/><span>度数を表示</span></label>
      </div>
      <div className="transport">
        <button className="play-button" onClick={playing ? stop : play}>{playing ? "Ⅱ  STOP" : "▶  PLAY"}</button>
        <span className="transport-note">{soundReady ? "音声エンジン準備完了" : "再生ボタンで音声を有効化"}</span>
        <span className="transport-status">{playing ? "● PLAYING" : "○ READY"}</span>
      </div>
    </section>

    <section className="song-heading">
      <div><div className="eyebrow left">NOW PRACTICING</div><h2>{song.title}</h2><p>{song.artist} <span>·</span> {song.style}</p></div>
      <div className="song-key"><small>TONIC</small><strong>{key}</strong><small>{preset === "spain" ? "minor" : "major"}</small></div>
    </section>
    <div className="notice">ⓘ {song.section} — {song.note}</div>

    <section className="chord-grid" aria-label="Chord progression">
      {bars.map((bar) => <article className={`chord-card ${activeBar === bar.index ? "active" : ""}`} key={bar.index}>
        <div className="bar-label">BAR {String(bar.index + 1).padStart(2,"0")} <span>✧</span></div>
        <div className="chord-name">{bar.root}<small>{bar.quality}{bar.bass !== bar.root ? `/${bar.bass}` : ""}</small></div>
        {showDegrees && <div className="degree">♢ {bar.degree}{bar.quality.startsWith("m") && !bar.quality.startsWith("maj") ? "m" : ""}</div>}
        <div className="card-bottom"><span>♡</span><span>4 BEATS</span></div>
      </article>)}
    </section>
    <footer><span>୨୧</span> improvizer <span className="footer-note">SWEETNESS IN EVERY NOTE</span></footer>
  </main>;
}