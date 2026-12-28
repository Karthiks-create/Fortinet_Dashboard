/** Topic and section rules as RE2 expressions. Kept apart from the client profile, so that the browser can apply them too. */
export type MatchOn = 'queries' | 'pages';
export type CategoryRule = { on: MatchOn; include: string; exclude: string | null };

/** The same rule in JavaScript. */
export function ruleMatcher(rule: Pick<CategoryRule, 'include' | 'exclude'>): (text: string) => boolean {
  const compile = (source: string) => new RegExp(source.replace(/^\(\?i\)/, ''), 'i');
  const include = compile(rule.include); const exclude = rule.exclude ? compile(rule.exclude) : null;
  return text => include.test(text) && !exclude?.test(text);
}
