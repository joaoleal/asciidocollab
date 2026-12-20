# Website videos: storyboard

## How every clip is made

- **Recorded on the production build**: the Docker stack from `docker/docker-compose.prod.yml`, run locally. No
  development icons or overlays.
- **1280×800, 30 fps.** One narrator talks the viewer through each clip. "Calm Currents" by HoliznaCC0 (CC0) plays
  low under them, about -24 dB, fading in and out. Captions are burned in at the bottom so the clip also works muted.
- **Natural movement.** The pointer travels on curved, eased paths and settles before it clicks. Typing has a human
  rhythm, with short pauses at word and line ends. Every step holds until the line about it is finished. When the
  action is in a small area (a menu, a gutter marker), the frame zooms in gently and back out.

## Narrator

One voice: `bm_fable` (British, man), from the Kokoro speech model (Apache 2.0).

## People on screen

Accounts with chosen avatars, never the default initials.

| Person | Role in the story | Project role | Avatar |
|---|---|---|---|
| Ana Rita | Technical writer, owns the guide | Owner | `fun-emoji:2` |
| Peter | Engineer who writes the architecture chapter | Editor | `lorelei:9` |
| Wendy | Reviewer from the support team | Editor | `adventurer-neutral:1` |
| João | Product manager who reads along | Viewer | `bottts-neutral:23` |

## The sample project: "Tidewater Operator's Guide"

A complete manual for a fictional open-source data pipeline called Tidewater, written for the videos so it carries
no licence questions. It renders to a PDF of about 40 pages.

```
tidewater-guide/
  guide.adoc                     book doctype, title page, table of contents, numbered sections
  _attributes.adoc               product name, version, URLs, image directory
  chapters/
    01-introduction.adoc         audience, conventions, an admonition per type
    02-installation.adoc         requirements table, shell listings with callouts
    03-architecture.adoc         Mermaid data-flow diagram, Graphviz deployment diagram, sidebars
    04-configuration.adoc        a 30-row settings table, attribute references, footnotes
    05-capacity-planning.adoc    STEM formulas (throughput, queue depth), worked example, citations
    06-troubleshooting.adoc      question-and-answer list, log excerpts, cross-references to other chapters
    appendix-a-glossary.adoc     glossary
  images/                        logo, a console screenshot, two illustrations (drawn for this project)
  references.bib                 four citations
  themes/tidewater-theme.yml     PDF theme: brand colours, custom fonts, running header and footer
```

It lives in a Git repository with a few weeks of history from Ana Rita and Peter, so history and blame have something to
show.

## 1. Hero (home page, about 15 s, loops, music only)

Two windows side by side, Ana Rita and Peter, in chapter 3. Ana Rita types a sentence; Peter's named cursor adds a step to
the Mermaid diagram, and both previews redraw it. No narration, no captions.

## 2. Writing (about 55 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | The guide open at chapter 5: highlighting, the outline of every chapter, the preview beside it | This is the Tidewater guide: forty pages in eight files. The outline on the left covers all of them. | An outline of every chapter |
| 2 | Type `image::`; the list shows the project's images; pick the console screenshot; it appears in the preview | Image paths complete as you type, and so do includes. The preview updates as you write. | Paths complete as you type |
| 3 | Add a step to the Mermaid diagram in chapter 3; the diagram redraws | Diagrams are drawn in the preview. Here a new step joins the data flow. | Diagrams render as you type |
| 4 | Edit the throughput formula; the maths re-renders | Formulas re-render as you change them. | Math renders too |
| 5 | Ctrl-click `{retention-days}`; `_attributes.adoc` opens at its definition | Control-click an attribute to open the file where it is defined. | Jump to a definition |

## 3. Working together (about 50 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | Ana Rita opens Members and invites Peter as Editor and João as Viewer | Ana Rita owns this guide, and invites Peter to edit it and João to read it. | Invite people and give them a role |
| 2 | Ana Rita and Peter in chapter 3, side by side, each cursor with its name and avatar | Ana Rita and Peter work in the same chapter at the same time. Each sees the other's cursor, with a name on it. | Edit together |
| 3 | Peter adds `07-upgrades.adoc`; it appears in Ana Rita's file tree | Peter adds a chapter on upgrades, and it appears in Ana Rita's file tree. | New files appear for everyone |
| 4 | João's window: the preview is readable; the editor is read-only | João can follow along, but can't change anything. | Viewers read |

## 4. Review (about 55 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | Wendy selects a sentence in chapter 5 and clicks Comment | Wendy is reviewing the capacity chapter, and comments on a sentence. | Comment on a passage |
| 2 | Her comment appears in the panel on the right, linked to the highlighted passage | The comment stays on that passage, even when the text around it changes. | |
| 3 | Ana Rita replies, fixes the sentence, and resolves the thread | Ana Rita replies, fixes the sentence, and resolves the thread. | Reply and resolve |
| 4 | Wendy turns a second comment into a task, assigns it to Peter, due Friday | This one needs more than a quick fix, so it becomes a task for Peter, due on Friday. | Turn a comment into a task |
| 5 | The "All comments and tasks" view lists open items across every file; click one to jump to it | Everything still open across the guide is in one list. | Every open item in one list |

## 5. PDF (about 50 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | Click Export PDF; the 40-page PDF opens on its title page, then scrolls through diagrams and formulas | Export the guide to PDF. Asciidoctor PDF runs in your browser, so nothing is sent to a server, and the diagrams and formulas come out as they look in the preview. | Export to PDF in your browser |
| 2 | Open the PDF preview beside the editor; rename a chapter; the preview follows | Keep a PDF preview open while you write. It follows your edits. | The preview follows your edits |
| 3 | Open the theme editor; change the brand colour and the heading font; the sample updates | The theme sets the colours and fonts. Change one and the sample updates. | Style it with your own theme |
| 4 | Turn on numbered paragraphs; the numbers appear in the PDF | Extensions add things like numbered paragraphs. | Turn on numbered paragraphs |

## 6. Git (about 60 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | From the dashboard, import the guide's repository | The guide's source lives in a Git repository. You import it once. | Import a repository |
| 2 | Ana Rita edits chapter 2, then commits and pushes from the toolbar | Ana Rita edits the installation chapter, then commits and pushes from the toolbar. | Commit and push from the toolbar |
| 3 | The toolbar shows Peter's new commits; Ana Rita pulls | Peter pushed changes from another computer. Ana Rita pulls them in. | Pull a teammate's changes |
| 4 | Ana Rita undoes the pull with one click; the files return to how they were | If a pull brings in something unexpected, one click undoes it. | Undo a pull |
| 5 | The history of chapter 3, then blame showing who wrote each line | The history shows who changed each line, and when. | History and blame |
