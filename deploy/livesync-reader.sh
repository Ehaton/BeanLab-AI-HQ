#!/usr/bin/env bash
# Give BeanLab HQ its own CouchDB login for reading the LiveSync database (its fallback vault source).
# Run as root on the CouchDB host (the machine running Self-hosted LiveSync). It asks for the CouchDB admin login,
# which is used only for these API calls and is not stored.
#
#   bash /opt/beanlab-hq/deploy/livesync-reader.sh
#
# What it changes: creates user "hq-reader" in _users, adds it to the chosen database's
# _security members (existing members and admins are kept), and writes LIVESYNC_* to
# /etc/beanlab-hq.env. HQ only ever reads from CouchDB.
set -euo pipefail
COUCH="${COUCH:-http://127.0.0.1:5984}"
ENV_FILE=/etc/beanlab-hq.env
READER="${READER:-hq-reader}"

read -rp "CouchDB admin user: " ADMIN
read -rsp "CouchDB admin password: " PASS; echo
c() { curl -fsS -u "$ADMIN:$PASS" -H 'content-type: application/json' "$@"; }

echo "Databases:"; c "$COUCH/_all_dbs" | python3 -c 'import json,sys; [print("  " + d) for d in json.load(sys.stdin) if not d.startswith("_")]'
read -rp "LiveSync database name: " DB

RPW="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
DOC="$COUCH/_users/org.couchdb.user:$READER"
REV="$(c "$DOC" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("_rev",""))' || true)"
python3 - "$READER" "$RPW" "$REV" > /tmp/hq-user.json <<'PY'
import json, sys
name, pw, rev = sys.argv[1:4]
doc = {"_id": f"org.couchdb.user:{name}", "name": name, "password": pw, "roles": [], "type": "user"}
if rev: doc["_rev"] = rev
print(json.dumps(doc))
PY
c -X PUT "$DOC" --data @/tmp/hq-user.json >/dev/null && rm -f /tmp/hq-user.json
echo "User $READER created/updated."

c "$COUCH/$DB/_security" | python3 -c '
import json, sys
sec = json.load(sys.stdin) or {}
m = sec.setdefault("members", {}); names = m.setdefault("names", [])
if sys.argv[1] not in names: names.append(sys.argv[1])
sec.setdefault("admins", {})
print(json.dumps(sec))' "$READER" > /tmp/hq-sec.json
c -X PUT "$COUCH/$DB/_security" --data @/tmp/hq-sec.json >/dev/null && rm -f /tmp/hq-sec.json
echo "$READER can now read $DB."

touch "$ENV_FILE"; chmod 600 "$ENV_FILE"
sed -i '/^LIVESYNC_\(URL\|DB\|USER\|PASSWORD\)=/d' "$ENV_FILE"
printf 'LIVESYNC_URL=%s\nLIVESYNC_DB=%s\nLIVESYNC_USER=%s\nLIVESYNC_PASSWORD=%s\n' "$COUCH" "$DB" "$READER" "$RPW" >> "$ENV_FILE"
curl -fsS -u "$READER:$RPW" "$COUCH/$DB" >/dev/null && echo "Login verified."
systemctl restart beanlab-hq 2>/dev/null && echo "beanlab-hq restarted." || true
