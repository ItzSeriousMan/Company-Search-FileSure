/**
 * Fuzzy & alias-aware company search engine for FileSure.
 * Handles:
 *  - Current name, former name (old_name), and 21-character CIN
 *  - Common Indian corporate abbreviations (Pvt Ltd <-> Private Limited, (India) <-> India)
 *  - Spelling mistakes, adjacent transpositions, dropped vowels, joined/split words
 *  - Facet counts for State and Status + smart "what to try next" recovery
 *  - Safe, sub-10ms execution even on very long pasted queries
 */

const TOKEN_ALIASES = {
  pvt: 'private',
  pv: 'private',
  p: 'private',
  ltd: 'limited',
  lt: 'limited',
  l: 'limited',
  co: 'company',
  corp: 'corporation',
  ind: 'india',
  intl: 'international',
  elec: 'electricals',
  electrical: 'electricals',
  steel: 'steels',
  chemical: 'chemicals',
  textile: 'textiles',
  food: 'foods',
  logistic: 'logistics',
  agro: 'agro',
  soft: 'software',
  pkg: 'packaging',
  pack: 'packaging',
  hlth: 'healthcare',
  health: 'healthcare',
  trade: 'trading',
  infra: 'infra',
  infrastructure: 'infra'
};

const STOP_WORDS = new Set([
  'the', 'for', 'of', 'in', 'and', 'with', 'to', 'from', 'by', 'on', 'at', 'is', 'are',
  'check', 'find', 'search', 'status', 'company', 'companies', 'number', 'cin', 'roc',
  'details', 'detail', 'about', 'please', 'show', 'me', 'info', 'information', 'registered',
  'incorporated', 'capital', 'paid', 'up', 'formerly', 'old', 'name'
]);

const LEGAL_SUFFIX_TOKENS = new Set(['private', 'limited']);

const STATUS_RANK = {
  Active: 4,
  Amalgamated: 3,
  'Under Liquidation': 2,
  'Strike Off': 1
};

const LONG_QUERY_CHAR_THRESHOLD = 120;
const MAX_PROCESSED_QUERY_CHARS = 240;
const MAX_QUERY_TOKENS = 10;
const MAX_TOKEN_LEN = 42;

/**
 * Normalize text: lowercase, remove punctuation, normalize spaces, expand abbreviations.
 */
export function normalizeText(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/[().,/\\'"&_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalizeTokens(tokens) {
  return tokens.map((t) => TOKEN_ALIASES[t] || t);
}

/**
 * Phonetic / transliteration normalizer tuned for Indian & English corporate names:
 *  - Collapses repeated characters (aa -> a, ll -> l, ee -> i, oo -> u)
 *  - Normalizes common consonant/vowel equivalents (ph -> f, v -> w, q -> k, z -> s, ou -> u)
 */
export function phoneticKey(token) {
  if (!token) return '';
  return token
    .toLowerCase()
    .replace(/ph/g, 'f')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ou/g, 'u')
    .replace(/au/g, 'o')
    .replace(/q/g, 'k')
    .replace(/v/g, 'w')
    .replace(/z/g, 's')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');
}

/**
 * Optimal string alignment (restricted Damerau-Levenshtein) distance with early-exit threshold.
 * Handles insertions, deletions, substitutions, and adjacent transpositions (e.g. "tradng", "pct").
 */
export function damerauLevenshtein(a, b, maxDist = Infinity) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (m === 0) return n;
  if (n === 0) return m;

  const prev2 = new Int16Array(n + 1);
  const prev = new Int16Array(n + 1);
  const curr = new Int16Array(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= n; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(
        prev[j] + 1,      // deletion
        curr[j - 1] + 1,  // insertion
        prev[j - 1] + cost // substitution
      );
      if (
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === cb
      ) {
        val = Math.min(val, prev2[j - 2] + 1); // transposition
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }

    if (rowMin > maxDist) return maxDist + 1;
    prev2.set(prev);
    prev.set(curr);
  }

  return prev[n];
}

function allowedEdits(len) {
  if (len <= 2) return 0;
  if (len <= 4) return 1;
  if (len <= 7) return 2;
  return 3;
}

/**
 * Build a searchable index once for the 600 companies.
 */
export function buildSearchIndex(companies) {
  const brandWords = new Set();
  const indexed = companies.map((company, idx) => {
    const nameNorm = normalizeText(company.name);
    const nameRawTokens = nameNorm ? nameNorm.split(' ') : [];
    const nameTokens = canonicalizeTokens(nameRawTokens);
    const namePhonetic = nameTokens.map(phoneticKey);
    const nameSpaceless = nameTokens.join('');
    const nameCoreTokens = nameTokens.filter((t) => !LEGAL_SUFFIX_TOKENS.has(t) && t !== 'india');

    const oldNameNorm = normalizeText(company.oldName);
    const oldRawTokens = oldNameNorm ? oldNameNorm.split(' ') : [];
    const oldTokens = canonicalizeTokens(oldRawTokens);
    const oldPhonetic = oldTokens.map(phoneticKey);
    const oldSpaceless = oldTokens.join('');
    const oldCoreTokens = oldTokens.filter((t) => !LEGAL_SUFFIX_TOKENS.has(t) && t !== 'india');

    const stateNorm = normalizeText(company.state);
    const stateTokens = stateNorm ? stateNorm.split(' ') : [];

    for (const t of nameCoreTokens) {
      if (t.length >= 4) brandWords.add(t);
    }
    for (const t of oldCoreTokens) {
      if (t.length >= 4) brandWords.add(t);
    }

    return {
      ...company,
      _idx: idx,
      _cinUpper: company.cin.toUpperCase(),
      _nameNorm: nameNorm,
      _nameTokens: nameTokens,
      _namePhonetic: namePhonetic,
      _nameSpaceless: nameSpaceless,
      _nameCoreSpaceless: nameCoreTokens.join(''),
      _oldNameNorm: oldNameNorm,
      _oldTokens: oldTokens,
      _oldPhonetic: oldPhonetic,
      _oldSpaceless: oldSpaceless,
      _oldCoreSpaceless: oldCoreTokens.join(''),
      _stateNorm: stateNorm,
      _stateTokens: stateTokens
    };
  });

  indexed._vocabulary = Array.from(brandWords);
  return indexed;
}

/**
 * Score a single query token against a field's token arrays.
 * Returns { score: 0..1, exact: boolean, fuzzy: boolean, matchedTarget: string | null }
 */
function scoreTokenAgainstField(qToken, qPhonetic, targetTokens, targetPhonetic) {
  if (!targetTokens.length) return { score: 0, exact: false, fuzzy: false, matchedTarget: null };

  let best = { score: 0, exact: false, fuzzy: false, matchedTarget: null };

  for (let i = 0; i < targetTokens.length; i++) {
    const t = targetTokens[i];
    const tp = targetPhonetic[i];

    if (qToken === t) {
      return { score: 1.0, exact: true, fuzzy: false, matchedTarget: t };
    }

    if (qToken.length >= 2 && t.startsWith(qToken)) {
      const s = 0.88 + 0.08 * (qToken.length / t.length);
      if (s > best.score) best = { score: s, exact: false, fuzzy: false, matchedTarget: t };
      continue;
    }

    if (qToken.length >= 3 && t.includes(qToken)) {
      const s = 0.78;
      if (s > best.score) best = { score: s, exact: false, fuzzy: true, matchedTarget: t };
    }

    if (qPhonetic === tp && qToken.length >= 3) {
      const s = 0.86;
      if (s > best.score) best = { score: s, exact: false, fuzzy: true, matchedTarget: t };
      continue;
    }

    const maxEdits = allowedEdits(Math.max(qToken.length, t.length));
    if (maxEdits > 0 && qToken.length >= 3) {
      const dist = damerauLevenshtein(qToken, t, maxEdits);
      if (dist <= maxEdits) {
        const s = Math.max(0.55, 0.85 - dist * 0.14);
        if (s > best.score) best = { score: s, exact: false, fuzzy: true, matchedTarget: t };
        continue;
      }

      // Check phonetic edit distance (catches e.g. "vasundhara" vs "vasundhra", "harborly" vs "harbourly")
      const pMax = Math.min(2, maxEdits);
      const pDist = damerauLevenshtein(qPhonetic, tp, pMax);
      if (pDist <= pMax) {
        const s = Math.max(0.52, 0.80 - pDist * 0.14);
        if (s > best.score) best = { score: s, exact: false, fuzzy: true, matchedTarget: t };
      }
    }
  }

  return best;
}

/**
 * Evaluate a single company against the parsed query.
 */
function scoreCompany(item, parsed) {
  const {
    cinCandidate,
    looksLikeCin,
    tokens,
    phoneticTokens,
    spaceless,
    normPhrase
  } = parsed;

  // 1. CIN Matching (Exact, Partial, or Fuzzy CIN)
  if (cinCandidate.length >= 3) {
    if (item._cinUpper === cinCandidate) {
      return {
        score: 1200,
        matchType: 'exact_cin',
        matchLabel: 'Exact CIN match',
        matchedNameTerms: [],
        matchedOldTerms: [],
        matchedCin: [cinCandidate]
      };
    }
    if (item._cinUpper.includes(cinCandidate)) {
      return {
        score: 950 + (cinCandidate.length / 21) * 100,
        matchType: 'partial_cin',
        matchLabel: 'CIN match',
        matchedNameTerms: [],
        matchedOldTerms: [],
        matchedCin: [cinCandidate]
      };
    }
    if (looksLikeCin && cinCandidate.length >= 8) {
      const maxCinDist = cinCandidate.length >= 16 ? 3 : 2;
      const dist = damerauLevenshtein(cinCandidate, item._cinUpper, maxCinDist);
      if (dist <= maxCinDist) {
        return {
          score: 860 - dist * 40,
          matchType: 'fuzzy_cin',
          matchLabel: `Closest CIN match (${dist} char diff)`,
          matchedNameTerms: [],
          matchedOldTerms: [],
          matchedCin: []
        };
      }
    }
  }

  if (!tokens.length) return null;

  // 2. Evaluate against current name
  const nameMatch = evaluateFieldMatch(
    tokens,
    phoneticTokens,
    spaceless,
    normPhrase,
    item._nameNorm,
    item._nameTokens,
    item._namePhonetic,
    item._nameSpaceless,
    item._nameCoreSpaceless,
    item._stateTokens,
    false
  );

  // 3. Evaluate against old_name (if present)
  const oldMatch = item._oldNameNorm
    ? evaluateFieldMatch(
        tokens,
        phoneticTokens,
        spaceless,
        normPhrase,
        item._oldNameNorm,
        item._oldTokens,
        item._oldPhonetic,
        item._oldSpaceless,
        item._oldCoreSpaceless,
        item._stateTokens,
        true
      )
    : null;

  if (!nameMatch && !oldMatch) return null;

  if (nameMatch && (!oldMatch || nameMatch.score >= oldMatch.score)) {
    return nameMatch;
  }
  return oldMatch;
}

function evaluateFieldMatch(
  qTokens,
  qPhonetic,
  qSpaceless,
  qPhrase,
  fieldNorm,
  fieldTokens,
  fieldPhonetic,
  fieldSpaceless,
  fieldCoreSpaceless,
  stateTokens,
  isOldName
) {
  // Spaceless phrase match (e.g. "blue peak" -> "bluepeak", "manthanlogistics" -> "manthanlogistics")
  const spacelessExact = qSpaceless.length >= 4 && (
    fieldSpaceless.includes(qSpaceless) ||
    fieldCoreSpaceless.includes(qSpaceless)
  );
  const spacelessFuzzy = !spacelessExact && qSpaceless.length >= 6 &&
    damerauLevenshtein(qSpaceless, fieldCoreSpaceless, 2) <= 2;

  let totalTokenScore = 0;
  let matchedCount = 0;
  let anyFuzzy = false;
  let stateMatchedCount = 0;
  const matchedTerms = [];

  for (let i = 0; i < qTokens.length; i++) {
    const qt = qTokens[i];
    const qp = qPhonetic[i];

    const res = scoreTokenAgainstField(qt, qp, fieldTokens, fieldPhonetic);
    if (res.score > 0) {
      matchedCount++;
      totalTokenScore += res.score;
      if (res.fuzzy) anyFuzzy = true;
      if (res.matchedTarget) matchedTerms.push(res.matchedTarget);
      if (qt.length >= 2) matchedTerms.push(qt);
    } else if (qt.length >= 3 && stateTokens.length > 0) {
      // Allow state token in search box (e.g. "Manthan Karnataka")
      const stateRes = scoreTokenAgainstField(qt, qp, stateTokens, stateTokens.map(phoneticKey));
      if (stateRes.score >= 0.78) {
        matchedCount++;
        stateMatchedCount++;
        totalTokenScore += stateRes.score * 0.7;
      }
    }
  }

  // Require all query tokens to match unless spaceless phrase matched
  const allMatched = matchedCount === qTokens.length;
  if (!allMatched && !spacelessExact && !spacelessFuzzy) {
    return null;
  }

  // If every matched token was only a state name and zero name tokens matched, don't return it as a name match
  if (matchedCount > 0 && stateMatchedCount === matchedCount) {
    return null;
  }

  let baseScore = (totalTokenScore / qTokens.length) * 500;
  const exactPhrase = fieldNorm === qPhrase;
  const phraseIncluded = qPhrase.length >= 3 && fieldNorm.includes(qPhrase);

  if (exactPhrase) baseScore += 320;
  else if (phraseIncluded) baseScore += 180;
  else if (spacelessExact) baseScore += 150;
  else if (spacelessFuzzy) baseScore += 80;

  if (allMatched && !anyFuzzy) baseScore += 90;
  // Slightly prefer tighter/shorter full names when scores are otherwise tied
  baseScore += Math.max(0, 12 - fieldTokens.length);
  if (isOldName) baseScore -= 35; // Prefer current name over old_name on ties

  let matchType;
  let matchLabel;
  if (isOldName) {
    matchType = exactPhrase ? 'exact_old_name' : anyFuzzy || spacelessFuzzy ? 'fuzzy_old_name' : 'old_name';
    matchLabel = anyFuzzy || spacelessFuzzy ? 'Fuzzy previous name match' : 'Matched previous name';
  } else {
    matchType = exactPhrase ? 'exact_name' : anyFuzzy || spacelessFuzzy ? 'fuzzy_name' : 'name';
    matchLabel = exactPhrase
      ? 'Exact name match'
      : anyFuzzy || spacelessFuzzy
      ? 'Spelling match'
      : 'Name match';
  }

  return {
    score: baseScore,
    matchType,
    matchLabel,
    matchedNameTerms: isOldName ? [] : matchedTerms,
    matchedOldTerms: isOldName ? matchedTerms : [],
    matchedCin: []
  };
}

/**
 * Parse raw user input safely, including very long pasted strings.
 */
export function parseQuery(rawQuery) {
  const trimmed = String(rawQuery || '').trim();
  const originalLength = trimmed.length;
  const isLongQuery = originalLength > LONG_QUERY_CHAR_THRESHOLD;

  if (!trimmed) {
    return {
      isEmpty: true,
      isLongQuery: false,
      originalLength: 0,
      cinCandidate: '',
      looksLikeCin: false,
      tokens: [],
      phoneticTokens: [],
      spaceless: '',
      normPhrase: ''
    };
  }

  // Extract an explicit 21-char CIN anywhere in a long pasted string
  const embeddedCin = trimmed.match(/[UL]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}/i);
  const workingSlice = trimmed.slice(0, MAX_PROCESSED_QUERY_CHARS);

  const cinCandidate = embeddedCin
    ? embeddedCin[0].toUpperCase()
    : workingSlice.replace(/[\s-]+/g, '').toUpperCase().slice(0, 26);

  const looksLikeCin =
    embeddedCin !== null ||
    (/^[A-Z0-9]+$/.test(cinCandidate) && /\d/.test(cinCandidate) && /[A-Z]/.test(cinCandidate));

  const normPhrase = normalizeText(workingSlice);
  const rawTokens = normPhrase ? normPhrase.split(' ') : [];
  const aliased = canonicalizeTokens(rawTokens)
    .map((t) => t.slice(0, MAX_TOKEN_LEN))
    .filter(Boolean);

  // Deduplicate while preserving order
  const uniqueTokens = [];
  for (const t of aliased) {
    if (!uniqueTokens.includes(t)) uniqueTokens.push(t);
  }

  // Drop filler stop words only when there are non-stopword tokens or query is long
  const nonStop = uniqueTokens.filter((t) => !STOP_WORDS.has(t));
  const tokens = (nonStop.length > 0 ? nonStop : uniqueTokens).slice(0, MAX_QUERY_TOKENS);

  return {
    isEmpty: false,
    isLongQuery,
    originalLength,
    cinCandidate,
    looksLikeCin,
    tokens,
    phoneticTokens: tokens.map(phoneticKey),
    spaceless: tokens.join(''),
    normPhrase
  };
}

/**
 * Find near-miss spelling/brand suggestions when a query yields 0 results.
 */
function findSuggestions(index, parsed, maxSuggestions = 3) {
  if (parsed.isEmpty || !parsed.tokens.length) return [];

  const suggestions = [];
  const seen = new Set();

  // 1. Check if any query token directly matches a brand/word in the index (e.g. "Bluepeak Motors" -> "Bluepeak")
  for (const qt of parsed.tokens) {
    if (qt.length < 3 || LEGAL_SUFFIX_TOKENS.has(qt)) continue;
    for (const vocabWord of index._vocabulary) {
      if (vocabWord === qt || vocabWord.startsWith(qt)) {
        const label = vocabWord[0].toUpperCase() + vocabWord.slice(1);
        if (!seen.has(label)) {
          seen.add(label);
          suggestions.push(label);
        }
      }
    }
  }

  // 2. Fuzzy closest vocabulary words
  if (suggestions.length < maxSuggestions) {
    const candidates = [];
    for (const qt of parsed.tokens) {
      if (qt.length < 3 || LEGAL_SUFFIX_TOKENS.has(qt)) continue;
      const qp = phoneticKey(qt);
      for (const vocabWord of index._vocabulary) {
        const maxD = Math.min(3, Math.ceil(vocabWord.length / 3));
        const d = Math.min(
          damerauLevenshtein(qt, vocabWord, maxD),
          damerauLevenshtein(qp, phoneticKey(vocabWord), maxD)
        );
        if (d <= maxD) {
          candidates.push({ word: vocabWord, dist: d });
        }
      }
    }
    candidates.sort((a, b) => a.dist - b.dist || a.word.localeCompare(b.word));
    for (const c of candidates) {
      const label = c.word[0].toUpperCase() + c.word.slice(1);
      if (!seen.has(label)) {
        seen.add(label);
        suggestions.push(label);
        if (suggestions.length >= maxSuggestions) break;
      }
    }
  }

  return suggestions.slice(0, maxSuggestions);
}

/**
 * Execute search, filtering, facet counting, and sorting over indexed companies.
 */
export function searchCompanies(index, options = {}) {
  const {
    query = '',
    state = 'All',
    status = 'All',
    sort = 'relevance'
  } = options;

  const parsed = parseQuery(query);
  let queryMatches = [];
  let usedLongQueryExtraction = false;

  for (const item of index) {
    if (parsed.isEmpty) {
      queryMatches.push({
        company: item,
        score: 0,
        matchType: null,
        matchLabel: null,
        matchedNameTerms: [],
        matchedOldTerms: [],
        matchedCin: []
      });
    } else {
      const match = scoreCompany(item, parsed);
      if (match) {
        queryMatches.push({
          company: item,
          ...match
        });
      }
    }
  }

  // Fallback for very long pasted sentences/emails containing a real company name
  if (!parsed.isEmpty && queryMatches.length === 0 && (parsed.isLongQuery || parsed.tokens.length >= 6)) {
    const vocabSet = new Set(index._vocabulary);
    const extracted = parsed.tokens.filter(
      (t) => vocabSet.has(t) || LEGAL_SUFFIX_TOKENS.has(t) || t === 'india'
    );
    const coreExtracted = extracted.filter((t) => !LEGAL_SUFFIX_TOKENS.has(t) && t !== 'india');
    if (coreExtracted.length >= 1) {
      usedLongQueryExtraction = true;
      const focusedParsed = {
        ...parsed,
        tokens: extracted.slice(0, 6),
        phoneticTokens: extracted.slice(0, 6).map(phoneticKey),
        spaceless: extracted.slice(0, 6).join(''),
        normPhrase: extracted.slice(0, 6).join(' ')
      };
      for (const item of index) {
        const match = scoreCompany(item, focusedParsed);
        if (match) {
          queryMatches.push({ company: item, ...match });
        }
      }
    }
  }

  // Dynamic facet counts:
  // - stateCounts ignores state filter (respects query + status)
  // - statusCounts ignores status filter (respects query + state)
  const stateCounts = {};
  const statusCounts = {};
  let stateAllCount = 0;
  let statusAllCount = 0;

  const filtered = [];

  for (const m of queryMatches) {
    const c = m.company;
    const matchesState = state === 'All' || c.state === state;
    const matchesStatus = status === 'All' || c.status === status;

    if (matchesStatus) {
      stateAllCount++;
      stateCounts[c.state] = (stateCounts[c.state] || 0) + 1;
    }
    if (matchesState) {
      statusAllCount++;
      statusCounts[c.status] = (statusCounts[c.status] || 0) + 1;
    }
    if (matchesState && matchesStatus) {
      filtered.push(m);
    }
  }

  // Sort results
  filtered.sort((a, b) => {
    if (sort === 'name_asc' || (parsed.isEmpty && sort === 'relevance')) {
      return a.company.name.localeCompare(b.company.name) || a.company.cin.localeCompare(b.company.cin);
    }
    if (sort === 'newest') {
      return b.company.incorporated.localeCompare(a.company.incorporated) || a.company.name.localeCompare(b.company.name);
    }
    if (sort === 'oldest') {
      return a.company.incorporated.localeCompare(b.company.incorporated) || a.company.name.localeCompare(b.company.name);
    }
    if (sort === 'capital_desc') {
      return b.company.capital - a.company.capital || a.company.name.localeCompare(b.company.name);
    }
    // Default relevance when searching
    if (b.score !== a.score) return b.score - a.score;
    const sDiff = (STATUS_RANK[b.company.status] || 0) - (STATUS_RANK[a.company.status] || 0);
    if (sDiff !== 0) return sDiff;
    return a.company.name.localeCompare(b.company.name);
  });

  const suggestions = filtered.length === 0 && !parsed.isEmpty
    ? findSuggestions(index, parsed)
    : [];

  return {
    results: filtered,
    totalQueryMatches: queryMatches.length,
    facets: {
      stateAllCount,
      stateCounts,
      statusAllCount,
      statusCounts
    },
    suggestions,
    meta: {
      isEmptyQuery: parsed.isEmpty,
      isLongQuery: parsed.isLongQuery,
      usedLongQueryExtraction,
      originalLength: parsed.originalLength,
      tokensUsed: parsed.tokens
    }
  };
}
