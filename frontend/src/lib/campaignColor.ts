/** Campaign colours: a saved hex colour, or a stable palette colour chosen from the campaign id. */
const PALETTE = ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#db2777', '#0891b2', '#dc2626', '#4f46e5', '#65a30d', '#0d9488'];
const HEX = /^#[0-9a-f]{6}$/i;

export function campaignColor(c: { id: number; color?: string | null }): string {
  return c.color && HEX.test(c.color) ? c.color : PALETTE[Math.abs(c.id) % PALETTE.length]!;
}

/** Table row look for a record that belongs to a campaign: light tint and a solid left edge. */
export function campaignRowStyle(color: string) {
  return { backgroundColor: tint(color, 0.07), boxShadow: `inset 3px 0 0 ${color}` };
}

/** The colour at a given opacity (0–1), as an 8-digit hex usable in light and dark themes. */
export function tint(hex: string, alpha: number): string {
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255).toString(16).padStart(2, '0');
  return `${HEX.test(hex) ? hex : PALETTE[0]}${a}`;
}
