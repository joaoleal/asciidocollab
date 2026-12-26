# License texts for the web app

These are the license texts of software that the web app gives to its users, where the npm package does not
bring the text.

- `scripts/build-third-party-notices.mjs` writes `embedded/` and `templates/` into `/THIRD-PARTY-NOTICES.txt`.
- `scripts/build-spellcheck-dictionary.mjs` copies `dictionaries/` to `/dictionaries/`, beside its `NOTICE.txt`.

The first script reads the license files of all other packages from `node_modules`.

## `embedded/`: software inside a package

| File                                      | Covers                                                              | Inside                        |
|-------------------------------------------|---------------------------------------------------------------------|-------------------------------|
| `app-fonts-OFL-1.1.txt`                   | The fonts Inter, Urbanist, Open Sans and Noto Serif                 | `next/font` (downloaded)      |
| `brotli-LICENSE.txt`                      | Brotli                                                              | `fonteditor-core`             |
| `citation-styles-CC-BY-SA-3.0.txt`        | Citation styles and locales of the Citation Style Language project  | `@citation-js/plugin-csl`     |
| `citeproc-CPAL-1.0.txt`                   | citeproc, whose package names its licenses without their texts      | `citeproc`                    |
| `graphviz-EPL-2.0.txt`                    | Graphviz                                                            | `@hpcc-js/wasm`               |
| `harper-crates.txt`                       | The Rust libraries in Harper; made by `generate-harper-notices.mjs` | `harper.js`                   |
| `libvips-LGPL-3.0.txt`                    | libvips and the libraries built into it                             | `@img/sharp-libvips-*`        |
| `newcomputermodern-GUST-FONT-LICENSE.txt` | The New Computer Modern fonts                                       | `@mathjax/mathjax-newcm-font` |
| `ubuntu-mono-UFL-1.0.txt`                 | The font Ubuntu Mono                                                | `next/font` (downloaded)      |
| `woff2-LICENSE.txt`                       | WOFF2                                                               | `fonteditor-core`             |

The LGPL adds to the GPL, so the notice of libvips also has `dictionaries/GPL-3.0.txt`.

## `dictionaries/`: the spelling dictionaries

`scripts/lib/dictionary-notices.mjs` says which dictionary needs which text.

| File          | Covers                     |
|---------------|----------------------------|
| `GPL-2.0.txt` | German                     |
| `GPL-3.0.txt` | German, Italian, Ukrainian |
| `MPL-1.1.txt` | Spanish                    |
| `MPL-2.0.txt` | French, Polish, Portuguese |

English and Turkish need no more than the notice in their own packages.

## `templates/`: standard licenses without a name

`MIT.txt`, `ISC.txt` and `BSD-3-Clause.txt` have `{copyright}` where the copyright holder goes. The script fills
it in for packages without a license file, and for code that a package took over from another project. The text of
the Apache License 2.0 comes from `LICENSE` at the root of the repository.
