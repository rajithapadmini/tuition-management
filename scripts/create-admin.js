// Usage: npm run create-admin -- <username> <password> ["Full Name"]
require('../src/env');
const { db } = require('../src/db');
const auth = require('../src/auth');
const [username, password, name] = process.argv.slice(2);
if (!username || !password || password.length < 6) {
  console.log('Usage: npm run create-admin -- <username> <password (6+ chars)> ["Full Name"]');
  process.exit(1);
}
const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (existing) {
  db.prepare("UPDATE users SET password_hash = ?, role = 'admin', active = 1, must_change_pw = 0 WHERE id = ?").run(auth.hash(password), existing.id);
  console.log(`Updated "${username}" as admin with the new password.`);
} else {
  db.prepare("INSERT INTO users (username, password_hash, name, role) VALUES (?, ?, ?, 'admin')").run(username, auth.hash(password), name || username);
  console.log(`Created admin "${username}".`);
}
