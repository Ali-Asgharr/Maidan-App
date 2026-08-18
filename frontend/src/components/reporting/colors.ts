// A restrained, reused-everywhere quartet — same facility/sport keeps the
// same color across every chart in a dashboard instead of Recharts'
// default rainbow palette. Cool tones only (blue, teal, mint, green), all
// from DESIGN_SYSTEM.md's sanctioned chart colors: amber is reserved for
// warning/liability contexts and must never appear as a neutral chart
// series. The second slot is teal rather than a second blue shade — two
// blue tints read as near-identical next to each other in a stacked chart.
export const SERIES_COLORS = ['#185FA5', '#1F7A7A', '#5DCAA5', '#3B6D11'];

export function colorForIndex(i: number): string {
  return SERIES_COLORS[i % SERIES_COLORS.length];
}

// Light -> dark stop pairs for the same four series colors, for charts that
// use a subtle top-to-bottom gradient fill instead of a flat color per
// series (e.g. FacilityShareChart's stacked bars).
export const SERIES_GRADIENT_STOPS: [string, string][] = [
  ['#4E9FE0', '#185FA5'],
  ['#6DA9A9', '#1F7A7A'],
  ['#86DFC0', '#5DCAA5'],
  ['#7FB35A', '#3B6D11'],
];

export function gradientStopsForIndex(i: number): [string, string] {
  return SERIES_GRADIENT_STOPS[i % SERIES_GRADIENT_STOPS.length];
}

// Card networks are a genuine CATEGORY — three unrelated values, no order
// between them — so distinct hues are the right encoding here (unlike card
// tier, which is a ladder and would need a single-hue ramp).
//
// Hues are spread across the wheel, not picked for prettiness. The first
// attempt used blue / teal / green, which are adjacent: at badge size, teal on
// a 10% tint was indistinguishable from the blue beside it. Blue, burnt orange
// and green sit far enough apart to survive both a small swatch and a
// colour-blind reader, and burnt orange doubles as a nod to Mastercard's own
// livery. It no longer risks reading as an error state, because the BIN table
// carries no red trend badges any more.
//
// Tints are 14% rather than 10% and text is the full-strength hue, so the pill
// keeps its identity against the card's off-white background.
// `null` covers the handful of BINs whose name states no network at all.
const NETWORK_STYLES: Record<string, { dot: string; text: string; bg: string }> = {
  Visa: { dot: '#185FA5', text: 'text-[#154E86]', bg: 'bg-[#185FA5]/14' },
  Mastercard: { dot: '#C2410C', text: 'text-[#9A3412]', bg: 'bg-[#C2410C]/14' },
  UnionPay: { dot: '#3B6D11', text: 'text-[#31590E]', bg: 'bg-[#3B6D11]/14' },
};

const NETWORK_FALLBACK = { dot: '#8A9099', text: 'text-ink-muted', bg: 'bg-ink/[0.06]' };

export function networkStyle(network: string | null) {
  return (network && NETWORK_STYLES[network]) || NETWORK_FALLBACK;
}
