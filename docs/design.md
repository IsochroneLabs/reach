# Design — reach web app

> **Status:** v0.4 draft (15 Dec 2026), step F1.1 of [`extension_plan.md`](extension_plan.md); the
> map is drawn as an illustrated landscape (§6.1, §6.2), an exception to R1, R2 and R5 for the map only.
> Binding for the look of `web/` once the team has picked the type pairing from
> the prototype ([`design/prototype.html`](design/prototype.html)). Direction ***Atelier***
> (architecture O27, decision QF6 of 26 Nov 2026); light theme only, no dark mode for now.
> Screens, components and texts stay in [`app_screens.md`](app_screens.md); this file decides how
> they look.

## 1. Idea

reach is a tool for one decision, where to live. It should feel like a well-made label
in a garment: quiet, exact, and recognisable at a glance. The references are fashion houses whose
websites sell through restraint (Maison Margiela, Rick Owens, Yeezy). We take their principles and none of their material: no logos,
fonts, images, layouts or wording of a real brand.

| Reference | What we take | Where it shows in reach |
|---|---|---|
| Maison Margiela | white space; the blank white label; numbers as the only decoration | small labels with a hairline frame for mode, trip window and data date ("tags"); ranks and steps as plain numerals |
| Rick Owens | radical reduction; monumental type next to almost nothing | the fit set very large like a price; nothing competes with it |
| Yeezy | neutral ground, tiny type, images carry the page | listing photos on a light grey ground, data in small uppercase micro type |

Three sentences the design must make true:

1. **The numbers are the design.** Minutes, the fit and the rent are the largest, blackest things
   on screen; everything else steps back.
2. **Every mark means something.** A line separates, a number ranks or counts, a black block means
   "selected". Nothing is there to fill space.
3. **Calm under data.** Many numbers, one ink, lots of white.

## 2. Rules against the generic look (checked in review)

Each rule is checkable in a PR diff or a screenshot. A PR that breaks one says why in its
description.

| # | Rule | Check |
|---|---|---|
| R1 | No gradients, glass, blur, glow or drop shadows. Depth comes from 1 px hairlines and inversion. | no `gradient(`, `box-shadow`, `text-shadow`, `backdrop-filter`, `filter: blur` in `web/src` (map label halos excepted, §6; the map picture follows §6.1) |
| R2 | Radius 0 everywhere. No pills, no rounded cards, no round icon buttons. | no `border-radius` other than `0` (the map pin is a square, §6) |
| R3 | No emoji, no icon library. Text labels first; at most five hand-drawn SVG glyphs: arrow, close, pin, plus, minus. | no emoji code points in `src/`; no icon package in `package.json` |
| R4 | No feature-card grids (icon + title + two lines), no centred hero, no marketing copy. | screenshot review |
| R5 | One ink plus greys. No brand accent colour. The only colours on screen come from listing photos and the map picture (§6.1); `--alert` only for error text. | colour tokens of §3 only; no other hex values in components (map colours live in `web/src/map/`) |
| R6 | Left-aligned, asymmetric grid. The map is full-bleed; the panel is a column with a hairline, not a floating card. | screenshot review |
| R7 | Two families, two weights (400, 600), the type scale of §4 and nothing in between. Uppercase only for micro labels, always tracked. | font sizes only from tokens |
| R8 | Numbering only where order is information: ranks of areas and listings, steps of a flow, the order of reasons by weight. Never as decoration. | review |
| R9 | Motion helps the student see what changed (§10). Every change of state is a calm transition of 150–800 ms (long enough to follow, short enough not to annoy) from the `--motion-*` tokens; press, pulse and edge bounce may overshoot once, nothing loops, nothing runs by itself, nothing decorates. `prefers-reduced-motion` turns all of it off. | durations from tokens; no `infinite` animation; reduced-motion block in `index.css` |
| R10 | Copy is short, declarative and factual: no exclamation marks, no "Discover", "seamless", "perfect", no questions as headings. | copy review (§7) |

## 3. Colour

| Token | Value | Use |
|---|---|---|
| `--paper` | `#FFFFFF` | page, panel, inputs |
| `--wash` | `#F1F1EF` | photo ground, hover, the map's land |
| `--ink` | `#111111` | text, numbers, hairlines that matter, selected blocks |
| `--grey-1` | `#555555` | secondary text (units, windows, sources) |
| `--grey-2` | `#666666` | micro labels, placeholders, disabled text |
| `--rule` | `#D4D4D2` | hairlines between rows and blocks (not text) |
| `--alert` | `#A4161A` | error text only, always with words ("Address not found") |

Measured WCAG contrast (26 Nov 2026, script in the F1.1 PR):

| Pair | Ratio | Level |
|---|---|---|
| ink on paper | 18.88 | AAA |
| ink on wash | 16.70 | AAA |
| grey-1 on paper / wash | 7.46 / 6.59 | AAA / AA |
| grey-2 on paper / wash | 5.74 / 5.08 | AA / AA |
| paper on ink (selected) | 18.88 | AAA |
| alert on paper | 7.75 | AAA |
| rule on paper | 1.48 | decorative only; never the only cue |

**Selected state** = ink block with paper text. **Focus** = 2 px ink outline with 2 px offset on
paper (18.88 : 1), never removed.

## 4. Typography

Two families: a neo-grotesk for text and a monospace for numbers and labels. The pairing is chosen
from the prototype:

| Pairing | Text | Numbers and labels | Cost | Licence |
|---|---|---|---|---|
| **A** | system stack: `"Helvetica Neue", Helvetica, Arial, sans-serif` | `ui-monospace, "SF Mono", Menlo, Consolas, monospace` | 0 bytes, looks slightly different per device | system fonts |
| **B** | Host Grotesk 400/600 | IBM Plex Mono 400/600 | ≈ 4 WOFF2 files, ≈ 120 KB **[VERIFY at download]**, self-hosted under `web/public/fonts/` | SIL OFL 1.1 (both) **[VERIFY licence files at download, F1.2]** |

Fonts are never loaded from a third-party host in the app (root rule 9); the prototype loads B from
Google Fonts only for the team review.

**Scale** (px; `rem` in code, 1 rem = 16 px):

| Token | Size / line height | Family | Use |
|---|---|---|---|
| `--t-micro` | 11 / 14, uppercase, tracking 0.08 em | mono | labels, tags, column heads |
| `--t-small` | 13 / 18 | text | secondary text, notes, sources |
| `--t-body` | 16 / 24 | text | running text, list items, inputs |
| `--t-title` | 24 / 28 | text 600 | place names, listing titles, section heads |
| `--t-figure` | 64 / 64, tabular | mono 400 | rent, minutes in the trips header |
| `--t-fit` | 160 / 140, tabular | mono 400 | the fit of a place or listing (96 on phones) |

Numbers always use tabular figures. Units are set in `--t-small` grey next to the number
("12 min", "€ 420"), never in the same size.

## 5. Space, grid and lines

- **Spacing tokens:** 4, 8, 12, 16, 24, 32, 48, 96 px (`--s-1` … `--s-8`). Sibling groups use
  `gap`, not margins.
- **Desktop (≥ 1024 px):** header 56 px with a bottom hairline; panel column 360 px on the left
  with a right hairline; map full-bleed in the rest; results column 400 px on the right, scrolling.
  The text starts on a 24 px left edge in every column.
- **Tablet (768–1023 px):** panel as a column, results below the map.
- **Phone (< 768 px):** header 48 px; map on top; bottom sheet with a top hairline and a 2 × 32 px
  grip in ink; tabs as text with an ink underline.
- **Lines:** 1 px `--rule` between rows; 1 px `--ink` under column heads and around tags; nothing
  thicker except focus.

## 6. Components

| Component | Look | Replaces (current `index.css`) |
|---|---|---|
| **Tag** | micro text in a 1 px ink frame, 2 × 6 px padding: `BIKE`, `TUE 08:10`, `OSM 24 NOV` | pill `.badge`, rounded `.chip` |
| **Big number** | fit or rent in `--t-fit` / `--t-figure`, unit and label in micro type above it | bold numbers inside cards |
| **Hairline table** | trips and listing parameters: mono column heads with an ink rule, rows with `--rule`, numbers right-aligned | `.card` lists |
| **Rank list** | areas and listings: numeral (rank), name in `--t-title`, fit right-aligned in mono, 2–4 reasons in `--t-small` | `.card` stack |
| **Text toggle** | options as words; the chosen one is an ink block with paper text; keyboard: arrow keys | pill `.mode-switch`, `.mode-tab` |
| **Field** | label in micro type; input with only a bottom hairline, 40 px high; focus = ink outline | rounded `.search-input`, `.field` |
| **Button** | primary: ink block, paper text, micro or body type, 40 px high, radius 0; secondary: text with an ink underline | pill `.btn`, `.btn-quiet` |
| **Notice** | a line of text with a micro label (`NOTE`, `SAMPLE DATA`, `ERROR` in `--alert`) and a hairline above; no coloured box | yellow `.hint`, `.note`, red banner |
| **Sheet / dialog** | paper panel with a 1 px ink border, no backdrop blur; backdrop `rgb(17 17 17 / 0.4)` | rounded dialog with shadow |
| **Photo** | listing photo on `--wash`, 4 : 3, no border, caption in micro type; loaded only when the listing is opened (architecture §10) | – |
| **Map pin** | 12 × 12 px ink square with a 2 px paper border; selected = 16 px with a number | teardrop `.pin` with shadow |

**Map** (MapLibre, self-hosted basemap per N18): the picture is the illustrated landscape of §6.1;
pins, POIs, names and cards on the map follow §6.2; the legend, toggles and zoom buttons around it
stay Atelier.

- Labels `--ink` in the text family with a paper halo (the only halo allowed, R1).
- **Fit:** a petrol watercolour wash (§6.1), not squares. Cells without a fit are hatched (45°, 1 px
  `--grey-2`, 6 px spacing) and named "no data" in the legend.
- **Legend:** seven squares in a row with `0` and `100` in micro type, no gradient bar; the squares
  show the wash on the map paper at fits 7, 21, … 93 (`--fit-0` … `--fit-6`).
- Destinations: 6 px ink dots; chosen favourites and categories: 8 px squares with a micro label.

### 6.1 Illustrated map (exception to R1, R2 and R5 for the map)

Decided by Rico on 30 Nov 2026 after the mockup `mockups/illustrated-map/` (notes N36, N37). The
map shows Tübingen as a hand-drawn, slightly watercoloured landscape so that the hills a student
has to climb by bike are visible at a glance. The exception covers what MapLibre draws on the
canvas, the paper grain over it and the objects on the map (§6.2); the UI around the map keeps
every rule.

| Element | Look | Where |
|---|---|---|
| Paper | ground `#F3F0E8` with watercolour granulation; a fine paper grain over the map picture (`mix-blend-mode: multiply`, below markers and popups) | `map/art.ts`, `index.css` |
| Land | watercolour patterns: meadow `#E1E5C5`, farmland `#ECE4C9`, orchard `#D9DFBA`, residential `#EEE8DA`, forest `#B5C39B` with a soft edge | `map/illustrated.ts` |
| Water | Neckar `#C9D3D8` with a lighter soft rim, streams `#BFCBD1` | `map/style.ts` |
| Roads | `#F1EEE8` / `#ECE8E0` with a darker casing `#AFA595` / `#BDB4A5`; rail dashed `#9D9486` | `map/style.ts` |
| Relief | terrain at 2× exaggeration (about 150 m of relief); warm hillshade from two lights (north-west, west), calm when zoomed out (0.22) and clear on the city's hills (0.5); a soft elevation tint (valleys greener, hills lighter and warmer, opacity 0.22); fog fading into the paper | `map/style.ts` |
| Contours | hairlines every 10 m (from zoom 12.5), a stronger line every 50 m (from 11.5), warm brown at low opacity | `map/style.ts` |
| Around the city | a simplified overview (forest, fields, towns, rivers, main roads, rail) to 8.70–9.40 E, 48.33–48.70 N, so the map is complete when zoomed out; the map cannot be moved beyond it | `map/style.ts` |
| Houses | cream walls `#FDFAF3` lit by a warm, high light, warm red to grey roofs as two stepped slabs; drawn 1.5× taller at zoom 13 and true height at 16.5; a soft ground shadow away from the light; Stiftskirche and Schloss taller and warmer | `map/illustrated.ts` |
| Trees | round "lollipop" crowns with soft shading, canvas sprites, a quarter of them below zoom 14.8 | `map/art.ts` |
| Fit wash | petrol `#2F7F8A` → `#26476B`, opacity 0.03–0.42 so the relief always shows; soft edges, uneven pigment | `map/art.ts` |
| Names | hills (OSM natural=peak/hill) small italic brown, rivers italic blue and spaced; both from the data, not hand-placed | `map/illustrated.ts`, `index.css` |

- **3D and flat.** 3D (pitch 62°, bearing −24°, the Neckar across the city) is the default; a "3D"
  toggle next to "Grid" switches to the flat view from above, kept in `localStorage`. Devices with
  less than 4 GB memory or 4 cores and `prefers-reduced-motion` start flat. The flat view does not
  load houses and trees (≈ 9 MB): it is the light one.
- **Motion.** Switching the view moves the camera for 900 ms (R9 allows 180 ms for UI motion; map
  navigation already used longer camera moves). `prefers-reduced-motion` jumps instead.
- **Accessibility.** The wash steps are close in luminance (1.05–1.17 : 1 between neighbours);
  the fit is never shown by colour alone: every cell click, place card and area card states it as
  a number.
- **Data.** Generated by `web/scripts/make-illustrated.py` from the Geofabrik extract and cached
  Mapterhorn elevation tiles, served from our own origin (D5); see `web/public/basemap/README.md`.

### 6.2 Objects on the map

The pins, POIs, names and cards on the map take the mockup's hand: round shapes, a paper halo
instead of boxes, soft shadows (exception to R1 and R2 inside `.map` only; `index.css`, section
"Illustrated map objects"). Colours: petrol `#26476B` / `#2F7F8A`, terracotta `#B4523A` for the
campus, paper `#FBF8F1`.

| Object | Look |
|---|---|
| WG | a petrol pin with "WG" standing on its point; the open WG larger and darker; far out a small pin without text. The hover card opens clear of the pin. |
| Places A, B, C (Check) | dark petrol pins with the letter |
| Destinations of the open WG | a dot (campus terracotta, others petrol ring) with name and minutes on a paper halo, no box |
| Chosen places (favourite shops, sport) | a small petrol dot with its name |
| Area names | petrol, semi-bold, with a halo; hidden when far out |
| Routes | solid lines along the streets: walk petrol, bike terracotta, both on a paper casing, wider when zoomed in (Rico, 9 Dec 2026) |
| University buildings | a terracotta tint and hairline; the programme's buildings stronger; faint when far out |
| Better places nearby | a dashed petrol outline |
| Cards (POI, building, cell, WG hover) | paper, radius 12 px, soft shadow, no tip; the text inside keeps the Atelier type |

## 7. Copy

English first, German second (`web/src/i18n/`). Short sentences, numbers first, no apologies.

| Instead of | Write |
|---|---|
| "Discover your perfect neighbourhood!" | "Where your trips are short." |
| "Oops! Something went wrong." | "The server did not answer. Your profile is kept; try again." |
| "Great choice! 🎉" | (nothing) |
| "Your fit score is 74/100, which is quite good" | "74" with the micro label `FIT` and "Better than 81 % of places for you." |
| "Reasons why this place is great" | "Why" |
| "Click here to apply" | "Draft a message" |

Labels name what students know ("Supermarkets", "Sport"), never system words ("destination
label", "weight vector").

## 8. Current patterns to replace (F1.2, F1.3)

Found in `web/src/index.css` on 26 Nov 2026; to be changed together with Rico, whose Phase 2
branches built them.

| Pattern | Where | Rule |
|---|---|---|
| `border-radius: 999px` | `.btn`, `.badge`, `.mode-switch`, `.mode-tab`, `.search-input`, `.chip`, `.map-hint` | R2 |
| `border-radius` 5–16 px | `.card`, `.note`, dialog, toast, legend, sheet, inputs | R2 |
| `--shadow` and `box-shadow` | header, cards, search list, toast, dialog, legend, pins, sheet | R1 |
| teal accent `--accent: #0b6b57` and `--accent-soft` | buttons, links, selected options | R5 |
| `conic-gradient` logo mark | `.logo-mark` | R1, R3 |
| viridis ramp and `linear-gradient` legend | `--fit-0` … `--fit-6`, `.legend-ramp` | R1, §6 map |
| teardrop pin with white border and shadow | `.pin` | R1, R2, §6 |
| yellow hint box with round icon | `.hint`, `.hint span`, `--warn-bg` | R2, R5, notice |
| `text-shadow` on map labels | cell labels | R1 (use a map halo) |
| `font-weight: 800` | `.logo`, `.pin span`, `.hint span` | R7 |

## 9. Accessibility

- Contrast of §3 holds for every text; text on the map always sits on paper or carries a paper
  halo.
- Focus is always visible (§3); keyboard paths of `app_screens.md` stay unchanged.
- No information by colour alone: ranks are numerals, the fit is a number, the ramp has a legend
  with values, errors carry words.
- Targets at least 40 × 40 px (44 on phones).
- axe without serious violations stays a CI check (S2.7).

## 10. Motion and interaction

Juju's rules of 15 Dec 2026, binding for every new screen. Tokens (`--ease-out`, `--ease-spring`,
`--motion-press|expand|flip|slide|fade|pulse|rubber`) live in `src/index.css`; helpers in
`src/ui/`. Under `prefers-reduced-motion` every duration is 0 and the helpers do nothing.

**Interaction laws**

| Rule | Meaning in reach |
|---|---|
| Pulse to confirm | What confirms an action grows once and settles: a copied link, a chosen importance, a toggled mode, an added or restored destination, an applied example profile (`pulse()`) |
| Expand the same element | Details open in place: height runs 0 → natural, nothing jumps (`Collapse`, `<details>`) |
| Rubber band past the edge | Scroll areas (columns, drawer, sheet and every list that scrolls, such as the map settings or lists in a card) move a little past their top or bottom and spring back; the bottom sheet resists past its limits (`useRubberBand`) |
| Fitts | Big, close targets: add button full width, rows are targets, 44 px on touch screens, handles at the left edge of the row |
| Hick | Cut long menus: "Add destination" opens a few clusters (Study, Daily life, Free time, Sport, Hobby, More), one open at a time, and a search; the sports are not shown to someone who does not do sport |

**Animation**

| Rule | Meaning in reach |
|---|---|
| Button press | Shrinks to 95 % while pressed, springs back on release |
| Tab indicator | One bar slides to the active tab (modes, sheet tabs) |
| Expanding card | A WG opens where its card is; the card folds away while the details unfold |
| Expanding button | Header buttons and the map settings gear show a short label and grow to the long one on hover or focus |
| Slide in directions | Left column from the left, results column from the right, bottom sheet from below, toast from the bottom (top on phones), search from above |
| Animated sorting | Rows that change order glide to the new place (`useFlip`): destinations by importance, WG cards |
| Drag and drop | A destination is dragged by its handle into another importance group; the other rows move away while it is held |
| Interruptible | State changes are CSS transitions (or Web Animations that start from the position on screen), so a change of mind turns the motion around from where it is; keyframes only for one-shot confirmations |
| Animated undo | A removed destination stays as a line with a 4 s bar (`UNDO_MS`); *Undo* brings back only that destination, in the same place |
| Intro | The one place that is branding and not information (an exception to "nothing decorates" in R9, kept to one screen): the first visit in a browser session starts with a line drawing of the Neue Aula and the sentence *New in Tübingen? Find the place that is actually close to your life.* A short scroll or swipe, driven by the finger and never by a timer, zooms towards the entrance (at most 1.7×) and hands over to the app, which is loaded underneath and inert until then. One way: the intro is removed from the page when it is done, so nothing scrolls back up to it. *Skip intro* and Escape leave at once; a shared link, a direct path such as `/check` and `prefers-reduced-motion` skip it; it is shown once per session (`sessionStorage`, a flag with no personal data) |
| Skeleton | Loading WGs show grey blocks in card shape, two per row, without shimmer; photos and text fade in; a click on a placeholder claims the row and opens that listing as soon as the data is there |

## Change log

| Version | Date | Change | Why |
|---|---|---|---|
| v0.5 draft | 2026-12-16 | §10: intro screen with the drawing of the Neue Aula (one-way, scroll-driven, skippable, off under reduced motion), a named exception to R9 "nothing decorates" | Juju's idea of a branded first screen for students new to Tübingen; needs a look from Rico and Socke |
| v0.4 draft | 2026-12-15 | R9 rewritten: spring, pulse and rubber band allowed (short, one-shot, token durations, off under reduced motion); new §10 Motion and interaction | Juju's request for the interaction laws and animations; needs a look from Rico and Socke |
| v0.3 draft | 2026-11-30 | §6.1: elevation tint, two-light hillshade by zoom, contour lines, overview around the city, house heights by zoom, ground shadows, hill and river names; §6.2 objects on the map in the mockup's style (pins, POIs, routes, cards) | Rico's review of the map ("10/10, also zoomed out") |
| v0.2 draft | 2026-11-30 | §6.1 illustrated map: colour, relief, lit houses, trees and paper grain for the map picture (exception to R1 and R5), fit as a petrol wash instead of grey squares, legend values; R1 and R5 point to §6.1 | Rico's decision after the mockup (notes N36, N37) |
| v0.1 draft | 2026-11-26 | Blackletter wordmark dropped (Juju); the wordmark is the word "reach" in the text family | Juju's review of the prototype |
| v0.1 draft | 2026-11-26 | First design system: idea and references, rules R1–R10, colour tokens with measured contrast, two type pairings, scale, grid, components, map style with monochrome fit ramp, copy, patterns to replace | F1.1, decision QF6 *Atelier* |
