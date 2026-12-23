import { COMPANIES } from './data.js';
import { buildSearchIndex, searchCompanies } from './search.js';
import {
  escapeHtml,
  formatDate,
  formatInrCompact,
  formatInrExact,
  formatTenure,
  highlightText,
  parseCin
} from './format.js';

const PAGE_SIZE = 25;
const ALL_STATES = Array.from(new Set(COMPANIES.map((c) => c.state))).sort();
const STATUS_ORDER = ['Active', 'Amalgamated', 'Strike Off', 'Under Liquidation'];

const STATUS_STYLE = {
  Active: { cls: 'status-active', dot: 'dot-active' },
  Amalgamated: { cls: 'status-amalgamated', dot: 'dot-amalgamated' },
  'Strike Off': { cls: 'status-strike', dot: 'dot-strike' },
  'Under Liquidation': { cls: 'status-liquidation', dot: 'dot-liquidation' }
};

const searchIndex = buildSearchIndex(COMPANIES);

const state = {
  query: '',
  stateFilter: 'All',
  statusFilter: 'All',
  sort: 'relevance',
  page: 1,
  activeCompany: null
};

// DOM references
const els = {
  brandHome: document.getElementById('brandHome'),
  searchForm: document.getElementById('searchForm'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  kbdHint: document.getElementById('kbdHint'),
  longQueryBanner: document.getElementById('longQueryBanner'),
  longQueryMsg: document.getElementById('longQueryMsg'),
  trimQueryBtn: document.getElementById('trimQueryBtn'),
  statusPills: document.getElementById('statusPills'),
  stateSelect: document.getElementById('stateSelect'),
  sortSelect: document.getElementById('sortSelect'),
  activeFilters: document.getElementById('activeFilters'),
  resultsSummary: document.getElementById('resultsSummary'),
  disambiguateHint: document.getElementById('disambiguateHint'),
  resultsList: document.getElementById('resultsList'),
  emptyState: document.getElementById('emptyState'),
  paginationBar: document.getElementById('paginationBar'),
  detailBackdrop: document.getElementById('detailBackdrop'),
  detailModal: document.getElementById('detailModal'),
  modalCompanyName: document.getElementById('modalCompanyName'),
  modalBody: document.getElementById('modalBody'),
  modalCloseBtn: document.getElementById('modalCloseBtn'),
  modalDoneBtn: document.getElementById('modalDoneBtn'),
  modalCopySummaryBtn: document.getElementById('modalCopySummaryBtn'),
  toast: document.getElementById('toast')
};

let toastTimer = null;

function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function hydrateFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const q = params.get('q') || '';
  const st = params.get('state') || 'All';
  const status = params.get('status') || 'All';
  const sort = params.get('sort') || 'relevance';

  state.query = q;
  state.stateFilter = ALL_STATES.includes(st) ? st : 'All';
  state.statusFilter = STATUS_ORDER.includes(status) ? status : 'All';
  state.sort = ['relevance', 'name_asc', 'newest', 'oldest', 'capital_desc'].includes(sort)
    ? sort
    : 'relevance';

  els.searchInput.value = state.query;
  els.sortSelect.value = state.sort;
}

function syncUrl() {
  const params = new URLSearchParams();
  if (state.query.trim()) params.set('q', state.query.trim().slice(0, 200));
  if (state.stateFilter !== 'All') params.set('state', state.stateFilter);
  if (state.statusFilter !== 'All') params.set('status', state.statusFilter);
  if (state.sort !== 'relevance') params.set('sort', state.sort);

  const qs = params.toString();
  const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, '', nextUrl);
}

function renderStatusPills(facets) {
  const pills = [
    { key: 'All', label: 'All', count: facets.statusAllCount, dot: '' },
    ...STATUS_ORDER.map((s) => ({
      key: s,
      label: s,
      count: facets.statusCounts[s] || 0,
      dot: STATUS_STYLE[s].dot
    }))
  ];

  els.statusPills.innerHTML = pills
    .map((p) => {
      const pressed = state.statusFilter === p.key ? 'true' : 'false';
      const dotHtml = p.dot ? `<span class="pill-dot ${p.dot}" aria-hidden="true"></span>` : '';
      return `
        <button
          type="button"
          class="status-pill"
          data-status="${escapeHtml(p.key)}"
          aria-pressed="${pressed}"
        >
          ${dotHtml}
          <span>${escapeHtml(p.label)}</span>
          <span class="pill-count">${p.count}</span>
        </button>
      `;
    })
    .join('');
}

function renderStateSelect(facets) {
  const current = state.stateFilter;
  const options = [
    `<option value="All">All States (${facets.stateAllCount})</option>`,
    ...ALL_STATES.map((st) => {
      const count = facets.stateCounts[st] || 0;
      return `<option value="${escapeHtml(st)}">${escapeHtml(st)} (${count})</option>`;
    })
  ];
  els.stateSelect.innerHTML = options.join('');
  els.stateSelect.value = current;
}

function renderActiveFilters() {
  const chips = [];
  if (state.stateFilter !== 'All') {
    chips.push(`
      <span class="active-filter-chip">
        <span>State: ${escapeHtml(state.stateFilter)}</span>
        <button type="button" data-clear="state" aria-label="Remove state filter">&times;</button>
      </span>
    `);
  }
  if (state.statusFilter !== 'All') {
    chips.push(`
      <span class="active-filter-chip">
        <span>Status: ${escapeHtml(state.statusFilter)}</span>
        <button type="button" data-clear="status" aria-label="Remove status filter">&times;</button>
      </span>
    `);
  }

  if (chips.length === 0) {
    els.activeFilters.hidden = true;
    els.activeFilters.innerHTML = '';
    return;
  }

  els.activeFilters.hidden = false;
  els.activeFilters.innerHTML = `
    ${chips.join('')}
    <button type="button" class="text-link-btn" id="resetAllFiltersBtn">Reset filters</button>
  `;
}

function renderLongQueryBanner(meta) {
  if (!meta.isLongQuery) {
    els.longQueryBanner.hidden = true;
    return;
  }
  els.longQueryBanner.hidden = false;
  if (meta.usedLongQueryExtraction) {
    els.longQueryMsg.textContent = `Long query (${meta.originalLength} chars) — matched key corporate terms found in your text.`;
  } else {
    els.longQueryMsg.textContent = `Long query (${meta.originalLength} chars) — for best results, enter just the company name or 21-character CIN.`;
  }
}

function hasDuplicateNames(resultsSlice) {
  const counts = new Map();
  for (const r of resultsSlice) {
    const key = r.company.name.toLowerCase();
    const next = (counts.get(key) || 0) + 1;
    if (next > 1) return true;
    counts.set(key, next);
  }
  return false;
}

function renderSummary(data, pageSlice) {
  const total = data.results.length;
  const trimmedQ = state.query.trim();
  const displayQ = trimmedQ.length > 48 ? `${trimmedQ.slice(0, 48)}…` : trimmedQ;

  if (total === 0) {
    els.resultsSummary.innerHTML = trimmedQ
      ? `<strong>0 results</strong> for “${escapeHtml(displayQ)}”`
      : `<strong>0 companies</strong> match these filters`;
    els.disambiguateHint.hidden = true;
    return;
  }

  const start = (state.page - 1) * PAGE_SIZE + 1;
  const end = start + pageSlice.length - 1;
  const rangeStr = total > PAGE_SIZE ? `Showing ${start}–${end} of ` : 'Showing ';

  const parts = [];
  if (state.stateFilter !== 'All') parts.push(state.stateFilter);
  if (state.statusFilter !== 'All') parts.push(state.statusFilter);
  const scopeStr = parts.length ? ` in <strong>${escapeHtml(parts.join(' · '))}</strong>` : '';

  if (trimmedQ) {
    els.resultsSummary.innerHTML = `${rangeStr}<strong>${total} ${total === 1 ? 'company' : 'companies'}</strong> matching “${escapeHtml(displayQ)}”${scopeStr}`;
  } else {
    els.resultsSummary.innerHTML = `${rangeStr}<strong>${total} ${total === 1 ? 'company' : 'companies'}</strong>${scopeStr}`;
  }

  els.disambiguateHint.hidden = !(!data.meta.isEmptyQuery && total > 1 && hasDuplicateNames(pageSlice));
}

function renderResultsList(pageSlice, isEmptyQuery) {
  if (pageSlice.length === 0) {
    els.resultsList.innerHTML = '';
    return;
  }

  els.resultsList.innerHTML = pageSlice
    .map((item) => {
      const c = item.company;
      const st = STATUS_STYLE[c.status] || { cls: 'status-active', dot: 'dot-active' };
      const nameHtml = highlightText(c.name, item.matchedNameTerms);
      const cinHtml = highlightText(c.cin, item.matchedCin);
      const isOldMatch =
        item.matchType === 'old_name' ||
        item.matchType === 'exact_old_name' ||
        item.matchType === 'fuzzy_old_name';

      const oldNameHtml = c.oldName
        ? `
          <div class="old-name-row ${isOldMatch ? 'matched-old' : ''}">
            <span class="old-name-label">Formerly</span>
            <span>${highlightText(c.oldName, item.matchedOldTerms)}</span>
          </div>
        `
        : '';

      const matchBadgeHtml =
        !isEmptyQuery && item.matchLabel && item.matchType !== 'name'
          ? `<span class="match-badge">${escapeHtml(item.matchLabel)}</span>`
          : '';

      return `
        <li
          class="company-card"
          data-cin="${escapeHtml(c.cin)}"
        >
          <div class="card-top">
            <div class="card-title-block">
              <h3 class="company-name">
                <button type="button" class="company-name-btn" data-open-cin="${escapeHtml(c.cin)}">${nameHtml}</button>
              </h3>
              ${oldNameHtml}
            </div>
            <div class="card-badges">
              ${matchBadgeHtml}
              <span class="status-badge ${st.cls}">
                <span class="pill-dot ${st.dot}" aria-hidden="true"></span>
                <span>${escapeHtml(c.status)}</span>
              </span>
            </div>
          </div>

          <div class="card-meta-grid">
            <div class="meta-cell meta-cell-cin">
              <span class="meta-label">CIN / Company No.</span>
              <div class="cin-row">
                <span class="cin-code">${cinHtml}</span>
                <button
                  type="button"
                  class="copy-cin-btn"
                  data-copy-cin="${escapeHtml(c.cin)}"
                  aria-label="Copy CIN ${escapeHtml(c.cin)}"
                  title="Copy CIN"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                  </svg>
                </button>
              </div>
            </div>

            <div class="meta-cell">
              <span class="meta-label">State (RoC)</span>
              <span class="meta-value">${escapeHtml(c.state)}</span>
            </div>

            <div class="meta-cell">
              <span class="meta-label">Incorporated</span>
              <span class="meta-value">${escapeHtml(formatDate(c.incorporated))}</span>
              <span class="meta-sub">${escapeHtml(formatTenure(c.incorporated))} old</span>
            </div>

            <div class="meta-cell">
              <span class="meta-label">Paid-up Capital</span>
              <span class="meta-value">${escapeHtml(formatInrCompact(c.capital))}</span>
              <span class="meta-sub">${escapeHtml(formatInrExact(c.capital))}</span>
            </div>
          </div>
        </li>
      `;
    })
    .join('');
}

function renderEmptyState(data) {
  if (data.results.length > 0) {
    els.emptyState.hidden = true;
    els.emptyState.innerHTML = '';
    return;
  }

  const trimmedQ = state.query.trim();
  const displayQ = trimmedQ.length > 60 ? `${trimmedQ.slice(0, 60)}…` : trimmedQ;
  const hasFilters = state.stateFilter !== 'All' || state.statusFilter !== 'All';
  const hiddenByFilters = hasFilters && data.totalQueryMatches > 0;

  let title = 'No matching companies found';
  let desc = '';

  if (hiddenByFilters && trimmedQ) {
    title = `No matches for “${escapeHtml(displayQ)}” with current filters`;
    desc = `However, <strong>${data.totalQueryMatches}</strong> matching ${data.totalQueryMatches === 1 ? 'company exists' : 'companies exist'} when State and Status filters are cleared.`;
  } else if (hiddenByFilters) {
    title = 'No companies match this State and Status combination';
    desc = `There are <strong>${data.totalQueryMatches}</strong> companies across other states or statuses.`;
  } else if (data.meta.isLongQuery) {
    title = 'No company matched your long search';
    desc = `Your input is ${data.meta.originalLength} characters long. Try searching with just the core company name or the 21-character CIN.`;
  } else if (trimmedQ) {
    title = `No companies matched “${escapeHtml(displayQ)}”`;
    desc = 'We checked current names, former names, abbreviations, spelling variations, and CINs.';
  }

  const recoveryBtns = [];
  if (hasFilters) {
    const label = hiddenByFilters
      ? `Clear filters (show ${data.totalQueryMatches} match${data.totalQueryMatches === 1 ? '' : 'es'})`
      : 'Clear State & Status filters';
    recoveryBtns.push(`<button type="button" class="btn-primary" id="emptyClearFiltersBtn">${label}</button>`);
  }
  if (trimmedQ) {
    recoveryBtns.push(`<button type="button" class="btn-secondary" id="emptyResetSearchBtn">Clear search</button>`);
  }

  const suggestionsHtml =
    data.suggestions.length > 0
      ? `
        <div class="suggestions-row">
          <span class="suggestions-label">Did you mean:</span>
          ${data.suggestions
            .map(
              (s) =>
                `<button type="button" class="suggestion-pill" data-suggest="${escapeHtml(s)}">${escapeHtml(s)}</button>`
            )
            .join('')}
        </div>
      `
      : '';

  els.emptyState.hidden = false;
  els.emptyState.innerHTML = `
    <div class="empty-icon" aria-hidden="true">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="11" cy="11" r="8"/>
        <line x1="21" y1="21" x2="16.65" y2="16.65"/>
        <line x1="8" y1="11" x2="14" y2="11"/>
      </svg>
    </div>
    <h2 class="empty-title">${title}</h2>
    <p class="empty-desc">${desc}</p>
    ${recoveryBtns.length ? `<div class="empty-recovery-actions">${recoveryBtns.join('')}</div>` : ''}
    ${suggestionsHtml}
    <div class="tips-box">
      <p class="tips-heading">What to try next</p>
      <ul class="tips-list">
        <li>Search with fewer words or drop legal suffixes like <strong>Private Limited</strong> or <strong>(India)</strong>.</li>
        <li>Try a <strong>former company name</strong> (e.g. <button type="button" class="text-link-btn" data-suggest="Everline Foods">Everline Foods</button>) or a <strong>21-character CIN</strong> (e.g. <button type="button" class="text-link-btn" data-suggest="U63241UP2023PTC100000">U63241UP2023PTC100000</button>).</li>
        <li>Verify spelling or filter directly by <strong>State</strong> and <strong>Status</strong> with an empty search box.</li>
      </ul>
    </div>
  `;
}

function renderPagination(total) {
  const totalPages = Math.ceil(total / PAGE_SIZE);
  if (totalPages <= 1) {
    els.paginationBar.hidden = true;
    els.paginationBar.innerHTML = '';
    return;
  }

  els.paginationBar.hidden = false;
  els.paginationBar.innerHTML = `
    <span class="page-info">Page <strong>${state.page}</strong> of <strong>${totalPages}</strong> (${total} companies)</span>
    <div class="page-buttons">
      <button type="button" class="page-btn" id="prevPageBtn" ${state.page <= 1 ? 'disabled' : ''}>Previous</button>
      <button type="button" class="page-btn" id="nextPageBtn" ${state.page >= totalPages ? 'disabled' : ''}>Next</button>
    </div>
  `;
}

function render() {
  const hasQuery = state.query.trim().length > 0;
  els.clearSearchBtn.hidden = !hasQuery;
  els.kbdHint.hidden = hasQuery;

  const data = searchCompanies(searchIndex, {
    query: state.query,
    state: state.stateFilter,
    status: state.statusFilter,
    sort: state.sort
  });

  const totalPages = Math.max(1, Math.ceil(data.results.length / PAGE_SIZE));
  if (state.page > totalPages) state.page = 1;

  const startIdx = (state.page - 1) * PAGE_SIZE;
  const pageSlice = data.results.slice(startIdx, startIdx + PAGE_SIZE);

  renderStatusPills(data.facets);
  renderStateSelect(data.facets);
  renderActiveFilters();
  renderLongQueryBanner(data.meta);
  renderSummary(data, pageSlice);
  renderResultsList(pageSlice, data.meta.isEmptyQuery);
  renderEmptyState(data);
  renderPagination(data.results.length);
  syncUrl();
}

function openCompanyModal(cin) {
  const company = COMPANIES.find((c) => c.cin === cin);
  if (!company) return;

  state.activeCompany = company;
  const st = STATUS_STYLE[company.status] || { cls: 'status-active', dot: 'dot-active' };
  const parsedCin = parseCin(company.cin);

  els.modalCompanyName.textContent = company.name;
  els.modalBody.innerHTML = `
    <div class="detail-kv-grid">
      <div class="detail-box">
        <div class="detail-box-label">Registration Status</div>
        <div class="detail-box-value">
          <span class="status-badge ${st.cls}">
            <span class="pill-dot ${st.dot}" aria-hidden="true"></span>
            <span>${escapeHtml(company.status)}</span>
          </span>
        </div>
      </div>

      <div class="detail-box">
        <div class="detail-box-label">Registered State (RoC)</div>
        <div class="detail-box-value">${escapeHtml(company.state)}</div>
      </div>

      <div class="detail-box full">
        <div class="detail-box-label">Company Number (CIN)</div>
        <div class="cin-row">
          <span class="cin-code" style="font-size:0.95rem">${escapeHtml(company.cin)}</span>
          <button type="button" class="copy-cin-btn" data-copy-cin="${escapeHtml(company.cin)}" aria-label="Copy CIN">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
          </button>
        </div>
      </div>

      <div class="detail-box">
        <div class="detail-box-label">Date of Incorporation</div>
        <div class="detail-box-value">${escapeHtml(formatDate(company.incorporated))} <span style="font-weight:400;color:var(--ink-muted)">(${escapeHtml(formatTenure(company.incorporated))})</span></div>
      </div>

      <div class="detail-box">
        <div class="detail-box-label">Paid-up Capital</div>
        <div class="detail-box-value">${escapeHtml(formatInrExact(company.capital))} <span style="font-weight:400;color:var(--ink-muted)">(${escapeHtml(formatInrCompact(company.capital))})</span></div>
      </div>

      ${
        company.oldName
          ? `
        <div class="detail-box full">
          <div class="detail-box-label">Previous / Former Name</div>
          <div class="detail-box-value">${escapeHtml(company.oldName)}</div>
        </div>
      `
          : ''
      }
    </div>

    ${
      parsedCin
        ? `
      <div class="cin-breakdown">
        <div class="cin-breakdown-head">CIN Structure Breakdown</div>
        <div class="cin-parts">
          <div class="cin-part">
            <span class="cin-part-code">${escapeHtml(company.cin[0])}</span>
            <span class="cin-part-label">${escapeHtml(parsedCin.listing)} Company</span>
          </div>
          <div class="cin-part">
            <span class="cin-part-code">${escapeHtml(parsedCin.nicCode)}</span>
            <span class="cin-part-label">Industry NIC Code</span>
          </div>
          <div class="cin-part">
            <span class="cin-part-code">${escapeHtml(parsedCin.stateCode)}</span>
            <span class="cin-part-label">RoC ${escapeHtml(parsedCin.stateName)}</span>
          </div>
          <div class="cin-part">
            <span class="cin-part-code">${escapeHtml(parsedCin.year)}</span>
            <span class="cin-part-label">Incorporation Year</span>
          </div>
          <div class="cin-part">
            <span class="cin-part-code">${escapeHtml(parsedCin.companyTypeCode)}</span>
            <span class="cin-part-label">${escapeHtml(parsedCin.companyType)}</span>
          </div>
          <div class="cin-part">
            <span class="cin-part-code">${escapeHtml(parsedCin.regNumber)}</span>
            <span class="cin-part-label">Registration No.</span>
          </div>
        </div>
      </div>
    `
        : ''
    }
  `;

  els.detailBackdrop.hidden = false;
  document.body.style.overflow = 'hidden';
  els.detailModal.focus();
}

function closeCompanyModal() {
  els.detailBackdrop.hidden = true;
  document.body.style.overflow = '';
  state.activeCompany = null;
}

function resetAll() {
  state.query = '';
  state.stateFilter = 'All';
  state.statusFilter = 'All';
  state.sort = 'relevance';
  state.page = 1;
  els.searchInput.value = '';
  els.sortSelect.value = 'relevance';
  render();
}

// Event Wiring
els.searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
});

els.searchInput.addEventListener('input', () => {
  state.query = els.searchInput.value;
  state.page = 1;
  render();
});

els.clearSearchBtn.addEventListener('click', () => {
  state.query = '';
  state.page = 1;
  els.searchInput.value = '';
  els.searchInput.focus();
  render();
});

els.trimQueryBtn.addEventListener('click', () => {
  state.query = state.query.trim().slice(0, 60);
  state.page = 1;
  els.searchInput.value = state.query;
  els.searchInput.focus();
  render();
});

els.brandHome.addEventListener('click', (e) => {
  e.preventDefault();
  resetAll();
  els.searchInput.focus();
});

els.statusPills.addEventListener('click', (e) => {
  const pill = e.target.closest('[data-status]');
  if (!pill) return;
  const chosen = pill.dataset.status;
  state.statusFilter = state.statusFilter === chosen && chosen !== 'All' ? 'All' : chosen;
  state.page = 1;
  render();
});

els.stateSelect.addEventListener('change', () => {
  state.stateFilter = els.stateSelect.value;
  state.page = 1;
  render();
});

els.sortSelect.addEventListener('change', () => {
  state.sort = els.sortSelect.value;
  state.page = 1;
  render();
});

els.activeFilters.addEventListener('click', (e) => {
  const clearBtn = e.target.closest('[data-clear]');
  if (clearBtn) {
    if (clearBtn.dataset.clear === 'state') state.stateFilter = 'All';
    if (clearBtn.dataset.clear === 'status') state.statusFilter = 'All';
    state.page = 1;
    render();
    return;
  }
  if (e.target.closest('#resetAllFiltersBtn')) {
    state.stateFilter = 'All';
    state.statusFilter = 'All';
    state.page = 1;
    render();
  }
});

els.resultsList.addEventListener('click', async (e) => {
  const copyBtn = e.target.closest('[data-copy-cin]');
  if (copyBtn) {
    e.stopPropagation();
    const cin = copyBtn.dataset.copyCin;
    const ok = await copyText(cin);
    if (ok) {
      copyBtn.classList.add('copied');
      showToast(`Copied CIN ${cin}`);
      setTimeout(() => copyBtn.classList.remove('copied'), 1200);
    }
    return;
  }

  const openBtn = e.target.closest('[data-open-cin]');
  if (openBtn) {
    openCompanyModal(openBtn.dataset.openCin);
    return;
  }

  const card = e.target.closest('.company-card');
  if (card) {
    openCompanyModal(card.dataset.cin);
  }
});

els.emptyState.addEventListener('click', (e) => {
  if (e.target.closest('#emptyClearFiltersBtn')) {
    state.stateFilter = 'All';
    state.statusFilter = 'All';
    state.page = 1;
    render();
    return;
  }
  if (e.target.closest('#emptyResetSearchBtn')) {
    state.query = '';
    state.page = 1;
    els.searchInput.value = '';
    els.searchInput.focus();
    render();
    return;
  }
  const suggestBtn = e.target.closest('[data-suggest]');
  if (suggestBtn) {
    state.query = suggestBtn.dataset.suggest;
    state.page = 1;
    els.searchInput.value = state.query;
    els.searchInput.focus();
    render();
  }
});

els.paginationBar.addEventListener('click', (e) => {
  if (e.target.closest('#prevPageBtn') && state.page > 1) {
    state.page -= 1;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } else if (e.target.closest('#nextPageBtn')) {
    state.page += 1;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

els.modalCloseBtn.addEventListener('click', closeCompanyModal);
els.modalDoneBtn.addEventListener('click', closeCompanyModal);
els.detailBackdrop.addEventListener('click', (e) => {
  if (e.target === els.detailBackdrop) closeCompanyModal();
});

els.modalBody.addEventListener('click', async (e) => {
  const copyBtn = e.target.closest('[data-copy-cin]');
  if (!copyBtn) return;
  const cin = copyBtn.dataset.copyCin;
  if (await copyText(cin)) {
    copyBtn.classList.add('copied');
    showToast(`Copied CIN ${cin}`);
    setTimeout(() => copyBtn.classList.remove('copied'), 1200);
  }
});

els.modalCopySummaryBtn.addEventListener('click', async () => {
  const c = state.activeCompany;
  if (!c) return;
  const lines = [
    `Company: ${c.name}`,
    c.oldName ? `Formerly: ${c.oldName}` : null,
    `CIN: ${c.cin}`,
    `Status: ${c.status}`,
    `State (RoC): ${c.state}`,
    `Incorporated: ${formatDate(c.incorporated)}`,
    `Paid-up Capital: ${formatInrExact(c.capital)} (${formatInrCompact(c.capital)})`
  ].filter(Boolean);
  if (await copyText(lines.join('\n'))) {
    showToast('Company summary copied to clipboard');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!els.detailBackdrop.hidden) {
      closeCompanyModal();
      return;
    }
    if (document.activeElement === els.searchInput && state.query) {
      state.query = '';
      state.page = 1;
      els.searchInput.value = '';
      render();
    }
    return;
  }

  if (
    e.key === '/' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    els.detailBackdrop.hidden &&
    !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
  ) {
    e.preventDefault();
    els.searchInput.focus();
  }
});

hydrateFromUrl();
render();
