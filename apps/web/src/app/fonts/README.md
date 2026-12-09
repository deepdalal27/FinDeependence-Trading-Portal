# Fonts

Two variable fonts, served from this app (the content security policy allows fonts from the app's own origin only).
Both are under the SIL Open Font License 1.1 (the `OFL-*.txt` files next to them); neither declares a reserved font
name, so the subsets keep their names.

| File | Font | Axes kept | Used for |
| --- | --- | --- | --- |
| `inter-text.woff2` | Inter 4 | weight 100–900 (optical size fixed at 14) | all text and every number (tabular figures) |
| `bricolage-display.woff2` | Bricolage Grotesque | optical size 12–96, weight 500–800 | page titles, section titles, headline figures |

How they were made (to redo it, for example to add a character):

1. Download each family from the Google Fonts CSS API with a `text=` parameter that lists the characters wanted:
   printable ASCII, Latin-1, the dashes and quotes, `₹ € ™ ← ↑ → ↓ ↗ ↘ − ∞ ≈ ≠ ≤ ≥ ▲ ▼ ● ○ ✓`. The API returns one
   woff2 with only those characters and keeps OpenType features such as `tnum`.
2. Inter only: pin the optical-size axis with fontTools (`fonttools varLib.instancer in.woff2 opsz=14 -o out.woff2`),
   which halves the file. Text in the app is 12–17 px, where the size-14 design is the right one.

Together they are about 125 KB, loaded once and cached.
