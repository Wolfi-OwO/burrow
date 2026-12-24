# Burrow design notes

- **Character:** a private file drive; quiet charcoal surfaces so the files supply the colour, one clay accent for the primary action, the selection and folder icons.
- **Type:** Bricolage Grotesque for headings, Figtree for text, Geist Mono for figures.
- **Phone (880px and below):** the folder name is the switcher and opens a bottom sheet that shows one folder level at a time. Subfolders and type filters are single scrolling rows. Touch targets are at least 44px.
- **Motion:** entrances only for things that appear occasionally (sheet 340ms in, 220ms out, `--ease-drawer`; menus and dialogs 140 to 240ms). Nothing loops for decoration, frequent actions stay instant, and reduced motion removes movement.
