/** Set once the server has been asked to stop: requests in progress finish, but no new paid request starts. */
const state = globalThis as typeof globalThis & { __serverStopping?: boolean };
export const serverStopping = () => state.__serverStopping === true;
export function markServerStopping(value = true) { state.__serverStopping = value; }
