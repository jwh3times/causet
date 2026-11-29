# Brand assets

The causet icon is a causal diamond: one event, two concurrent events that
follow it, and the event that joins them. It is the smallest causal set with
concurrency in it, and it also reads as a branch and its merge.

`favicon.svg` is the icon and its only source. It is drawn on a 32-unit grid:
a tile with rounded corners, four edges and four events. It stays legible at
16 pixels. The colors are the tile `#14213d`, the edges `#8fa8dc`, the three
earlier events `#fca311` and the joining event `#ffffff`.

Only the SVG is kept here, because every file in this repository is text
(`test/repository-hygiene.test.js` rejects binary files). A page that needs
raster sizes renders them from the SVG when it is built: a `favicon.ico` at 16,
32 and 48 pixels for tools that ask for `/favicon.ico`, and square, unrounded
PNGs at 180 pixels (`apple-touch-icon.png`, since iOS takes no SVG and applies
its own mask) and at 192 and 512 pixels for a web app manifest.

A page links the set like this:

```html
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
```
