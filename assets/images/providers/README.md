# Provider logos

Drop official logo files here, named by provider id, then run
`node scripts/provider-logos.cjs` and commit both the images and
`js/data/provider-logos.js`.

| Folder | File names (id) |
| --- | --- |
| `networks/` | `mtn`, `airtel`, `glo`, `9mobile` |
| `banks/` | `access`, `ecobank`, `fidelity`, `fcmb`, `firstbank`, `gtbank`, `keystone`, `kuda`, `moniepoint`, `opay`, `palmpay`, `polaris`, `providus`, `stanbic`, `sterling`, `uba`, `union`, `wema`, `zenith` |
| `cable/` | `dstv`, `gotv`, `startimes` |
| `internet/` | `spectranet`, `smile` |
| `discos/` | `bedc`, `ikedc`, `ekedc`, `ibedc`, `aedc`, `eedc`, `phed`, `kedco`, `kaedco`, `jed`, `yedc`, `aba` |

Format: SVG preferred, otherwise a square PNG/WebP at least 128×128 px,
transparent or white background. Logos are shown on a white circle.

Use official artwork only (the company's brand/press page or the logo pack
from the bills-payment provider). Logos identify the provider being paid;
they are the companies' trademarks.

## Current set (added 2026-12-01)

Each logo was taken from the company's own official website (its published
site icon), then re-drawn to a clean 192×192 PNG so no embedded code or
metadata from the source survives.

Not included yet (source files were too small to look sharp), so these
still show the coloured monogram: **Access Bank**, **9mobile / T2**,
**Spectranet**, and all **DisCos**. Drop better files in with the same name
and re-run the script.
