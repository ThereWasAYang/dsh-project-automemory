# 0.7 compatibility fixtures

These modules exercise the previous two-index Markdown format, topic files, search, rendering and rollback in the compatibility tests. The old implementation shares the repo's current filesystem guards. It is a fixture for reproducing legacy data and behavior.

The 0.8 plugin uses the modules under `lib/`. Keep runtime imports out of this directory. `npm run check:pack` verifies the distribution using the public entry points and the explicit file list.
