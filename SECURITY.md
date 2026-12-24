# Security

## Reporting a vulnerability

Do not open a public issue. [Report it privately on GitHub](https://github.com/asciidocollab/asciidocollab/security/advisories/new):
only you and the maintainers can see the report. You need a GitHub account.

Tell us:

- what someone could do with it;
- how to reproduce it, with the smallest example you have;
- the commit you tested, and whether you ran the Docker stack or the development setup.

Test only on an installation of your own. Leave out real passwords, tokens and other people's documents.

## Which versions get fixes

AsciiDoCollab has not reached 1.0 and has no released versions yet. Fixes go to the `main` branch, so update to the
latest `main` to get them.

## Running it safely

The [deployment guide](docker/README.md#6-security) says what the Docker stack protects, which files you must keep
secret, and which limits to know before you deploy.
