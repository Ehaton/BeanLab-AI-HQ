---
type: project
status: active
area: infrastructure
due: 2026-11-09
---
# Proxmox 9 Upgrade

Move both hypervisors to Proxmox VE 9 without taking [[Home Assistant]] or DNS down for more than a few minutes.
Owner: me. Reviewer: [[Sam Ortiz]].

## Tasks

- [x] Read the 8 to 9 upgrade notes ✅ 2026-10-28
- [x] Snapshot every VM on node 1 ✅ 2026-10-30
- [ ] Migrate DNS container to node 2 before upgrading node 1 ⏫ 📅 2026-11-03
- [ ] Upgrade node 1 and run pve8to9 checks 📅 2026-11-05
- [ ] Upgrade node 2 📅 2026-11-08
- [ ] Write up what broke in [[Backups 3-2-1]]
