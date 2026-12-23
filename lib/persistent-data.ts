import path from 'node:path';

/**
 * Where data that must survive a deployment is kept (budget ledger, Semrush
 * snapshots, signed-out sessions). APP_DATA_DIR points outside the application
 * folder in production, so replacing the application never touches it.
 */
export const dataDirectory = () => path.resolve(process.env.APP_DATA_DIR || path.join(process.cwd(), 'data'));
export const dataPath = (...parts: string[]) => path.join(dataDirectory(), ...parts);

/** Production rules apply (nothing that guards money or access is created silently). */
export const productionMode = () => process.env.NODE_ENV === 'production';
