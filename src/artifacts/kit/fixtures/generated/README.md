# Generated explainers

Model output, kept **unedited** as regression fixtures: pages a model wrote
through a real artifact generator in a generation pilot (2026-11-17), stored
as the page source with the trusted runtime stripped (`sourceFromPrepared`).
The only change is the runtime names, set to the Nitrolus defaults (`Kit`
global, `nl` prefix).

- `sql-joins.html`, `query-order.html`, `clt.html`: valid after 0–1 repairs.
- `kmeans-3d.html`: passes `{ x, y, z }` points to `Kit.three`, which stopped it
  at step 1 before the kit accepted that form. It must keep playing.
- `sql-joins-rev2.html`: a one-call revision of `sql-joins.html` (adds a RIGHT
  JOIN scene).

Don't hand-edit them: they test the kit against real model output. Replace
them only with new, unedited generations.
