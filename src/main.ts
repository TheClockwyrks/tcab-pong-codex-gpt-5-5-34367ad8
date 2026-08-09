import "./style.css";

type Screen = "title" | "howto" | "countdown" | "playing" | "paused" | "matchover";
type Mode = "solo" | "versus";
type Side = "left" | "right";

const W = 1280;
const H = 720;
const DT = 1 / 120;
const PADDLE_W = 16;
const PADDLE_H = 110;
const PADDLE_HALF = 55;
const BALL_R = 11;
const PADDLE_SPEED = 720;
const AI_SPEED = 560;
const SERVE_SPEED = 520;
const MAX_SPEED = 980;
const COLORS = {
  bg: "#0b0e14",
  p1: "#3ae7c4",
  p2: "#ff5c8a",
  ball: "#f2f5f7",
  obstacle: "#ffb454",
  net: "#243044",
  text: "#e6edf3",
  sub: "#8a94a6",
};

interface Paddle {
  x: number;
  cy: number;
  vy: number;
}

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  held: boolean;
  trail: { x: number; y: number; age: number }[];
}

interface GameState {
  screen: Screen;
  mode: Mode;
  score: { p1: number; p2: number };
  winner: Side | null;
  paddles: { left: Paddle; right: Paddle };
  ball: Ball;
  muted: boolean;
  simTime: number;
  countdown: number;
  serveTo: Side;
  titleIndex: number;
  pauseIndex: number;
  overIndex: number;
  debug: boolean;
}

class Rng {
  private seed = 1;
  set(seed: number) {
    this.seed = (seed >>> 0) || 1;
  }
  next() {
    this.seed = (1664525 * this.seed + 1013904223) >>> 0;
    return this.seed / 0x100000000;
  }
}

class AudioBus {
  private ctx: AudioContext | null = null;
  muted = false;

  unlock() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    try {
      this.ctx = new Ctx();
    } catch {
      this.ctx = null;
    }
  }

  blip(kind: "paddle" | "bounce" | "score") {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const freq = kind === "paddle" ? 420 : kind === "bounce" ? 260 : 110;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.7, now + 0.07);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    osc.type = kind === "score" ? "sawtooth" : "triangle";
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  }
}

class CaromGame {
  state: GameState;
  private rng = new Rng();
  private heldKeys = new Set<string>();
  private autoStep = true;
  private manualPaddles = false;
  private aiOverride = false;
  private aiSamples: number[] = Array(15).fill(360);
  private audio = new AudioBus();

  constructor() {
    this.rng.set(1);
    this.state = this.initialState();
  }

  reset(options?: { seed?: number }) {
    if (typeof options?.seed === "number") this.rng.set(options.seed);
    this.heldKeys.clear();
    this.autoStep = false;
    this.manualPaddles = false;
    this.aiOverride = false;
    const muted = this.state?.muted ?? false;
    this.state = this.initialState();
    this.state.muted = muted;
    this.audio.muted = muted;
  }

  startMatch(mode: Mode) {
    this.state.mode = mode;
    this.state.screen = "countdown";
    this.state.score = { p1: 0, p2: 0 };
    this.state.winner = null;
    this.state.countdown = 1;
    this.state.serveTo = "left";
    this.resetField();
  }

  serve() {
    if (!["countdown", "playing"].includes(this.state.screen)) return;
    this.launchServe();
  }

  step(ticks: number) {
    if (!Number.isInteger(ticks) || ticks < 0) {
      throw new Error("step(ticks) requires a non-negative integer");
    }
    this.autoStep = false;
    for (let i = 0; i < ticks; i += 1) this.fixedStep();
  }

  tickFromClock(ticks: number) {
    if (!this.autoStep) return;
    for (let i = 0; i < ticks; i += 1) this.fixedStep();
  }

  setAutoStep(enabled: boolean) {
    this.autoStep = Boolean(enabled);
  }

  setPaddle(side: Side, patch: Partial<Pick<Paddle, "cy" | "vy">>) {
    this.manualPaddles = true;
    const paddle = this.state.paddles[side];
    if (typeof patch.cy === "number") paddle.cy = clamp(patch.cy, PADDLE_HALF, H - PADDLE_HALF);
    if (typeof patch.vy === "number") paddle.vy = patch.vy;
  }

  setBall(index: number, patch: Partial<Pick<Ball, "x" | "y" | "vx" | "vy" | "spin">>) {
    if (index !== 0) throw new Error("Carom has one ball at index 0");
    this.manualPaddles = true;
    const ball = this.state.ball;
    if (typeof patch.x === "number") ball.x = patch.x;
    if (typeof patch.y === "number") ball.y = patch.y;
    if (typeof patch.vx === "number") ball.vx = patch.vx;
    if (typeof patch.vy === "number") ball.vy = patch.vy;
    if (typeof patch.spin === "number") ball.spin = clamp(patch.spin, -900, 900);
    ball.held = false;
  }

  setScore(p1: number, p2: number) {
    this.state.score.p1 = p1;
    this.state.score.p2 = p2;
  }

  setAiControl(enabled: boolean) {
    this.aiOverride = this.state.mode === "solo" && enabled;
  }

  keyDown(code: string) {
    this.audio.unlock();
    const wasHeld = this.heldKeys.has(code);
    this.heldKeys.add(code);
    if (!wasHeld) this.handleAction(code);
  }

  keyUp(code: string) {
    this.heldKeys.delete(code);
  }

  press(code: string) {
    this.keyDown(code);
    this.keyUp(code);
  }

  snapshot() {
    const b = this.state.ball;
    return {
      version: 1,
      screen: this.state.screen,
      mode: this.state.mode,
      score: { ...this.state.score },
      winner: this.state.winner,
      muted: this.state.muted,
      paddles: {
        left: { cy: this.state.paddles.left.cy, vy: this.state.paddles.left.vy },
        right: { cy: this.state.paddles.right.cy, vy: this.state.paddles.right.vy },
      },
      ball: { x: b.x, y: b.y, vx: b.vx, vy: b.vy, speed: hypot(b.vx, b.vy), spin: b.spin, held: b.held },
      simTime: this.state.simTime,
    };
  }

  private initialState(): GameState {
    return {
      screen: "title",
      mode: "solo",
      score: { p1: 0, p2: 0 },
      winner: null,
      paddles: {
        left: { x: 48, cy: 360, vy: 0 },
        right: { x: 1216, cy: 360, vy: 0 },
      },
      ball: { x: 640, y: 360, vx: 0, vy: 0, spin: 0, held: true, trail: [] },
      muted: false,
      simTime: 0,
      countdown: 1,
      serveTo: "left",
      titleIndex: 0,
      pauseIndex: 0,
      overIndex: 0,
      debug: false,
    };
  }

  private resetField() {
    this.state.paddles.left.cy = 360;
    this.state.paddles.left.vy = 0;
    this.state.paddles.right.cy = 360;
    this.state.paddles.right.vy = 0;
    this.state.ball = { x: 640, y: 360, vx: 0, vy: 0, spin: 0, held: true, trail: [] };
    this.aiSamples = Array(15).fill(360);
  }

  private fixedStep() {
    const s = this.state;
    if (!["countdown", "playing"].includes(s.screen)) return;
    s.simTime += DT;
    this.updatePaddles();
    if (s.screen === "countdown") {
      s.countdown -= DT;
      s.ball.x = 640;
      s.ball.y = 360;
      s.ball.vx = 0;
      s.ball.vy = 0;
      s.ball.held = true;
      s.ball.trail = [];
      if (s.countdown <= 0) this.launchServe();
      return;
    }
    this.updateBall();
  }

  private updatePaddles() {
    const s = this.state;
    if (!this.manualPaddles) {
      const left = s.mode === "solo"
        ? axis(this.heldKeys, ["KeyW", "ArrowUp"], ["KeyS", "ArrowDown"])
        : axis(this.heldKeys, ["KeyW"], ["KeyS"]);
      s.paddles.left.vy = left * PADDLE_SPEED;
      if (s.mode === "versus") {
        s.paddles.right.vy = axis(this.heldKeys, ["ArrowUp"], ["ArrowDown"]) * PADDLE_SPEED;
      } else {
        this.updateAi();
      }
    } else if (this.aiOverride) {
      this.updateAi();
    }
    for (const p of [s.paddles.left, s.paddles.right]) {
      p.cy = clamp(p.cy + p.vy * DT, PADDLE_HALF, H - PADDLE_HALF);
      if ((p.cy === PADDLE_HALF && p.vy < 0) || (p.cy === H - PADDLE_HALF && p.vy > 0)) p.vy = 0;
    }
  }

  private updateAi() {
    const s = this.state;
    const ball = s.ball;
    this.aiSamples.push(ball.y);
    const delayedY = this.aiSamples.shift() ?? ball.y;
    const target = ball.vx > 0 ? delayedY : 360;
    const delta = target - s.paddles.right.cy;
    s.paddles.right.vy = Math.abs(delta) <= 10 ? 0 : Math.sign(delta) * AI_SPEED;
  }

  private updateBall() {
    const b = this.state.ball;
    const speedBefore = hypot(b.vx, b.vy);
    if (speedBefore > 0 && b.spin !== 0) {
      const nx = -b.vy / speedBefore;
      const ny = b.vx / speedBefore;
      b.vx += nx * b.spin * DT;
      b.vy += ny * b.spin * DT;
      const speedAfter = hypot(b.vx, b.vy);
      b.vx *= speedBefore / speedAfter;
      b.vy *= speedBefore / speedAfter;
      b.spin *= Math.pow(0.5, DT / 0.8);
    }
    b.x += b.vx * DT;
    b.y += b.vy * DT;
    this.recordTrail();
    this.resolveWalls();
    this.resolveObstacles();
    this.resolvePaddles();
    this.resolveScore();
  }

  private launchServe() {
    const b = this.state.ball;
    const dir = this.state.serveTo === "left" ? -1 : 1;
    let deg = -30 + this.rng.next() * 60;
    if (Math.abs(deg) < 7) deg += deg < 0 ? -9 : 9;
    const theta = deg * Math.PI / 180;
    b.x = 640;
    b.y = 360;
    b.vx = dir * SERVE_SPEED * Math.cos(theta);
    b.vy = SERVE_SPEED * Math.sin(theta);
    b.spin = 0;
    b.held = false;
    b.trail = [];
    this.state.screen = "playing";
  }

  private recordTrail() {
    const b = this.state.ball;
    b.trail.push({ x: b.x, y: b.y, age: 0 });
    for (const p of b.trail) p.age += DT;
    b.trail = b.trail.filter((p) => p.age <= 0.15);
  }

  private resolveWalls() {
    const b = this.state.ball;
    if (b.y - BALL_R < 0) {
      b.y = BALL_R;
      b.vy = Math.abs(b.vy);
      this.audio.blip("bounce");
    } else if (b.y + BALL_R > H) {
      b.y = H - BALL_R;
      b.vy = -Math.abs(b.vy);
      this.audio.blip("bounce");
    }
  }

  private resolveObstacles() {
    for (const o of obstacles) {
      this.resolveRect(o.x - 10, o.y - 70, 20, 140, false);
    }
  }

  private resolvePaddles() {
    this.resolveRect(48, this.state.paddles.left.cy - PADDLE_HALF, PADDLE_W, PADDLE_H, true, "left");
    this.resolveRect(1216, this.state.paddles.right.cy - PADDLE_HALF, PADDLE_W, PADDLE_H, true, "right");
  }

  private resolveRect(x: number, y: number, w: number, h: number, paddle: boolean, side?: Side) {
    const b = this.state.ball;
    const nearestX = clamp(b.x, x, x + w);
    const nearestY = clamp(b.y, y, y + h);
    const dx = b.x - nearestX;
    const dy = b.y - nearestY;
    if (dx * dx + dy * dy > BALL_R * BALL_R) return;
    if (paddle && side) {
      if ((side === "left" && b.vx >= 0) || (side === "right" && b.vx <= 0)) return;
      const p = this.state.paddles[side];
      const offset = clamp((b.y - p.cy) / PADDLE_HALF, -1, 1);
      const theta = offset * 55 * Math.PI / 180;
      const speed = Math.min(hypot(b.vx, b.vy) * 1.04 || SERVE_SPEED, MAX_SPEED);
      const dir = side === "left" ? 1 : -1;
      b.vx = dir * speed * Math.cos(theta);
      b.vy = speed * Math.sin(theta);
      b.spin = clamp(b.spin + p.vy * 0.85, -900, 900);
      b.x = side === "left" ? x + w + BALL_R : x - BALL_R;
      this.audio.blip("paddle");
      return;
    }
    const overlapX = BALL_R - Math.abs(dx);
    const overlapY = BALL_R - Math.abs(dy);
    if (overlapX < overlapY) {
      b.x += dx < 0 ? -overlapX : overlapX;
      b.vx *= -1;
    } else {
      b.y += dy < 0 ? -overlapY : overlapY;
      b.vy *= -1;
    }
    this.audio.blip("bounce");
  }

  private resolveScore() {
    const b = this.state.ball;
    if (b.x >= 0 && b.x <= W) return;
    const scorer: Side = b.x < 0 ? "right" : "left";
    if (scorer === "left") this.state.score.p1 += 1;
    else this.state.score.p2 += 1;
    this.audio.blip("score");
    if (this.hasWinner()) {
      this.state.winner = scorer;
      this.state.screen = "matchover";
      b.held = true;
      b.vx = 0;
      b.vy = 0;
      return;
    }
    this.state.serveTo = scorer === "left" ? "right" : "left";
    this.state.countdown = 1;
    this.state.screen = "countdown";
    this.state.ball = { x: 640, y: 360, vx: 0, vy: 0, spin: 0, held: true, trail: [] };
  }

  private hasWinner() {
    const { p1, p2 } = this.state.score;
    return (p1 >= 11 || p2 >= 11) && Math.abs(p1 - p2) >= 2;
  }

  private handleAction(code: string) {
    const s = this.state;
    if (code === "KeyM") {
      s.muted = !s.muted;
      this.audio.muted = s.muted;
      return;
    }
    if (code === "Backquote") {
      s.debug = !s.debug;
      return;
    }
    if (["countdown", "playing"].includes(s.screen) && (code === "Escape" || code === "KeyP")) {
      s.screen = "paused";
      return;
    }
    if (s.screen === "paused" && (code === "Escape" || code === "KeyP")) {
      s.screen = s.ball.held ? "countdown" : "playing";
      return;
    }
    if (isUp(code)) this.moveMenu(-1);
    else if (isDown(code)) this.moveMenu(1);
    else if (code === "Enter" || code === "Space") this.confirmMenu();
    else if (code === "Escape") this.back();
  }

  private moveMenu(delta: number) {
    const s = this.state;
    if (s.screen === "title") s.titleIndex = wrap(s.titleIndex + delta, 3);
    if (s.screen === "paused") s.pauseIndex = wrap(s.pauseIndex + delta, 3);
    if (s.screen === "matchover") s.overIndex = wrap(s.overIndex + delta, 2);
  }

  private confirmMenu() {
    const s = this.state;
    if (s.screen === "title") {
      if (s.titleIndex === 0) this.startMatch("solo");
      else if (s.titleIndex === 1) this.startMatch("versus");
      else s.screen = "howto";
    } else if (s.screen === "howto") {
      s.screen = "title";
    } else if (s.screen === "paused") {
      if (s.pauseIndex === 0) s.screen = s.ball.held ? "countdown" : "playing";
      else if (s.pauseIndex === 1) this.startMatch(s.mode);
      else s.screen = "title";
    } else if (s.screen === "matchover") {
      if (s.overIndex === 0) this.startMatch(s.mode);
      else s.screen = "title";
    }
  }

  private back() {
    if (this.state.screen === "howto") this.state.screen = "title";
    else if (this.state.screen === "matchover") this.state.screen = "title";
  }
}

const obstacles = [
  { x: 490, y: 220 },
  { x: 790, y: 500 },
];

class Renderer {
  constructor(private canvas: HTMLCanvasElement, private ctx: CanvasRenderingContext2D, private game: CaromGame) {}

  draw() {
    const s = this.game.state;
    const c = this.ctx;
    c.clearRect(0, 0, W, H);
    c.fillStyle = COLORS.bg;
    c.fillRect(0, 0, W, H);
    this.drawField(s.screen === "title" || s.screen === "howto" ? 0.36 : 1);
    if (s.screen === "title") this.drawTitle();
    if (s.screen === "howto") this.drawHowTo();
    if (["countdown", "playing", "paused", "matchover"].includes(s.screen)) this.drawHud();
    if (s.screen === "countdown") this.drawCountdown();
    if (s.screen === "paused") this.drawPause();
    if (s.screen === "matchover") this.drawMatchOver();
    if (s.debug) this.drawDebug();
  }

  private drawField(alpha: number) {
    const c = this.ctx;
    c.save();
    c.globalAlpha = alpha;
    c.strokeStyle = COLORS.net;
    c.lineWidth = 4;
    c.setLineDash([18, 18]);
    c.beginPath();
    c.moveTo(640, 18);
    c.lineTo(640, 702);
    c.stroke();
    c.setLineDash([]);
    c.strokeStyle = "#182235";
    c.lineWidth = 3;
    c.strokeRect(20, 20, W - 40, H - 40);
    for (const o of obstacles) this.roundGlow(o.x - 10, o.y - 70, 20, 140, 8, COLORS.obstacle);
    const { left, right } = this.game.state.paddles;
    this.roundGlow(left.x, left.cy - PADDLE_HALF, PADDLE_W, PADDLE_H, 8, COLORS.p1);
    this.roundGlow(right.x, right.cy - PADDLE_HALF, PADDLE_W, PADDLE_H, 8, COLORS.p2);
    this.drawTrail();
    this.circleGlow(this.game.state.ball.x, this.game.state.ball.y, BALL_R, COLORS.ball);
    c.restore();
  }

  private drawTrail() {
    const b = this.game.state.ball;
    if (b.trail.length < 2) return;
    const c = this.ctx;
    for (let i = 1; i < b.trail.length; i += 1) {
      const a = b.trail[i - 1];
      const p = b.trail[i];
      const t = 1 - p.age / 0.15;
      c.strokeStyle = rgba(COLORS.ball, 0.06 + t * 0.45);
      c.lineWidth = 2 + t * 16;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(p.x, p.y);
      c.stroke();
    }
  }

  private drawHud() {
    const c = this.ctx;
    text(c, `${this.game.state.score.p1}`, 520, 100, 76, COLORS.text, "center", "bold");
    text(c, `${this.game.state.score.p2}`, 760, 100, 76, COLORS.text, "center", "bold");
    text(c, this.game.state.mode.toUpperCase(), 36, 40, 20, COLORS.sub, "left", "normal");
    text(c, this.game.state.muted ? "MUTED" : "AUDIO", 1244, 40, 16, COLORS.sub, "right", "normal");
  }

  private drawTitle() {
    const c = this.ctx;
    text(c, "CAROM", 640, 185, 112, COLORS.text, "center", "bold");
    text(c, "NEON PADDLE DUEL", 640, 240, 28, COLORS.sub, "center", "normal");
    this.menu(["SOLO", "VERSUS", "HOW TO PLAY"], this.game.state.titleIndex, 640, 340);
  }

  private drawHowTo() {
    const lines = [
      "PLAYER ONE: W/S.  SOLO ALSO ACCEPTS ARROWS.",
      "VERSUS PLAYER TWO: UP/DOWN.",
      "MOVE WHILE STRIKING TO ADD SPIN.",
      "BANK CURVING SHOTS AROUND THE FIXED OBSTACLES.",
      "P OR ESC PAUSES.  M MUTES.",
      "",
      "ENTER / SPACE TO RETURN",
    ];
    text(this.ctx, "HOW TO PLAY", 640, 145, 54, COLORS.text, "center", "bold");
    lines.forEach((line, i) => text(this.ctx, line, 640, 240 + i * 38, 22, i === 6 ? COLORS.p1 : COLORS.sub, "center", "normal"));
  }

  private drawCountdown() {
    const n = Math.max(1, Math.ceil(this.game.state.countdown));
    text(this.ctx, `${n}`, 640, 390, 98, COLORS.text, "center", "bold");
  }

  private drawPause() {
    this.scrim();
    text(this.ctx, "PAUSED", 640, 220, 64, COLORS.text, "center", "bold");
    this.menu(["RESUME", "RESTART", "QUIT TO MENU"], this.game.state.pauseIndex, 640, 330);
  }

  private drawMatchOver() {
    this.scrim();
    const winner = this.game.state.winner === "left" ? "PLAYER ONE WINS" : "PLAYER TWO WINS";
    text(this.ctx, winner, 640, 220, 52, COLORS.text, "center", "bold");
    text(this.ctx, `${this.game.state.score.p1}  /  ${this.game.state.score.p2}`, 640, 280, 44, COLORS.sub, "center", "bold");
    this.menu(["PLAY AGAIN", "MENU"], this.game.state.overIndex, 640, 380);
  }

  private drawDebug() {
    const snap = this.game.snapshot();
    const lines = [
      `screen=${snap.screen} mode=${snap.mode} score=${snap.score.p1}-${snap.score.p2}`,
      `ball x=${snap.ball.x.toFixed(1)} y=${snap.ball.y.toFixed(1)} vx=${snap.ball.vx.toFixed(1)} vy=${snap.ball.vy.toFixed(1)} speed=${snap.ball.speed.toFixed(1)} spin=${snap.ball.spin.toFixed(1)}`,
      `left cy=${snap.paddles.left.cy.toFixed(1)} vy=${snap.paddles.left.vy.toFixed(1)}`,
      `right cy=${snap.paddles.right.cy.toFixed(1)} vy=${snap.paddles.right.vy.toFixed(1)} sim=${snap.simTime.toFixed(3)}`,
    ];
    const c = this.ctx;
    c.fillStyle = "rgba(0,0,0,0.72)";
    c.fillRect(22, 560, 760, 128);
    lines.forEach((line, i) => text(c, line, 38, 590 + i * 25, 17, COLORS.text, "left", "normal"));
  }

  private menu(items: string[], selected: number, x: number, y: number) {
    items.forEach((item, i) => {
      const active = i === selected;
      if (active) {
        this.ctx.fillStyle = "rgba(58,231,196,0.12)";
        roundRect(this.ctx, x - 190, y + i * 58 - 34, 380, 46, 6);
        this.ctx.fill();
      }
      text(this.ctx, `${active ? "> " : "  "}${item}`, x, y + i * 58, 30, active ? COLORS.p1 : COLORS.text, "center", "bold");
    });
  }

  private scrim() {
    this.ctx.fillStyle = "rgba(11,14,20,0.72)";
    this.ctx.fillRect(0, 0, W, H);
  }

  private roundGlow(x: number, y: number, w: number, h: number, r: number, color: string) {
    const c = this.ctx;
    c.save();
    c.shadowColor = color;
    c.shadowBlur = 18;
    c.fillStyle = color;
    roundRect(c, x, y, w, h, r);
    c.fill();
    c.restore();
  }

  private circleGlow(x: number, y: number, r: number, color: string) {
    const c = this.ctx;
    c.save();
    c.shadowColor = color;
    c.shadowBlur = 24;
    c.fillStyle = color;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }
}

function text(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign, weight: string) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace`;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(value, x, y);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function rgba(hex: string, a: number) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function wrap(n: number, max: number) {
  return (n + max) % max;
}

function hypot(x: number, y: number) {
  return Math.hypot(x, y);
}

function isUp(code: string) {
  return code === "ArrowUp" || code === "KeyW";
}

function isDown(code: string) {
  return code === "ArrowDown" || code === "KeyS";
}

function axis(keys: Set<string>, up: string[], down: string[]) {
  const u = up.some((k) => keys.has(k));
  const d = down.some((k) => keys.has(k));
  return (d ? 1 : 0) - (u ? 1 : 0);
}

declare global {
  interface Window {
    __carom: {
      version: 1;
      reset: (options?: { seed?: number }) => void;
      step: (ticks: number) => void;
      setAutoStep: (enabled: boolean) => void;
      snapshot: () => ReturnType<CaromGame["snapshot"]>;
      startMatch: (mode: Mode) => void;
      serve: () => void;
      setScore: (p1: number, p2: number) => void;
      setPaddle: (side: Side, state: Partial<Pick<Paddle, "cy" | "vy">>) => void;
      setBall: (index: number, state: Partial<Pick<Ball, "x" | "y" | "vx" | "vy" | "spin">>) => void;
      setAiControl: (enabled: boolean) => void;
      keyDown: (code: string) => void;
      keyUp: (code: string) => void;
      press: (code: string) => void;
    };
  }
}

const canvas = document.querySelector<HTMLCanvasElement>("#game");
if (!canvas) throw new Error("Missing game canvas");
const ctx = canvas.getContext("2d");
if (!ctx) throw new Error("Canvas 2D is unavailable");

const game = new CaromGame();
const renderer = new Renderer(canvas, ctx, game);
window.__carom = {
  version: 1,
  reset: (options) => game.reset(options),
  step: (ticks) => game.step(ticks),
  setAutoStep: (enabled) => game.setAutoStep(enabled),
  snapshot: () => game.snapshot(),
  startMatch: (mode) => game.startMatch(mode),
  serve: () => game.serve(),
  setScore: (p1, p2) => game.setScore(p1, p2),
  setPaddle: (side, state) => game.setPaddle(side, state),
  setBall: (index, state) => game.setBall(index, state),
  setAiControl: (enabled) => game.setAiControl(enabled),
  keyDown: (code) => game.keyDown(code),
  keyUp: (code) => game.keyUp(code),
  press: (code) => game.press(code),
};

window.addEventListener("keydown", (event) => {
  if (["ArrowUp", "ArrowDown", "Space"].includes(event.code)) event.preventDefault();
  game.keyDown(event.code);
});
window.addEventListener("keyup", (event) => game.keyUp(event.code));

let last = performance.now();
let acc = 0;
function frame(now: number) {
  const elapsed = Math.min(0.08, (now - last) / 1000);
  last = now;
  acc += elapsed;
  const ticks = Math.floor(acc / DT);
  if (ticks > 0) {
    acc -= ticks * DT;
    game.tickFromClock(ticks);
  }
  renderer.draw();
  requestAnimationFrame(frame);
}
renderer.draw();
requestAnimationFrame(frame);
