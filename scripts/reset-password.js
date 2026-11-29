// Usage: npm run reset-password -- <username> <new password>
require('../src/env');
const { db } = require('../src/db');
const auth = require('../src/auth');
const [username, password] = process.argv.slice(2);
if (!username || !password || password.length < 6) {
  console.log('Usage: npm run reset-password -- <username> <new password (6+ chars)>');
  process.exit(1);
}
const r = db.prepare('UPDATE users SET password_hash = ?, active = 1 WHERE username = ?').run(auth.hash(password), username);
console.log(r.changes ? `Password for "${username}" changed.` : `No user called "${username}".`);
