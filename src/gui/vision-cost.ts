/**
 * Vision-token cost model — the baseline the text-first skeleton is compared against.
 *
 * A computer-use agent that works from screenshots pays an image-token cost for EACH screen
 * it looks at. For Claude's vision models the documented estimate is tokens ≈ (W × H) / 750
 * (Anthropic API docs, "Vision"), so a full 1080p screenshot (1920×1080) is ≈ 2,765 tokens.
 * That is the modelled anchor; it is kept separate from the MEASURED skeleton token counts
 * so the two are never conflated (see scripts/impact-gui.ts).
 */

/** Anthropic's documented image-token estimate: (width*height)/750. */
export function screenshotTokens(width = 1920, height = 1080): number {
  return Math.ceil((width * height) / 750);
}

/** A full-HD (1080p) screenshot in tokens, the headline comparison figure (~2,765). */
export const SCREENSHOT_TOKENS_1080P = screenshotTokens(1920, 1080);

/** Basis string surfaced in output so the modelled side is auditable. */
export const SCREENSHOT_BASIS =
  "1920x1080 screenshot at (W*H)/750 tokens (Anthropic vision docs) = " +
  SCREENSHOT_TOKENS_1080P +
  " tokens/screenshot";
