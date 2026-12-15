# branding — Sunday brand assets

Source of truth: `gen-assets.mjs` (zero-dependency Node script — run with
`node branding/gen-assets.mjs`). It renders a geometric "S" mark (amber/gold
gradient) on a dark indigo rounded square, then writes every asset below into
this folder.

## Assets in this folder

| File | Format | Notes |
|---|---|---|
| `sunday.ico` | ICO, 16/32/48/256 (PNG-compressed entries) | Windows app icon |
| `sunday.icns` | ICNS, 16/32/64/128/256/512/1024 PNG entries | macOS app icon |
| `sunday-16/32/48/128/256/512.png` | PNG RGBA | Linux icon set |
| `sunday-about.png` | PNG RGBA 512×512 | About-dialog / product logo |
| `nsis-header-150x57.bmp` | BMP 24-bit 150×57 | NSIS header reference |
| `nsis-wizard-164x314.bmp` | BMP 24-bit 164×314 | NSIS wizard reference |

The desktop IDE (`packages/sunday-ide`) keeps its own icons in
`packages/sunday-ide/build/`. These files used to be copied into the
VS Code fork too; that fork was removed in December 2026.
