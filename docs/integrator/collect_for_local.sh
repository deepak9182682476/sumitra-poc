#!/usr/bin/env bash
# Collects what is needed to package SUMITRA C2 for a local run on another PC.
# READ ONLY: it changes nothing in the code, the database or any settings.
# Output: ~/Documents/Sunderban/bhuj_poc/docs/integrator/local_collect/
# Run:    bash ~/Documents/Sunderban/bhuj_poc/docs/integrator/collect_for_local.sh
set -u
ROOT="$HOME/Documents/Sunderban/bhuj_poc"
APP="$ROOT/application"
OUT="$ROOT/docs/integrator/local_collect"
rm -rf "$OUT"; mkdir -p "$OUT/data"
cd "$APP" || { echo "application folder not found"; exit 1; }

echo "1/6 versions"
{
  echo "date: $(date -Is)"
  echo "os: $(lsb_release -ds 2>/dev/null || uname -a)"
  echo "node: $(node -v 2>&1)"
  echo "npm: $(npm -v 2>&1)"
  echo "psql: $(psql --version 2>&1)"
  echo "pg_dump: $(pg_dump --version 2>&1)"
  echo "docker: $(docker --version 2>&1)"
  echo "python3: $(python3 --version 2>&1)"
  echo "--- ng version (ui)"
  (cd ui && npx --no-install ng version 2>&1 | grep -v "^\s*$" | head -40)
} > "$OUT/versions.txt" 2>&1

echo "2/6 database (connection from server/.env; the password is not printed)"
DB_HOST=$(grep -E '^DB_HOST=' server/.env | cut -d= -f2-)
DB_PORT=$(grep -E '^DB_PORT=' server/.env | cut -d= -f2-)
DB_USERNAME=$(grep -E '^DB_USERNAME=' server/.env | cut -d= -f2-)
DB_NAME=$(grep -E '^DB_NAME=' server/.env | cut -d= -f2-)
export PGPASSWORD="$(grep -E '^DB_PASSWORD=' server/.env | cut -d= -f2-)"
C=(-h "${DB_HOST:-localhost}" -p "${DB_PORT:-5432}" -U "$DB_USERNAME" -d "$DB_NAME")
{
  echo "database: $DB_NAME"
  echo "server: $(psql "${C[@]}" -At -c 'select version();' 2>&1)"
  echo "postgis: $(psql "${C[@]}" -At -c 'select postgis_full_version();' 2>&1)"
} >> "$OUT/versions.txt"
psql "${C[@]}" -At -F $'\t' -c "select extname, extversion from pg_extension order by 1;" > "$OUT/extensions.txt" 2>&1
pg_dump "${C[@]}" --schema-only --no-owner --no-privileges -f "$OUT/schema.sql" 2>"$OUT/pg_dump_errors.txt"

echo "3/6 tables and row counts"
psql "${C[@]}" -At -c "select table_schema||'.'||table_name from information_schema.tables where table_type='BASE TABLE' and table_schema not in ('pg_catalog','information_schema','topology','tiger') order by 1;" > "$OUT/tables.txt" 2>&1
: > "$OUT/row_counts.txt"
while read -r t; do
  [ -z "$t" ] && continue
  n=$(psql "${C[@]}" -At -c "select count(*) from $t;" 2>/dev/null)
  echo -e "$t\t$n" >> "$OUT/row_counts.txt"
  # Small reference tables only. Never users, alarms, tracks, events, logs or anything personal.
  if [[ "$t" =~ (user|login|session|token|password|auth|alarm|event|track|log|history|audit|evidence|detection|report|notification|message|queue) ]]; then continue; fi
  if [ -n "$n" ] && [ "$n" -le 2000 ] && [ "$n" -gt 0 ]; then
    pg_dump "${C[@]}" --data-only --column-inserts --no-owner --no-privileges -t "$t" -f "$OUT/data/${t//./_}.sql" 2>>"$OUT/pg_dump_errors.txt"
  fi
done < "$OUT/tables.txt"
# column names of the user table(s) only (no rows), to build a test login
psql "${C[@]}" -At -F $'\t' -c "select table_name, column_name, data_type from information_schema.columns where table_name ilike '%user%' order by table_name, ordinal_position;" > "$OUT/user_columns.txt" 2>&1
unset PGPASSWORD

echo "4/6 services and ports"
{
  echo "--- docker containers"; docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' 2>&1
  echo "--- listening ports used by the app"; ss -ltn 2>/dev/null | grep -E ':(3058|4200|8082|6090|5004|5432|9091|9092|9095)\b'
} > "$OUT/services.txt"

echo "5/6 folder sizes (to decide what is source and what is data)"
du -sh server/* ui/* ui/src/assets/* 2>/dev/null | sort -h > "$OUT/sizes.txt"
du -sh "$ROOT/streaming_server 1" 2>/dev/null >> "$OUT/sizes.txt"

echo "6/6 source (no node_modules, build output, .git, .env, logs, uploads or video)"
tar czf "$OUT/source.tgz" \
  --exclude='node_modules' --exclude='dist' --exclude='.git' --exclude='.env' --exclude='.env.*' \
  --exclude='logs' --exclude='*.log' --exclude='uploads' --exclude='.nyc_output' --exclude='nohup.out' \
  --exclude='*.mp4' --exclude='*.avi' --exclude='*.mkv' --exclude='*.mov' --exclude='*.h264' --exclude='*.264' \
  ui server
( cd "$ROOT" && tar czf "$OUT/streaming_server.tgz" --exclude='__pycache__' --exclude='*.mp4' --exclude='*.log' --exclude='venv' --exclude='.venv' "streaming_server 1" ) 2>/dev/null

echo
echo "Done. Files in: $OUT"
ls -la "$OUT" "$OUT/data" | head -60
