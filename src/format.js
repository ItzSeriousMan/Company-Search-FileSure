/**
 * Formatting, CIN parsing, and safe HTML highlighting helpers for FileSure.
 */

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

const STATE_CODE_NAMES = {
  DL: 'Delhi',
  GJ: 'Gujarat',
  KA: 'Karnataka',
  KL: 'Kerala',
  MH: 'Maharashtra',
  RJ: 'Rajasthan',
  TN: 'Tamil Nadu',
  TG: 'Telangana',
  UP: 'Uttar Pradesh',
  WB: 'West Bengal'
};

/**
 * Format an integer INR amount using the Indian numbering system (e.g. ₹1,42,00,000).
 */
export function formatInrExact(amount) {
  if (!Number.isFinite(amount)) return '—';
  return '₹' + Math.round(amount).toLocaleString('en-IN');
}

/**
 * Format an INR amount concisely in Crores or Lakhs (e.g. ₹1.42 Cr, ₹15.00 L).
 */
export function formatInrCompact(amount) {
  if (!Number.isFinite(amount)) return '—';
  if (amount >= 10000000) {
    const cr = amount / 10000000;
    return `₹${cr.toFixed(2)} Cr`;
  }
  if (amount >= 100000) {
    const lakhs = amount / 100000;
    return `₹${lakhs.toFixed(lakhs >= 10 ? 1 : 2)} L`;
  }
  return formatInrExact(amount);
}

/**
 * Format ISO date YYYY-MM-DD into "22 Jul 2023".
 */
export function formatDate(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '—';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  if (!year || monthIdx < 0 || monthIdx > 11 || !day) return isoDate;
  return `${String(day).padStart(2, '0')} ${MONTH_SHORT[monthIdx]} ${year}`;
}

/**
 * Compute years since incorporation relative to reference date.
 */
export function formatTenure(isoDate, now = new Date()) {
  if (!isoDate) return '';
  const inc = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(inc.getTime())) return '';
  let years = now.getFullYear() - inc.getFullYear();
  const mDiff = now.getMonth() - inc.getMonth();
  if (mDiff < 0 || (mDiff === 0 && now.getDate() < inc.getDate())) {
    years -= 1;
  }
  if (years < 1) return '< 1 yr';
  return `${years} yr${years === 1 ? '' : 's'}`;
}

/**
 * Parse a 21-character Indian CIN into its structured components.
 * Format: [L|U] + [5-digit NIC] + [2-letter state] + [4-digit year] + [PTC|PLC] + [6-digit reg no]
 */
export function parseCin(cin) {
  if (!cin || cin.length !== 21) return null;
  const listing = cin[0] === 'L' ? 'Listed' : cin[0] === 'U' ? 'Unlisted' : cin[0];
  const nicCode = cin.slice(1, 6);
  const stateCode = cin.slice(6, 8);
  const year = cin.slice(8, 12);
  const companyTypeCode = cin.slice(12, 15);
  const regNumber = cin.slice(15, 21);

  const companyType =
    companyTypeCode === 'PTC'
      ? 'Private Limited (PTC)'
      : companyTypeCode === 'PLC'
      ? 'Public Limited (PLC)'
      : companyTypeCode;

  return {
    listing,
    nicCode,
    stateCode,
    stateName: STATE_CODE_NAMES[stateCode] || stateCode,
    year,
    companyTypeCode,
    companyType,
    regNumber
  };
}

export function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Highlight matched terms/substrings safely inside text, returning an HTML string.
 * Avoids highlighting short 1-char noise and never double-wraps overlapping ranges.
 */
export function highlightText(text, terms) {
  if (!text) return '';
  if (!terms || terms.length === 0) return escapeHtml(text);

  const lower = text.toLowerCase();
  const ranges = [];

  for (const rawTerm of terms) {
    const term = String(rawTerm || '').trim().toLowerCase();
    if (term.length < 2) continue;
    let startIdx = 0;
    while (startIdx < lower.length) {
      const idx = lower.indexOf(term, startIdx);
      if (idx === -1) break;
      ranges.push([idx, idx + term.length]);
      startIdx = idx + term.length;
    }
  }

  if (ranges.length === 0) return escapeHtml(text);

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const [s, e] = ranges[i];
    const prev = merged[merged.length - 1];
    if (s <= prev[1]) {
      prev[1] = Math.max(prev[1], e);
    } else {
      merged.push([s, e]);
    }
  }

  let html = '';
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) html += escapeHtml(text.slice(cursor, s));
    html += `<mark class="hl">${escapeHtml(text.slice(s, e))}</mark>`;
    cursor = e;
  }
  if (cursor < text.length) html += escapeHtml(text.slice(cursor));
  return html;
}
