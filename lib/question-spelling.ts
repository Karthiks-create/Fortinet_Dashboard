/**
 * Corrects misspelled reporting words ("organix", "ahref", "semrsh") before a question is read.
 *
 * Only the vocabulary of the reports is corrected. Everything a question can be about (topics, products,
 * countries, quoted text, page addresses, words after "containing") is left exactly as written, because an
 * unusual word there is more likely a subject than a mistake.
 */
export const REPORTING_WORDS = `organic traffic sessions session keywords keyword queries impressions impression clicks click position positions ranking rankings performance visibility
backlinks backlink referring domains domain subdomains competitors competitor countries country devices device pages landing channels channel engagement engaged conversions conversion events referral referrals citations citation overview
semrush ahrefs google analytics console search branded category categories sources estimated detected improved declined declining comparison compare compared previous monthly weekly quarterly
january february april august september october november december yesterday summary report table chart download trends broken anchor anchors volume visitors average percentage`.split(/\s+/);
/** Real words that are one letter away from a reporting word. */
const NOT_A_MISTAKE = new Set('clock clicker county counties tariff pager paper paged cages lending rating device devise chanel summer summery trained trends trending domino sector search research sources source sourced report reporter export expert table tables stable tablet tablets charter events evens prevent session sessions cession mission passion competition conversation conversations positioning console consoles consolidate branded branding brands direct directs previously compares comparing downloads downloaded declines improves improving'.split(' '));

/** Edits between two words; swapping two neighbouring letters counts as one. Stops above `most`. */
export function editDistance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = []; let last = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]; let least = i;
    for (let j = 1; j <= b.length; j += 1) {
      let value = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, before[j - 2] + 1);
      row.push(value); least = Math.min(least, value);
    }
    if (least > most) return most + 1;
    before = last; last = row;
  }
  return last[b.length];
}

/** The reporting word that was meant, or null when the word may be something else. */
export function reportingWord(word: string, vocabulary: readonly string[] = REPORTING_WORDS): string | null {
  const text = word.toLowerCase(); if (text.length < 5 || NOT_A_MISTAKE.has(text) || vocabulary.includes(text)) return null;
  const most = text.length >= 9 ? 2 : 1; let best: { word: string; distance: number } | null = null;
  for (const candidate of vocabulary) {
    if (candidate[0] !== text[0] || candidate.length < 5) continue;
    const distance = editDistance(text, candidate, candidate.length >= 9 ? most : 1);
    if (distance > (candidate.length >= 9 ? most : 1)) continue;
    // Of "backlink" and "backlinks", the one that ends like the word itself.
    const closer = !best || distance < best.distance || (distance === best.distance && candidate.endsWith('s') === text.endsWith('s') && best.word.endsWith('s') !== text.endsWith('s'));
    if (closer) best = { word: candidate, distance };
  }
  return best?.word ?? null;
}

const LITERAL = /["“][^"“”]*["”]|(?<=\s)'[^']{2,60}'(?=\W|$)|\b(?:containing|contains?|mentioning|called|named|excluding|exclude|except|without|(?:with|including) the (?:word|term))\s+[^\s,.?;]+(?:\s+[^\s,.?;]+)?|\S*[/\\@]\S*|\S+\.\S+/gi;

/** `isSubject`: words that name something the question can be about. */
export function correctSpelling(question: string, isSubject: (word: string) => boolean, vocabulary?: readonly string[]): { text: string; corrections: { from: string; to: string }[] } {
  const corrections: { from: string; to: string }[] = [];
  const correct = (part: string) => part.replace(/(?<![\p{L}\p{N}_-])[A-Za-z]{5,}(?![\p{L}\p{N}_-])/gu, word => {
    if (isSubject(word.toLowerCase())) return word;
    const to = reportingWord(word, vocabulary); if (!to) return word;
    if (!corrections.some(item => item.from === word)) corrections.push({ from: word, to }); return to;
  });
  let text = ''; let at = 0;
  for (const match of question.matchAll(LITERAL)) { text += correct(question.slice(at, match.index)) + match[0]; at = match.index + match[0].length; }
  return { text: text + correct(question.slice(at)), corrections };
}
