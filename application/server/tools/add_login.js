#!/usr/bin/env node
// Prints the SQL that adds (or resets) one C2 login. Nothing is written to the database by this script.
//
//   cd application/server
//   node tools/add_login.js <user_name> <role>      role: 1 = super user, 2 = operator
//   (type the password when asked; it is not echoed and not stored in shell history)
//
// then run the printed SQL with psql against your database, e.g.
//   node tools/add_login.js admin 1 > /tmp/login.sql && psql -h localhost -U sumitra -d bhuj_local -f /tmp/login.sql && rm /tmp/login.sql
//
// Why a user_roles row too: auth.js login reads `user_roles WHERE id = users.user_id` (not users.user_role),
// so a user without a user_roles row of the SAME id is refused even with the right password.
// The hash is bcryptjs cost 8, the same as auth.js (updateUser) uses.

const bcrypt = require("bcryptjs");
const readline = require("readline");

const [userName, roleArg] = process.argv.slice(2);
const role = Number(roleArg);
if (!userName || !/^[A-Za-z0-9_.-]{2,40}$/.test(userName) || ![1, 2].includes(role)) {
  console.error("usage: node tools/add_login.js <user_name> <1|2>   (1 = super user, 2 = operator)");
  process.exit(2);
}

const tty = Boolean(process.stdin.isTTY);
const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: tty });
const lines = [];
const waiting = [];
rl.on("line", (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)));
let prompting = "";
if (tty) rl._writeToOutput = (s) => { if (s.startsWith(prompting)) rl.output.write(prompting); };   // hide typing

function ask(prompt) {
  prompting = prompt;
  if (tty) rl.output.write(prompt);
  return new Promise((resolve) => {
    const done = (l) => { if (tty) process.stderr.write("\n"); resolve(l); };
    lines.length ? done(lines.shift()) : waiting.push(done);
  });
}

(async () => {
  const pw = await ask("Password: ");
  const pw2 = await ask("Again: ");
  rl.close();
  if (pw !== pw2) { console.error("Passwords differ."); process.exit(1); }
  if (pw.length < 4) { console.error("Password too short."); process.exit(1); }
  const hash = bcrypt.hashSync(pw, 8);
  const roleName = role === 1 ? "Super User" : "Operator";
  const q = (s) => "'" + s.replace(/'/g, "''") + "'";
  console.log(`-- add or reset login ${userName} (role ${role})
BEGIN;
DO $$
DECLARE uid integer;
BEGIN
  SELECT user_id INTO uid FROM users WHERE user_name = ${q(userName)};
  IF uid IS NULL THEN
    SELECT COALESCE(MAX(id), 0) + 1 INTO uid FROM (SELECT user_id AS id FROM users UNION ALL SELECT id FROM user_roles) t;
    INSERT INTO users (user_id, user_name, password, user_role, failed_attempts, is_logged_in, status)
      VALUES (uid, ${q(userName)}, ${q(hash)}, ${role}, 0, false, true);
  ELSE
    UPDATE users SET password = ${q(hash)}, user_role = ${role}, status = true, failed_attempts = 0 WHERE user_id = uid;
  END IF;
  INSERT INTO user_roles (id, role_name) VALUES (uid, ${q(roleName)}) ON CONFLICT (id) DO UPDATE SET role_name = EXCLUDED.role_name;
END $$;
COMMIT;
SELECT u.user_id, u.user_name, u.user_role, r.role_name FROM users u LEFT JOIN user_roles r ON r.id = u.user_id ORDER BY 1;`);
})();
