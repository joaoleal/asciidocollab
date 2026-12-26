# Website videos: storyboard

## How every clip is made

- **Recorded on the production build**, so no development icons or overlays appear.
- **One narrator** talks the viewer through each clip, with "Calm Currents" by HoliznaCC0 (CC0) playing quietly
  underneath. Captions are burned in, so the clip also works muted.
- **Natural movement.** The pointer moves on smooth, curved paths and settles before it clicks. Typing has a human
  rhythm. Every step holds until its narration line is finished. When the action is small (a menu, a marker), the frame
  zooms in gently and back out.

## Narrator

`bm_fable` (British, man), from the Kokoro speech model (Apache 2.0).

The English rules misread Ana Rita and João, so `script.json` gives their phonemes under `pronunciations`.

## People on screen

Each has a chosen avatar, never the default initials.

| Person | Role in the story | Project role | Avatar |
|---|---|---|---|
| Ana Rita | Writer, owns the guide | Owner | `fun-emoji:2` |
| Peter | Co-author | Editor | `cats:3` |
| Wendy | Reviewer | Editor | `cats:29` |
| João | Reader | Viewer | `bottts-neutral:23` |

## The sample project

A guide to AsciiDoc, written in AsciiDoc and made for the videos, so it raises no licence questions. It is a book of
about 30 pages: a main file that includes the chapters, a shared attributes file, six chapters and an appendix. Between
them they use tables, code listings with callouts, admonitions, diagrams, formulas, footnotes, cross-references,
citations, images drawn for the project, and a PDF theme with its own colours and fonts. The project is a Git repository
with four weeks of history from Ana Rita and Peter.

## 1. Hero (home page, about 16 s, loops, music only)

Ana Rita and Peter side by side on the same short page, each in a whole window with the app's header. Ana Rita types a
sentence while Peter adds a box to the small diagram under it (Draft, Review, Publish) and colours two of them, and both
previews update. Each scrolls their own preview at a different moment, so they read as two people. Every change is
typed, lands in the middle of the preview, and one follows the other until the clip ends. No narration, no captions.

## 2. Writing (about 55 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | A chapter open, with highlighting, the outline of every file, and the preview beside it | This guide is split across several files. The outline on the left covers all of them. | One outline for every file |
| 2 | Type `image::`, pick an image from the list, and it appears in the preview | Image paths complete as you type, and so do includes. The preview updates as you write. | Paths complete as you type |
| 3 | Add a step to a diagram; the diagram redraws | Diagrams are drawn in the preview as you edit them. | Diagrams render as you type |
| 4 | Edit a formula; it re-renders | Formulas re-render as you change them. | Formulas render too |
| 5 | Ctrl-click an attribute reference; the file where it is defined opens on that line | Control-click an attribute to open the file where it is defined. | Jump to a definition |

## 3. Working together (about 50 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | Ana Rita invites Peter as Editor and João as Viewer | Ana Rita invites Peter to edit the guide, and João to read it. | Invite people and give them a role |
| 2 | Ana Rita and Peter side by side in the same chapter, each cursor with a name and avatar | Ana Rita and Peter work in the same file at the same time. Each sees the other's cursor, with a name on it. | Edit together |
| 3 | Peter adds a file; it appears in Ana Rita's file tree | Peter adds a file, and it appears in Ana Rita's file tree. | New files appear for everyone |
| 4 | João reads the preview; the editor doesn't accept typing | João can follow along, but can't change anything. | Viewers read, but can't edit |

## 4. Review (about 55 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | Wendy selects a sentence and clicks Comment | Wendy reviews the guide and comments on a sentence. | Comment on a passage |
| 2 | Wendy's comment appears in the panel on the right, linked to the highlighted passage | The comment stays on that passage, even when the text around it changes. | Comments stay on their passage |
| 3 | Ana Rita replies, fixes the sentence, and resolves the thread | Ana Rita replies, fixes the sentence, and resolves the thread. | Reply and resolve |
| 4 | Wendy turns another comment into a task, assigned to Peter with a due date | Another comment becomes a task for Peter, with a due date. | Turn a comment into a task |
| 5 | The list of comments and tasks across every file; click one to jump to it | All comments and tasks across the guide are in one list. | All comments and tasks in one list |

## 5. Export (about 50 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | Click Export PDF; the PDF opens and scrolls past diagrams and formulas | Export the guide to PDF. It's made in your browser, so nothing is sent to a server, and diagrams and formulas look as they do in the preview. | Export to PDF in your browser |
| 2 | Click Export to HTML; the web page opens and scrolls past a diagram | You can also export it as a web page: one HTML file, with the images, diagrams and formulas inside. | Or export one HTML file |
| 3 | Open the PDF preview beside the editor; rename a chapter; the preview follows | Keep a PDF preview open while you write. It follows your edits. | The preview follows your edits |
| 4 | Turn on numbered paragraphs; the numbers appear in the PDF | Extensions add things like numbered paragraphs. | Turn on numbered paragraphs |

## 6. PDF themes (about 45 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | Open the theme file; the sample document is drawn beside it | A theme sets how your PDFs look. Open it, and a sample document appears beside it. | A theme beside a sample document |
| 2 | Change the colour of the headings; the sample redraws | Change the colour of the headings, and the sample follows. | Change a colour and see it |
| 3 | On an empty line, open the list of settings, read a description and pick one | Not sure what a setting is called? The editor lists them, and says what each one does. | Pick a setting from the list |
| 4 | Open a chapter with the PDF preview; its pages have the new look | Every PDF from this project now has the new look. | One look for the whole project |

## 7. Git (about 60 s)

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | From the dashboard, import the guide's repository | The guide's source lives in a Git repository. You import it once. | Import a repository |
| 2 | Ana Rita edits a file, then commits and pushes from the toolbar | Ana Rita edits a file, then commits and pushes from the toolbar. | Commit and push from the toolbar |
| 3 | The toolbar shows Peter's new commits; Ana Rita pulls | Peter pushed changes from another computer. Ana Rita pulls them in. | Pull a teammate's changes |
| 4 | Ana Rita undoes the pull with one click; the files return to how they were | If a pull brings in something unexpected, one click undoes it. | Undo a pull |
| 5 | A file's history, then blame showing who wrote each line | The history shows who changed each line, and when. | History and blame |

## 8. AI assistants (about 75 s)

Claude Code is the real program, in an empty profile without an account. It adds the server, signs in and calls the tools
as it does for anyone. We wrote what the model answers, so the recording needs no AI account and comes out the same every
time. The page says so.

| Step | On screen | Narration | Caption |
|---|---|---|---|
| 1 | On the account page, choose Claude Code and copy the command | Choose the assistant you use, and copy the command that connects it. | Connect the assistant you use |
| 2 | A terminal: paste the command, start Claude Code, type /mcp and choose Authenticate | Paste it into a terminal, start the assistant, and sign in from there. | Sign in from the assistant |
| 3 | The consent page: select the guide and Edit files directly, then Allow | Your browser opens. Say which projects it may open, and what it may do there. | Choose what it may do |
| 4 | The terminal: Claude Code says it is connected; ask it for clearer wording | Now it's connected. Ask for what you need in your own words. | Ask in your own words |
| 5 | Two suggestions appear in a chapter, marked in the text, with a card for each | Its suggestions appear in the text, with the reason beside them. | Suggestions appear in the text |
| 6 | Accept the first; reject the second and write why | Ana Rita accepts one, and rejects the other with a reason. | Accept or reject each one |
| 7 | The terminal: ask for a table of the heading levels | You can also ask it to make a change itself. | Or let it make the change |
| 8 | The chapter: the lines it works on are marked, then the table appears in the text and the preview | If the project's owners allow that, it edits the document while you watch. | It edits the document |
| 9 | The connected agents list: open Claude Code, pause it, then point at Revoke | You can pause an assistant, or end its access, whenever you like. | Pause it or end its access |
