// scripts/pull_state.mjs - Tarik state terenkripsi dari repo privat (git+SSH).
import fs from 'node:fs';
import { StateSync } from '../src/state-sync.mjs';
import { resolvePassphrase } from '../src/vault.mjs';
const s = new StateSync({ passphrase: resolvePassphrase() });
s.ensureKey();
const ok = await s.pull();
process.exit(ok ? 0 : 1);
