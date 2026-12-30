import { useId } from "react";

/** Decorative ink wash. Keep the heading readable across theme presets. */
export default function StudioLandscape() {
  const fade = useId();
  const mask = useId();
  return (
    <svg aria-hidden="true" viewBox="0 0 320 120" preserveAspectRatio="xMaxYMax meet"
      className="pointer-events-none absolute -z-10 inset-y-0 right-0 h-full w-1/2 text-text-tertiary">
      <defs>
        <linearGradient id={fade}>
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".75" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity=".45" />
        </linearGradient>
        <mask id={mask}><rect width="320" height="120" fill={`url(#${fade})`} /></mask>
      </defs>
      <g mask={`url(#${mask})`} fill="currentColor">
        <circle cx="238" cy="39" r="15" opacity=".26" className="text-warning-text" />
        <path opacity=".09" d="M0 86 53 54 80 68 107 48 116 51 159 29 174 43 183 41 211 61 228 68 262 54 279 56 304 31 320 40V91H0Z" />
        <path opacity=".12" d="M0 88 42 72 55 75 90 59 121 77 138 73 160 81 184 65 198 68 218 79 247 71 256 63 276 61 320 39V98H0Z" />
        <path opacity=".14" d="M0 107 22 92 54 97 95 84 136 97 180 94 212 101 246 85 263 87 281 74 292 76 320 61V110H0Z" />
        <path fill="none" stroke="currentColor" opacity=".65" d="M139 32q4-2 7 2 2-4 7-5m8-7q4-1 6 2 1-4 6-5m8 14q3-1 5 2 1-3 5-4" />
        <path stroke="currentColor" opacity=".25" d="M97 113h102m23 1h38m9-12h42M36 87h96m64 4h51" />
        <path className="stroke-surface-primary" opacity=".85" d="M75 94h91m29-9h37m-64 17h86m-23 4h64m-14-15h39" />
      </g>
    </svg>
  );
}
