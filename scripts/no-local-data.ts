/** Import this before anything else: a test never reads the provider data or ledgers stored on this computer, so none of it can appear in test output. */
import os from 'node:os';
import path from 'node:path';

process.env.APP_DATA_DIR ||= path.join(os.tmpdir(), 'fortinet-tests-no-data');
