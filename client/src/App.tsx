import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

// ---------------------------------------------------------------------------
// Waterputer — an original pipe-puzzle recreation.
// Water pours from spouts over every column into a grid of tanks: each
// top-row tank fills directly if its top opening faces its spout, and a
// blocked spout spills into the flood pool. Each tank has a pipe piece with
// 1-4 openings. Tap to rotate, swipe to swap with a neighbour, or spin a
// whole 2x2 block. Fill every tank before leaked water floods in.
// ---------------------------------------------------------------------------

// Directions: 0=N 1=E 2=S 3=W. A mask has bit (1<<dir) for each opening.
const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];
const DIR_NAME = ["top", "right", "bottom", "left"];

function rotateMask(mask: number, steps: number): number {
  const s = ((steps % 4) + 4) % 4;
  return ((mask << s) | (mask >> (4 - s))) & 15;
}

interface Piece {
  id: number;
  r: number;
  c: number;
  baseMask: number; // openings at rotation 0
  rot: number; // cumulative quarter-turns clockwise (may exceed 3 / go negative)
}

const maskOf = (p: Piece) => rotateMask(p.baseMask, p.rot);

interface LevelConfig {
  cols: number;
  rows: number;
  leakRate: number; // pool % per second, per leak
}

function levelConfig(level: number): LevelConfig {
  // Boards grow a step earlier than they used to: with a spout over every
  // column filling the top row directly, the old sizes felt too easy.
  // Level 1 stays 3x4 so the first game is still welcoming.
  const sizes: Array<[number, number]> = [
    [3, 4], [4, 5], [5, 5], [5, 6], [6, 6],
    [6, 7], [7, 7], [7, 8], [8, 8], [8, 9],
  ];
  const [cols = 8, rows = 9] = sizes[Math.min(level - 1, sizes.length - 1)] ?? [8, 9];
  // Pool is 0-100. Water pours over every column, so a scrambled board shows
  // several leaks at once (level 1 averages ~3.8 effective leaks) and bigger
  // boards show more. The per-leak rate therefore shrinks as columns are
  // added, keeping the starting flood time around 2 minutes on level 1 at
  // Normal speed and tightening by ~7% per level (capped at level 15 so
  // endless play stays winnable rather than brutal).
  const levelSteps = Math.min(level - 1, 14);
  return { cols, rows, leakRate: (0.65 / cols) * (1 + levelSteps * 0.07) };
}

interface Board {
  pieces: Piece[];
  cols: number;
  rows: number;
}

function generateBoard(level: number): Board {
  const { cols, rows } = levelConfig(level);
  const n = cols * rows;
  const idx = (r: number, c: number) => r * cols + c;

  // Random spanning tree over the grid (randomised Prim) => a solution exists.
  const solution = new Array<number>(n).fill(0);
  const inTree = new Array<boolean>(n).fill(false);
  const start = Math.floor(Math.random() * n);
  inTree[start] = true;
  let frontier: Array<[number, number]> = []; // [from, dir]
  const addFrontier = (cell: number) => {
    const r = Math.floor(cell / cols);
    const c = cell % cols;
    for (let d = 0; d < 4; d++) {
      const nr = r + (DR[d] ?? 0);
      const nc = c + (DC[d] ?? 0);
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !inTree[idx(nr, nc)]) {
        frontier.push([cell, d]);
      }
    }
  };
  addFrontier(start);
  let joined = 1;
  while (joined < n && frontier.length > 0) {
    const pick = Math.floor(Math.random() * frontier.length);
    const [from, d] = frontier[pick] ?? [start, 0];
    frontier.splice(pick, 1);
    const r = Math.floor(from / cols);
    const c = from % cols;
    const nr = r + (DR[d] ?? 0);
    const nc = c + (DC[d] ?? 0);
    if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
    const to = idx(nr, nc);
    if (inTree[to]) continue;
    solution[from] = (solution[from] ?? 0) | (1 << d);
    solution[to] = (solution[to] ?? 0) | (1 << ((d + 2) % 4));
    inTree[to] = true;
    joined++;
    addFrontier(to);
  }

  // A few extra loop connections on higher levels (more ways to solve).
  // Kept sparser than before so pieces have fewer alternate routes and
  // more dead ends to work around.
  const loopChance = Math.min(0.01 + level * 0.008, 0.09);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      for (const d of [1, 2]) {
        const nr = r + (DR[d] ?? 0);
        const nc = c + (DC[d] ?? 0);
        if (nr >= rows || nc >= cols) continue;
        if (Math.random() < loopChance) {
          solution[idx(r, c)] = (solution[idx(r, c)] ?? 0) | (1 << d);
          solution[idx(nr, nc)] = (solution[idx(nr, nc)] ?? 0) | (1 << ((d + 2) % 4));
        }
      }
    }
  }

  // A spout pours over every column, so every top-row tank gets a north
  // opening in the solution: each one can fill straight from its spout, and
  // the spanning tree carries water from there to the rest of the board.
  for (let c = 0; c < cols; c++) {
    solution[idx(0, c)] = (solution[idx(0, c)] ?? 0) | 1;
  }

  // Scramble rotations until the board is clearly unsolved: at least 60%
  // of pieces turned away from their solution orientation (was 45%), and
  // no more than about two-thirds of tanks already reachable, so a lucky
  // near-solved board doesn't slip through.
  let pieces: Piece[] = [];
  for (let attempt = 0; attempt < 80; attempt++) {
    pieces = solution.map((mask, i) => ({
      id: i,
      r: Math.floor(i / cols),
      c: i % cols,
      baseMask: mask,
      rot: Math.floor(Math.random() * 4),
    }));
    const flow = computeFlow(pieces, cols, rows);
    const misaligned = pieces.filter((p) => maskOf(p) !== (solution[p.id] ?? 0)).length;
    if (
      flow.reachable.size <= Math.ceil(n * 0.65) &&
      misaligned >= Math.ceil(n * 0.6)
    ) break;
  }

  return { pieces, cols, rows };
}

interface Flow {
  reachable: Set<number>; // piece ids water can reach
  depth: Map<number, number>;
  leaks: Array<{ pieceId: number; dir: number }>;
  blockedCols: number[]; // columns whose spout pours onto a closed top opening
}

function computeFlow(pieces: Piece[], cols: number, rows: number): Flow {
  const grid = new Map<string, Piece>();
  for (const p of pieces) grid.set(`${p.r},${p.c}`, p);
  const reachable = new Set<number>();
  const depth = new Map<number, number>();
  const leaks: Array<{ pieceId: number; dir: number }> = [];
  const blockedCols: number[] = [];

  // A spout pours over every column: each top-row tank with its top opening
  // open is a water source; a closed top means that spout spills.
  const queue: Piece[] = [];
  for (let c = 0; c < cols; c++) {
    const top = grid.get(`0,${c}`);
    if (top && (maskOf(top) & 1) !== 0) {
      reachable.add(top.id);
      depth.set(top.id, 0);
      queue.push(top);
    } else {
      blockedCols.push(c);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) break;
    const mask = maskOf(cur);
    for (let d = 0; d < 4; d++) {
      if ((mask & (1 << d)) === 0) continue;
      const nr = cur.r + (DR[d] ?? 0);
      const nc = cur.c + (DC[d] ?? 0);
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) {
        // A top-row north opening is fed by its spout, not a leak.
        if (!(cur.r === 0 && d === 0)) {
          leaks.push({ pieceId: cur.id, dir: d });
        }
        continue;
      }
      const next = grid.get(`${nr},${nc}`);
      if (!next) continue;
      if ((maskOf(next) & (1 << ((d + 2) % 4))) === 0) {
        leaks.push({ pieceId: cur.id, dir: d });
      } else if (!reachable.has(next.id)) {
        reachable.add(next.id);
        depth.set(next.id, (depth.get(cur.id) ?? 0) + 1);
        queue.push(next);
      }
    }
  }
  return { reachable, depth, leaks, blockedCols };
}

// --- tiny synth for tap / splash / win sounds ------------------------------
let audioCtx: AudioContext | null = null;
function blip(freq: number, dur = 0.09, type: OscillatorType = "sine", gain = 0.05) {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
    osc.connect(g).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  } catch {
    /* sound is optional */
  }
}

type Phase = "ready" | "playing" | "paused" | "won" | "over";

interface Sim {
  fill: Record<number, number>;
  pool: number;
  elapsed: number;
}

const LS_KEY = "waterputer-progress-v1";
const LS_SEEN = "waterputer-seen-howto-v1";
const LS_OPTS = "waterputer-options-v1";

interface GameOptions { speed: number; noFlood: boolean }
function loadOptions(): GameOptions {
  try {
    const raw = localStorage.getItem(LS_OPTS);
    if (raw) {
      const o = JSON.parse(raw) as Partial<GameOptions>;
      return {
        speed: Math.min(2.5, Math.max(0.25, o.speed ?? 1)),
        noFlood: Boolean(o.noFlood),
      };
    }
  } catch { /* defaults */ }
  return { speed: 1, noFlood: false };
}

function loadLocal(): { level: number; score: number; highScore: number; bestLevel: number } {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<{ level: number; score: number; highScore: number; bestLevel: number }>;
      return {
        level: Math.max(1, p.level ?? 1),
        score: Math.max(0, p.score ?? 0),
        highScore: Math.max(0, p.highScore ?? 0),
        bestLevel: Math.max(1, p.bestLevel ?? p.level ?? 1),
      };
    }
  } catch { /* fresh start */ }
  return { level: 1, score: 0, highScore: 0, bestLevel: 1 };
}

export function App() {
  const initial = useMemo(loadLocal, []);
  const [level, setLevel] = useState(initial.level);
  const [score, setScore] = useState(initial.score);
  const [highScore, setHighScore] = useState(initial.highScore);
  const [bestLevel, setBestLevel] = useState(initial.bestLevel);
  const [board, setBoard] = useState<Board>(() => generateBoard(initial.level));
  const [phase, setPhase] = useState<Phase>("ready");
  const [sim, setSim] = useState<Sim>({ fill: {}, pool: 0, elapsed: 0 });
  const [spinMode, setSpinMode] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [showHow, setShowHow] = useState(() => {
    try { return !localStorage.getItem(LS_SEEN); } catch { return true; }
  });
  const [bonus, setBonus] = useState(0);
  const [options, setOptions] = useState<GameOptions>(loadOptions);
  const [showOptions, setShowOptions] = useState(false);
  const [showLevels, setShowLevels] = useState(false);
  const levelsWasPlayingRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const wasPlayingRef = useRef(false);
  const openOptions = () => {
    wasPlayingRef.current = phaseRef.current === "playing";
    if (wasPlayingRef.current) setPhase("paused");
    setShowOptions(true);
  };
  const closeOptions = () => {
    setShowOptions(false);
    if (wasPlayingRef.current) { wasPlayingRef.current = false; setPhase("playing"); }
  };
  const updateOptions = (next: GameOptions) => {
    setOptions(next);
    try { localStorage.setItem(LS_OPTS, JSON.stringify(next)); } catch { /* ignore */ }
  };
  const [notice, setNotice] = useState("");

  const scoreAtStart = useRef(initial.score);
  const scoredIds = useRef<Set<number>>(new Set());
  const connectedAt = useRef<Map<number, number>>(new Map());
  const simRef = useRef(sim);
  simRef.current = sim;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const serverApplied = useRef(false);

  const progressQuery = useQuery({
    queryKey: ["progress"],
    queryFn: () => api.getProgress({}),
  });
  const saveMutation = useMutation({
    mutationFn: (p: { level: number; score: number; highScore: number; bestLevel: number }) =>
      api.saveProgress(p),
    onError: () => setNotice("Progress saved on this device; server save failed."),
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;

  const persist = useCallback(
    (p: { level: number; score: number; highScore: number; bestLevel: number }) => {
      try { localStorage.setItem(LS_KEY, JSON.stringify(p)); } catch { /* ignore */ }
      saveRef.current(p);
    },
    [],
  );

  // Adopt server progress once, before play starts (it wins over local cache
  // only if it is further along).
  useEffect(() => {
    const server = progressQuery.data?.progress;
    if (!server || serverApplied.current) return;
    serverApplied.current = true;
    if (phaseRef.current !== "ready") return;
    if (server.bestLevel > initial.bestLevel || server.highScore > initial.highScore) {
      setLevel(server.level);
      setScore(server.score);
      setHighScore(server.highScore);
      setBestLevel(server.bestLevel);
      scoreAtStart.current = server.score;
      setBoard(generateBoard(server.level));
    }
  }, [progressQuery.data, initial]);

  const flow = useMemo(
    () => computeFlow(board.pieces, board.cols, board.rows),
    [board],
  );
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const boardRef = useRef(board);
  boardRef.current = board;
  const levelRef = useRef(level);
  levelRef.current = level;
  const scoreRef = useRef(score);
  scoreRef.current = score;
  const highRef = useRef(highScore);
  highRef.current = highScore;
  const bestRef = useRef(bestLevel);
  bestRef.current = bestLevel;

  const total = board.cols * board.rows;
  const filledCount = board.pieces.filter((p) => (sim.fill[p.id] ?? 0) >= 0.999).length;
  const leakCount = flow.leaks.length + flow.blockedCols.length;
  // The inflow is split across the column spouts, so each blocked spout
  // spills only its share (1/cols) of a full leak into the pool.
  const effectiveLeaks = flow.leaks.length + flow.blockedCols.length / board.cols;

  const startLevel = useCallback((lvl: number, scoreBase: number) => {
    setLevel(lvl);
    setScore(scoreBase);
    scoreAtStart.current = scoreBase;
    setBoard(generateBoard(lvl));
    setSim({ fill: {}, pool: 0, elapsed: 0 });
    scoredIds.current = new Set();
    connectedAt.current = new Map();
    setPhase("ready");
    setBonus(0);
  }, []);

  // Levels menu: every level is unlocked. Opening it pauses a game in
  // progress; closing without picking resumes. Picking a level just
  // starts it — nothing is saved until that level is won or flooded, and
  // even then the furthest progress/high score are kept (see finishWin /
  // finishOver), so jumping around never erases progress.
  const openLevels = () => {
    levelsWasPlayingRef.current = phaseRef.current === "playing";
    if (levelsWasPlayingRef.current) setPhase("paused");
    setShowLevels(true);
  };
  const closeLevels = () => {
    setShowLevels(false);
    if (levelsWasPlayingRef.current) {
      levelsWasPlayingRef.current = false;
      setPhase("playing");
    }
  };
  const pickLevel = (lvl: number) => {
    levelsWasPlayingRef.current = false;
    setShowLevels(false);
    // After a win the bonus is already banked in score; otherwise restart
    // scoring from the level's starting score so partial tank points from
    // an abandoned attempt don't carry over.
    startLevel(lvl, phaseRef.current === "won" ? scoreRef.current : scoreAtStart.current);
  };

  const finishWin = useCallback(() => {
    const lvl = levelRef.current;
    const s = simRef.current;
    const b = boardRef.current;
    const timeBonus = Math.max(0, Math.round((b.cols * b.rows * 4 - s.elapsed) * 2));
    const totalBonus = 100 + lvl * 25 + Math.round((100 - s.pool) * 2) + timeBonus;
    setBonus(totalBonus);
    setPhase("won");
    if (soundRef.current) {
      blip(523, 0.14); setTimeout(() => blip(659, 0.14), 120);
      setTimeout(() => blip(784, 0.22), 240);
    }
    const next = scoreRef.current + totalBonus;
    const newHi = Math.max(highRef.current, next);
    const newBest = Math.max(bestRef.current, lvl + 1);
    setScore(next);
    setHighScore(newHi);
    setBestLevel(newBest);
    // Persist the furthest level reached, not just lvl + 1: winning a
    // lower level picked from the Levels menu must not move the saved
    // resume point backwards.
    persist({ level: newBest, score: next, highScore: newHi, bestLevel: newBest });
  }, [persist]);

  const finishOver = useCallback(() => {
    setPhase("over");
    if (soundRef.current) { blip(196, 0.3, "triangle", 0.07); setTimeout(() => blip(147, 0.4, "triangle", 0.07), 200); }
    const newHi = Math.max(highRef.current, scoreRef.current);
    setHighScore(newHi);
    // Same guard as winning: flooding on a level picked from the menu
    // keeps the furthest saved level instead of rewinding progress.
    const furthest = Math.max(bestRef.current, levelRef.current);
    setBestLevel(furthest);
    persist({
      level: furthest,
      score: scoreAtStart.current,
      highScore: newHi,
      bestLevel: furthest,
    });
  }, [persist]);

  // --- simulation loop ------------------------------------------------------
  useEffect(() => {
    if (phase !== "playing") return;
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      const step = Math.min((now - last) / 1000, 0.1);
      last = now;
      if (step > 0) {
        const f = flowRef.current;
        const b = boardRef.current;
        const prev = simRef.current;
        const elapsed = prev.elapsed + step;
        const fill: Record<number, number> = { ...prev.fill };
        let newlyScored = 0;
        for (const p of b.pieces) {
          const cur = fill[p.id] ?? 0;
          if (f.reachable.has(p.id)) {
            if (!connectedAt.current.has(p.id)) connectedAt.current.set(p.id, elapsed);
            const delay = (f.depth.get(p.id) ?? 0) * 0.1;
            if (elapsed - (connectedAt.current.get(p.id) ?? elapsed) >= delay && cur < 1) {
              const next = Math.min(1, cur + step * 1.7);
              fill[p.id] = next;
              if (next >= 1 && !scoredIds.current.has(p.id)) {
                scoredIds.current.add(p.id);
                newlyScored += 10;
              }
            }
          } else {
            connectedAt.current.delete(p.id);
            if (cur > 0) fill[p.id] = Math.max(0, cur - step * 1.3);
          }
        }
        const leaksNow = f.leaks.length + f.blockedCols.length / b.cols;
        const pool = optionsRef.current.noFlood
          ? prev.pool
          : Math.min(100, prev.pool + leaksNow * levelConfig(levelRef.current).leakRate * optionsRef.current.speed * step);
        const nextSim = { fill, pool, elapsed };
        simRef.current = nextSim;
        setSim(nextSim);
        if (newlyScored > 0) {
          setScore((s) => s + newlyScored);
          if (soundRef.current) blip(880, 0.07, "sine", 0.035);
        }
        const allFull = b.pieces.every((p) => (fill[p.id] ?? 0) >= 0.999);
        if (allFull) { finishWin(); return; }
        if (pool >= 100) { finishOver(); return; }
      }
    };
    const timer = setInterval(tick, 33);
    return () => clearInterval(timer);
  }, [phase, finishWin, finishOver]);

  // --- piece actions --------------------------------------------------------
  const interactive = phase === "playing" || phase === "ready";

  const rotatePiece = useCallback((id: number, dir: 1 | -1) => {
    setBoard((b) => ({
      ...b,
      pieces: b.pieces.map((p) => (p.id === id ? { ...p, rot: p.rot + dir } : p)),
    }));
    if (soundRef.current) blip(dir === 1 ? 340 : 280, 0.06, "triangle", 0.04);
  }, []);

  const swapPieces = useCallback((a: Piece, dir: number) => {
    const nr = a.r + (DR[dir] ?? 0);
    const nc = a.c + (DC[dir] ?? 0);
    setBoard((b) => {
      if (nr < 0 || nr >= b.rows || nc < 0 || nc >= b.cols) return b;
      const other = b.pieces.find((p) => p.r === nr && p.c === nc);
      if (!other) return b;
      return {
        ...b,
        pieces: b.pieces.map((p) => {
          if (p.id === a.id) return { ...p, r: nr, c: nc };
          if (p.id === other.id) return { ...p, r: a.r, c: a.c };
          return p;
        }),
      };
    });
    if (soundRef.current) blip(240, 0.08, "triangle", 0.045);
  }, []);

  const spinBlock = useCallback((piece: Piece, dir: 1 | -1) => {
    setBoard((b) => {
      const br = Math.min(piece.r, b.rows - 2);
      const bc = Math.min(piece.c, b.cols - 2);
      if (br < 0 || bc < 0) return b;
      return {
        ...b,
        pieces: b.pieces.map((p) => {
          const lr = p.r - br;
          const lc = p.c - bc;
          if (lr < 0 || lr > 1 || lc < 0 || lc > 1) return p;
          // CW: (lr,lc) -> (lc, 1-lr). CCW: (lr,lc) -> (1-lc, lr).
          const [nr, nc] = dir === 1 ? [br + lc, bc + (1 - lr)] : [br + (1 - lc), bc + lr];
          return { ...p, r: nr, c: nc, rot: p.rot + dir };
        }),
      };
    });
    if (soundRef.current) blip(dir === 1 ? 300 : 260, 0.1, "triangle", 0.05);
  }, []);

  // Tap vs swipe vs long-press disambiguation, per piece.
  const gesture = useRef<{
    id: number; x: number; y: number; t: number; swiped: boolean; longFired: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);

  const onPiecePointerDown = (piece: Piece) => (e: React.PointerEvent) => {
    if (!interactive) return;
    e.preventDefault();
    const g = {
      id: piece.id, x: e.clientX, y: e.clientY, t: performance.now(),
      swiped: false, longFired: false, timer: null as ReturnType<typeof setTimeout> | null,
    };
    g.timer = setTimeout(() => {
      if (gesture.current === g && !g.swiped) {
        g.longFired = true;
        if (spinMode) spinBlock(piece, -1);
        else rotatePiece(piece.id, -1);
        if (navigator.vibrate) navigator.vibrate(15);
      }
    }, 480);
    gesture.current = g;
  };

  const onPiecePointerMove = (piece: Piece) => (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== piece.id || g.swiped || g.longFired) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (Math.hypot(dx, dy) < 30) return;
    g.swiped = true;
    if (g.timer) clearTimeout(g.timer);
    const dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
    if (spinMode) {
      spinBlock(piece, dir === 1 || dir === 2 ? 1 : -1);
    } else {
      swapPieces(piece, dir);
    }
    if (navigator.vibrate) navigator.vibrate(10);
  };

  const onPiecePointerUp = (piece: Piece) => (e: React.PointerEvent) => {
    const g = gesture.current;
    if (g?.timer) clearTimeout(g.timer);
    gesture.current = null;
    if (!g || g.id !== piece.id || g.swiped || g.longFired || !interactive) return;
    const moved = Math.hypot(e.clientX - g.x, e.clientY - g.y);
    if (moved < 14 && performance.now() - g.t < 480) {
      if (spinMode) spinBlock(piece, 1);
      else rotatePiece(piece.id, e.shiftKey ? -1 : 1);
    }
  };

  // --- board sizing ---------------------------------------------------------
  const fillRef = useRef<HTMLDivElement>(null);
  const [boardPx, setBoardPx] = useState({ w: 320, h: 400 });
  useEffect(() => {
    const el = fillRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const ratio = board.cols / board.rows;
      const availH = Math.max(120, rect.height - 54); // room for the spout
      const w = Math.max(160, Math.min(rect.width, availH * ratio));
      setBoardPx({ w, h: w / ratio });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [board.cols, board.rows]);

  const leakDirsByPiece = useMemo(() => {
    const map = new Map<number, number[]>();
    if (phase === "playing" || phase === "paused") {
      for (const leak of flow.leaks) {
        const arr = map.get(leak.pieceId) ?? [];
        arr.push(leak.dir);
        map.set(leak.pieceId, arr);
      }
    }
    return map;
  }, [flow, phase]);

  const closeHow = () => {
    setShowHow(false);
    try { localStorage.setItem(LS_SEEN, "1"); } catch { /* ignore */ }
  };

  const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  const btn =
    "rounded-xl px-3 py-2.5 text-sm font-bold bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] active:scale-95 transition-transform disabled:opacity-40";
  const btnPrimary =
    "rounded-xl px-5 py-3 text-base font-extrabold bg-[var(--accent)] text-[var(--on-accent)] active:scale-95 transition-transform shadow-lg";

  // One spout per column, scaled down as columns get narrower.
  const spoutW = Math.min(54, (boardPx.w / board.cols) * 0.92);
  const spoutH = (spoutW * 40) / 54;
  const streamH = Math.max(10, 54 - spoutH);

  return (
    <div className="flex h-dvh-safe flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      {/* HUD */}
      <header className="px-3 pt-2 sm:px-5">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-x-5 gap-y-1 font-mono text-sm sm:text-base">
          <span>Level <strong className="text-lg">{level}</strong></span>
          <span>Score <strong className="text-lg">{score}</strong></span>
          <span className="hidden sm:inline">Best <strong className="text-lg">{Math.max(highScore, score)}</strong></span>
          <span>Tanks <strong className="text-lg">{filledCount}/{total}</strong></span>
          <span>{fmtTime(sim.elapsed)}</span>
          {phase === "playing" && (
            <span className={leakCount > 0 ? "font-bold text-[#e05244]" : "font-bold text-emerald-600"}>
              {leakCount > 0
                ? `💧 ${leakCount} leak${leakCount > 1 ? "s" : ""}${flow.blockedCols.length > 0 ? ` · ${flow.blockedCols.length} spout${flow.blockedCols.length > 1 ? "s" : ""} blocked` : ""}`
                : "Sealed ✓"}
            </span>
          )}
        </div>
        {/* Flood pool meter */}
        <div className="mx-auto mt-1.5 max-w-3xl" aria-label={`Flood pool ${Math.round(sim.pool)} percent full`}>
          <div className="flex items-baseline justify-between text-xs font-bold sm:text-sm">
            <span className={sim.pool > 70 && !options.noFlood ? "text-[#e05244]" : ""}>
              {options.noFlood ? "🌊 Practice — no flood" : `🌊 Flood level ${Math.round(sim.pool)}%`}
            </span>
            {phase === "playing" && (
              <span className="font-mono font-normal text-[var(--dim)]">
                {options.noFlood
                  ? "leaks won't flood the board"
                  : leakCount > 0
                    ? `~${fmtTime((100 - sim.pool) / (effectiveLeaks * levelConfig(level).leakRate * options.speed))} to flood at this leak rate`
                    : "not rising — no leaks"}
              </span>
            )}
          </div>
          <div className="h-3 overflow-hidden rounded-full border border-[var(--border)] bg-[var(--surface)]">
            <div
              className={`h-full rounded-full transition-[width] duration-150 ${sim.pool > 70 ? "bg-[#e05244]" : "bg-[#22b8e6]"}`}
              style={{ width: `${sim.pool}%` }}
            />
          </div>
        </div>
        <p className="mx-auto mt-1 max-w-3xl text-center text-xs text-[var(--dim)] sm:text-sm" role="status">
          {phase === "ready" &&
            `Level ${level}: ${board.cols}×${board.rows} tanks, a spout over every column. Tap, swipe and spin to plan — water starts when you press Start flow.`}
          {phase === "playing" &&
            (spinMode
              ? "2×2 spin on: tap a block to spin it, swipe right/down for clockwise, left/up for counter-clockwise."
              : "Tap a pipe to rotate · swipe to swap with a neighbour · hold to rotate back.")}
          {phase === "paused" && "Paused — the water is waiting."}
          {phase === "won" && `Level ${level} complete!`}
          {phase === "over" && "The board flooded."}
          {notice && <span className="block">{notice}</span>}
        </p>
      </header>

      {/* Board */}
      <main ref={fillRef} className="relative flex min-h-0 flex-1 items-start justify-center px-2">
        <div className="relative" style={{ width: boardPx.w, height: boardPx.h + 54 }}>
          {/* Spouts — one pouring over each column, fed by a supply pipe */}
          <div className="absolute inset-x-0 top-0 z-20" style={{ height: 54 }} aria-hidden="true">
            <div
              className="absolute rounded-full border-2 border-[#8a5a1e] bg-[#d99a3d]"
              style={{
                top: 2,
                height: Math.max(7, spoutH * 0.24),
                left: `${50 / board.cols}%`,
                right: `${50 / board.cols}%`,
              }}
            />
            <div className="absolute inset-0 flex">
              {Array.from({ length: board.cols }, (_, c) => {
                const blocked = flow.blockedCols.includes(c);
                return (
                  <div key={c} className="flex flex-1 flex-col items-center">
                    <svg width={spoutW} height={spoutH} viewBox="0 0 54 40">
                      <rect x="21" y="0" width="12" height="30" fill="#d99a3d" stroke="#8a5a1e" strokeWidth="2" />
                      <rect x="25" y="0" width="4" height="30" fill="#8a5a1e" opacity="0.55" />
                      <circle cx="27" cy="13" r="10" fill="none" stroke="#b57a28" strokeWidth="4" />
                      <line x1="17" y1="13" x2="37" y2="13" stroke="#b57a28" strokeWidth="3.5" />
                      <line x1="27" y1="3" x2="27" y2="23" stroke="#b57a28" strokeWidth="3.5" />
                      <rect x="14" y="29" width="26" height="7" rx="3" fill="#b57a28" stroke="#8a5a1e" strokeWidth="2" />
                      <rect x="21" y="35" width="12" height="5" fill="#8a5a1e" />
                    </svg>
                    {(phase === "playing" || phase === "paused") && (
                      <svg width="14" height={streamH} viewBox={`0 0 14 ${streamH}`}>
                        <line
                          x1="7" y1="0" x2="7" y2={streamH}
                          stroke={blocked ? "#e05244" : "#22b8e6"}
                          strokeWidth="6" strokeLinecap="round" strokeDasharray="7 7"
                          style={{ animation: phase === "playing" ? "stream-flow 0.35s linear infinite" : "none" }}
                        />
                        {blocked && (
                          <>
                            <circle cx="2.5" cy={streamH - 2} r="2.2" fill="#ff8a7a" />
                            <circle cx="11.5" cy={streamH - 2} r="2.2" fill="#ff8a7a" />
                          </>
                        )}
                      </svg>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Grid */}
          <div
            className="absolute left-0 overflow-hidden rounded-2xl border-4 border-[#12394a] bg-[#0a2c3c] shadow-2xl"
            style={{ top: 54, width: boardPx.w, height: boardPx.h }}
            role="group"
            aria-label={`Pipe board, ${board.cols} by ${board.rows} tanks`}
          >
            {board.pieces.map((piece) => {
              const fill = sim.fill[piece.id] ?? 0;
              const mask = maskOf(piece);
              const openings = [0, 1, 2, 3].filter((d) => (mask & (1 << d)) !== 0);
              const leakDirs = leakDirsByPiece.get(piece.id) ?? [];
              return (
                <button
                  key={piece.id}
                  type="button"
                  aria-label={`Tank row ${piece.r + 1} column ${piece.c + 1}${piece.r === 0 ? ", under a spout" : ""}, pipe openings ${openings.map((d) => DIR_NAME[d]).join(", ") || "none"}${fill >= 0.999 ? ", full" : fill > 0 ? ", filling" : ""}. Tap to rotate, swipe to swap.`}
                  className="absolute block p-0 outline-none focus-visible:ring-4 focus-visible:ring-[#22b8e6]"
                  style={{
                    left: `${(piece.c / board.cols) * 100}%`,
                    top: `${(piece.r / board.rows) * 100}%`,
                    width: `${100 / board.cols}%`,
                    height: `${100 / board.rows}%`,
                    transition: "left 220ms ease, top 220ms ease",
                    touchAction: "none",
                    WebkitTapHighlightColor: "transparent",
                  }}
                  onPointerDown={onPiecePointerDown(piece)}
                  onPointerMove={onPiecePointerMove(piece)}
                  onPointerUp={onPiecePointerUp(piece)}
                  onPointerCancel={() => {
                    if (gesture.current?.timer) clearTimeout(gesture.current.timer);
                    gesture.current = null;
                  }}
                  onContextMenu={(e) => e.preventDefault()}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === " ") && interactive) {
                      e.preventDefault();
                      if (spinMode) spinBlock(piece, e.shiftKey ? -1 : 1);
                      else rotatePiece(piece.id, e.shiftKey ? -1 : 1);
                    }
                  }}
                >
                  <PieceSvg piece={piece} fill={fill} leakDirs={leakDirs} flowing={phase === "playing"} />
                </button>
              );
            })}

            {/* Rising flood pool */}
            {sim.pool > 0.5 && (
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 z-10"
                style={{ height: `${sim.pool}%` }}
                aria-hidden="true"
              >
                <svg className="pool-wave absolute -top-3 left-0 h-3 w-[200%]" viewBox="0 0 200 12" preserveAspectRatio="none"
                  style={{ animation: "wave-slide 2.4s linear infinite" }}>
                  <path d="M0 8 Q 12.5 2 25 8 T 50 8 T 75 8 T 100 8 T 125 8 T 150 8 T 175 8 T 200 8 L200 12 L0 12 Z" fill="rgba(34,184,230,0.55)" />
                </svg>
                <div className="absolute inset-0 bg-[rgba(14,126,168,0.45)]" />
              </div>
            )}

            {/* Overlays */}
            {phase === "paused" && (
              <Overlay>
                <h2 className="text-2xl font-extrabold">Paused</h2>
                <button type="button" className={btnPrimary} onClick={() => setPhase("playing")}>▶ Resume</button>
                <button type="button" className={btn} onClick={() => startLevel(level, scoreAtStart.current)}>↺ Restart level</button>
                <button type="button" className={btn} onClick={openOptions}>⚙ Options</button>
          <button type="button" className={btn} onClick={() => setShowHow(true)}>How to play</button>
              </Overlay>
            )}
            {phase === "won" && (
              <Overlay>
                <div className="text-4xl" aria-hidden="true">🎉</div>
                <h2 className="text-2xl font-extrabold">Every tank is full!</h2>
                <p className="text-sm opacity-90">
                  Level bonus <strong>+{bonus}</strong> · pool {Math.round(sim.pool)}% · time {fmtTime(sim.elapsed)}
                </p>
                <p className="font-mono">Score {score}</p>
                <button type="button" className={btnPrimary} onClick={() => startLevel(level + 1, score)}>
                  Next level {level + 1} →
                </button>
                <button type="button" className={btn} onClick={() => startLevel(level, scoreAtStart.current)}>
                  Replay level {level}
                </button>
              </Overlay>
            )}
            {phase === "over" && (
              <Overlay>
                <div className="text-4xl" aria-hidden="true">🌊</div>
                <h2 className="text-2xl font-extrabold">Flooded!</h2>
                <p className="text-sm opacity-90">
                  {filledCount} of {total} tanks filled on level {level}. Score {score}
                  {score >= highScore && score > 0 ? " — a new best!" : ` · best ${Math.max(highScore, score)}`}
                </p>
                <button type="button" className={btnPrimary} onClick={() => startLevel(level, scoreAtStart.current)}>
                  ↺ Retry level {level}
                </button>
                <button type="button" className={btn} onClick={() => startLevel(1, 0)}>New game from level 1</button>
              </Overlay>
            )}
          </div>
        </div>
      </main>

      {/* Controls */}
      <footer className="px-3 pb-safe pt-2 sm:px-5">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-2 pb-2">
          {phase === "ready" && (
            <button type="button" className={btnPrimary} onClick={() => { setPhase("playing"); if (soundOn) blip(440, 0.1); }}>
              💧 Start flow
            </button>
          )}
          <button type="button" className={btn} onClick={openLevels}>☰ Levels</button>
          {phase === "playing" && (
            <button type="button" className={btnPrimary} onClick={() => setPhase("paused")}>⏸ Pause</button>
          )}
          {(phase === "playing" || phase === "ready") && (
            <>
              <button
                type="button"
                className={`${btn} ${spinMode ? "!bg-[#d99a3d] !text-[#2e1c05] border-[#8a5a1e]" : ""}`}
                aria-pressed={spinMode}
                onClick={() => setSpinMode((v) => !v)}
              >
                ⟳ 2×2 spin {spinMode ? "on" : "off"}
              </button>
              <button type="button" className={btn} onClick={() => startLevel(level, scoreAtStart.current)}>
                ↺ Restart
              </button>
            </>
          )}
          <button type="button" className={btn} aria-label={soundOn ? "Turn sound off" : "Turn sound on"}
            onClick={() => setSoundOn((v) => !v)}>
            {soundOn ? "🔊" : "🔇"}
          </button>
          <button type="button" className={btn} onClick={openOptions}>⚙ Options</button>
          <button type="button" className={btn} onClick={() => setShowHow(true)}>How to play</button>
        </div>
      </footer>

      {/* How to play */}
      {showHow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 pt-4 pb-safe" role="dialog" aria-modal="true" aria-label="How to play Waterputer">
          <div className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-3xl bg-[var(--surface)] p-5 text-[var(--text)] shadow-2xl">
            <div className="min-h-0 overflow-y-auto pr-1">
            <h2 className="text-xl font-extrabold sm:text-2xl">How to play</h2>
            <p className="mt-1.5 text-[13px] leading-snug sm:text-sm sm:leading-relaxed">
              Water pours from spouts <strong>over every column</strong>. Each top-row
              tank fills straight from its spout when its top opening faces up —
              turn it away and that spout spills (red stream) into the pool.
              Route the water so <strong>every tank fills</strong>. Openings that
              lead nowhere leak, and the pool rises — if it reaches the top, the
              board floods!
            </p>
            <ul className="mt-2 space-y-1.5 text-[13px] leading-snug sm:space-y-2.5 sm:text-sm sm:leading-relaxed">
              <li>👆 <strong>Tap</strong> a piece to rotate it a quarter-turn clockwise.</li>
              <li>✋ <strong>Hold</strong> a piece to rotate it back counter-clockwise.</li>
              <li>👉 <strong>Swipe</strong> a piece up, down, left or right to swap it with the neighbour in that direction.</li>
              <li>⟳ <strong>2×2 spin:</strong> with the toggle on, tap a tank to spin its 2×2 block (hold or swipe left/up to spin back).</li>
              <li>💧 A red drip marks a leak. Seal leaks before the pool floods. The flood bar shows your time left — fewer leaks, slower rise. Level 1 gives roughly 2 minutes of constant leaking; later levels have bigger boards and rise faster. Adjust in ⚙ Options.</li>
              <li>☰ <strong>Levels:</strong> every level is unlocked — open the Levels menu and tap any level to play it right away, without passing the earlier ones. Jumping around never erases your saved progress or best score.</li>
              <li>🏆 Each tank scores 10, plus a bonus for a low pool and fast time. Level and best score are saved.</li>
            </ul>
            <p className="mt-2 text-[13px] leading-snug text-[var(--dim)] sm:text-sm">
              Tip: arrange pieces before <strong>Start flow</strong> — and keep turning them while water runs.
            </p>
            </div>
            <button type="button" className={`${btnPrimary} mt-4 w-full shrink-0`} onClick={closeHow}>
              Got it — let&apos;s play
            </button>
          </div>
        </div>
      )}
      {/* Levels menu — all levels unlocked, tap to play any of them */}
      {showLevels && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 pt-4 pb-safe" role="dialog" aria-modal="true" aria-label="Choose a level">
          <div className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-3xl bg-[var(--surface)] p-5 text-[var(--text)] shadow-2xl">
            <div className="min-h-0 overflow-y-auto pr-1">
              <h2 className="text-2xl font-extrabold">Levels</h2>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Every level is unlocked — tap one to play it straight away, no need
                to pass the earlier ones. Your saved progress and best score stay put.
              </p>
              <div className="mt-4 grid grid-cols-4 gap-2 sm:gap-3">
                {Array.from({ length: 20 }, (_, i) => i + 1).map((lvl) => {
                  const cfg = levelConfig(lvl);
                  const isCurrent = lvl === level;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      aria-label={`Play level ${lvl}, ${cfg.cols} by ${cfg.rows} tanks${isCurrent ? ", current level" : ""}`}
                      aria-current={isCurrent ? "true" : undefined}
                      className={`flex min-h-16 flex-col items-center justify-center rounded-2xl border-2 px-1 py-2 active:scale-95 transition-transform sm:min-h-20 ${
                        isCurrent
                          ? "border-[#8a5a1e] bg-[#d99a3d] text-[#2e1c05]"
                          : "border-[var(--border)] bg-[var(--surface)]"
                      }`}
                      onClick={() => pickLevel(lvl)}
                    >
                      <span className="text-2xl font-extrabold leading-none">{lvl}</span>
                      <span className={`mt-1 text-xs font-bold ${isCurrent ? "" : "text-[var(--dim)]"}`}>
                        {cfg.cols}×{cfg.rows}
                      </span>
                      {isCurrent && <span className="text-[11px] font-bold">playing</span>}
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 text-sm text-[var(--dim)]">
                Boards grow up to 8×9 and the water rises faster each level.
                Winning level 20 carries on to 21 and beyond.
                {bestLevel > 1 && <> Furthest reached so far: level {bestLevel}.</>}
              </p>
            </div>
            <button type="button" className={`${btnPrimary} mt-4 w-full shrink-0`} onClick={closeLevels}>
              {levelsWasPlayingRef.current ? "Back to the game" : "Close"}
            </button>
          </div>
        </div>
      )}
      {/* Options */}
      {showOptions && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 pt-4 pb-safe" role="dialog" aria-modal="true" aria-label="Waterputer options">
          <div className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-3xl bg-[var(--surface)] p-5 text-[var(--text)] shadow-2xl">
            <div className="min-h-0 overflow-y-auto pr-1">
              <h2 className="text-2xl font-extrabold">Options</h2>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Changes apply right away, including to a game in progress, and are remembered.
              </p>
              <h3 className="mt-4 font-bold">Water rise speed</h3>
              <div className="mt-2 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Water rise speed">
                {[
                  { label: "🐢 Relaxed", value: 0.5 },
                  { label: "Normal", value: 1 },
                  { label: "🐇 Fast", value: 1.8 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    role="radio"
                    aria-checked={Math.abs(options.speed - preset.value) < 0.01}
                    className={`rounded-xl border px-2 py-3.5 text-sm font-bold active:scale-95 transition-transform ${
                      Math.abs(options.speed - preset.value) < 0.01
                        ? "border-[#8a5a1e] bg-[#d99a3d] text-[#2e1c05]"
                        : "border-[var(--border)] bg-[var(--surface)]"
                    }`}
                    onClick={() => updateOptions({ ...options, speed: preset.value })}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <label htmlFor="speed-slider" className="mt-4 flex items-baseline justify-between font-bold">
                Fine-tune speed
                <span className="font-mono text-sm font-normal">{options.speed.toFixed(2)}×</span>
              </label>
              <input
                id="speed-slider"
                type="range"
                min={0.25}
                max={2.5}
                step={0.05}
                value={options.speed}
                aria-label="Water rise speed multiplier"
                className="mt-1 h-10 w-full accent-[#0e7ea8]"
                onChange={(e) => updateOptions({ ...options, speed: Number(e.target.value) })}
              />
              <div className="flex justify-between text-xs text-[var(--dim)]">
                <span>0.25× slower</span><span>2.5× faster</span>
              </div>
              <p className="mt-2 text-sm text-[var(--dim)]">
                At Normal on level 1, constant leaking floods in roughly 2 minutes.
                Relaxed doubles that; Fast nearly halves it. Later levels have bigger
                boards and rise faster.
              </p>
              <button
                type="button"
                role="switch"
                aria-checked={options.noFlood}
                className="mt-5 flex w-full items-center justify-between rounded-xl border border-[var(--border)] px-4 py-4 text-left active:scale-[0.98] transition-transform"
                onClick={() => updateOptions({ ...options, noFlood: !options.noFlood })}
              >
                <span>
                  <span className="block font-bold">No flood / practice</span>
                  <span className="block text-sm text-[var(--dim)]">Leaks still drip, but the pool never rises.</span>
                </span>
                <span aria-hidden="true" className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${options.noFlood ? "bg-[#0e7ea8]" : "bg-[var(--border)]"}`}>
                  <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${options.noFlood ? "left-7" : "left-1"}`} />
                </span>
              </button>
            </div>
            <button type="button" className={`${btnPrimary} mt-4 w-full shrink-0`} onClick={closeOptions}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Overlay({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[rgba(4,34,46,0.78)] p-4 text-center text-white">
      {children}
    </div>
  );
}

function PieceSvg({
  piece, fill, leakDirs, flowing,
}: {
  piece: Piece;
  fill: number;
  leakDirs: number[];
  flowing: boolean;
}) {
  const baseDirs = [0, 1, 2, 3].filter((d) => (piece.baseMask & (1 << d)) !== 0);
  const full = fill >= 0.999;
  const waterH = fill * 78;
  const clipId = `tank-${piece.id}`;
  return (
    <svg viewBox="0 0 100 100" className="block h-full w-full" aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <rect x="9" y="9" width="82" height="82" rx="13" />
        </clipPath>
      </defs>
      {/* tank */}
      <rect
        x="6" y="6" width="88" height="88" rx="15"
        fill={full ? "#175d7d" : "#12394a"}
        stroke={full ? "#22b8e6" : "#2a5a70"}
        strokeWidth={full ? 3.5 : 2.5}
      />
      {/* water inside */}
      {fill > 0.01 && (
        <g clipPath={`url(#${clipId})`}>
          <rect x="9" y={91 - waterH} width="82" height={waterH} fill="rgba(34,184,230,0.75)" />
          <ellipse cx="50" cy={91 - waterH} rx="41" ry="3.5" fill="rgba(140,225,250,0.9)" />
          {flowing && !full && (
            <>
              <circle className="bubble" cx="36" cy={88 - waterH * 0.4} r="3" fill="rgba(255,255,255,0.75)"
                style={{ animation: "bubble-rise 1.1s ease-in infinite" }} />
              <circle className="bubble" cx="62" cy={90 - waterH * 0.25} r="2.2" fill="rgba(255,255,255,0.7)"
                style={{ animation: "bubble-rise 1.4s ease-in 0.4s infinite" }} />
            </>
          )}
        </g>
      )}
      {/* rivets */}
      {[[14, 14], [86, 14], [14, 86], [86, 86]].map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="2.4" fill="#2a5a70" />
      ))}
      {/* pipe piece (rotates) */}
      <g
        style={{
          transform: `rotate(${piece.rot * 90}deg)`,
          transformOrigin: "50px 50px",
          transition: "transform 220ms ease",
        }}
      >
        {baseDirs.map((d) => (
          <g key={d} transform={`rotate(${d * 90} 50 50)`}>
            <rect x="37" y="0" width="26" height="52" fill="#d99a3d" stroke="#8a5a1e" strokeWidth="2.5" />
            <rect x="33" y="0" width="34" height="9" rx="3" fill="#b57a28" stroke="#8a5a1e" strokeWidth="2" />
            <rect x="43" y="0" width="14" height="52" fill={fill > 0.05 ? "#22b8e6" : "#6e4a17"} opacity={fill > 0.05 ? 0.95 : 1} />
          </g>
        ))}
        <circle cx="50" cy="50" r="17" fill="#d99a3d" stroke="#8a5a1e" strokeWidth="2.5" />
        <circle cx="50" cy="50" r="9.5" fill={fill > 0.05 ? "#22b8e6" : "#6e4a17"} />
        {baseDirs.length === 1 && (
          <circle cx="50" cy="50" r="4" fill="#8a5a1e" />
        )}
      </g>
      {/* leak drips */}
      {leakDirs.map((d) => {
        const pos = [
          { x: 50, y: 4 }, { x: 96, y: 50 }, { x: 50, y: 96 }, { x: 4, y: 50 },
        ][d] ?? { x: 50, y: 50 };
        return (
          <g key={d}>
            <circle cx={pos.x} cy={pos.y} r="6" fill="none" stroke="#e05244" strokeWidth="2.5" opacity="0.9" />
            <circle
              className="drip"
              cx={pos.x} cy={pos.y} r="4" fill="#ff8a7a"
              style={{ animation: flowing ? "drip-fall 0.8s ease-in infinite" : "none" }}
            />
          </g>
        );
      })}
      {full && (
        <text x="50" y="56" textAnchor="middle" fontSize="17" fontWeight="800" fill="#ffffff" opacity="0.95">✓</text>
      )}
    </svg>
  );
}
