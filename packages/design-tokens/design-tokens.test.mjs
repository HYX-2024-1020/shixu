import test from "node:test";
import assert from "node:assert/strict";
import {
  BRAND_TOKENS,
  CARD_PALETTE,
  DEADLINE_TONES,
  generateWebCss,
  generateWechatMotions,
  generateWechatWxss,
} from "./index.mjs";

test("design-tokens generates valid Web CSS, WeChat WXSS (2rpx scale, zero @import) and motion frames", () => {
  assert.equal(BRAND_TOKENS.yellow, "#ffd43b");
  assert.equal(CARD_PALETTE.kind.task.accent, "#ffda32");
  assert.equal(DEADLINE_TONES.urgent, "#ffc9c9");

  const webCss = generateWebCss();
  assert.match(webCss, /--shixu-yellow:\s*#ffd43b;/);
  assert.match(webCss, /\.kind-task\s*\{/);
  assert.match(webCss, /\.ddl-item\[data-urgency="urgent"\]/);
  assert.match(webCss, /translateY\(-16px\)/);

  const wxss = generateWechatWxss();
  assert.equal(/@import\b/.test(wxss), false);
  assert.match(wxss, /\.skin-body\.skin-motion-bounce/);
  assert.match(wxss, /\.ddl-item\.tone-urgent\s*\{\s*--deadline-tone:\s*#ffc9c9;\s*\}/);
  assert.match(wxss, /translateY\(-32rpx\)/);
  assert.match(wxss, /box-shadow:\s*10rpx 10rpx #111;/);

  const motions = generateWechatMotions();
  assert.deepEqual(Object.keys(motions), ["bounce", "wiggle", "spin", "float"]);
  assert.equal(motions.bounce.duration, 550);
  assert.deepEqual(motions.bounce.frames[1], {
    at: 50,
    commands: [
      ["translateY", -16],
      ["scale", 0.96, 1.04],
    ],
  });
  assert.equal(motions.spin.duration, 1400);
});
