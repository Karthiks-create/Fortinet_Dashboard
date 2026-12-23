import fs from 'node:fs';

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const dashboard = fs.readFileSync('components/approved/ApprovedDashboard.tsx', 'utf8');
const ask = fs.readFileSync('components/approved/AskAiPage.tsx', 'utf8');
const css = fs.readFileSync('app/approved.css', 'utf8');
assert(!dashboard.includes('heading.current?.focus()'), 'Login must not focus the non-interactive heading on mount.');
assert(!dashboard.includes('headingRef.current?.focus()'), 'Report pages must not focus the non-interactive heading on mount.');
assert(!dashboard.includes('tabIndex={-1}'), 'Non-interactive dashboard headings must not be tabbable.');
assert(!ask.includes('autoFocus'), 'Ask AI must not steal focus on mount.');
assert(css.includes(':focus-visible'), 'Keyboard focus indicators must remain enabled.');
console.log(JSON.stringify({ passed: true, headingAutoFocus: false, keyboardFocusIndicators: true }));
