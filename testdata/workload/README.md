# Workload contract fixtures

These fixtures freeze the first version of the normalized SDP workload plan.
They are intentionally not wired into the current runtime yet.

- `online-users-v1.json`: 1,000 online users with no explicit business behavior.
- `active-users-v1.json`: 1,000 online users with a 200-user active subset.
- `custom-flow-v1.json`: a custom plan with two behavior rules.
- `legacy-config-v1.json`: the overlapping legacy configuration fields that the P1 migration must preserve.

Go and TypeScript tests must both accept the three normalized fixtures. The
legacy fixture is input evidence for the later migration and must not be edited
to make a migration implementation pass.
