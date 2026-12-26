# Fonts and license texts from other projects

| Folder          | Holds                                                                                                                                                                                                    |
|-----------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `base14/`       | TeX Gyre fonts (`GUST-FONT-LICENSE.txt`) and Foxit fonts (`LICENSE_FOXIT`), which the preview shows in place of the standard PDF fonts                                                                   |
| `dejavu/`       | `LICENSE.txt` of the DejaVu Sans font, which the `prawn-icon` gem ships without it                                                                                                                       |
| `publicsuffix/` | `MPL-2.0.txt`, the license of the Public Suffix List in the `public_suffix` gem                                                                                                                          |
| `ruby.wasm/`    | The notices of Ruby and what is compiled with it: `NOTICE.txt` (Ruby), `openssl.txt`, `musl.txt`, `cloudlibc.txt`, `rdoc.txt` (RDoc and its fonts) and `bundled-gems.txt` (the gems that come with Ruby) |

`scripts/generate-engine-notices.mjs` puts the texts, except those of `base14/`, in the notices of the PDF engine.
`scripts/generate-base14-fonts.mjs` copies those of `base14/` beside the fonts it writes.
