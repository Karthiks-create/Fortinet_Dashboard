/**
 * Text of a data source (page addresses, search terms, event names, link texts) can contain details of a person
 * by accident. They are removed from everything that is sent to an AI provider; the tables keep the original.
 */
const PERSONAL_PARAMETER = /([?&;](?:e-?mail|mail|user(?:_?(?:id|name))?|uid|login|name|first_?name|last_?name|phone|tel|mobile|token|access_token|id_token|code|auth|key|api_?key|secret|sig(?:nature)?|pass(?:word|wd)?|pwd|session(?:_?id)?|sid|client_?id|cid|gclid|fbclid)=)[^&;#\s"]+/gi;
const EMAIL = /[\p{L}\d._%+-]+(?:@|%40)[\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.\p{L}{2,}/giu;
const PHONE = /(?<![\w./-])\+\d[\d\s().-]{7,}\d(?!\w)/g;
// Control and invisible characters can hide text from a person who reads the table.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export const withoutPersonalData = (text: string) => text.replace(HIDDEN, '').replace(PERSONAL_PARAMETER, '$1removed').replace(EMAIL, '[email removed]').replace(PHONE, '[number removed]');
export function cleanForAi<T>(value: T): T {
  if (typeof value === 'string') return withoutPersonalData(value) as T;
  if (Array.isArray(value)) return value.map(cleanForAi) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanForAi(item)])) as T;
  return value;
}
