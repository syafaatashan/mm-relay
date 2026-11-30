// scripts/pull_state.mjs - Tarik state terenkripsi dari repo privat ke disk lokal.
import { StateSync } from '../src/state-sync.mjs';
import { resolvePassphrase } from '../src/vault.mjs';
const s = new StateSync({ passphrase: resolvePassphrase() });
const ok = await s.pull();
process.exit(ok ? 0 : 1);
