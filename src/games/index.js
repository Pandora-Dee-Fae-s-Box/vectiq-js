// games/: the rules of each mini game, with no network in them. Feed a game messages from players, get back the
// state to broadcast (an Update). The referee in modules/games.js does the I/O. Same rules as the Python bot.
import { randomInt } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const BANK = JSON.parse(readFileSync(join(HERE, "data", "trivia.json"), "utf8"));
export const label = (p) => p.name || `${p.npub.slice(0, 10)}…`;
const update = (u = {}) => ({ state: null, outcomes: [], error: null, ...u });
const outcome = (player, o = {}) => ({ player, won: false, drawn: false, score: 0, coins: 0, note: "", ...o });

class Game {
  static name_ = "game";
  static title = "Game";
  constructor(bank, settings) {
    this.bank = bank;
    this.settings = settings;
  }
  get name() { return this.constructor.name_; }
  get title() { return this.constructor.title; }
  async tick() { return null; }
  get finished() { return false; }
}

/** Shared logic for two-player turn games. */
class TwoPlayerGame extends Game {
  marks = ["X", "O"];
  init() {
    this.seats = Object.fromEntries(this.marks.map((m) => [m, null]));
    this.turn = this.marks[0];
    this.winner = null; // a mark, or "draw"
    this.over = false;
  }
  get finished() { return this.over; }
  markOf(who) { return this.marks.find((m) => this.seats[m]?.npub === who.npub) ?? null; }
  seatsState() { return Object.fromEntries(this.marks.map((m) => [m, this.seats[m] ? { name: label(this.seats[m]), addr: this.seats[m].addr } : null])); }
  async handle(who, msg) {
    const kind = msg.t;
    if (kind === "hello") return update({ state: this.state() });
    if (kind === "join") {
      if (this.markOf(who)) return update({ state: this.state() });
      const free = this.marks.find((m) => !this.seats[m]);
      if (!free) return update({ error: "Both seats are taken. You are watching." });
      this.seats[free] = who;
      return update({ state: this.state() });
    }
    if (kind === "rematch") {
      if (this.markOf(who) && this.over) {
        this.resetBoard();
        Object.assign(this, { turn: this.marks[0], winner: null, over: false });
        return update({ state: this.state() });
      }
      return update({ error: "Nothing to rematch yet." });
    }
    if (kind === "move") {
      const mark = this.markOf(who);
      if (!mark) return update({ error: "Take a seat first." });
      if (this.over) return update({ error: "The game is over. Ask for a rematch." });
      if (this.marks.some((m) => !this.seats[m])) return update({ error: "Waiting for an opponent." });
      if (mark !== this.turn) return update({ error: "Not your turn." });
      const err = this.applyMove(mark, msg);
      if (err) return update({ error: err });
      let outcomes = [];
      if (this.over) outcomes = this.outcomes();
      else this.turn = mark === this.marks[0] ? this.marks[1] : this.marks[0];
      return update({ state: this.state(), outcomes });
    }
    return update({ error: "Unknown message." });
  }
  outcomes() {
    const win = this.settings.winner_coins, draw = this.settings.draw_coins;
    const out = [];
    for (const m of this.marks) {
      const p = this.seats[m];
      if (!p) continue;
      if (this.winner === "draw") out.push(outcome(p, { drawn: true, coins: draw, note: "draw" }));
      else {
        const won = m === this.winner;
        out.push(outcome(p, { won, coins: won ? win : 0, note: won ? "won" : "lost" }));
      }
    }
    return out;
  }
}

const isInt = (v) => Number.isInteger(v) && typeof v === "number";
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

export class TicTacToe extends TwoPlayerGame {
  static name_ = "tictactoe";
  static title = "Tic-Tac-Toe";
  constructor(bank, settings) {
    super(bank, settings);
    this.init();
    this.resetBoard();
  }
  resetBoard() { this.board = Array(9).fill(""); this.line = null; }
  applyMove(mark, msg) {
    const i = msg.i;
    if (!isInt(i) || i < 0 || i >= 9) return "Pick a square from 0 to 8.";
    if (this.board[i]) return "That square is taken.";
    this.board[i] = mark;
    for (const line of LINES) if (line.every((k) => this.board[k] === mark)) return void Object.assign(this, { winner: mark, line, over: true });
    if (this.board.every(Boolean)) Object.assign(this, { winner: "draw", over: true });
    return null;
  }
  state() { return { t: "state", game: this.name, board: this.board, turn: this.turn, winner: this.winner, line: this.line ? [...this.line] : null, seats: this.seatsState() }; }
}

const ROWS = 6, COLS = 7;
export function findFour(board, mark) {
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const cells = [0, 1, 2, 3].map((k) => [r + dr * k, c + dc * k]);
    if (cells.every(([rr, cc]) => rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS && board[rr][cc] === mark)) return cells;
  }
  return null;
}

export class Connect4 extends TwoPlayerGame {
  static name_ = "connect4";
  static title = "Connect Four";
  marks = ["R", "Y"];
  constructor(bank, settings) {
    super(bank, settings);
    this.init();
    this.resetBoard();
  }
  resetBoard() { this.board = Array.from({ length: ROWS }, () => Array(COLS).fill("")); this.line = null; }
  applyMove(mark, msg) {
    const col = msg.col;
    if (!isInt(col) || col < 0 || col >= COLS) return "Pick a column from 0 to 6.";
    for (let r = ROWS - 1; r >= 0; r--) {
      if (this.board[r][col]) continue;
      this.board[r][col] = mark;
      const line = findFour(this.board, mark);
      if (line) Object.assign(this, { winner: mark, line, over: true });
      else if (this.board[0].every(Boolean)) Object.assign(this, { winner: "draw", over: true });
      return null;
    }
    return "That column is full.";
  }
  state() { return { t: "state", game: this.name, board: this.board, turn: this.turn, winner: this.winner, line: this.line ? this.line.map((c) => [...c]) : null, seats: this.seatsState() }; }
}

export const SYMBOLS = ["🍒", "🍋", "🔔", "⭐", "🍀", "💎"];
/** Three alike pays 10× (💎 30×), exactly two alike pays 1.2×, otherwise nothing. */
export function payout(reels, bet) {
  if (reels[0] === reels[1] && reels[1] === reels[2]) return bet * (reels[0] === "💎" ? 30 : 10);
  if (new Set(reels).size === 2) return Math.floor((bet * 6) / 5);
  return 0;
}

/** Bot-authoritative slot machine. Every spin is paid from and into the real wallet. */
export class Slots extends Game {
  static name_ = "slots";
  static title = "Slots";
  constructor(bank, settings, { rng = (n) => randomInt(n) } = {}) {
    super(bank, settings);
    this.rng = rng;
    this.feed = [];
  }
  state() { return { t: "state", game: this.name, feed: [...this.feed], max_bet: this.settings.slots_max_bet }; }
  async handle(who, msg) {
    if (msg.t === "hello") return update({ state: { ...this.state(), balance: await this.bank.balance(who.npub), for: who.addr } });
    if (msg.t !== "spin") return update({ error: "Unknown message." });
    const bet = msg.bet, limit = this.settings.slots_max_bet;
    if (!isInt(bet) || bet < 1 || bet > limit) return update({ error: `Bet between 1 and ${limit}.` });
    if ((await this.bank.balance(who.npub)) < bet) return update({ error: "You don't have enough coins." });
    await this.bank.adjust(who.npub, -bet, "slots bet");
    const reels = [0, 1, 2].map(() => SYMBOLS[this.rng(SYMBOLS.length)]);
    const won = payout(reels, bet);
    if (won) await this.bank.adjust(who.npub, won, "slots win");
    const balance = await this.bank.balance(who.npub);
    this.feed.unshift({ name: label(who), reels, bet, won });
    this.feed.length = Math.min(this.feed.length, 6);
    return update({ state: { ...this.state(), for: who.addr, reels, bet, won, balance }, outcomes: [outcome(who, { won: won > bet, score: won - bet, note: "spin" })] });
  }
}

export const ROUNDS = 8, ANSWER_SECONDS = 15, REVEAL_SECONDS = 4;
function sample(list, n, rng) {
  const pool = [...list], out = [];
  for (let i = 0; i < n && pool.length; i++) out.push(pool.splice(rng(pool.length), 1)[0]);
  return out;
}

/** Lobby, then 8 timed questions. Faster correct answers score more. Coins = correct answers × rate. */
export class Trivia extends Game {
  static name_ = "trivia";
  static title = "Trivia";
  constructor(bank, settings, { rng = (n) => Math.floor(Math.random() * n), clock = () => Date.now() / 1000 } = {}) {
    super(bank, settings);
    Object.assign(this, { rng, clock, players: new Map(), scores: {}, correct: {}, phase: "lobby", questions: [], round: 0, deadline: 0, answers: new Map(), host: null });
  }
  get finished() { return this.phase === "done"; }
  get current() { return this.questions[this.round]; }
  state() {
    const s = {
      t: "state", game: this.name, phase: this.phase, round: this.questions.length ? this.round + 1 : 0, rounds: ROUNDS, deadline: this.deadline,
      host_addr: this.players.has(this.host) ? this.players.get(this.host).addr : null,
      players: [...this.players].map(([n, p]) => ({ name: label(p), addr: p.addr, npub: n.slice(0, 8), score: this.scores[n] ?? 0, correct: this.correct[n] ?? 0, answered: this.answers.has(n) })),
    };
    if (this.phase === "question" || this.phase === "reveal") Object.assign(s, { question: this.current.q, options: this.current.options });
    if (this.phase === "reveal") Object.assign(s, { answer: this.current.answer, picks: Object.fromEntries([...this.answers].map(([n, a]) => [this.players.get(n).addr || n.slice(0, 8), a])) });
    return s;
  }
  async handle(who, msg) {
    const kind = msg.t;
    if (kind === "hello") return update({ state: this.state() });
    if (kind === "join") {
      if (this.phase !== "lobby") return update({ error: "The game already started. You are watching." });
      if (!this.players.has(who.npub)) this.players.set(who.npub, who);
      this.scores[who.npub] ??= 0;
      this.correct[who.npub] ??= 0;
      this.host ??= who.npub;
      return update({ state: this.state() });
    }
    if (kind === "start") {
      if (this.phase !== "lobby" || who.npub !== this.host) return update({ error: "Only the host can start, from the lobby." });
      this.questions = sample(BANK, ROUNDS, this.rng);
      this.round = -1;
      this.nextQuestion();
      return update({ state: this.state() });
    }
    if (kind === "answer") {
      if (this.phase !== "question" || !this.players.has(who.npub)) return update({ error: "You can't answer right now." });
      const pick = msg.i;
      if (this.answers.has(who.npub)) return update({ error: "Already answered." });
      if (!isInt(pick) || pick < 0 || pick >= this.current.options.length) return update({ error: "Pick one of the options." });
      this.answers.set(who.npub, pick);
      if (pick === this.current.answer) {
        const left = Math.max(this.deadline - this.clock(), 0);
        this.scores[who.npub] += 100 + Math.trunc((100 * left) / ANSWER_SECONDS);
        this.correct[who.npub] += 1;
      }
      if (this.answers.size === this.players.size) return update({ state: this.reveal() });
      return update({ state: this.state() });
    }
    return update({ error: "Unknown message." });
  }
  nextQuestion() {
    this.round += 1;
    this.phase = "question";
    this.answers = new Map();
    this.deadline = this.clock() + ANSWER_SECONDS;
  }
  reveal() {
    this.phase = "reveal";
    this.deadline = this.clock() + REVEAL_SECONDS;
    return this.state();
  }
  async tick(now) {
    if (this.phase === "question" && now >= this.deadline) return update({ state: this.reveal() });
    if (this.phase === "reveal" && now >= this.deadline) {
      if (this.round + 1 >= ROUNDS) {
        this.phase = "done";
        return update({ state: this.state(), outcomes: this.outcomes() });
      }
      this.nextQuestion();
      return update({ state: this.state() });
    }
    return null;
  }
  outcomes() {
    const rate = this.settings.trivia_coins_per_point;
    const best = Math.max(0, ...Object.values(this.scores));
    return [...this.players].map(([n, p]) => outcome(p, { won: best > 0 && this.scores[n] === best, score: this.correct[n], coins: this.correct[n] * rate, note: `${this.correct[n]}/${ROUNDS} correct` }));
  }
}

export const GAMES = Object.fromEntries([TicTacToe, Connect4, Trivia, Slots].map((g) => [g.name_, g]));
export const createGame = (name, bank, settings) => new GAMES[name](bank, settings);

// packager.py: build .xdc files (zip archives) from games/apps/<name>/ plus the shared front-end files.
const APPS = join(HERE, "apps");
const EPOCH = new Date(2026, 0, 1, 0, 0, 0); // fixed so the same sources always make byte-identical archives
function walk(dir, base = "") {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f), rel = base ? `${base}/${f}` : f;
    if (statSync(p).isDirectory()) out.push(...walk(p, rel));
    else out.push([rel, p]);
  }
  return out;
}
export function build(name, outDir) {
  const app = join(APPS, name);
  let files;
  try {
    files = new Map(walk(app));
  } catch {
    throw new Error(`no game app named ${name}`);
  }
  if (!files.has("index.html")) throw new Error(`no game app named ${name}`);
  for (const [rel, p] of walk(join(APPS, "_shared"))) if (!files.has(rel)) files.set(rel, p);
  const zip = {};
  for (const [rel, p] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) zip[rel] = [readFileSync(p), { mtime: EPOCH }];
  mkdirSync(outDir, { recursive: true });
  const target = join(outDir, `vectiq-${name}.xdc`);
  writeFileSync(target, zipSync(zip, { level: 6 }));
  return target;
}
