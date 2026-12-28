export type BrandRules = {
  version: string; note: string;
  brandNames: string[]; productNames: string[]; aliases: string[]; misspellings: string[];
  inferredPatterns: { pattern: string; label: string }[]; exclusions: string[];
};

export type BrandBasis = 'configured' | 'inferred' | 'none';
export type BrandClassification = { branded: boolean; basis: BrandBasis; term: string | null; rule: string | null };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
// Word boundaries that also work next to non-Latin scripts and punctuation.
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';

/**
 * Classifies a search query as branded or non-branded:
 * 1. configured: a brand name, product name, alias or known misspelling from the client profile;
 * 2. inferred: no configured term, but a configured inferred pattern matches (reported separately);
 * 3. none: non-branded.
 * Exclusions (e.g. "fortnite") stop misspelling/pattern matches but never override a configured brand or product name.
 */
export class BrandMatcher {
  private readonly prefixTerms: { term: string; re: RegExp }[];
  private readonly exactTerms: { term: string; re: RegExp; rule: string }[];
  private readonly patterns: { re: RegExp; label: string }[];
  private readonly exclusions: RegExp[];
  /** Matches whatever any rule below could match, so one test settles most of the tens of thousands of keywords of a report. */
  private readonly possible: RegExp;
  constructor(readonly rules: BrandRules) {
    // Brand and product names also match with suffixes ("fortigate60f", "fortinet's"); very short names match whole words only.
    this.prefixTerms = [...rules.brandNames, ...rules.productNames].filter(term => term.length > 5).map(term => ({ term, re: new RegExp(`${START}${escape(term)}`, 'iu') }));
    this.exactTerms = [
      ...[...rules.brandNames, ...rules.productNames].filter(term => term.length <= 5).map(term => ({ term, rule: 'brand or product name' })),
      ...rules.aliases.map(term => ({ term, rule: 'configured alias' })),
      ...rules.misspellings.map(term => ({ term, rule: 'configured misspelling' })),
    ].map(item => ({ ...item, re: new RegExp(`${START}${escape(item.term)}${END}`, 'iu') }));
    this.patterns = rules.inferredPatterns.map(item => ({ re: new RegExp(item.pattern, 'iu'), label: item.label }));
    // Whole words only, so an exclusion such as "fortune" never hides the misspelling "fortunet".
    // A term that contains a shorter one ("fortigate" and "forti") adds nothing to this first test, only time.
    const terms = [...new Set([...rules.brandNames, ...rules.productNames, ...rules.aliases, ...rules.misspellings].map(term => term.toLowerCase()))];
    const shortest = terms.filter(term => !terms.some(other => other !== term && !/\s/.test(other) && term.includes(other)));
    this.possible = new RegExp(shortest.map(escape).concat(rules.inferredPatterns.map(item => `(?:${item.pattern})`)).join('|') || '(?!)', 'iu');
    this.exclusions = rules.exclusions.map(term => new RegExp(`${START}${escape(term)}s?${END}`, 'iu'));
  }

  classify(query: string): BrandClassification {
    const text = query.normalize('NFKC').toLowerCase();
    if (!this.possible.test(text)) return { branded: false, basis: 'none', term: null, rule: null };
    const named = this.prefixTerms.find(item => item.re.test(text));
    if (named) return { branded: true, basis: 'configured', term: named.term, rule: 'brand or product name' };
    const excluded = this.exclusions.some(re => re.test(text));
    const exact = this.exactTerms.find(item => item.re.test(text));
    if (exact && (exact.rule === 'brand or product name' || !excluded)) return { branded: true, basis: 'configured', term: exact.term, rule: exact.rule };
    if (!excluded) for (const pattern of this.patterns) { const match = text.match(pattern.re); if (match) return { branded: true, basis: 'inferred', term: match[0], rule: pattern.label }; }
    return { branded: false, basis: 'none', term: null, rule: null };
  }
}
