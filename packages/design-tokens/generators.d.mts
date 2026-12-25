export interface NativeMotionSpec {
  duration: number;
  frames: { at: number; commands: [string, ...number[]][] }[];
}

export function generateWebCss(): string;
export function generateWechatWxss(): string;
export function generateWechatMotions(): Record<
  "bounce" | "wiggle" | "spin" | "float",
  NativeMotionSpec
>;
