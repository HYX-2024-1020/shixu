import {
  BRAND_TOKENS,
  CARD_PALETTE,
  DEADLINE_TONES,
  HERO_HEADING_TOKENS,
  SKIN_MOTION_TOKENS,
} from "./tokens.mjs";

const pxToRpx = (value) =>
  String(value).replace(/(-?[\d.]+)px\b/g, (_, n) => `${Number(n) * 2}rpx`);

function formatTransform(commands, unit) {
  return commands
    .map(([op, ...args]) => {
      if (op === "translateY") {
        const amount = unit === "rpx" ? args[0] * 2 : args[0];
        return `translateY(${amount === 0 ? "0" : `${amount}${unit}`})`;
      }
      if (op === "rotate") {
        return `rotate(${args[0] === 0 ? "0" : `${args[0]}deg`})`;
      }
      return `${op}(${args.join(", ")})`;
    })
    .join(" ");
}

function renderKeyframes(name, spec, unit) {
  const blocks = spec.frames.map((frame) => {
    const lines = [];
    if (frame.opacity !== undefined) lines.push(`    opacity: ${frame.opacity};`);
    if (frame.commands.length)
      lines.push(`    transform: ${formatTransform(frame.commands, unit)};`);
    return `  ${frame.at}% {\n${lines.join("\n")}\n  }`;
  });
  return `@keyframes skin-${name} {\n${blocks.join("\n")}\n}`;
}

function renderPaletteRules() {
  const lines = [];
  for (const [kind, pair] of Object.entries(CARD_PALETTE.kind)) {
    lines.push(
      `.kind-${kind} {\n  --card-accent: ${pair.accent};\n  --card-paper: ${pair.paper};\n}`,
    );
  }
  for (const [urgency, pair] of Object.entries(CARD_PALETTE.urgency)) {
    lines.push(
      `.urgency-${urgency} {\n  --card-accent: ${pair.accent};\n  --card-paper: ${pair.paper};\n}`,
    );
  }
  return lines.join("\n");
}

export function generateWebCss() {
  const rootVars = [
    `  --shixu-ink: ${BRAND_TOKENS.ink};`,
    `  --shixu-ink-soft: ${BRAND_TOKENS.inkSoft};`,
    `  --shixu-paper: ${BRAND_TOKENS.paper};`,
    `  --shixu-yellow: ${BRAND_TOKENS.yellow};`,
    `  --shixu-purple: ${BRAND_TOKENS.purple};`,
    `  --shixu-pink: ${BRAND_TOKENS.pink};`,
    `  --shixu-border-width: ${BRAND_TOKENS.borderWidthPx}px;`,
    `  --shixu-radius: ${BRAND_TOKENS.radiusPx}px;`,
    `  --shixu-shadow-offset: ${BRAND_TOKENS.shadowOffsetPx}px;`,
  ];
  const motions = [
    `.skin-mascot:not([data-motion="idle"]) .skin-spark {\n  animation: skin-twinkle ${SKIN_MOTION_TOKENS.twinkle.durationMs / 1000}s ${SKIN_MOTION_TOKENS.twinkle.timing} infinite ${SKIN_MOTION_TOKENS.twinkle.direction};\n}`,
    ...["bounce", "wiggle", "spin", "float"].map((name) => {
      const spec = SKIN_MOTION_TOKENS[name];
      const origin = spec.transformOrigin
        ? `\n  transform-origin: ${spec.transformOrigin};`
        : "";
      return `.skin-mascot[data-motion="${name}"] .skin-body {\n  animation: skin-${name} ${spec.durationMs / 1000}s ${spec.timing} infinite;${origin}\n}`;
    }),
    ...["bounce", "wiggle", "spin", "float", "twinkle"].map((name) =>
      renderKeyframes(name, SKIN_MOTION_TOKENS[name], "px"),
    ),
  ];
  const deadlines = Object.entries(DEADLINE_TONES).map(
    ([urgency, tone]) =>
      `.ddl-item[data-urgency="${urgency}"] { --deadline-tone: ${tone}; }`,
  );
  return [
    "/* Generated from packages/design-tokens. */",
    `:root {\n${rootVars.join("\n")}\n}`,
    renderPaletteRules(),
    deadlines.join("\n"),
    motions.join("\n"),
    "",
  ].join("\n\n");
}

export function generateWechatWxss() {
  const motions = [
    `.skin-mascot.skin-interacting .skin-spark {\n  animation: skin-twinkle ${SKIN_MOTION_TOKENS.twinkle.durationMs / 1000}s ${SKIN_MOTION_TOKENS.twinkle.timing} infinite ${SKIN_MOTION_TOKENS.twinkle.direction};\n}`,
    ...["bounce", "wiggle", "spin", "float"].map((name) => {
      const spec = SKIN_MOTION_TOKENS[name];
      const origin = spec.transformOrigin
        ? `\n  transform-origin: ${spec.transformOrigin};`
        : "";
      return `.skin-body.skin-motion-${name} {\n  animation: skin-${name} ${spec.durationMs / 1000}s ${spec.timing} infinite;${origin}\n}`;
    }),
    ...["bounce", "wiggle", "spin", "float", "twinkle"].map((name) =>
      renderKeyframes(name, SKIN_MOTION_TOKENS[name], "rpx"),
    ),
  ];
  const titleDecls = Object.entries(HERO_HEADING_TOKENS.title)
    .map(
      ([k, v]) =>
        `  ${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}: ${pxToRpx(v)};`,
    )
    .join("\n");
  const highlightDecls = Object.entries(HERO_HEADING_TOKENS.highlight)
    .map(
      ([k, v]) =>
        `  ${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}: ${pxToRpx(v)};`,
    )
    .join("\n");
  const visuals = [
    `.page .world .world-title {\n${titleDecls}\n}`,
    `.page .world .hero-highlight {\n${highlightDecls}\n}`,
  ].join("\n");
  const deadlines = Object.entries(DEADLINE_TONES)
    .map(([urgency, tone]) => `.ddl-item.tone-${urgency} { --deadline-tone: ${tone}; }`)
    .join("\n");
  return [
    "/* Generated from packages/design-tokens (no regex CSS parsing). */",
    motions.join("\n"),
    visuals,
    renderPaletteRules(),
    deadlines,
    "",
  ].join("\n\n");
}

export function generateWechatMotions() {
  const out = {};
  for (const name of ["bounce", "wiggle", "spin", "float"]) {
    const spec = SKIN_MOTION_TOKENS[name];
    out[name] = {
      duration: spec.durationMs,
      frames: spec.frames.map((frame) => ({
        at: frame.at,
        commands: frame.commands.map((cmd) => [...cmd]),
      })),
    };
  }
  return out;
}
