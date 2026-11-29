# Brand assets

The causet icon is a causal diamond: one event, two concurrent events that
follow it, and the event that joins them. It is the smallest causal set with
concurrency in it, and it also reads as a branch and its merge.

| File | Size | Use |
| --- | --- | --- |
| `favicon.svg` | scalable | The primary favicon for any browser that takes SVG |
| `favicon.ico` | 16, 32, 48 | The fallback for browsers and tools that want `/favicon.ico` |
| `favicon-32.png` | 32 | A PNG favicon where neither of the above fits |
| `apple-touch-icon.png` | 180 | iOS home screen; square, since iOS applies its own mask |
| `icon-192.png`, `icon-512.png` | 192, 512 | A web app manifest's `icons`; square |

The colors are the tile `#14213d`, the edges `#8fa8dc`, the three earlier
events `#fca311` and the joining event `#ffffff`.

A page that uses the set links it like this:

```html
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
```
