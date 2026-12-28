import * as z from 'zod/mini';
import english from 'zod/v4/locales/en.js';

/**
 * The parts tool inputs are described with. `zod/mini` checks the same as `zod` and starts in a tenth of the
 * time, which counts where a request may use only a few milliseconds of processing (Cloudflare Workers Free).
 */
// Claude reads these messages to correct a request, so they have to say what is wrong.
z.config(english());

export const number = (min: number, max?: number) => z.number().check(z.gte(min), ...(max === undefined ? [] : [z.lte(max)]));
export const whole = (min: number, max: number) => z.int().check(z.gte(min), z.lte(max));
export const text = (min: number, max: number) => z.string().check(z.trim(), z.minLength(min), z.maxLength(max));
export const list = <T extends z.ZodMiniType>(item: T, min: number, max: number) => z.array(item).check(z.minLength(min), z.maxLength(max));

export const date = z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.'));
/** A topic or section by name. */
export const topicName = z.string().check(z.trim(), z.minLength(2), z.maxLength(60), z.regex(/^[^\u0000-\u001f"\\]+$/, 'Use a plain topic name.'));
export const pageAddress = z.string().check(z.trim(), z.regex(/^(?:https?:\/\/|\/)[^\s"<>]{0,600}$/, 'Use a full page address or a path starting with /.'));
export const direction = z.optional(z.enum(['desc', 'asc']));
export const comparison = z._default(z.enum(['none', 'previous_period', 'previous_month', 'previous_year', 'custom']), 'none');
export const toolPeriod = { start: z.optional(date), end: z.optional(date), comparison, comparison_start: z.optional(date), comparison_end: z.optional(date) };
