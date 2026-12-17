import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// supabase-js signOut() defaults to the GLOBAL scope: it ends the account's sessions on every device.
// The restaurant's counter screen shares the admin account, so a logout button must only end its own device.
const read = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

test('logout buttons sign out this device only', () => {
  for (const file of ['main.jsx', 'PurchaseApp.jsx', 'CounterScanApp.jsx']) {
    const calls = read(file).match(/auth\.signOut\([^)]*\)/g) ?? [];
    assert.ok(calls.length > 0, file);
    const global = calls.filter((call) => !call.includes("scope: 'local'"));
    // The one deliberate exception: finishing a mailed password reset ends every session of that account.
    assert.deepEqual(global, file === 'main.jsx' ? ['auth.signOut()'] : [], file);
  }
  assert.match(read('main.jsx'), /if \(session\) await supabase\?\.auth\.signOut\(\);\s*\n\s*setResetToken\(null\);/);
});
