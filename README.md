<p align="center"><img src="docs/assets/banner.png" alt="AsciiDoCollab: collaborative AsciiDoc editing for teams" width="100%"></p>

<p align="center">
  <a href="https://github.com/asciidocollab/asciidocollab/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/asciidocollab/asciidocollab/ci.yml?branch=main&label=CI&logo=github" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-blue.svg" alt="License: Apache 2.0"></a>
  <a href="#project-status"><img src="https://img.shields.io/badge/status-pre--1.0-e0a458.svg" alt="Status: pre-1.0"></a>
</p>

AsciiDoCollab is a self-hosted web editor where a team writes AsciiDoc together. Several people edit the same document
at once, with the rendered page beside the source. You export it to PDF or HTML and keep it in your own Git repository.

**[Website](https://asciidocollab.github.io/asciidocollab/)** ·
**[Run it on your server](#run-it-on-your-server)** ·
**[Try it on your computer](#try-it-on-your-computer)** ·
**[Project status](#project-status)**

![The editor with a chapter open. The AsciiDoc source is on the left with Peter's and Ana Rita's cursors in it, the rendered page is in the middle, and Wendy's comment on one sentence is on the right.](site/ui/img/hero-still.webp)

*Peter and Ana Rita edit the same file while Wendy comments on a sentence.*

> [!WARNING]
> AsciiDoCollab has not reached 1.0 and is not ready for production. See [Project status](#project-status).

## What you can do with it

**Write.** The toolbar adds the AsciiDoc marks for you, and the editor completes images, includes and cross-references
from your project. The preview draws Mermaid, Graphviz and Vega diagrams, and math. Rename a section's ID or a file and
its references change across the project.

**Work together.** You see everyone's cursor, selection and edits as they happen. Each person is a Viewer, an Editor or
an Owner of a project.

**Review.** Comment on a passage, reply in the thread, and turn a comment into a task with an assignee and a due date.

**Export.** The PDF is made by Asciidoctor PDF inside your browser, so the document is not uploaded to be converted. Edit
the PDF theme beside a sample document to set its colours, fonts and margins. HTML comes as one file or as a zip.

**Use Git.** Connect a project to GitHub, GitLab, Bitbucket Cloud or Bitbucket Data Center. Commit, pull, push, switch
branches and resolve conflicts from the editor. One click undoes a clean pull.

**Bring your AI assistant.** Connect Claude Code, Codex, Gemini CLI or another program that speaks the Model Context
Protocol (MCP). It can read the project, answer comments and suggest changes for you to accept or reject. You choose the
projects it can see, what it may do and when its access ends. Assistants are off until an administrator turns them on,
and then each project's owners decide for their project.

## Run it on your server

You need an x86-64 server that has Docker with the Compose and buildx plugins, about 4 GB of memory and 15 GB of disk, a
domain name (a fixed IP address or a LAN hostname also works) and an SMTP account. Sign-up, invitations and password
resets are sent by email.

```bash
git clone https://github.com/asciidocollab/asciidocollab.git
cd asciidocollab
./docker/generate-secrets.sh --domain docs.example.com --acme-email ops@example.com
$EDITOR docker/.env   # add your SMTP details
docker compose -f docker/docker-compose.prod.yml up -d --build
```

The first build takes about half an hour, most of it for the PDF engine.

Open `https://docs.example.com` and register straight away: the first account becomes the administrator. Your dashboard
has a Guided Tour project that introduces AsciiDoc and the editor.

The [deployment guide](docker/README.md) covers running without a domain, backups, upgrades and security.
[CONFIGURATION.md](CONFIGURATION.md) lists the settings and their defaults.

AsciiDoCollab sends no telemetry, and there is no hosted version.

## Try it on your computer

This builds the app from source and starts it with a local mail server, so you need no domain or SMTP account. It is also
the development setup.

You need [Docker](https://docs.docker.com/get-docker/) with Compose v2 and buildx, [Node.js 24+](https://nodejs.org),
[pnpm 11+](https://pnpm.io/installation), git, and about 10 GB of free disk. Repositories that use Git LFS also need
[git-lfs](https://git-lfs.com).

```bash
git clone https://github.com/asciidocollab/asciidocollab.git
cd asciidocollab
./scripts/dev.sh
```

The first run builds the PDF engine, which takes 15 to 25 minutes. Later runs skip it. When it is ready:

| Address                     | What is there                                               |
|-----------------------------|-------------------------------------------------------------|
| `http://localhost:3000`     | The app                                                     |
| `http://localhost:8025`     | Every email the app sends; none of them leave your computer |
| `http://localhost:3000/mcp` | The address to give an AI assistant                         |

The script generates its secrets in `.env.local` and keeps its files in `.local/`. Git ignores both.

## Project status

Everything described above is built and working. Before 1.0, the API and the data model may change, and an upgrade may
need a manual step. Use it for trials and internal work, and connect your projects to a Git repository so that you
always have a copy of your documents outside AsciiDoCollab.

Planned:

- opening pull requests from the editor;
- single sign-on with SAML 2.0, including Microsoft Entra ID;
- two-factor authentication and IP-based access rules;
- ready-made Docker images;
- replacing Asciidoctor PDF with [adocpdf](https://github.com/joaoleal/adocpdf), a PDF converter written in Rust.

## Help and contributing

Report bugs and suggest ideas in the [issues](https://github.com/asciidocollab/asciidocollab/issues/new/choose), and
security problems [privately](SECURITY.md).

Pull requests are not accepted yet. [CONTRIBUTING.md](CONTRIBUTING.md) says how to run and explore the code.

## License

[Apache License 2.0](LICENSE)

The spelling dictionaries are separate works under licenses of their own, some of them the GPL. Their licenses and
sources are listed in `NOTICE.txt`, which every installation serves at `/dictionaries/NOTICE.txt`.
