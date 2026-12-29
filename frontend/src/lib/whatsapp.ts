/** wa.me link for a Sri Lankan or international number. */
export function whatsappLink(phone?: string | null, text?: string): string | null {
  const d = (phone ?? '').replace(/\D/g, '');
  if (d.length < 9) return null;
  const intl = d.startsWith('94') ? d : d.startsWith('0') ? `94${d.slice(1)}` : d.length === 9 ? `94${d}` : d;
  return `https://wa.me/${intl}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}
