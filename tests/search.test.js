import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPANIES } from '../src/data.js';
import { buildSearchIndex, searchCompanies } from '../src/search.js';
import {
  formatDate,
  formatInrCompact,
  formatInrExact,
  highlightText,
  parseCin
} from '../src/format.js';

const index = buildSearchIndex(COMPANIES);

test('dataset loads all 600 companies', () => {
  assert.equal(COMPANIES.length, 600);
});

test('empty query returns all 600 companies with accurate facets', () => {
  const res = searchCompanies(index, { query: '' });
  assert.equal(res.results.length, 600);
  assert.equal(res.meta.isEmptyQuery, true);
  assert.equal(res.facets.statusAllCount, 600);
  assert.equal(res.facets.stateAllCount, 600);
  assert.equal(res.facets.statusCounts.Active, 339);
});

test('finds all 5 distinct Manthan Logistics Private Limited companies', () => {
  const res = searchCompanies(index, { query: 'Manthan Logistics Private Limited' });
  const exactFive = res.results.filter(
    (r) => r.company.name === 'Manthan Logistics Private Limited'
  );
  assert.equal(exactFive.length, 5);
  const cins = new Set(exactFive.map((r) => r.company.cin));
  assert.equal(cins.size, 5);
});

test('handles abbreviations and optional (India) parentheses', () => {
  const res1 = searchCompanies(index, { query: 'Manthan Logistics Pvt Ltd' });
  assert.ok(res1.results.some((r) => r.company.name === 'Manthan Logistics Private Limited'));

  const res2 = searchCompanies(index, { query: 'Girnar Infra India Ltd' });
  assert.ok(res2.results.some((r) => r.company.name === 'Girnar Infra (India) Limited'));
});

test('finds companies by old_name and flags old_name match', () => {
  const res = searchCompanies(index, { query: 'Everline Foods' });
  const quillon = res.results.find((r) => r.company.cin === 'U91543WB1991PTC100411');
  assert.ok(quillon, 'Expected Quillon Agro India Private Limited via old_name');
  assert.equal(quillon.company.oldName, 'Everline Foods Pvt Ltd');
  assert.ok(quillon.matchType.includes('old_name'));
});

test('finds companies by exact, partial, and 1-2 char typo CIN', () => {
  const exact = searchCompanies(index, { query: 'U26441RJ1988PLC100137' });
  assert.equal(exact.results.length, 1);
  assert.equal(exact.results[0].company.name, 'Bluepeak Infra India Limited');
  assert.equal(exact.results[0].matchType, 'exact_cin');

  const partial = searchCompanies(index, { query: '100685' });
  assert.ok(partial.results.some((r) => r.company.cin === 'U16488TG1997PTC100685'));

  const transposed = searchCompanies(index, { query: 'U26441RJ1988PLC100173' });
  assert.ok(transposed.results.some((r) => r.company.cin === 'U26441RJ1988PLC100137'));
  assert.equal(transposed.results[0].matchType, 'fuzzy_cin');
});

test('tolerates spelling mistakes, phonetic variants, and split words', () => {
  const typo1 = searchCompanies(index, { query: 'chandka txtiles' });
  assert.ok(typo1.results.some((r) => r.company.name.includes('Chandika Textiles')));

  const typo2 = searchCompanies(index, { query: 'kaveriya tradng' });
  assert.ok(typo2.results.some((r) => r.company.name.includes('Kaveriya Trading')));

  const phonetic1 = searchCompanies(index, { query: 'vasundhara' });
  assert.ok(phonetic1.results.some((r) => r.company.name.includes('Vasundhra')));

  const phonetic2 = searchCompanies(index, { query: 'harborly' });
  assert.ok(phonetic2.results.some((r) => r.company.name.includes('Harbourly')));

  const split = searchCompanies(index, { query: 'blue peak' });
  assert.ok(split.results.some((r) => r.company.name.includes('Bluepeak')));

  const split2 = searchCompanies(index, { query: 'lotus field' });
  assert.ok(split2.results.some((r) => r.company.name.includes('Lotusfield')));
});

test('filters by state and status and exposes totalQueryMatches when filters hide results', () => {
  const res = searchCompanies(index, {
    query: 'Bluepeak',
    state: 'Telangana',
    status: 'Strike Off'
  });
  assert.ok(res.totalQueryMatches > res.results.length);
  for (const item of res.results) {
    assert.equal(item.company.state, 'Telangana');
    assert.equal(item.company.status, 'Strike Off');
  }
});

test('returns 0 matches and helpful suggestions on wrong input', () => {
  const gibberish = searchCompanies(index, { query: 'zzzzqqq999' });
  assert.equal(gibberish.results.length, 0);

  const partialWrong = searchCompanies(index, { query: 'Bluepeak Motors' });
  assert.equal(partialWrong.results.length, 0);
  assert.ok(partialWrong.suggestions.includes('Bluepeak'));
});

test('handles very long queries safely and quickly', () => {
  const start = performance.now();
  const noise = 'abcdefghij '.repeat(450); // ~4,950 chars
  const noiseRes = searchCompanies(index, { query: noise });
  const elapsed = performance.now() - start;
  assert.equal(noiseRes.results.length, 0);
  assert.equal(noiseRes.meta.isLongQuery, true);
  assert.ok(elapsed < 100, `Expected <100ms, got ${elapsed.toFixed(1)}ms`);

  const pastedParagraph =
    'Hi legal team, please verify compliance and paid-up capital details for Chandika Textiles Private Limited before the board meeting tomorrow morning.';
  const paraRes = searchCompanies(index, { query: pastedParagraph });
  assert.equal(paraRes.meta.isLongQuery, true);
  assert.equal(paraRes.meta.usedLongQueryExtraction, true);
  assert.ok(paraRes.results.some((r) => r.company.name === 'Chandika Textiles Private Limited'));
});

test('formatters and CIN parser produce accurate Indian formats', () => {
  assert.equal(formatInrExact(14200000), '₹1,42,00,000');
  assert.equal(formatInrCompact(14200000), '₹1.42 Cr');
  assert.equal(formatInrCompact(1500000), '₹15.0 L');
  assert.equal(formatDate('2023-07-22'), '22 Jul 2023');

  const cinInfo = parseCin('U63241UP2023PTC100000');
  assert.equal(cinInfo.listing, 'Unlisted');
  assert.equal(cinInfo.stateName, 'Uttar Pradesh');
  assert.equal(cinInfo.year, '2023');
  assert.equal(cinInfo.companyTypeCode, 'PTC');

  const highlighted = highlightText('Chandika Textiles Private Limited', ['chandika', '<script>']);
  assert.equal(highlighted, '<mark class="hl">Chandika</mark> Textiles Private Limited');
});
