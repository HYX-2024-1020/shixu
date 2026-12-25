// Single source of truth for cross-client visual tokens (Web CSS + WeChat WXSS/JS).
// Zero internal package dependencies.

export const BRAND_TOKENS = Object.freeze({
  ink: "#111111",
  inkSoft: "#625840",
  paper: "#ffffff",
  yellow: "#ffd43b",
  purple: "#7048e8",
  pink: "#f783ac",
  borderWidthPx: 3,
  radiusPx: 4,
  shadowOffsetPx: 5,
});

export const CARD_PALETTE = Object.freeze({
  kind: Object.freeze({
    task: Object.freeze({ accent: "#ffda32", paper: "#fff6ce" }),
    event: Object.freeze({ accent: "#c3b0ff", paper: "#eaf0ff" }),
    idea: Object.freeze({ accent: "#ffa5b4", paper: "#fff0f4" }),
    habit: Object.freeze({ accent: "#a3dfbf", paper: "#e3f9ef" }),
    notice: Object.freeze({ accent: "#ffda32", paper: "#fff0df" }),
    note: Object.freeze({ accent: "#c3b0ff", paper: "#f1ebff" }),
    other: Object.freeze({ accent: "#e8dca7", paper: "#f0f2f6" }),
  }),
  urgency: Object.freeze({
    overdue: Object.freeze({ accent: "#ffa5b4", paper: "#fff0f4" }),
    today: Object.freeze({ accent: "#ffda32", paper: "#fff6ce" }),
    soon: Object.freeze({ accent: "#c3b0ff", paper: "#f1ebff" }),
    later: Object.freeze({ accent: "#c3b0ff", paper: "#eaf0ff" }),
    unsure: Object.freeze({ accent: "#ffda32", paper: "#fff0df" }),
    done: Object.freeze({ accent: "#a3dfbf", paper: "#e3f9ef" }),
  }),
});

export const DEADLINE_TONES = Object.freeze({
  urgent: "#ffc9c9",
  near: "#ffdfb0",
  week: "#fff1ad",
  fortnight: "#ddedc8",
  month: "#dcecf2",
  later: "#eef0ef",
  done: "#eef0ef",
});

export const HERO_HEADING_TOKENS = Object.freeze({
  title: Object.freeze({
    fontSize: "clamp(35.2px, 5.5vw, 67.2px)",
    fontWeight: 900,
    lineHeight: 1.15,
    letterSpacing: "-0.01em",
    color: "#111",
    margin: "0",
  }),
  highlight: Object.freeze({
    display: "inline-block",
    background: "#ffd43b",
    border: "3px solid #111",
    borderRadius: "4px",
    padding: "0 0.14em",
    boxShadow: "5px 5px #111",
  }),
});

export const SKIN_MOTION_TOKENS = Object.freeze({
  twinkle: Object.freeze({
    durationMs: 750,
    timing: "ease-in-out",
    direction: "alternate",
    frames: Object.freeze([
      Object.freeze({ at: 0, opacity: 0.3, commands: Object.freeze([Object.freeze(["scale", 0.7])]) }),
      Object.freeze({ at: 100, opacity: 1, commands: Object.freeze([Object.freeze(["scale", 1.1])]) }),
    ]),
  }),
  bounce: Object.freeze({
    durationMs: 550,
    timing: "ease-in-out",
    frames: Object.freeze([
      Object.freeze({ at: 0, commands: Object.freeze([Object.freeze(["translateY", 0]), Object.freeze(["scale", 1.04, 0.96])]) }),
      Object.freeze({ at: 50, commands: Object.freeze([Object.freeze(["translateY", -16]), Object.freeze(["scale", 0.96, 1.04])]) }),
      Object.freeze({ at: 100, commands: Object.freeze([Object.freeze(["translateY", 0]), Object.freeze(["scale", 1.04, 0.96])]) }),
    ]),
  }),
  wiggle: Object.freeze({
    durationMs: 650,
    timing: "ease-in-out",
    frames: Object.freeze([
      Object.freeze({ at: 0, commands: Object.freeze([Object.freeze(["rotate", -7])]) }),
      Object.freeze({ at: 50, commands: Object.freeze([Object.freeze(["rotate", 7])]) }),
      Object.freeze({ at: 100, commands: Object.freeze([Object.freeze(["rotate", -7])]) }),
    ]),
  }),
  spin: Object.freeze({
    durationMs: 1400,
    timing: "ease-in-out",
    transformOrigin: "center",
    frames: Object.freeze([
      Object.freeze({ at: 0, commands: Object.freeze([Object.freeze(["rotate", 0])]) }),
      Object.freeze({ at: 100, commands: Object.freeze([Object.freeze(["rotate", 360])]) }),
    ]),
  }),
  float: Object.freeze({
    durationMs: 1500,
    timing: "ease-in-out",
    frames: Object.freeze([
      Object.freeze({ at: 0, commands: Object.freeze([Object.freeze(["translateY", 0]), Object.freeze(["rotate", -3])]) }),
      Object.freeze({ at: 50, commands: Object.freeze([Object.freeze(["translateY", -17]), Object.freeze(["rotate", 3])]) }),
      Object.freeze({ at: 100, commands: Object.freeze([Object.freeze(["translateY", 0]), Object.freeze(["rotate", -3])]) }),
    ]),
  }),
});
