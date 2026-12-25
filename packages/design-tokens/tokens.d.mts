export interface CardColorPair {
  readonly accent: string;
  readonly paper: string;
}

export interface MotionFrame {
  readonly at: number;
  readonly opacity?: number;
  readonly commands: readonly (readonly [string, ...number[]])[];
}

export interface MotionSpec {
  readonly durationMs: number;
  readonly timing: string;
  readonly direction?: string;
  readonly transformOrigin?: string;
  readonly frames: readonly MotionFrame[];
}

export const BRAND_TOKENS: {
  readonly ink: string;
  readonly inkSoft: string;
  readonly paper: string;
  readonly yellow: string;
  readonly purple: string;
  readonly pink: string;
  readonly borderWidthPx: number;
  readonly radiusPx: number;
  readonly shadowOffsetPx: number;
};

export const CARD_PALETTE: {
  readonly kind: Readonly<Record<string, CardColorPair>>;
  readonly urgency: Readonly<Record<string, CardColorPair>>;
};

export const DEADLINE_TONES: Readonly<Record<string, string>>;
export const HERO_HEADING_TOKENS: {
  readonly title: Readonly<Record<string, string | number>>;
  readonly highlight: Readonly<Record<string, string | number>>;
};
export const SKIN_MOTION_TOKENS: Readonly<Record<string, MotionSpec>>;
