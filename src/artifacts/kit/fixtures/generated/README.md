# Generated explainers

Model output, kept **unedited** as regression fixtures: pages a model wrote
through a real artifact generator in a generation pilot (2026-11-17), stored
as the page source with the trusted runtime stripped (`sourceFromPrepared`).
They use the names `AB` (global), `ab` (prefix), so the tests check them with
those names: a product can keep its own names.

- `sql-joins.html`, `query-order.html`, `clt.html`: valid after 0–1 repairs.
- `kmeans-3d.html`: passes `{ x, y, z }` points to `AB.three`, which stopped it
  at step 1 before the kit accepted that form. It must keep playing.
- `sql-joins-rev2.html`: a one-call revision of `sql-joins.html` (adds a RIGHT
  JOIN scene).

Don't hand-edit them: they test the kit against real model output. Replace
them only with new, unedited generations.
