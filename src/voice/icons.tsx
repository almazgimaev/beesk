// Original glyphs drawn for Beesk from plain geometry (capsule, arc, bars, square). MIT, same as the repository.
// They replace the three icons the earlier handsfree plugin had copied from an unlicensed project.
import type { SVGProps } from "react";

const base: SVGProps<SVGSVGElement> = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
};

/** A microphone capsule on a stand; a slash through it when the microphone is muted. */
export function MicIcon({ slashed = false }: { slashed?: boolean }) {
  return (
    <svg {...base}>
      <rect x="9" y="3.5" width="6" height="10" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
      <path d="M12 18v2.5" />
      {slashed ? <path d="M4.5 4.5l15 15" /> : null}
    </svg>
  );
}

/** A filled rounded square: end the call. */
export function StopIcon() {
  return (
    <svg {...base}>
      <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  );
}

/** Four rounded bars of uneven height and spacing, rising then falling: start a call, and the live activity mark. */
export function WaveformIcon() {
  return (
    <svg {...base}>
      <path d="M5 12.5v-1M9.5 15.5v-7M14 19v-14M18.5 14v-4" />
    </svg>
  );
}
