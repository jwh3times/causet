### Fixed

- **A native copy now reads one note where Git does** (experimental). A Git notes tree can hold one
  commit's note at several spellings of its path, such as flat and fanned out, and Git joins them
  into one note. `cst import` read each spelling as a separate note, so
  `cst metadata validate` and `cst provenance` on the copy could accept records the original
  refuses, or refuse records it accepts. Import now joins them by Git's rule. To correct a copy
  made before this version, import the repository again into a new directory (#531).
