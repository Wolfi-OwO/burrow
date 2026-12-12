# UI rules and how Burrow measures against them

Rules collected from design reels (read from their public captions on 2026-12-12) and checked against the real
stylesheets in `apps/frontend/src/styles/`. Numbers are counts in the CSS, not renders.

## The rules

| Rule                                                                     | Source idea                                                   | Burrow before                                                                          | Burrow now                                                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| One small type scale, no near-duplicates                                 | 4 sizes (14, 16, 20, 28)                                      | about 25 distinct sizes (`13px` next to `0.8125rem`, `0.9rem`, `0.9375rem`, `0.95rem`) | near-duplicates folded into `0.8125 / 0.875 / 0.9375 / 1rem`; 16 declarations changed. Display sizes stay |
| Two or three weights                                                     | regular for reading, bold for titles                          | 400, 500, 550, 600, 650, 700                                                           | 400, 500, 600, 700 (`550` to `500`, `650` to `600`)                                                       |
| Line height 1.5 body, about 1.2 headings                                 |                                                               | body 1.45 to 1.65, headings 1.05 to 1.2                                                | unchanged, already in range                                                                               |
| Grey text keeps 4.5:1                                                    |                                                               | muted 5.4:1 light, 7.4:1 dark; accent on the page background 4.46:1                    | accent darkened to `#ad4f2b` (4.83:1 on the page, 4.5:1 on `surface-2`)                                   |
| Left-aligned text                                                        |                                                               | 8 `text-align: center` rules                                                           | not changed, to be looked at page by page                                                                 |
| `dvh` not `vh` on phones                                                 | the address bar moves                                         | 15 `100vh` heights                                                                     | all `100dvh`                                                                                              |
| Icon stroke follows the text weight                                      |                                                               | icon set draws at 2px                                                                  | 1.75px through one rule in `design-polish.css`                                                            |
| Inner radius = outer radius minus padding                                |                                                               | mixed `6px / 8px / 10px / 999px` next to the `--r`, `--r-s` tokens                     | open: the three `999px` pills and the fixed pixel radii still to be moved onto the tokens                 |
| Semi-transparent borders, OKLCH colours and gradients                    |                                                               | 2 `oklch`, 1 `hsl`; gradients only in the skeleton sheen and the thumbnail halftone    | open: colours are hex tokens; no gradient looks decorative                                                |
| Depth in dark mode with lighter surfaces, not shadows                    |                                                               | dark surfaces `#15171a`, `#1d2024`, `#262a2f`                                          | already follows the rule                                                                                  |
| Motion changes a screen without changing its pixels                      | springs, counted numbers, cards that grow from where they are | reveal, skeleton sheen, hover halftone                                                 | open: no number counting, no shared-element growth                                                        |
| Labels say the action, titles are specific                               | clear labels                                                  | "Sort now", "Waiting for your turn"                                                    | failed saves now explain themselves (`describeIssues`)                                                    |
| Ask for speed: N+1 queries, indexes, caching, lazy images, optimistic UI | five prompts                                                  | images are `loading="lazy"`; no optimistic UI                                          | open: optimistic UI for filing a picture, and a measured query pass                                       |

## Fonts

The page uses Fraunces (display), Geist (body) and Geist Mono. Geist is a very common default of generated sites and
Fraunces is a favourite serif of "warm" generated pages. Not changed: a font is an art-direction choice and needs a
decision, not a search and replace.

## What could not be read

Two of the nine links were carousels or image posts with no caption text (`DgkT91bE1ul`, a list of 25 plugins; a
ten-tips reel), and one was a pricing note. Video frames were not watched.
