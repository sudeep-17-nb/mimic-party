import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';

const file = path.join(config.dataDir, 'db.json');
let data = { admins: [], packs: [] };
if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf8'));

export const db = {
  get data() { return data; },
  save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  },
};

/** Admin account comes ONLY from env/first-run. No default password is ever stored. */
export async function seedAdmin() {
  const username = config.adminUser;
  let password = config.adminPass;
  const existing = data.admins.find((a) => a.username === username);
  if (!password && existing) return;
  let generated = false;
  if (!password) { password = crypto.randomBytes(9).toString('base64url'); generated = true; }
  if (password.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters');
  const hash = await bcrypt.hash(password, 12);
  if (existing) existing.hash = hash; else data.admins.push({ username, hash });
  db.save();
  if (generated) console.log(`\n[admin] First run. Generated admin login ->  ${username} / ${password}\n[admin] Set ADMIN_PASSWORD in .env to choose your own.\n`);
}
