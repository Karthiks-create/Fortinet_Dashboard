/** The data source did not answer (network, sign-in or service error). The cause is for the server log only. */
export class DataSourceError extends Error {
  constructor(readonly reason: string, /** Named in the message for the reader. */ readonly source = 'Google Search Console') { super(`${source === 'Google Search Console' ? 'Search Console' : source} data could not be retrieved.`); this.name = 'DataSourceError'; }
}
/** The request cannot be answered as asked; the message says why, in words for the reader. */
export class ToolInputError extends Error { constructor(message: string) { super(message); this.name = 'ToolInputError'; } }
